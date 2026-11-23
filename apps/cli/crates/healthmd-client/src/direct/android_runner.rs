use std::{
    path::{Path, PathBuf},
    process::Stdio,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_protocol::{MAXIMUM_PACKET_BYTES, encoding::canonical_json, v2};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader},
    process::{Child, ChildStdin, Command},
    time::{Instant, timeout_at},
};

use super::android_transfer::{
    AndroidTransferAction, AndroidTransferReceiver, poll_android_transfer_payload,
};
use crate::{
    ClientError,
    secure_channel::{SecureChannel, V2SecurePayload, encode_v2_plaintext},
    v2_receiver::V2ArtifactReceipt,
};

const ENTRY: &str = "desktop/internal/private-direct-v2-runner.mjs";
const MAX_ENCODED: usize = 4 * MAXIMUM_PACKET_BYTES.div_ceil(3);
const MAX_LINE_WITH_NEWLINE: u64 = (MAX_ENCODED + 257) as u64;

/// Explicit desktop launch authority for an already provisioned Node runtime and preview package.
///
/// The embedding host is responsible for verifying and protecting the installation.
/// This adapter does not discover Node or a package from the environment or working directory.
pub struct PrivateAndroidRunner {
    node: PathBuf,
    package: PathBuf,
    dist: PathBuf,
    entry: PathBuf,
    #[cfg(test)]
    pub(crate) events: Option<TestRunnerEvents>,
}

#[cfg(test)]
pub(crate) struct TestRunnerEvents {
    pub(crate) launches: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    pub(crate) idle_after_chunk: std::sync::Arc<tokio::sync::Notify>,
    pub(crate) require_partial: bool,
}

impl PrivateAndroidRunner {
    /// Bind an absolute runtime and package path supplied by the embedding host.
    ///
    /// # Errors
    ///
    /// Fails for missing paths or an entry that resolves outside the package's distribution.
    pub fn from_installation(node: &Path, package: &Path) -> Result<Self, ClientError> {
        if !node.is_absolute() || !package.is_absolute() {
            return Err(ClientError::UnexpectedMessage);
        }
        let resolve =
            |path: &Path| dunce::canonicalize(path).map_err(|_| ClientError::UnexpectedMessage);
        let node = resolve(node)?;
        let package = resolve(package)?;
        let dist = resolve(&package.join("dist"))?;
        let entry = resolve(&dist.join(ENTRY))?;
        if !node.is_file()
            || dist != package.join("dist")
            || entry != dist.join(ENTRY)
            || !entry.is_file()
            || dist.to_str().is_none_or(|path| path.contains(['*', ',']))
        {
            return Err(ClientError::UnexpectedMessage);
        }
        Ok(Self {
            node,
            package,
            dist,
            entry,
            #[cfg(test)]
            events: None,
        })
    }

    fn spawn(&self) -> Result<Child, ClientError> {
        Command::new(&self.node)
            .kill_on_drop(true)
            .env_clear()
            .current_dir(&self.package)
            .arg("--permission")
            .arg(format!("--allow-fs-read={}/*", self.dist.display()))
            .arg(&self.entry)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| ClientError::UnexpectedMessage)
    }

    pub(crate) async fn drive(
        &self,
        receiver: AndroidTransferReceiver<'_>,
        request: &v2::ExportRequest,
        channel: &mut SecureChannel,
        deadline: Instant,
    ) -> Result<V2ArtifactReceipt, ClientError> {
        timeout_at(deadline, self.run(receiver, request, channel, deadline))
            .await
            .map_err(|_| ClientError::TimedOut)?
    }

    async fn run(
        &self,
        receiver: AndroidTransferReceiver<'_>,
        request: &v2::ExportRequest,
        channel: &mut SecureChannel,
        deadline: Instant,
    ) -> Result<V2ArtifactReceipt, ClientError> {
        if Instant::now() >= deadline {
            return Err(ClientError::TimedOut);
        }
        let request_bytes = canonical_json(request).map_err(|_| ClientError::MalformedPacket)?;
        let mut child = self.spawn()?;
        #[cfg(test)]
        if let Some(events) = &self.events {
            events
                .launches
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        let mut input = child.stdin.take().ok_or(ClientError::UnexpectedMessage)?;
        let mut output = BufReader::new(child.stdout.take().ok_or(ClientError::UnexpectedMessage)?);
        write_frame(
            &mut input,
            json!({"version":1,"request":STANDARD.encode(request_bytes)}),
        )
        .await?;
        let mut transfer = RunnerTransfer {
            receiver,
            inbound: None,
            expected_send: Some(v2::Message::ExportRequest(request.clone())),
            terminal: None,
            disconnected: false,
            #[cfg(test)]
            chunk_sent: false,
            #[cfg(test)]
            events: self.events.as_ref(),
        };
        loop {
            let mut line = Vec::new();
            (&mut output)
                .take(MAX_LINE_WITH_NEWLINE)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| ClientError::UnexpectedMessage)?;
            if line.last() != Some(&b'\n') {
                return Err(ClientError::UnexpectedMessage);
            }
            let frame: RunnerFrame =
                serde_json::from_slice(&line).map_err(|_| ClientError::MalformedPacket)?;
            match frame {
                RunnerFrame::Call(call) => {
                    let reply = transfer.call(call, channel, deadline).await?;
                    write_frame(&mut input, reply).await?;
                }
                RunnerFrame::Finished(finished) => {
                    let result = transfer.finish(finished.outcome)?;
                    drop(input);
                    if output
                        .read(&mut [0])
                        .await
                        .map_err(|_| ClientError::UnexpectedMessage)?
                        != 0
                        || !child
                            .wait()
                            .await
                            .map_err(|_| ClientError::UnexpectedMessage)?
                            .success()
                    {
                        return Err(ClientError::UnexpectedMessage);
                    }
                    return result;
                }
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RunnerFrame {
    Call(RunnerCall),
    Finished(RunnerFinished),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RunnerCall {
    method: Method,
    bytes: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Method {
    CancellationRequested,
    Receive,
    Send,
    Append,
    AcceptExport,
    RecordRejection,
    RecordProgress,
    CancelAcknowledged,
    AdmitSession,
    StoreManifest,
    Prepare,
    Commit,
    Finalize,
    Confirm,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RunnerFinished {
    outcome: Outcome,
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Confirmed,
    Disconnected,
    Cancelled,
    Rejected,
}

struct RunnerTransfer<'a> {
    receiver: AndroidTransferReceiver<'a>,
    inbound: Option<V2SecurePayload>,
    expected_send: Option<v2::Message>,
    terminal: Option<Result<V2ArtifactReceipt, ClientError>>,
    disconnected: bool,
    #[cfg(test)]
    chunk_sent: bool,
    #[cfg(test)]
    events: Option<&'a TestRunnerEvents>,
}

impl RunnerTransfer<'_> {
    async fn call(
        &mut self,
        call: RunnerCall,
        channel: &mut SecureChannel,
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        if self.terminal.is_some() || self.disconnected || call.bytes.len() > MAX_ENCODED {
            return Err(ClientError::UnexpectedMessage);
        }
        let bytes = STANDARD
            .decode(call.bytes)
            .map_err(|_| ClientError::MalformedPacket)?;
        if bytes.len() > MAXIMUM_PACKET_BYTES {
            return Err(ClientError::FrameTooLarge);
        }
        match call.method {
            Method::CancellationRequested | Method::Receive
                if !bytes.is_empty() || self.inbound.is_some() || self.expected_send.is_some() =>
            {
                Err(ClientError::UnexpectedMessage)
            }
            Method::CancellationRequested => Ok(json!({
                "ok":true, "requested":self.receiver.pending_cancellation().is_some()
            })),
            Method::Receive => self.receive(channel, deadline).await,
            Method::Send => self.send(&bytes, channel).await,
            method => self.apply(method, &bytes),
        }
    }

    async fn receive(
        &mut self,
        channel: &mut SecureChannel,
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        match poll_android_transfer_payload(channel, deadline).await {
            Ok(Some(frame)) => {
                let (kind, bytes) = frame_bytes(&frame)?;
                if matches!(&frame, V2SecurePayload::Message(envelope) if matches!(envelope.message, v2::Message::Ping(_)))
                {
                    let AndroidTransferAction::Reply(message) = self.receiver.apply(frame)? else {
                        return Err(ClientError::UnexpectedMessage);
                    };
                    self.expected_send = Some(message);
                } else {
                    self.inbound = Some(frame);
                }
                Ok(json!({"ok":true,"kind":kind,"bytes":STANDARD.encode(bytes)}))
            }
            Ok(None) => {
                #[cfg(test)]
                if let Some(events) = self.events.filter(|events| {
                    self.chunk_sent && (!events.require_partial || channel.has_partial_read())
                }) {
                    events.idle_after_chunk.notify_one();
                }
                Ok(json!({"ok":true,"kind":"idle"}))
            }
            Err(ClientError::Connection(_)) => {
                self.disconnected = true;
                Ok(json!({"ok":true,"eof":true}))
            }
            Err(error) => Err(error),
        }
    }

    async fn send(
        &mut self,
        bytes: &[u8],
        channel: &mut SecureChannel,
    ) -> Result<Value, ClientError> {
        if self.inbound.is_some() {
            return Err(ClientError::UnexpectedMessage);
        }
        let message = self
            .expected_send
            .take()
            .or_else(|| self.receiver.pending_cancellation())
            .ok_or(ClientError::UnexpectedMessage)?;
        let envelope = v2::Envelope::new(message);
        if encode_v2_plaintext(&envelope)? != bytes {
            return Err(ClientError::UnexpectedMessage);
        }
        channel.send_v2(&envelope).await?;
        if matches!(envelope.message, v2::Message::Cancel(_)) {
            self.receiver.record_cancellation_sent();
        }
        #[cfg(test)]
        if matches!(
            envelope.message,
            v2::Message::TransferChunkAcknowledgement(_)
        ) {
            self.chunk_sent = true;
        }
        Ok(json!({"ok":true}))
    }

    fn apply(&mut self, method: Method, bytes: &[u8]) -> Result<Value, ClientError> {
        let frame = self.inbound.take().ok_or(ClientError::UnexpectedMessage)?;
        if method_for(&frame)? != method || frame_bytes(&frame)?.1 != bytes {
            return Err(ClientError::UnexpectedMessage);
        }
        match self.receiver.apply(frame)? {
            AndroidTransferAction::Continue => Ok(json!({"ok":true})),
            AndroidTransferAction::Finished(result) => {
                self.terminal = Some(result);
                Ok(json!({"ok":true}))
            }
            AndroidTransferAction::Reply(message) => {
                let reply = match &message {
                    v2::Message::TransferDisposition(value) => {
                        let disposition = match value.disposition {
                            v2::TransferDispositionKind::Needed => "needed",
                            v2::TransferDispositionKind::AlreadyCommitted => "already_committed",
                            v2::TransferDispositionKind::Rejected => {
                                return Err(ClientError::UnexpectedMessage);
                            }
                        };
                        json!({"ok":true,"disposition":disposition})
                    }
                    v2::Message::TransferFinalAcknowledgement(_) => {
                        let bytes = encode_v2_plaintext(&v2::Envelope::new(message.clone()))?;
                        json!({"ok":true,"acknowledgement":STANDARD.encode(bytes)})
                    }
                    _ => json!({"ok":true}),
                };
                self.expected_send = Some(message);
                Ok(reply)
            }
        }
    }

    fn finish(
        self,
        outcome: Outcome,
    ) -> Result<Result<V2ArtifactReceipt, ClientError>, ClientError> {
        if self.inbound.is_some() || self.expected_send.is_some() {
            return Err(ClientError::UnexpectedMessage);
        }
        match (self.terminal, outcome) {
            (Some(result @ Ok(_)), Outcome::Confirmed)
            | (Some(result @ Err(ClientError::Cancelled)), Outcome::Cancelled)
            | (Some(result @ Err(ClientError::ExportRejected(_))), Outcome::Rejected) => Ok(result),
            (None, Outcome::Disconnected) if self.disconnected => {
                Ok(Err(ClientError::UnexpectedMessage))
            }
            _ => Err(ClientError::UnexpectedMessage),
        }
    }
}

fn method_for(frame: &V2SecurePayload) -> Result<Method, ClientError> {
    let V2SecurePayload::Message(envelope) = frame else {
        return Ok(Method::Append);
    };
    Ok(match envelope.message {
        v2::Message::ExportAccepted(_) => Method::AcceptExport,
        v2::Message::ExportRejected(_) => Method::RecordRejection,
        v2::Message::ExportProgress(_) => Method::RecordProgress,
        v2::Message::CancelAcknowledged(_) => Method::CancelAcknowledged,
        v2::Message::TransferSession(_) => Method::AdmitSession,
        v2::Message::ArtifactManifest(_) => Method::StoreManifest,
        v2::Message::TransferOpen(_) => Method::Prepare,
        v2::Message::TransferPartitionComplete(_) => Method::Commit,
        v2::Message::TransferFinalize(_) => Method::Finalize,
        v2::Message::CompletionConfirmed(_) => Method::Confirm,
        _ => return Err(ClientError::UnexpectedMessage),
    })
}

fn frame_bytes(frame: &V2SecurePayload) -> Result<(&'static str, Vec<u8>), ClientError> {
    match frame {
        V2SecurePayload::Message(envelope) => Ok(("control", encode_v2_plaintext(envelope)?)),
        V2SecurePayload::BinaryTransferFrame(bytes) => Ok(("chunk", bytes.clone())),
    }
}

async fn write_frame(input: &mut ChildStdin, value: Value) -> Result<(), ClientError> {
    let mut bytes = serde_json::to_vec(&value).map_err(|_| ClientError::MalformedPacket)?;
    if bytes.len() >= MAX_LINE_WITH_NEWLINE as usize {
        return Err(ClientError::FrameTooLarge);
    }
    bytes.push(b'\n');
    input
        .write_all(&bytes)
        .await
        .map_err(|_| ClientError::UnexpectedMessage)
}
