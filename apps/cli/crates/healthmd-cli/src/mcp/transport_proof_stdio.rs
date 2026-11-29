use std::{
    future::Future,
    io::{self, Read},
    pin::Pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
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
use healthmd_operations::{OperationLimits, service::{QueryExecution, SettledQueryPages}};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader, BufWriter},
    sync::mpsc,
    time::{Instant, timeout_at},
};
use tokio_util::sync::CancellationToken;

use super::{
    ServeError, ServeOptions, StdioSurface,
    direct_backend::{DirectIphoneBackend, QUERY_REJECTED_CODE, QUERY_REJECTED_MESSAGE},
    dispatch_stdio, read_stdio, stdio_dispatcher,
};
use crate::mcp_export_shadow::{ResultComparison, replay};

const MAXIMUM_INPUT: usize = 4096;
const MAXIMUM_OUTPUT: usize = 16 * 1024;
const MAXIMUM_LIVE_PAGES: usize = 16;

pub struct SourceRecordsTranscript {
    pub stdin: &'static [u8],
    pub stdout_bytes: usize,
    pub stdout_sha256: &'static str,
    pub proofs: SourceRecordsProofs,
}

pub struct SourceRecordsPresentationPin {
    pub terminal_bytes: usize,
    pub terminal_sha256: &'static str,
    pub apps: bool,
}

enum Mode {
    Shadow,
    Publication,
    Presentation(SourceRecordsPresentationPin, bool),
}

pub enum SourceRecordsProofs {
    Single(ProofPin),
    TwoPages([ProofPin; 2]),
    /// Ordered pins for the live invocation protocol. Legacy transcript replay uses fixed shapes.
    Traversal(Vec<ProofPin>),
    BoundedTraversal { pins: Vec<ProofPin>, limits: OperationLimits },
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
    options: ServeOptions,
    client: DirectClient<C>,
    installation: Option<PrivateAgentDataRunner>,
    fixture: SourceRecordsTranscript,
) -> Result<ResultComparison, ServeError> {
    serve(options, client, installation, fixture, Mode::Shadow).await
}

/// Select only a sealed, exact synthetic reply before writing its terminal line.
pub async fn serve_with_transport_publication_fixture<C: CredentialStore + 'static>(
    options: ServeOptions,
    client: DirectClient<C>,
    installation: Option<PrivateAgentDataRunner>,
    fixture: SourceRecordsTranscript,
) -> Result<ResultComparison, ServeError> {
    serve(options, client, installation, fixture, Mode::Publication).await
}

/// Use the sealed TypeScript presentation or render the already fetched outcome natively.
pub async fn serve_with_transport_presentation_fixture<C: CredentialStore + 'static>(
    options: ServeOptions,
    client: DirectClient<C>,
    installation: Option<PrivateAgentDataRunner>,
    fixture: SourceRecordsTranscript,
    pin: SourceRecordsPresentationPin,
    live_traversal: bool,
) -> Result<ResultComparison, ServeError> {
    if !(1..=MAXIMUM_OUTPUT).contains(&pin.terminal_bytes) {
        return Err(ServeError);
    }
    serve(
        options,
        client,
        installation,
        fixture,
        Mode::Presentation(pin, live_traversal),
    )
    .await
}

async fn serve<C: CredentialStore + 'static>(
    mut options: ServeOptions,
    client: DirectClient<C>,
    installation: Option<PrivateAgentDataRunner>,
    fixture: SourceRecordsTranscript,
    mode: Mode,
) -> Result<ResultComparison, ServeError> {
    use ResultComparison::{Match, Mismatch, Skipped, Unavailable};

    if fixture.stdin.is_empty()
        || fixture.stdin.len() > MAXIMUM_INPUT
        || (matches!(mode, Mode::Publication)
            && !(1..=MAXIMUM_OUTPUT).contains(&fixture.stdout_bytes))
    {
        return Err(ServeError);
    }
    let live = matches!(mode, Mode::Presentation(_, true));
    let (two_pages, live_pages, limits, pins) = match fixture.proofs {
        SourceRecordsProofs::Single(pin) => (false, None, None, vec![pin]),
        SourceRecordsProofs::TwoPages(pins) => (true, live.then_some(pins.len()), None, Vec::from(pins)),
        SourceRecordsProofs::Traversal(pins)
            if live && (1..=MAXIMUM_LIVE_PAGES).contains(&pins.len()) =>
        {
            (false, Some(pins.len()), None, pins)
        }
        SourceRecordsProofs::BoundedTraversal { pins, limits }
            if live && (1..=MAXIMUM_LIVE_PAGES).contains(&pins.len())
                && (1..=MAXIMUM_LIVE_PAGES).contains(&limits.maximum_traversal_pages)
                && (16_385..=OperationLimits::default().maximum_traversal_bytes)
                    .contains(&limits.maximum_traversal_bytes) =>
        {
            (false, Some(pins.len()), Some(limits), pins)
        }
        _ => return Err(ServeError),
    };
    let (proof_sender, mut proofs) = mpsc::channel(pins.len() + 1);
    let client = client.with_synthetic_query_proofs(pins, proof_sender);
    options.wake_timeout_seconds = Some(0);
    let backend = DirectIphoneBackend::with_synthetic_client(&options, client)?;
    let (sender, lines) = mpsc::channel(32);
    let (input_result, input) = tokio::sync::oneshot::channel();
    let matched_input = Arc::new(AtomicBool::new(false));
    let reader_match = Arc::clone(&matched_input);
    std::thread::spawn(move || {
        let mut reader = ExactInput::new(io::stdin().lock(), fixture.stdin, reader_match);
        read_stdio(io::BufReader::new(&mut reader), sender, None);
        let _ = input_result.send(reader.matched());
    });
    if let Mode::Presentation(pin, _) = mode {
        let presenter = Arc::new(PinnedPresenter {
            pin,
            matched_input,
            installation,
            transcript: fixture.stdin,
            proofs: Mutex::new(Some(proofs)),
            two_pages,
            live_pages,
            limits,
            status: Mutex::new(Skipped),
        });
        let app = Arc::new(
            healthmd_mcp::HealthMdApplication::new(
                Arc::new(backend),
                StdioSurface::ReadOnly.profile(),
            )
            .with_limits(limits.unwrap_or_default())
            .with_direct_query_presenter(presenter.clone()),
        );
        let dispatcher = Arc::new(healthmd_mcp::JsonRpcSession::new(
            app.session(StdioSurface::ReadOnly.caller()),
        ));
        dispatch_stdio(
            dispatcher,
            lines,
            BufWriter::new(tokio::io::stdout()),
            None,
            None,
            None,
        )
        .await;
        return Ok(*presenter.status.lock().map_err(|_| ServeError)?);
    }
    let dispatcher = stdio_dispatcher(Arc::new(backend), StdioSurface::ReadOnly);
    if matches!(mode, Mode::Publication) {
        let (native, forwarded) = tokio::io::duplex(8192);
        let (_, forwarded) = tokio::join!(
            dispatch_stdio(dispatcher, lines, BufWriter::new(native), None, None, None),
            publish(
                BufReader::new(forwarded),
                BufWriter::new(tokio::io::stdout()),
                Publication {
                    input: fixture.stdin,
                    output_bytes: fixture.stdout_bytes,
                    output_sha256: fixture.stdout_sha256,
                    matched_input,
                    installation,
                    proofs,
                    two_pages,
                }
            ),
        );
        return forwarded.map_err(|_| ServeError);
    }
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

struct PinnedPresenter {
    pin: SourceRecordsPresentationPin,
    matched_input: Arc<AtomicBool>,
    installation: Option<PrivateAgentDataRunner>,
    transcript: &'static [u8],
    proofs: Mutex<Option<mpsc::Receiver<Proof>>>,
    two_pages: bool,
    live_pages: Option<usize>,
    limits: Option<OperationLimits>,
    status: Mutex<ResultComparison>,
}

enum ExpectedPresentation<'a> {
    Single { outcome: &'a Value, is_error: bool },
    CompletePages(&'a [Value]),
}

impl ExpectedPresentation<'_> {
    fn matches(&self, result: &Value) -> bool {
        let Some(body) = result
            .pointer("/content/0/text")
            .and_then(Value::as_str)
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
        else {
            return false;
        };
        match self {
            Self::Single { outcome, is_error } => {
                result["isError"] == *is_error && &body == *outcome
            }
            Self::CompletePages(pages) => {
                result["isError"] == false
                    && body["schema"] == "healthmd.mcp_query_pages"
                    && body["receipt"]["traversal_complete"] == true
                    && body["pages"].as_array().map(Vec::as_slice) == Some(*pages)
            }
        }
    }
}

#[async_trait::async_trait]
impl healthmd_mcp::application::DirectQueryPresenter for PinnedPresenter {
    async fn traverse(
        &self,
        query: &mut QueryExecution<'_>,
        ui_enabled: bool,
        cancellation: &CancellationToken,
    ) -> Option<Value> {
        use ResultComparison::{Match, Mismatch, Skipped, Unavailable};
        let live_pages = self.live_pages?;
        if !self.eligible(ui_enabled, cancellation) {
            return None;
        }
        let mut proofs = self.proofs.lock().ok()?.take()?;
        let comparison = if let Some(runner) = &self.installation {
            self.drive(runner, query, &mut proofs, live_pages, cancellation).await
        } else {
            Err(Unavailable)
        };
        let (status, result) = match comparison {
            _ if cancellation.is_cancelled() || !self.matched_input.load(Ordering::Acquire) => {
                (Skipped, None)
            }
            Ok(reply) => {
                let result = query.settled_pages().and_then(|pages| {
                    self.validate_traversal(&reply, pages)
                });
                (if result.is_some() { Match } else { Mismatch }, result)
            }
            Err(status) => (status, None),
        };
        *self.status.lock().ok()? = status;
        result
    }

    async fn present(
        &self,
        outcome: &Value,
        is_error: bool,
        ui_enabled: bool,
        cancellation: &CancellationToken,
    ) -> Option<Value> {
        self.select(
            ExpectedPresentation::Single { outcome, is_error },
            ui_enabled,
            cancellation,
        )
        .await
    }

    async fn present_complete_pages(
        &self,
        pages: &[Value],
        ui_enabled: bool,
        cancellation: &CancellationToken,
    ) -> Option<Value> {
        if self.live_pages.is_some() || !self.two_pages || pages.len() != 2 {
            return None;
        }
        self.select(
            ExpectedPresentation::CompletePages(pages),
            ui_enabled,
            cancellation,
        )
        .await
    }
}

impl PinnedPresenter {
    fn eligible(&self, ui_enabled: bool, cancellation: &CancellationToken) -> bool {
        ui_enabled == self.pin.apps
            && self.matched_input.load(Ordering::Acquire)
            && !cancellation.is_cancelled()
    }

    fn validate(&self, reply: &Value, expected: ExpectedPresentation<'_>) -> Option<Value> {
        decode_terminal(reply, self.pin.terminal_bytes)
            .filter(|bytes| bytes.len() == self.pin.terminal_bytes)
            .filter(|bytes| {
                healthmd_protocol::transfer::sha256_hex(bytes) == self.pin.terminal_sha256
            })
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .and_then(|mut terminal| terminal.as_object_mut()?.remove("result"))
            .filter(|result| expected.matches(result))
    }

    fn validate_traversal(&self, reply: &Value, pages: SettledQueryPages<'_>) -> Option<Value> {
        let bytes = decode_field(reply, "result", self.pin.terminal_bytes)?;
        let last = self
            .transcript
            .strip_suffix(b"\n")?
            .rsplit(|byte| *byte == b'\n')
            .next()?;
        let request: Value = serde_json::from_slice(last).ok()?;
        // The native dispatcher owns the envelope. Hash it with the original candidate bytes.
        let mut terminal = b"{\"id\":".to_vec();
        serde_json::to_writer(&mut terminal, request.get("id")?).ok()?;
        terminal.extend_from_slice(b",\"jsonrpc\":\"2.0\",\"result\":");
        terminal.extend_from_slice(&bytes);
        terminal.extend_from_slice(b"}\n");
        if terminal.len() != self.pin.terminal_bytes
            || healthmd_protocol::transfer::sha256_hex(&terminal) != self.pin.terminal_sha256
        {
            return None;
        }
        let result = serde_json::from_slice::<Value>(&bytes).ok()?;
        let body: Value = serde_json::from_str(result.pointer("/content/0/text")?.as_str()?).ok()?;
        let receipt = body.get("receipt")?;
        (result["isError"] == false
            && body["schema"] == "healthmd.mcp_query_pages"
            && body["pages"].as_array().map(Vec::as_slice) == Some(pages.pages)
            && receipt["traversal_complete"] == pages.limit_reason.is_none()
            && receipt["limit_reason"] == json!(pages.limit_reason)
            && receipt["next_cursor"] == json!(pages.next_cursor))
            .then_some(result)
    }

    async fn drive(
        &self,
        runner: &PrivateAgentDataRunner,
        query: &mut QueryExecution<'_>,
        proofs: &mut mpsc::Receiver<Proof>,
        live_pages: usize,
        cancellation: &CancellationToken,
    ) -> Result<Value, ResultComparison> {
        let initial = query
            .pending_query()
            .and_then(|value| serde_json::to_vec(value).ok())
            .ok_or(ResultComparison::Unavailable)?;
        let mut child = runner
            .start_cancellable(
                Instant::now() + std::time::Duration::from_secs(20),
                cancellation,
            )
            .await
            .map_err(|_| ResultComparison::Unavailable)?;
        let deadline = Instant::now() + std::time::Duration::from_secs(25);
        let mut frame = json!({
            "role": "mcp_local_read_only_source_records_traverse", "version": 2,
            "apps": self.pin.apps, "initialRequested": STANDARD.encode(initial),
        });
        if let Some(limits) = self.limits {
            frame["version"] = json!(3);
            frame["limits"] = json!({
                "maximumPages": limits.maximum_traversal_pages,
                "maximumBytes": limits.maximum_traversal_bytes,
            });
        }
        let result = async {
            bounded(child.send(frame), deadline, cancellation).await?;
            for remaining in (0..live_pages).rev() {
                let request = bounded(child.receive(), deadline, cancellation).await?;
                if !self.matched_input.load(Ordering::Acquire) {
                    return Err(ResultComparison::Skipped);
                }
                let requested = requested_bytes(&request)?;
                let page = tokio::select! {
                    biased;
                    () = cancellation.cancelled() => return Err(ResultComparison::Skipped),
                    page = query.read_page(&requested) => page.ok_or(ResultComparison::Unavailable)?,
                };
                let proof = proofs.try_recv().map_err(|_| ResultComparison::Unavailable)?;
                let response = live_proof(proof, requested, page.as_ref())?;
                if query.settled_pages().is_some() != (remaining == 0) {
                    return Err(ResultComparison::Mismatch);
                }
                bounded(child.send(response), deadline, cancellation).await?;
            }
            bounded(child.receive(), deadline, cancellation).await
        }.await;
        match result {
            Ok(reply) => {
                child
                    .close_cancellable(deadline, cancellation)
                    .await
                    .map_err(|_| ResultComparison::Unavailable)?;
                Ok(reply)
            }
            Err(status) => {
                let _ = child.terminate().await;
                Err(status)
            }
        }
    }

    async fn select(
        &self,
        expected: ExpectedPresentation<'_>,
        ui_enabled: bool,
        cancellation: &CancellationToken,
    ) -> Option<Value> {
        use ResultComparison::{Match, Mismatch, Skipped, Unavailable};
        if !self.eligible(ui_enabled, cancellation) {
            return None;
        }
        let mut received = self.proofs.lock().ok()?.take()?;
        let captured = std::iter::from_fn(|| received.try_recv().ok());
        let candidate = if let (Some(installation), Some(proofs)) =
            (&self.installation, replay_proofs(captured, self.two_pages))
        {
            Some(presentation(installation, self.transcript, proofs, cancellation).await)
        } else {
            None
        };
        let (status, result) = match candidate {
            _ if cancellation.is_cancelled() || !self.matched_input.load(Ordering::Acquire) => {
                (Skipped, None)
            }
            Some(Ok(reply)) => {
                let result = self.validate(&reply, expected);
                (if result.is_some() { Match } else { Mismatch }, result)
            }
            _ => (Unavailable, None),
        };
        *self.status.lock().ok()? = status;
        result
    }
}

async fn bounded<T>(
    io: impl Future<Output = Result<T, healthmd_client::ClientError>>,
    deadline: Instant,
    cancellation: &CancellationToken,
) -> Result<T, ResultComparison> {
    tokio::select! {
        biased;
        () = cancellation.cancelled() => Err(ResultComparison::Skipped),
        result = timeout_at(deadline, io) => result
            .map_err(|_| ResultComparison::Unavailable)?
            .map_err(|_| ResultComparison::Unavailable),
    }
}

fn requested_bytes(frame: &Value) -> Result<Vec<u8>, ResultComparison> {
    let request = frame
        .as_object()
        .filter(|row| row.len() == 1)
        .and_then(|row| row.get("requested"))
        .and_then(Value::as_str)
        .filter(|encoded| encoded.len() <= MAXIMUM_INPUT.div_ceil(3) * 4)
        .ok_or(ResultComparison::Mismatch)?;
    STANDARD
        .decode(request)
        .map_err(|_| ResultComparison::Mismatch)
}

fn live_proof(proof: Proof, requested: Vec<u8>, page: &Value) -> Result<Value, ResultComparison> {
    let Outcome::Page(response) = proof.outcome else {
        return Err(ResultComparison::Mismatch);
    };
    if proof.requested != requested || serde_json::to_vec(page).ok().as_deref() != Some(&response) {
        return Err(ResultComparison::Mismatch);
    }
    Ok(json!({
        "requested": STANDARD.encode(requested),
        "admitted": STANDARD.encode(proof.admitted),
        "response": STANDARD.encode(response),
    }))
}

async fn presentation(
    runner: &PrivateAgentDataRunner,
    input: &[u8],
    proofs: Value,
    cancellation: &CancellationToken,
) -> Result<Value, healthmd_client::ClientError> {
    let frame = json!({
        "role": "mcp_local_read_only_source_records_publish", "version": 1,
        "transcript": STANDARD.encode(input), "sourceRecords": proofs,
    });
    replay(runner, frame, cancellation).await
}

fn decode_terminal(reply: &Value, bytes: usize) -> Option<Vec<u8>> {
    let value = decode_field(reply, "terminal", bytes)?;
    (value.len() == bytes).then_some(value)
}

fn decode_field(reply: &Value, field: &str, maximum: usize) -> Option<Vec<u8>> {
    let encoded = reply
        .as_object()
        .filter(|row| row.len() == 1)?
        .get(field)?
        .as_str()?;
    if encoded.len() > maximum.div_ceil(3) * 4 {
        return None;
    }
    STANDARD.decode(encoded).ok().filter(|bytes| bytes.len() <= maximum)
}

struct Publication {
    input: &'static [u8],
    output_bytes: usize,
    output_sha256: &'static str,
    matched_input: Arc<AtomicBool>,
    installation: Option<PrivateAgentDataRunner>,
    proofs: mpsc::Receiver<Proof>,
    two_pages: bool,
}

async fn publish(
    mut native: impl tokio::io::AsyncBufRead + Unpin,
    mut output: impl AsyncWrite + Unpin,
    mut fixture: Publication,
) -> io::Result<ResultComparison> {
    use ResultComparison::Skipped;
    let mut count = 0;
    let mut sha = Sha256::new();
    let mut line = Vec::new();
    let mut status = Skipped;
    loop {
        line.clear();
        let remaining = fixture.output_bytes.saturating_sub(count);
        let n = (&mut native)
            .take(remaining as u64 + 1)
            .read_until(b'\n', &mut line)
            .await?;
        if n == 0 {
            break;
        }
        if n > remaining || line.last() != Some(&b'\n') {
            output.write_all(&line).await?;
            output.flush().await?;
            let mut buffer = [0; 8192];
            loop {
                let read = native.read(&mut buffer).await?;
                if read == 0 {
                    break;
                }
                output.write_all(&buffer[..read]).await?;
                output.flush().await?;
            }
            break;
        }
        sha.update(&line);
        count += n;
        if count == fixture.output_bytes
            && fixture.matched_input.load(Ordering::Acquire)
            && format!("{:x}", sha.clone().finalize()) == fixture.output_sha256
        {
            let (verdict, candidate) = fixture.candidate(&line).await;
            if fixture.matched_input.load(Ordering::Acquire) {
                status = verdict;
                if let Some(bytes) = candidate {
                    line = bytes;
                }
            }
        }
        output.write_all(&line).await?;
        output.flush().await?;
    }
    output.flush().await?;
    Ok(status)
}

impl Publication {
    async fn candidate(&mut self, native: &[u8]) -> (ResultComparison, Option<Vec<u8>>) {
        use ResultComparison::{Match, Mismatch, Unavailable};
        let Some(runner) = &self.installation else {
            return (Unavailable, None);
        };
        let captured = std::iter::from_fn(|| self.proofs.try_recv().ok());
        let Some(proofs) = replay_proofs(captured, self.two_pages) else {
            return (Unavailable, None);
        };
        let Ok(reply) = presentation(runner, self.input, proofs, &CancellationToken::new()).await
        else {
            return (Unavailable, None);
        };
        match decode_terminal(&reply, native.len()) {
            Some(bytes) if bytes == native => (Match, Some(bytes)),
            _ => (Mismatch, None),
        }
    }
}

struct ExactInput<R> {
    reader: R,
    remaining: Option<&'static [u8]>,
    eof: bool,
    matched_prefix: Arc<AtomicBool>,
}

impl<R> ExactInput<R> {
    fn new(reader: R, expected: &'static [u8], matched_prefix: Arc<AtomicBool>) -> Self {
        Self {
            reader,
            remaining: Some(expected),
            eof: false,
            matched_prefix,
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
        self.matched_prefix
            .store(self.remaining == Some(&[]), Ordering::Release);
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
