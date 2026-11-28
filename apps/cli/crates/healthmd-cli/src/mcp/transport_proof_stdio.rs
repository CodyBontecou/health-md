use std::{
    io::{self, Read},
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_client::{
    credentials::CredentialStore,
    direct::{
        DirectClient, PrivateAgentDataRunner,
        synthetic_query_proof::{Outcome, Pin as ProofPin, Proof},
    },
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncWrite, BufWriter},
    sync::mpsc,
};
use tokio_util::sync::CancellationToken;

use super::{
    ServeError, ServeOptions, StdioSurface,
    direct_backend::{DirectIphoneBackend, QUERY_REJECTED_CODE, QUERY_REJECTED_MESSAGE},
    dispatch_stdio, read_stdio, stdio_dispatcher,
};
use crate::mcp_export_shadow::{ResultComparison, replay};

const MAXIMUM_INPUT: usize = 4096;

pub struct SourceRecordsTranscript {
    pub stdin: &'static [u8],
    pub stdout_bytes: usize,
    pub stdout_sha256: &'static str,
    pub proofs: SourceRecordsProofs,
}

pub enum SourceRecordsProofs {
    Single(ProofPin),
    TwoPages([ProofPin; 2]),
}

impl SourceRecordsProofs {
    fn into_pins(self) -> (bool, Vec<ProofPin>) {
        match self {
            Self::Single(pin) => (false, vec![pin]),
            Self::TwoPages(pins) => (true, Vec::from(pins)),
        }
    }
}

fn replay_proofs(mut rows: impl Iterator<Item = Proof>, two_pages: bool) -> Option<Value> {
    fn bound(proof: Proof, two_pages: bool) -> Option<Value> {
        let response = match proof.outcome {
            Outcome::Page(page) => page,
            Outcome::Rejected if !two_pages => serde_json::to_vec(&json!({
                "error": QUERY_REJECTED_CODE, "message": QUERY_REJECTED_MESSAGE,
            }))
            .ok()?,
            Outcome::Rejected => return None,
        };
        Some(json!({
            "requested": STANDARD.encode(proof.requested),
            "admitted": STANDARD.encode(proof.admitted),
            "response": STANDARD.encode(response),
        }))
    }
    let first = bound(rows.next()?, two_pages)?;
    let result = if two_pages {
        json!([first, bound(rows.next()?, true)?])
    } else {
        first
    };
    rows.next().is_none().then_some(result)
}

/// Compare a pinned synthetic transcript after the native writer has flushed.
/// The comparison can only report status, and starts no mobile work.
pub async fn serve_with_transport_proof_fixture<C: CredentialStore + 'static>(
    mut options: ServeOptions,
    client: DirectClient<C>,
    installation: Option<PrivateAgentDataRunner>,
    fixture: SourceRecordsTranscript,
) -> Result<ResultComparison, ServeError> {
    use ResultComparison::{Match, Mismatch, Skipped, Unavailable};

    if fixture.stdin.is_empty() || fixture.stdin.len() > MAXIMUM_INPUT {
        return Err(ServeError);
    }
    let (two_pages, pins) = fixture.proofs.into_pins();
    let (proof_sender, mut proofs) = mpsc::channel(pins.len() + 1);
    let client = client.with_synthetic_query_proofs(pins, proof_sender);
    options.wake_timeout_seconds = Some(0);
    let backend = DirectIphoneBackend::with_synthetic_client(&options, client)?;
    let dispatcher = stdio_dispatcher(Arc::new(backend), StdioSurface::ReadOnly);
    let (sender, lines) = mpsc::channel(32);
    let (input_result, input) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let mut reader = ExactInput::new(io::stdin().lock(), fixture.stdin);
        read_stdio(io::BufReader::new(&mut reader), sender, None);
        let _ = input_result.send(reader.matched());
    });
    let mut output = DeliveredOutput::new(BufWriter::new(tokio::io::stdout()));
    dispatch_stdio(dispatcher, lines, &mut output, None, None, None).await;

    if !input.await.unwrap_or(false) || !output.matches(fixture.stdout_bytes, fixture.stdout_sha256)
    {
        return Ok(Skipped);
    }
    let Some(installation) = installation else {
        return Ok(Unavailable);
    };
    let captured = std::iter::from_fn(|| proofs.try_recv().ok());
    let Some(source_records) = replay_proofs(captured, two_pages) else {
        return Ok(Unavailable);
    };
    let frame = json!({
        "version": 1, "role": "mcp_local_read_only_metadata_replay",
        "transcript": STANDARD.encode(fixture.stdin), "sourceRecords": source_records,
    });
    let cancellation = CancellationToken::new();
    let expected = json!({"bytes": fixture.stdout_bytes, "sha256": fixture.stdout_sha256});
    Ok(match replay(&installation, frame, &cancellation).await {
        Ok(value) if value == expected => Match,
        Ok(_) => Mismatch,
        Err(_) => Unavailable,
    })
}

struct ExactInput<R> {
    reader: R,
    remaining: Option<&'static [u8]>,
    eof: bool,
}

impl<R> ExactInput<R> {
    fn new(reader: R, expected: &'static [u8]) -> Self {
        Self {
            reader,
            remaining: Some(expected),
            eof: false,
        }
    }

    fn matched(&self) -> bool {
        self.eof && self.remaining == Some(&[])
    }
}

impl<R: Read> Read for ExactInput<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let count = self.reader.read(buffer)?;
        self.eof = !buffer.is_empty() && count == 0;
        self.remaining = self
            .remaining
            .and_then(|rest| rest.strip_prefix(&buffer[..count]));
        Ok(count)
    }
}

struct DeliveredOutput<W> {
    writer: W,
    digest: Sha256,
    bytes: usize,
    flushed: bool,
    failed: bool,
}

impl<W> DeliveredOutput<W> {
    fn new(writer: W) -> Self {
        Self {
            writer,
            digest: Sha256::new(),
            bytes: 0,
            flushed: false,
            failed: false,
        }
    }

    fn matches(self, bytes: usize, sha256: &str) -> bool {
        !self.failed
            && self.flushed
            && self.bytes == bytes
            && format!("{:x}", self.digest.finalize()) == sha256
    }
}

impl<W: AsyncWrite + Unpin> AsyncWrite for DeliveredOutput<W> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        self.flushed = false;
        let result = Pin::new(&mut self.writer).poll_write(cx, bytes);
        match result {
            Poll::Ready(Ok(count)) => {
                self.digest.update(&bytes[..count]);
                self.bytes = self.bytes.saturating_add(count);
                self.failed |= count == 0 && !bytes.is_empty();
            }
            Poll::Ready(Err(_)) => self.failed = true,
            Poll::Pending => {}
        }
        result
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let result = Pin::new(&mut self.writer).poll_flush(cx);
        self.flushed = matches!(result, Poll::Ready(Ok(())));
        self.failed |= matches!(result, Poll::Ready(Err(_)));
        result
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.writer).poll_shutdown(cx)
    }
}
