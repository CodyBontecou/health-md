use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::Read as _,
    path::{Path, PathBuf},
    process::Stdio,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_protocol::{MAXIMUM_PACKET_BYTES, encoding::canonical_json, v2};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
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

#[cfg(unix)]
mod bundle;
#[cfg(target_os = "linux")]
mod linux_loader;
#[cfg(unix)]
use bundle::BundleCustody;
#[cfg(unix)]
mod preview_slot;
#[cfg(unix)]
pub use preview_slot::InstalledPreviewSlot;
use tokio_util::sync::CancellationToken;
#[cfg(any(unix, all(windows, target_arch = "x86_64")))]
mod kotlin_direct_raw;
mod pairing_receipt;
#[cfg(unix)]
mod raw_snapshot;
/// Result of the private comparison of an exact synthetic raw snapshot.
#[cfg(any(unix, all(windows, target_arch = "x86_64")))]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SyntheticRawSnapshotComparison {
    Matched,
    Unavailable,
}
mod recovery;
mod verification;
use verification::{VerificationBudget, verify_blocking};
#[cfg(any(test, all(windows, target_arch = "x86_64")))]
mod windows_oauth_slot;
#[cfg(all(windows, target_arch = "x86_64"))]
pub use windows_oauth_slot::{
    PrivateExportResultRunner, PrivateOAuthPreviewRunner, WindowsInstalledOAuthSlot,
    WindowsSettledResultFixture, WindowsSettledResultRole,
};
mod wake_window;
pub use pairing_receipt::PairingReceiptAddress;

const DIRECT_ENTRY: &str = "desktop/internal/private-direct-v2-runner.mjs";
#[cfg(unix)]
const AGENT_DATA_ENTRY: &str = "desktop/internal/private-agent-data-runner.mjs";
#[cfg(unix)]
const OAUTH_HTTP_ENTRY: &str = "desktop/internal/private-oauth-http-main.mjs";
const MAX_ENCODED: usize = 4 * MAXIMUM_PACKET_BYTES.div_ceil(3);
const MAX_LINE_WITH_NEWLINE: u64 = (MAX_ENCODED + 257) as u64;

const MAX_RUNTIME_BYTES: u64 = 256 * 1024 * 1024;
const MAX_PACKAGE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_PACKAGE_ENTRIES: usize = 4096;

const MAX_RUNTIME_LIBRARIES: usize = 256;
const MAX_RUNTIME_LIBRARY_BYTES: u64 = 512 * 1024 * 1024;
const MAX_REPORTED_LIBRARIES: usize = 2048;

/// Installer-supplied SHA-256 pins for an explicitly authorized private runner.
#[derive(Clone)]
pub struct PrivateAndroidRunnerPins {
    /// Digest of the selected Node executable file.
    pub runtime_sha256: String,
    /// Paths and digests for every non-system shared library loaded at startup.
    pub runtime_libraries: BTreeMap<PathBuf, String>,
    /// Domain-prefixed digest of package.json and every regular file under dist.
    ///
    /// After `healthmd-private-android-runner-package-v1\0`, add each file in
    /// UTF-8 path order: the eight-byte big-endian path length, path with slash
    /// separators, eight-byte big-endian file length, and raw SHA-256 digest.
    pub package_sha256: String,
}

/// Explicit desktop launch authority for an already provisioned Node runtime and preview package.
///
/// The embedding host supplies trusted pins and owns immutable installation custody,
/// including dynamic libraries and protection against concurrent path replacement.
/// This adapter does not discover Node or a package from the environment or working directory.
pub struct PrivateAndroidRunner {
    installation: DesktopInstallation,
    #[cfg(unix)]
    raw_snapshot_comparison: Option<tokio::sync::mpsc::Sender<SyntheticRawSnapshotComparison>>,
    #[cfg(unix)]
    raw_snapshot_before_publication: Option<raw_snapshot::PrepublicationObserver>,
    #[cfg(test)]
    pub(crate) events: Option<TestRunnerEvents>,
    #[cfg(all(unix, test))]
    pub(crate) deny_raw_snapshot_comparison_storage: bool,
    #[cfg(all(unix, test))]
    pub(crate) raw_comparison_events: Option<(
        std::sync::Arc<tokio::sync::Notify>,
        tokio::sync::mpsc::Sender<bool>,
    )>,
}

#[derive(Clone)]
struct DesktopInstallation {
    node: PathBuf,
    package: PathBuf,
    dist: PathBuf,
    entry: PathBuf,
    pins: PrivateAndroidRunnerPins,
    #[cfg(unix)]
    bundle: Option<BundleCustody>,
    #[cfg(unix)]
    preview_slot: Option<InstalledPreviewSlot>,
}

#[cfg(test)]
pub(crate) struct TestRunnerEvents {
    pub(crate) launches: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    pub(crate) idle_after_chunk: std::sync::Arc<tokio::sync::Notify>,
    pub(crate) require_partial: bool,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static SYNTHETIC_FINALIZATION_INVENTORY_READS: std::cell::Cell<usize>;
    pub(super) static SYNTHETIC_CROSSED_FINALIZATION_RECEIPT: uuid::Uuid;
    pub(super) static SYNTHETIC_CROSSED_PARTITION_OBSERVATION: uuid::Uuid;
    pub(super) static SYNTHETIC_CROSSED_PARTITION_COMMIT: (uuid::Uuid, u64);
    pub(super) static SYNTHETIC_CROSSED_CHUNK_APPEND: uuid::Uuid;
    pub(super) static SYNTHETIC_CROSSED_MANIFEST_FACTS: uuid::Uuid;
    pub(super) static SYNTHETIC_CROSSED_SESSION_FACTS: uuid::Uuid;
    pub(super) static SYNTHETIC_CROSSED_EXPORT_ACCEPTANCE: uuid::Uuid;
    pub(super) static SYNTHETIC_CROSSED_EXPORT_PROGRESS: uuid::Uuid;
    pub(super) static SYNTHETIC_DESTINATION_ADMISSION_READS: std::cell::Cell<usize>;
    pub(super) static SYNTHETIC_GENERATED_COMMIT_COUNTS: std::cell::Cell<(usize, usize)>;
    pub(super) static SYNTHETIC_CROSSED_GENERATED_COMMIT_REPLAY: std::cell::Cell<bool>;
    pub(super) static SYNTHETIC_CROSSED_GENERATED_PRECOMMIT: std::cell::Cell<bool>;
    pub(super) static SYNTHETIC_ACCEPTED_GENERATED_COMPARISONS: std::cell::Cell<usize>;
    pub(super) static SYNTHETIC_CROSSED_SCOPED_STAGE: std::cell::Cell<bool>;
    pub(super) static SYNTHETIC_ACCEPTED_SCOPED_STAGES: std::cell::Cell<usize>;
}

impl PrivateAndroidRunner {
    /// Bind an absolute runtime and package path supplied by the embedding host.
    ///
    /// # Errors
    ///
    /// Fails for invalid pins, missing paths or an entry outside the package distribution.
    pub fn from_installation(
        node: &Path,
        package: &Path,
        pins: PrivateAndroidRunnerPins,
    ) -> Result<Self, ClientError> {
        DesktopInstallation::from_installation(node, package, pins, DIRECT_ENTRY)
            .map(Self::with_installation)
    }

    /// Open a sealed private Unix bundle using a trusted manifest digest.
    ///
    /// # Errors
    ///
    /// Fails for changed manifests, invalid layout or writable install paths.
    #[cfg(unix)]
    pub fn from_installed_bundle(root: &Path, manifest_sha256: &str) -> Result<Self, ClientError> {
        DesktopInstallation::from_installed_bundle(root, manifest_sha256, DIRECT_ENTRY)
            .map(Self::with_installation)
    }

    /// Use the fixed Direct entry point in a retained installer slot.
    ///
    /// # Errors
    ///
    /// Rejects a changed slot or missing entry point.
    #[cfg(unix)]
    pub fn from_preview_slot(slot: &InstalledPreviewSlot) -> Result<Self, ClientError> {
        DesktopInstallation::from_preview_slot(slot, DIRECT_ENTRY).map(Self::with_installation)
    }

    fn with_installation(installation: DesktopInstallation) -> Self {
        Self {
            installation,
            #[cfg(unix)]
            raw_snapshot_comparison: None,
            #[cfg(unix)]
            raw_snapshot_before_publication: None,
            #[cfg(test)]
            events: None,
            #[cfg(all(unix, test))]
            deny_raw_snapshot_comparison_storage: false,
            #[cfg(all(unix, test))]
            raw_comparison_events: None,
        }
    }

    async fn start(&self, deadline: Instant) -> Result<RunnerIo, ClientError> {
        self.installation
            .verify_installation(deadline, &CancellationToken::new())
            .await?;
        if Instant::now() >= deadline {
            return Err(ClientError::TimedOut);
        }
        let child = self.installation.spawn(false)?;
        #[cfg(test)]
        if let Some(events) = &self.events {
            events
                .launches
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        self.installation.attest(child).await
    }

    #[cfg(all(unix, test))]
    pub(crate) async fn replay_synthetic_generated_file_projection<
        T: serde::de::DeserializeOwned,
    >(
        &self,
        request: Value,
        deadline: Instant,
    ) -> Result<T, ClientError> {
        let mut io = self.start(deadline).await?;
        write_frame(&mut io.input, request).await?;
        let reply = read_frame(&mut io.output).await?;
        io.finish().await?;
        Ok(reply)
    }

    #[cfg(all(unix, test))]
    pub(crate) async fn replay_synthetic_generated_path_admission(
        &self,
        candidate: (uuid::Uuid, &str),
        retained: &[(uuid::Uuid, String)],
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        let frames = synthetic_generated_path_admission_frames(candidate, retained)?;
        self.replay_synthetic_offline_frames(frames, deadline).await
    }

    #[cfg(all(unix, test))]
    pub(crate) async fn replay_synthetic_protected_generated_file_stage(
        &self,
        mode: v2::FileWriteMode,
        existing: Option<&[u8]>,
        source: &[u8],
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        let input = synthetic_generated_file_stage_input(mode, existing, source)?;
        let first = json!({"version":1,"role":"direct_generated_file_stage","input":input});
        self.replay_synthetic_offline_frames(
            std::iter::once(first).chain(synthetic_generated_file_stage_chunks(
                mode, existing, source,
            )),
            deadline,
        )
        .await
    }

    #[cfg(unix)]
    pub(crate) async fn replay_synthetic_direct_control_frames(
        &self,
        frames: Vec<Value>,
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        self.replay_synthetic_offline_frames(frames.into_iter(), deadline)
            .await
    }

    #[cfg(unix)]
    pub(super) async fn v1_negotiation_candidate(
        &self,
        local: &healthmd_protocol::wire::TransferCapabilities,
        peer: &healthmd_protocol::wire::TransferCapabilities,
        deadline: Instant,
    ) -> Option<Option<healthmd_protocol::transfer::TransferNegotiation>> {
        let frame = super::v1_negotiation::frame(local, peer)?;
        let reply = self
            .replay_synthetic_offline_frames(std::iter::once(frame), deadline)
            .await
            .ok()?;
        super::v1_negotiation::decode(&reply)
    }

    #[cfg(unix)]
    pub(super) async fn v1_terminal_candidate(
        &self,
        frame: Value,
        deadline: Instant,
    ) -> Option<super::v1_terminal_control::TerminalAction> {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Reply {
            action: super::v1_terminal_control::TerminalAction,
        }

        let response = self
            .replay_synthetic_offline_frames(std::iter::once(frame), deadline)
            .await
            .ok()?;
        Some(serde_json::from_value::<Reply>(response).ok()?.action)
    }

    #[cfg(unix)]
    pub(super) async fn compare_v1_receiver(
        &self,
        frames: impl Iterator<Item = Value>,
        expected: Value,
        deadline: Instant,
    ) -> bool {
        self.replay_synthetic_offline_frames(frames, deadline)
            .await
            .is_ok_and(|candidate| candidate == expected)
    }

    #[cfg(unix)]
    pub(super) async fn v1_session_candidate(
        &self,
        frame: Value,
        deadline: Instant,
    ) -> Option<super::v1_session_shadow::SessionVerdict> {
        let reply = self
            .replay_synthetic_offline_frames(std::iter::once(frame), deadline)
            .await
            .ok()?;
        serde_json::from_value::<super::v1_session_shadow::SessionReply>(reply)
            .ok()
            .map(|reply| reply.verdict)
    }

    #[cfg(unix)]
    pub(crate) async fn v1_export_wire_candidate(
        &self,
        request: &healthmd_protocol::models::ExportRequest,
        native: &[u8],
        deadline: Instant,
    ) -> Option<Vec<u8>> {
        if native.len() > MAXIMUM_PACKET_BYTES {
            return None;
        }
        let body = canonical_json(request).ok()?;
        let frame = json!({
            "version": 1,
            "role": "direct_v1_export_request_wire_candidate",
            "body": STANDARD.encode(body),
        });
        let response = self
            .replay_synthetic_offline_frames(std::iter::once(frame), deadline)
            .await
            .ok()?;
        let fields = response.as_object().filter(|fields| fields.len() == 1)?;
        let wire = fields.get("wire")?.as_str()?;
        if wire.len() != native.len().div_ceil(3) * 4 {
            return None;
        }
        let decoded = STANDARD.decode(wire).ok()?;
        (decoded == native).then_some(decoded)
    }

    #[cfg(unix)]
    async fn replay_synthetic_offline_frames(
        &self,
        frames: impl Iterator<Item = Value>,
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        // Use the same bounded offline entry as the protected Windows slot.
        let mut installation = self.installation.clone();
        let path = installation
            .dist
            .join("desktop/internal/private-export-result-runner.mjs");
        if dunce::canonicalize(&path).ok().as_ref() != Some(&path) || !path.is_file() {
            return Err(ClientError::UnexpectedMessage);
        }
        installation.entry = path;
        timeout_at(deadline, async {
            installation
                .verify_installation(deadline, &CancellationToken::new())
                .await?;
            let RunnerIo {
                mut child,
                mut input,
                mut output,
            } = installation.attest(installation.spawn(false)?).await?;
            for frame in frames {
                write_frame(&mut input, frame).await?;
            }
            write_frame(&mut input, json!({"close":true})).await?;
            drop(input);
            let reply = read_frame(&mut output).await?;
            wait_for_runner_exit(&mut child, &mut output).await?;
            Ok(reply)
        })
        .await
        .map_err(|_| ClientError::TimedOut)?
    }

    #[cfg(unix)]
    pub(crate) async fn compare_scoped_note_plan(
        &self,
        inject_sections: bool,
        plan: &Value,
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        let (header, plan) = encode_scoped_note_plan(inject_sections, plan)?;
        timeout_at(deadline, async {
            let RunnerIo {
                mut child,
                mut input,
                mut output,
            } = self.start(deadline).await?;
            write_frame(
                &mut input,
                json!({"version": 1, "generatedScopedNoteStream": header}),
            )
            .await?;
            write_scoped_note_plan(&mut input, &plan).await?;
            drop(input);
            let reply = read_frame(&mut output).await?;
            wait_for_runner_exit(&mut child, &mut output).await?;
            Ok(reply)
        })
        .await
        .map_err(|_| ClientError::TimedOut)?
    }

    #[cfg(all(unix, test))]
    pub(crate) async fn replay_synthetic_generated_file_stage(
        &self,
        mode: v2::FileWriteMode,
        existing: Option<&[u8]>,
        source: &[u8],
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        let input = synthetic_generated_file_stage_input(mode, existing, source)?;
        timeout_at(deadline, async {
            let mut io = self.start(deadline).await?;
            write_frame(
                &mut io.input,
                json!({"version": 1, "generatedFileStage": input}),
            )
            .await?;
            for frame in synthetic_generated_file_stage_chunks(mode, existing, source) {
                write_frame(&mut io.input, frame).await?;
            }
            let reply = read_frame(&mut io.output).await?;
            io.finish().await?;
            Ok(reply)
        })
        .await
        .map_err(|_| ClientError::TimedOut)?
    }

    #[cfg(all(unix, test))]
    pub(crate) async fn compare_synthetic_raw_snapshot(
        &self,
        bytes: &[u8],
        format: v2::RawSnapshotFormat,
        expected_sha256: &str,
        binding: Option<&crate::v2_receiver::RawSnapshotBinding>,
        deadline: Instant,
    ) -> Result<String, ClientError> {
        self.compare_synthetic_raw_snapshot_stream(
            bytes,
            bytes.len() as u64,
            format,
            expected_sha256,
            binding,
            deadline,
        )
        .await
    }

    #[cfg(unix)]
    pub(crate) async fn compare_synthetic_raw_snapshot_stream(
        &self,
        input: impl tokio::io::AsyncRead + Unpin,
        byte_count: u64,
        format: v2::RawSnapshotFormat,
        expected_sha256: &str,
        binding: Option<&crate::v2_receiver::RawSnapshotBinding>,
        deadline: Instant,
    ) -> Result<String, ClientError> {
        self.compare_raw_snapshot_stream(
            input,
            byte_count,
            format,
            expected_sha256,
            binding,
            deadline,
            &CancellationToken::new(),
        )
        .await
    }

    #[cfg(unix)]
    #[allow(clippy::too_many_arguments)]
    async fn compare_raw_snapshot_stream(
        &self,
        mut input: impl tokio::io::AsyncRead + Unpin,
        byte_count: u64,
        format: v2::RawSnapshotFormat,
        expected_sha256: &str,
        binding: Option<&crate::v2_receiver::RawSnapshotBinding>,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<String, ClientError> {
        let limit = if format == v2::RawSnapshotFormat::Ndjson && binding.is_some() {
            crate::limits::MAXIMUM_JOB_BYTES
        } else {
            crate::v2_receiver::MAXIMUM_IN_MEMORY_JSON_BYTES
        };
        if byte_count == 0 || byte_count > limit {
            return Err(ClientError::FrameTooLarge);
        }
        let format = match format {
            v2::RawSnapshotFormat::Json => "JSON",
            v2::RawSnapshotFormat::Ndjson => "NDJSON",
        };
        let mut runner =
            until_preview_deadline(deadline, cancellation, self.start(deadline)).await?;
        let reply: Result<Value, ClientError> =
            until_preview_deadline(deadline, cancellation, async {
                let mut request =
                    json!({"format":format,"sha256":expected_sha256,"byteCount":byte_count});
                if let Some(binding) = binding {
                    request["binding"] = serde_json::to_value(binding)
                        .map_err(|_| ClientError::UnexpectedMessage)?;
                }
                write_frame(
                    &mut runner.input,
                    json!({"version":1,"rawSnapshot":request}),
                )
                .await?;
                let mut remaining = byte_count;
                let mut chunk = vec![0; 65_536];
                while remaining != 0 {
                    let limit = usize::try_from(remaining)
                        .unwrap_or(usize::MAX)
                        .min(chunk.len());
                    let count = input
                        .read(&mut chunk[..limit])
                        .await
                        .map_err(|_| ClientError::UnexpectedMessage)?;
                    if count == 0 {
                        return Err(ClientError::UnexpectedMessage);
                    }
                    remaining -= count as u64;
                    write_frame(
                        &mut runner.input,
                        json!({"chunk":STANDARD.encode(&chunk[..count])}),
                    )
                    .await?;
                }
                if input
                    .read(&mut chunk[..1])
                    .await
                    .map_err(|_| ClientError::UnexpectedMessage)?
                    != 0
                {
                    return Err(ClientError::UnexpectedMessage);
                }
                write_frame(&mut runner.input, json!({"end":true})).await?;
                #[cfg(test)]
                if let Some((ready, _)) = &self.raw_comparison_events {
                    ready.notify_one();
                }
                read_frame(&mut runner.output).await
            })
            .await;
        let reply = match reply {
            Ok(value) => value,
            Err(error) => {
                reap_preview(&mut runner.child).await?;
                #[cfg(test)]
                if let Some((_, reaped)) = &self.raw_comparison_events
                    && matches!(error, ClientError::WaitCancelled | ClientError::TimedOut)
                {
                    let _ = reaped.try_send(matches!(error, ClientError::WaitCancelled));
                }
                return Err(error);
            }
        };
        let RunnerIo {
            mut child,
            input,
            mut output,
        } = runner;
        drop(input);
        if let Err(error) = until_preview_deadline(
            deadline,
            cancellation,
            wait_for_runner_exit(&mut child, &mut output),
        )
        .await
        {
            reap_preview(&mut child).await?;
            return Err(error);
        }
        let result = reply
            .as_object()
            .filter(|object| object.len() == 1)
            .and_then(|object| object.get("rawSnapshot"))
            .and_then(Value::as_object)
            .filter(|object| object.len() == 2)
            .ok_or(ClientError::UnexpectedMessage)?;
        if result.get("artifactSha256").and_then(Value::as_str) != Some(expected_sha256) {
            return Err(ClientError::UnexpectedMessage);
        }
        result
            .get("logicalSha256")
            .and_then(Value::as_str)
            .filter(|value| healthmd_protocol::transfer::is_sha256(value))
            .map(str::to_owned)
            .ok_or(ClientError::UnexpectedMessage)
    }
}

impl DesktopInstallation {
    fn from_installation(
        node: &Path,
        package: &Path,
        mut pins: PrivateAndroidRunnerPins,
        entrypoint: &str,
    ) -> Result<Self, ClientError> {
        if !node.is_absolute()
            || !package.is_absolute()
            || !healthmd_protocol::transfer::is_sha256(&pins.runtime_sha256)
            || !healthmd_protocol::transfer::is_sha256(&pins.package_sha256)
        {
            return Err(ClientError::UnexpectedMessage);
        }
        let resolve =
            |path: &Path| dunce::canonicalize(path).map_err(|_| ClientError::UnexpectedMessage);
        let node = resolve(node)?;
        let package = resolve(package)?;
        let dist = resolve(&package.join("dist"))?;
        let entry = resolve(&dist.join(entrypoint))?;
        if !node.is_file()
            || dist != package.join("dist")
            || entry != dist.join(entrypoint)
            || !entry.is_file()
            || dist.to_str().is_none_or(|path| path.contains(['*', ',']))
        {
            return Err(ClientError::UnexpectedMessage);
        }
        if pins.runtime_libraries.len() > MAX_RUNTIME_LIBRARIES {
            return Err(ClientError::FrameTooLarge);
        }
        let mut runtime_libraries = BTreeMap::new();
        for (path, digest) in std::mem::take(&mut pins.runtime_libraries) {
            if !path.is_absolute()
                || is_system_library(&path)
                || !healthmd_protocol::transfer::is_sha256(&digest)
            {
                return Err(ClientError::UnexpectedMessage);
            }
            let path = resolve(&path)?;
            if path == node
                || is_system_library(&path)
                || runtime_libraries.insert(path, digest).is_some()
            {
                return Err(ClientError::UnexpectedMessage);
            }
        }
        pins.runtime_libraries = runtime_libraries;
        Ok(Self {
            node,
            package,
            dist,
            entry,
            pins,
            #[cfg(unix)]
            bundle: None,
            #[cfg(unix)]
            preview_slot: None,
        })
    }

    /// Open the private Unix installer layout with a manifest digest supplied by
    /// the trusted installer. The layout contains `runner-manifest.json`,
    /// `runtime/bin/node`, optional `runtime/lib`, and the `preview` package.
    /// The version-1 manifest has `runtime_sha256`, `package_sha256`, and
    /// `runtime_libraries` (relative `path` and `sha256` pairs under `runtime/lib`).
    /// The installer retains authority over the parent directory and concurrent changes.
    ///
    /// # Errors
    ///
    /// Fails for changed manifests, invalid layout or writable install paths.
    #[cfg(unix)]
    fn from_installed_bundle(
        root: &Path,
        manifest_sha256: &str,
        entrypoint: &str,
    ) -> Result<Self, ClientError> {
        let bundle = BundleCustody::open(root, manifest_sha256)?;
        let pins = bundle.verify()?;
        let mut runner =
            Self::from_installation(&bundle.node(), &bundle.preview(), pins, entrypoint)?;
        runner.bundle = Some(bundle);
        Ok(runner)
    }

    #[cfg(unix)]
    fn from_preview_slot(slot: &InstalledPreviewSlot, entry: &str) -> Result<Self, ClientError> {
        slot.verify()?;
        let node = slot.node();
        let preview = slot.preview();
        let mut runner = Self::from_installation(&node, &preview, slot.pins.clone(), entry)?;
        if runner.node != node || runner.package != preview {
            return Err(ClientError::UnexpectedMessage);
        }
        runner.preview_slot = Some(slot.clone());
        Ok(runner)
    }

    async fn verify_installation(
        &self,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<(), ClientError> {
        let node = self.node.clone();
        let package = self.package.clone();
        let pins = self.pins.clone();
        #[cfg(unix)]
        let bundle = self.bundle.clone();
        #[cfg(unix)]
        let slot = self.preview_slot.clone();
        verify_blocking(deadline, cancellation, move |budget| {
            #[cfg(unix)]
            if let Some(bundle) = bundle {
                bundle.verify_with_budget(budget)?;
            }
            // Check all content pins before the child receives any request bytes.
            #[cfg(unix)]
            if let Some(slot) = &slot {
                slot.verify()?;
            }
            let measured = measure_installation(
                &node, &package, budget,
                #[cfg(unix)]
                slot.is_some(),
            )?;
            if measured.runtime_sha256 != pins.runtime_sha256
                || measured.package_sha256 != pins.package_sha256
            {
                return Err(ClientError::UnexpectedMessage);
            }
            let mut remaining = MAX_RUNTIME_LIBRARY_BYTES;
            for (path, expected) in &pins.runtime_libraries {
                let (length, actual) = bounded_digest(path, remaining, budget)?;
                if format!("{actual:x}") != *expected {
                    return Err(ClientError::UnexpectedMessage);
                }
                remaining -= length;
            }
            Ok(())
        })
        .await
    }

    fn spawn(&self, network: bool) -> Result<Child, ClientError> {
        #[cfg(unix)]
        if let Some(slot) = &self.preview_slot {
            slot.check_location()?;
        }
        let mut command = Command::new(&self.node);
        command
            .kill_on_drop(true)
            .env_clear()
            .current_dir(&self.package)
            .arg("--permission")
            .arg(format!("--allow-fs-read={}/*", self.dist.display()));
        if network {
            command.arg("--allow-net");
        }
        command
            .arg(&self.entry)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| ClientError::UnexpectedMessage)
    }

    async fn attest(&self, mut child: Child) -> Result<RunnerIo, ClientError> {
        let (input, output) = self.attest_pipes(&mut child).await?;
        Ok(RunnerIo {
            child,
            input,
            output,
        })
    }

    async fn attest_pipes(
        &self,
        child: &mut Child,
    ) -> Result<(ChildStdin, BufReader<ChildStdout>), ClientError> {
        let mut input = child.stdin.take().ok_or(ClientError::UnexpectedMessage)?;
        let mut output = BufReader::new(child.stdout.take().ok_or(ClientError::UnexpectedMessage)?);
        write_frame(&mut input, json!({"probe": 1})).await?;
        let hello: RunnerStartup = read_frame(&mut output).await?;
        if hello.version != 1
            || loaded_runtime_libraries(&self.node, hello.loaded_libraries)?
                != self.pins.runtime_libraries.keys().cloned().collect()
        {
            return Err(ClientError::UnexpectedMessage);
        }
        Ok((input, output))
    }
}

/// Launch authority for the read-only Agent Data preview in an installer-owned bundle.
#[cfg(unix)]
#[doc(hidden)]
pub struct PrivateAgentDataRunner(DesktopInstallation);

#[cfg(unix)]
impl PrivateAgentDataRunner {
    /// Binds the runner to a sealed bundle and a manifest digest supplied by the native owner.
    ///
    /// # Errors
    ///
    /// Rejects invalid pins, an unsealed bundle, or a missing fixed entry point.
    pub fn from_installed_bundle(root: &Path, manifest_sha256: &str) -> Result<Self, ClientError> {
        DesktopInstallation::from_installed_bundle(root, manifest_sha256, AGENT_DATA_ENTRY)
            .map(Self)
    }

    /// Use the fixed replay entry point in a retained installer slot.
    ///
    /// # Errors
    ///
    /// Rejects a changed slot or missing entry point.
    pub fn from_preview_slot(slot: &InstalledPreviewSlot) -> Result<Self, ClientError> {
        DesktopInstallation::from_preview_slot(slot, AGENT_DATA_ENTRY).map(Self)
    }

    /// Starts the fixed entry point and authenticates the runtime before any store data is sent.
    ///
    /// # Errors
    ///
    /// Returns an error if the bundle changed, runtime admission failed, or the deadline elapsed.
    pub async fn start(&self, deadline: Instant) -> Result<PrivateAgentDataProcess, ClientError> {
        self.start_cancellable(deadline, &CancellationToken::new())
            .await
    }

    /// Start and attest without surrendering custody of a spawned child on cancellation.
    pub async fn start_cancellable(
        &self,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<PrivateAgentDataProcess, ClientError> {
        self.0.verify_installation(deadline, cancellation).await?;
        if cancellation.is_cancelled() {
            return Err(ClientError::WaitCancelled);
        }
        let mut child = self.0.spawn(false)?;
        match until_preview_deadline(deadline, cancellation, self.0.attest_pipes(&mut child)).await
        {
            Ok((input, output)) => Ok(PrivateAgentDataProcess(RunnerIo {
                child,
                input,
                output,
            })),
            Err(error) => {
                reap_preview(&mut child).await?;
                Err(error)
            }
        }
    }
}

/// Launch authority for the pinned private OAuth HTTP preview.
#[cfg(unix)]
#[doc(hidden)]
pub struct PrivateOAuthPreviewRunner(DesktopInstallation);

#[cfg(unix)]
impl PrivateOAuthPreviewRunner {
    /// Bind an installer-sealed runtime and the fixed OAuth entry point.
    pub fn from_installed_bundle(root: &Path, manifest_sha256: &str) -> Result<Self, ClientError> {
        DesktopInstallation::from_installed_bundle(root, manifest_sha256, OAUTH_HTTP_ENTRY)
            .map(Self)
    }

    /// Return a child only after the package, runtime and loaded libraries have been attested.
    /// A failed or cancelled attestation retains custody until the child is reaped.
    pub async fn start(
        &self,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<(Child, ChildStdin, BufReader<ChildStdout>), ClientError> {
        self.0.verify_installation(deadline, cancellation).await?;
        if cancellation.is_cancelled() {
            return Err(ClientError::WaitCancelled);
        }
        if Instant::now() >= deadline {
            return Err(ClientError::TimedOut);
        }
        let mut child = self.0.spawn(true)?;
        match until_preview_deadline(deadline, cancellation, self.0.attest_pipes(&mut child)).await
        {
            Ok((input, output)) => Ok((child, input, output)),
            Err(error) => {
                reap_preview(&mut child).await?;
                Err(error)
            }
        }
    }
}

/// Attested private Agent Data subprocess with bounded stdin/stdout frames.
#[cfg(unix)]
#[doc(hidden)]
pub struct PrivateAgentDataProcess(RunnerIo);

#[cfg(unix)]
impl PrivateAgentDataProcess {
    const MAX_INPUT_FRAME: usize = 4 * (64 * 1024 * 1024_usize).div_ceil(3) + 4096;

    pub async fn send(&mut self, value: Value) -> Result<(), ClientError> {
        let mut frame = serde_json::to_vec(&value).map_err(|_| ClientError::MalformedPacket)?;
        if frame.len() >= Self::MAX_INPUT_FRAME {
            return Err(ClientError::FrameTooLarge);
        }
        frame.push(b'\n');
        self.0
            .input
            .write_all(&frame)
            .await
            .map_err(|_| ClientError::UnexpectedMessage)
    }

    pub async fn receive(&mut self) -> Result<Value, ClientError> {
        read_frame(&mut self.0.output).await
    }

    /// End the session and confirm the process exited, killing and reaping on failure.
    pub async fn close(self, deadline: Instant) -> Result<(), ClientError> {
        self.close_cancellable(deadline, &CancellationToken::new())
            .await
    }

    /// End the session, retaining the child until it exits or is killed and reaped.
    pub async fn close_cancellable(
        self,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<(), ClientError> {
        let RunnerIo {
            mut child,
            mut input,
            mut output,
        } = self.0;
        let closed = until_preview_deadline(deadline, cancellation, async {
            write_frame(&mut input, json!({"close":true})).await?;
            drop(input);
            let bytes = output
                .read(&mut [0])
                .await
                .map_err(|_| ClientError::UnexpectedMessage)?;
            let status = child
                .wait()
                .await
                .map_err(|_| ClientError::UnexpectedMessage)?;
            if bytes == 0 && status.success() {
                return Ok(());
            }
            Err(ClientError::UnexpectedMessage)
        })
        .await;
        if closed.is_err() {
            reap_preview(&mut child).await?;
        }
        closed
    }

    /// Kill and wait for an unavailable preview before returning to native-only operation.
    pub async fn terminate(self) -> Result<(), ClientError> {
        let RunnerIo {
            mut child,
            input,
            output,
        } = self.0;
        drop((input, output));
        reap_preview(&mut child).await
    }
}

async fn until_preview_deadline<T>(
    deadline: Instant,
    cancellation: &CancellationToken,
    operation: impl std::future::Future<Output = Result<T, ClientError>>,
) -> Result<T, ClientError> {
    tokio::select! {
        biased;
        () = cancellation.cancelled() => Err(ClientError::WaitCancelled),
        result = timeout_at(deadline, operation) => result.map_err(|_| ClientError::TimedOut)?,
    }
}

#[cfg(unix)]
async fn reap_preview(child: &mut Child) -> Result<(), ClientError> {
    tokio::time::timeout(std::time::Duration::from_secs(1), child.kill())
        .await
        .map_err(|_| ClientError::TimedOut)?
        .map_err(|_| ClientError::UnexpectedMessage)
}

impl PrivateAndroidRunner {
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
        let mut runner = self.start(deadline).await?;

        let mut initial = json!({"version":1,"request":STANDARD.encode(request_bytes)});
        if receiver.awaiting_peer_confirmation() {
            initial["awaitingPeerConfirmation"] = json!(true);
        }
        write_frame(&mut runner.input, initial).await?;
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
            let frame: RunnerFrame = read_frame(&mut runner.output).await?;
            match frame {
                RunnerFrame::Call(call) => {
                    let reply = transfer
                        .call(call, channel, deadline, self, request, &mut runner)
                        .await?;
                    write_frame(&mut runner.input, reply).await?;
                }
                RunnerFrame::Finished(finished) => {
                    let result = transfer.finish(finished.outcome)?;
                    runner.finish().await?;
                    #[cfg(unix)]
                    if let Ok(receipt) = &result {
                        self.observe_synthetic_raw_snapshot(request, receipt, &transfer.receiver);
                    }
                    return result;
                }
            }
        }
    }
}

struct RunnerIo {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

#[cfg(unix)]
pub(super) struct NativeScopedNoteComparison<'a> {
    pub(super) runner: &'a PrivateAndroidRunner,
    pub(super) deadline: Instant,
    pub(super) report_match: fn(bool),
}

#[cfg(unix)]
impl crate::v2_receiver::GeneratedCommitComparison for NativeScopedNoteComparison<'_> {
    async fn compare(
        &mut self,
        facts: Value,
        scoped: Option<crate::v2_receiver::ScopedStageComparison>,
    ) -> Result<(), ClientError> {
        let scoped = scoped.ok_or(ClientError::UnexpectedMessage)?;
        let plan = scoped.plan;
        #[cfg(test)]
        let plan = cross_synthetic_scoped_stage(plan, scoped.inject_sections);
        let expected = json!({"stageBytes": scoped.bytes, "stageSha256": facts["afterSha256"]});
        let matched = self
            .runner
            .compare_scoped_note_plan(scoped.inject_sections, &plan, self.deadline)
            .await
            .is_ok_and(|result| result == expected);
        (self.report_match)(matched);
        if !matched {
            return Err(ClientError::UnexpectedMessage);
        }
        #[cfg(test)]
        let _ =
            SYNTHETIC_ACCEPTED_SCOPED_STAGES.try_with(|accepted| accepted.set(accepted.get() + 1));
        Ok(())
    }
}

#[cfg(test)]
fn cross_synthetic_scoped_stage(mut plan: Value, inject_sections: bool) -> Value {
    if SYNTHETIC_CROSSED_SCOPED_STAGE
        .try_with(|cross| cross.replace(false))
        .unwrap_or(false)
    {
        assert!(inject_sections);
        plan["preamble"] = json!("Synthetic crossed preamble\n");
    }
    plan
}

fn encode_scoped_note_plan(
    inject_sections: bool,
    plan: &Value,
) -> Result<(Value, Vec<u8>), ClientError> {
    const MAX_PLAN_BYTES: usize = 256 * 1024 * 1024;
    let plan = serde_json::to_vec(plan).map_err(|_| ClientError::UnexpectedMessage)?;
    if plan.len() > MAX_PLAN_BYTES {
        return Err(ClientError::UnexpectedMessage);
    }
    let kind = if inject_sections {
        "sections"
    } else {
        "frontmatter"
    };
    let header = json!({"kind": kind, "byteCount": plan.len(), "sha256": healthmd_protocol::transfer::sha256_hex(&plan)});
    Ok((header, plan))
}

async fn write_scoped_note_plan(input: &mut ChildStdin, plan: &[u8]) -> Result<(), ClientError> {
    for chunk in plan.chunks(65_536) {
        write_frame(input, json!({"chunk": STANDARD.encode(chunk)})).await?;
    }
    write_frame(input, json!({"end": true})).await
}

impl crate::v2_receiver::GeneratedCommitComparison for RunnerIo {
    async fn compare(
        &mut self,
        facts: Value,
        scoped: Option<crate::v2_receiver::ScopedStageComparison>,
    ) -> Result<(), ClientError> {
        let mut expected = json!({"artifact": facts["artifact"], "action": facts["action"]});
        #[cfg(test)]
        let facts = if SYNTHETIC_CROSSED_GENERATED_PRECOMMIT
            .try_with(|cross| cross.replace(false))
            .unwrap_or(false)
        {
            let mut crossed = facts;
            crossed["action"] = json!("already_installed");
            crossed
        } else {
            facts
        };
        if let Some(scoped) = scoped {
            let plan = scoped.plan;
            #[cfg(test)]
            let plan = cross_synthetic_scoped_stage(plan, scoped.inject_sections);
            let (header, plan) = encode_scoped_note_plan(scoped.inject_sections, &plan)?;
            expected["stageBytes"] = json!(scoped.bytes);
            expected["stageSha256"] = facts["afterSha256"].clone();
            write_frame(
                &mut self.input,
                json!({"generatedCommitComparison": facts, "scopedNotePlan": header}),
            )
            .await?;
            write_scoped_note_plan(&mut self.input, &plan).await?;
        } else {
            write_frame(&mut self.input, json!({"generatedCommitComparison": facts})).await?;
        }
        if read_frame::<Value>(&mut self.output).await? != expected {
            return Err(ClientError::UnexpectedMessage);
        }
        #[cfg(test)]
        let _ = SYNTHETIC_ACCEPTED_GENERATED_COMPARISONS
            .try_with(|accepted| accepted.set(accepted.get() + 1));
        #[cfg(test)]
        if expected.get("stageBytes").is_some() {
            let _ = SYNTHETIC_ACCEPTED_SCOPED_STAGES
                .try_with(|accepted| accepted.set(accepted.get() + 1));
        }
        Ok(())
    }
}

impl RunnerIo {
    async fn finish(self) -> Result<(), ClientError> {
        let Self {
            mut child,
            input,
            mut output,
        } = self;
        drop(input);
        wait_for_runner_exit(&mut child, &mut output).await
    }
}

#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
fn synthetic_generated_file_stage_input(
    mode: v2::FileWriteMode,
    existing: Option<&[u8]>,
    source: &[u8],
) -> Result<Value, ClientError> {
    let request_mode = if mode == v2::FileWriteMode::MergeMarkdownPreservingPreamble {
        let previous = std::str::from_utf8(existing.unwrap_or_default())
            .map_err(|_| ClientError::UnexpectedMessage)?;
        let incoming = std::str::from_utf8(source).map_err(|_| ClientError::UnexpectedMessage)?;
        for note in [previous, incoming] {
            crate::markdown::validate_personal_note_destination(note)
                .map_err(|_| ClientError::UnexpectedMessage)?;
        }
        if !matches!(
            healthmd_core::render::merge_scoped_daily_note_if_present(previous, incoming),
            Ok(None)
        ) {
            return Err(ClientError::UnexpectedMessage);
        }
        json!("legacy_preserving_preamble")
    } else {
        json!(mode)
    };
    Ok(
        json!({"mode":request_mode,"existingBytes":existing.map(<[u8]>::len),"sourceBytes":source.len()}),
    )
}

#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
fn synthetic_generated_file_stage_chunks<'a>(
    mode: v2::FileWriteMode,
    existing: Option<&'a [u8]>,
    source: &'a [u8],
) -> impl Iterator<Item = Value> + 'a {
    existing
        .filter(|_| mode != v2::FileWriteMode::Overwrite)
        .into_iter()
        .chain(std::iter::once(source))
        .flat_map(|stream| {
            stream
                .chunks(65_536)
                .map(|chunk| json!({"chunk": STANDARD.encode(chunk)}))
                .chain(std::iter::once(json!({"end":true})))
        })
}

#[cfg(all(test, any(unix, all(windows, target_arch = "x86_64"))))]
fn synthetic_generated_path_admission_frames(
    candidate: (uuid::Uuid, &str),
    retained: &[(uuid::Uuid, String)],
) -> Result<impl Iterator<Item = Value> + Send + 'static, ClientError> {
    if retained.len() > 4096 {
        return Err(ClientError::UnexpectedMessage);
    }
    let header = json!({"version":1,"role":"direct_generated_path_admission","input":{
        "candidate": candidate, "retainedCount": retained.len(),
    }});
    let pages = retained
        .chunks(32)
        .map(|paths| json!({"paths": paths}))
        .collect::<Vec<_>>();
    Ok(std::iter::once(header).chain(pages))
}

async fn wait_for_runner_exit(
    child: &mut Child,
    output: &mut BufReader<ChildStdout>,
) -> Result<(), ClientError> {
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
    Ok(())
}

fn measure_installation(
    node: &Path,
    package: &Path,
    budget: &VerificationBudget,
    #[cfg(unix)] require_slot_modes: bool,
) -> Result<PrivateAndroidRunnerPins, ClientError> {
    #[cfg(unix)]
    if require_slot_modes {
        preview_slot::check_payload_mode(node, false)?;
    }
    let (_, runtime) = bounded_digest(node, MAX_RUNTIME_BYTES, budget)?;
    let mut files = vec!["package.json".to_owned()];
    let mut directories = vec!["dist".to_owned()];
    let mut entries = 0;
    while let Some(directory) = directories.pop() {
        budget.check()?;
        let absolute = package.join(&directory);
        #[cfg(unix)]
        if require_slot_modes {
            preview_slot::check_payload_mode(&absolute, true)?;
        }
        if !fs::symlink_metadata(&absolute)
            .map_err(|_| ClientError::UnexpectedMessage)?
            .is_dir()
        {
            return Err(ClientError::UnexpectedMessage);
        }
        for entry in fs::read_dir(&absolute).map_err(|_| ClientError::UnexpectedMessage)? {
            budget.check()?;
            entries += 1;
            if entries > MAX_PACKAGE_ENTRIES {
                return Err(ClientError::FrameTooLarge);
            }
            let entry = entry.map_err(|_| ClientError::UnexpectedMessage)?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| ClientError::UnexpectedMessage)?;
            if name.contains('\\') {
                return Err(ClientError::UnexpectedMessage);
            }
            let path = format!("{directory}/{name}");
            let kind = entry
                .file_type()
                .map_err(|_| ClientError::UnexpectedMessage)?;
            if kind.is_dir() {
                directories.push(path);
            } else if kind.is_file() {
                files.push(path);
            } else {
                return Err(ClientError::UnexpectedMessage);
            }
        }
    }
    files.sort_unstable();
    let mut aggregate = Sha256::new();
    aggregate.update(b"healthmd-private-android-runner-package-v1\0");
    let mut remaining = MAX_PACKAGE_BYTES;
    for path in files {
        let member = package.join(&path);
        #[cfg(unix)]
        if require_slot_modes {
            preview_slot::check_payload_mode(&member, false)?;
        }
        let (length, digest) = bounded_digest(&member, remaining, budget)?;
        remaining -= length;
        aggregate.update((path.len() as u64).to_be_bytes());
        aggregate.update(path.as_bytes());
        aggregate.update(length.to_be_bytes());
        aggregate.update(digest);
    }
    Ok(PrivateAndroidRunnerPins {
        runtime_sha256: format!("{runtime:x}"),
        runtime_libraries: BTreeMap::new(),
        package_sha256: format!("{:x}", aggregate.finalize()),
    })
}

fn bounded_digest(
    path: &Path,
    maximum: u64,
    budget: &VerificationBudget,
) -> Result<(u64, sha2::digest::Output<Sha256>), ClientError> {
    budget.check()?;
    let expected = fs::symlink_metadata(path).map_err(|_| ClientError::UnexpectedMessage)?;
    if !expected.is_file() {
        return Err(ClientError::UnexpectedMessage);
    }
    if expected.len() > maximum {
        return Err(ClientError::FrameTooLarge);
    }
    let file = File::open(path).map_err(|_| ClientError::UnexpectedMessage)?;
    let (actual, digest) = verification::digest_reader(file.take(maximum + 1), budget)?;
    if actual != expected.len() {
        return Err(ClientError::UnexpectedMessage);
    }
    Ok((actual, digest))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RunnerStartup {
    version: u32,
    loaded_libraries: Vec<PathBuf>,
}

#[cfg(target_os = "linux")]
fn is_system_library(path: &Path) -> bool {
    linux_loader::is_system_library(path)
}

#[cfg(not(target_os = "linux"))]
fn is_system_library(path: &Path) -> bool {
    cfg!(target_os = "macos")
        && (path.starts_with("/usr/lib") || path.starts_with("/System/Library"))
        && path
            .components()
            .all(|component| !matches!(component, std::path::Component::ParentDir))
}

pub(crate) fn loaded_runtime_libraries(
    node: &Path,
    libraries: Vec<PathBuf>,
) -> Result<BTreeSet<PathBuf>, ClientError> {
    if libraries.is_empty() || libraries.len() > MAX_REPORTED_LIBRARIES {
        return Err(ClientError::UnexpectedMessage);
    }
    let mut paths = BTreeSet::new();
    let mut reported_path = false;
    for path in libraries {
        #[cfg(target_os = "linux")]
        if linux_loader::is_kernel_object(&path) {
            continue;
        }
        if !path.is_absolute() {
            return Err(ClientError::UnexpectedMessage);
        }
        reported_path = true;
        if !is_system_library(&path) {
            let resolved =
                dunce::canonicalize(&path).map_err(|_| ClientError::UnexpectedMessage)?;
            // A Linux object reported through a writable alias still requires an
            // explicit pin even if that alias currently resolves into the OS tree.
            let trusted = if cfg!(target_os = "linux") {
                path == node
            } else {
                resolved == node || is_system_library(&resolved)
            };
            if !trusted {
                paths.insert(resolved);
            }
        }
    }
    if !reported_path {
        return Err(ClientError::UnexpectedMessage);
    }
    Ok(paths)
}

#[cfg(test)]
pub(crate) fn measure_test_pins(
    node: &Path,
    package: &Path,
) -> Result<PrivateAndroidRunnerPins, ClientError> {
    let node = dunce::canonicalize(node).map_err(|_| ClientError::UnexpectedMessage)?;
    let raw_paths = std::process::Command::new(&node)
        .env_clear()
        .args(["--permission", "-e", "require('node:crypto').createHash('sha256').digest(); console.log(JSON.stringify(process.report.getReport().sharedObjects));"])
        .output()
        .map_err(|_| ClientError::UnexpectedMessage)?;
    if !raw_paths.status.success() {
        return Err(ClientError::UnexpectedMessage);
    }
    let budget = VerificationBudget::unlimited();
    let mut pins = measure_installation(
        &node, package, &budget,
        #[cfg(unix)]
        false,
    )?;
    let mut remaining = MAX_RUNTIME_LIBRARY_BYTES;
    for path in loaded_runtime_libraries(
        &node,
        serde_json::from_slice(&raw_paths.stdout).map_err(|_| ClientError::UnexpectedMessage)?,
    )? {
        let (length, digest) = bounded_digest(&path, remaining, &budget)?;
        remaining -= length;
        pins.runtime_libraries.insert(path, format!("{digest:x}"));
    }
    Ok(pins)
}

async fn read_frame<T: serde::de::DeserializeOwned>(
    output: &mut (impl AsyncBufRead + Unpin),
) -> Result<T, ClientError> {
    let mut line = Vec::new();
    output
        .take(MAX_LINE_WITH_NEWLINE)
        .read_until(b'\n', &mut line)
        .await
        .map_err(|_| ClientError::UnexpectedMessage)?;
    if line.last() != Some(&b'\n') {
        return Err(ClientError::UnexpectedMessage);
    }
    serde_json::from_slice(&line).map_err(|_| ClientError::MalformedPacket)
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
    ExportAcceptance,
    RecordRejection,
    RecordProgress,
    CancelAcknowledged,
    AdmitSession,
    SessionAdmission,
    GeneratedPathPage,
    StoreManifest,
    ManifestAdmission,
    DestinationAdmission,
    Prepare,
    Commit,
    FinalizationInventoryPage,
    Finalize,
    FinalizeCompared,
    FinalizeScopedCompared,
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
        runner: &PrivateAndroidRunner,
        request: &v2::ExportRequest,
        io: &mut RunnerIo,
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
            Method::GeneratedPathPage => {
                let pending_generated_manifest = matches!(
                    &self.inbound,
                    Some(V2SecurePayload::Message(envelope))
                        if matches!(&envelope.message, v2::Message::ArtifactManifest(manifest)
                            if manifest.job_id == request.job_id
                                && manifest.kind == v2::ArtifactKind::GeneratedFile)
                );
                if self.expected_send.is_some() || !pending_generated_manifest {
                    return Err(ClientError::UnexpectedMessage);
                }
                let offset =
                    u32::from_be_bytes(bytes.try_into().map_err(|_| ClientError::MalformedPacket)?);
                let paths = self.receiver.generated_path_page(offset as usize)?;
                Ok(json!({"ok": true, "paths": paths}))
            }
            Method::FinalizationInventoryPage => {
                let pending_finalize = matches!(
                    &self.inbound,
                    Some(V2SecurePayload::Message(envelope))
                        if matches!(&envelope.message, v2::Message::TransferFinalize(finalize)
                            if finalize.job_id == request.job_id)
                );
                if self.expected_send.is_some() || !pending_finalize {
                    return Err(ClientError::UnexpectedMessage);
                }
                let offset =
                    u32::from_be_bytes(bytes.try_into().map_err(|_| ClientError::MalformedPacket)?);
                let page = self.receiver.finalization_inventory_page(offset as usize)?;
                #[cfg(test)]
                let _ = SYNTHETIC_FINALIZATION_INVENTORY_READS.try_with(|reads| {
                    reads.set(reads.get() + 1);
                });
                Ok(json!({"ok": true, "page": page}))
            }
            Method::ManifestAdmission => {
                let Some(frame @ V2SecurePayload::Message(envelope)) = &self.inbound else {
                    return Err(ClientError::UnexpectedMessage);
                };
                let v2::Message::ArtifactManifest(manifest) = &envelope.message else {
                    return Err(ClientError::UnexpectedMessage);
                };
                if self.expected_send.is_some() || frame_bytes(frame)?.1 != bytes {
                    return Err(ClientError::UnexpectedMessage);
                }
                let facts = self.receiver.manifest_admission_facts(manifest)?;
                #[cfg(test)]
                let facts = if SYNTHETIC_CROSSED_MANIFEST_FACTS
                    .try_with(|id| *id == manifest.artifact_id)
                    .unwrap_or(false)
                {
                    let mut crossed = facts;
                    crossed["journal"]["otherBytes"] = json!("68719476736");
                    crossed
                } else {
                    facts
                };
                Ok(json!({"ok": true, "facts": facts}))
            }
            Method::SessionAdmission => {
                let Some(frame @ V2SecurePayload::Message(envelope)) = &self.inbound else {
                    return Err(ClientError::UnexpectedMessage);
                };
                let v2::Message::TransferSession(session) = &envelope.message else {
                    return Err(ClientError::UnexpectedMessage);
                };
                if self.expected_send.is_some() || frame_bytes(frame)?.1 != bytes {
                    return Err(ClientError::UnexpectedMessage);
                }
                let facts = self.receiver.session_admission_facts(session)?;
                #[cfg(test)]
                let facts = if SYNTHETIC_CROSSED_SESSION_FACTS
                    .try_with(|id| *id == session.job_id)
                    .unwrap_or(false)
                {
                    let mut crossed = facts;
                    crossed["retained"]["saved"]["exact"]["nanos"][3] = json!(1);
                    crossed
                } else {
                    facts
                };
                Ok(json!({"ok": true, "facts": facts}))
            }
            Method::ExportAcceptance => {
                let Some(frame @ V2SecurePayload::Message(envelope)) = &self.inbound else {
                    return Err(ClientError::UnexpectedMessage);
                };
                let v2::Message::ExportAccepted(accepted) = &envelope.message else {
                    return Err(ClientError::UnexpectedMessage);
                };
                if self.expected_send.is_some() || frame_bytes(frame)?.1 != bytes {
                    return Err(ClientError::UnexpectedMessage);
                }
                let facts = self.receiver.export_acceptance_facts(accepted);
                #[cfg(test)]
                let facts = if SYNTHETIC_CROSSED_EXPORT_ACCEPTANCE
                    .try_with(|job| *job == accepted.job_id)
                    .unwrap_or(false)
                {
                    let mut crossed = facts;
                    crossed["destination"] = json!(uuid::Uuid::nil());
                    crossed
                } else {
                    facts
                };
                Ok(json!({"ok": true, "facts": facts}))
            }
            Method::DestinationAdmission => {
                let Some(frame @ V2SecurePayload::Message(envelope)) = &self.inbound else {
                    return Err(ClientError::UnexpectedMessage);
                };
                if self.expected_send.is_some() || frame_bytes(frame)?.1 != bytes {
                    return Err(ClientError::UnexpectedMessage);
                }
                let manifest_id = match &envelope.message {
                    v2::Message::ArtifactManifest(manifest)
                        if manifest.job_id == request.job_id =>
                    {
                        Some(manifest.artifact_id)
                    }
                    v2::Message::TransferFinalize(finalize)
                        if finalize.job_id == request.job_id =>
                    {
                        None
                    }
                    _ => return Err(ClientError::UnexpectedMessage),
                };
                let facts = self.receiver.destination_admission_facts(manifest_id)?;
                #[cfg(test)]
                let _ = SYNTHETIC_DESTINATION_ADMISSION_READS
                    .try_with(|reads| reads.set(reads.get() + 1));
                let mut reply = json!({"ok": true, "facts": facts});
                if manifest_id.is_none() && self.receiver.generated_destination() {
                    reply["generatedCommitComparison"] = json!(true);
                    reply["scopedNoteStageComparison"] = json!(true);
                }
                Ok(reply)
            }
            method => {
                self.apply(method, &bytes, runner, request, deadline, io)
                    .await
            }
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
                let mut reply = json!({"ok":true,"kind":kind,"bytes":STANDARD.encode(bytes)});
                if matches!(&frame, V2SecurePayload::Message(envelope) if matches!(envelope.message, v2::Message::TransferFinalize(_)))
                {
                    reply["finalizationInventory"] = json!(true);
                    if self.receiver.generated_destination() {
                        reply["generatedCommitInventory"] = json!(true);
                    }
                }
                if matches!(&frame, V2SecurePayload::Message(envelope) if matches!(envelope.message, v2::Message::ArtifactManifest(_)))
                {
                    reply["manifestAdmission"] = json!(true);
                }
                if matches!(&frame, V2SecurePayload::Message(envelope) if matches!(envelope.message, v2::Message::TransferSession(_)))
                {
                    reply["sessionAdmission"] = json!(true);
                }
                if matches!(&frame, V2SecurePayload::Message(envelope) if matches!(envelope.message, v2::Message::ExportAccepted(_)))
                {
                    reply["exportAcceptance"] = json!(true);
                }
                if self.receiver.generated_destination()
                    && matches!(&frame, V2SecurePayload::Message(envelope) if matches!(envelope.message,
                        v2::Message::ArtifactManifest(_) | v2::Message::TransferFinalize(_)))
                {
                    reply["destinationAdmission"] = json!(true);
                }
                if matches!(&frame, V2SecurePayload::Message(envelope) if matches!(envelope.message, v2::Message::Ping(_)))
                {
                    let AndroidTransferAction::Reply(message) = self.receiver.apply(frame)? else {
                        return Err(ClientError::UnexpectedMessage);
                    };
                    self.expected_send = Some(message);
                } else {
                    self.inbound = Some(frame);
                }
                Ok(reply)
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

    async fn apply(
        &mut self,
        method: Method,
        bytes: &[u8],
        runner: &PrivateAndroidRunner,
        request: &v2::ExportRequest,
        deadline: Instant,
        io: &mut RunnerIo,
    ) -> Result<Value, ClientError> {
        let frame = self.inbound.take().ok_or(ClientError::UnexpectedMessage)?;
        let compare_scoped = method == Method::FinalizeScopedCompared;
        let compare_generated = compare_scoped || method == Method::FinalizeCompared;
        let method = if compare_generated {
            Method::Finalize
        } else {
            method
        };
        if (compare_generated && !self.receiver.generated_destination())
            || method_for(&frame)? != method
            || frame_bytes(&frame)?.1 != bytes
        {
            return Err(ClientError::UnexpectedMessage);
        }
        #[cfg(not(unix))]
        let _ = (runner, request, deadline);
        #[cfg(unix)]
        if let V2SecurePayload::Message(envelope) = &frame
            && let v2::Message::TransferFinalize(finalize) = &envelope.message
        {
            runner
                .compare_synthetic_raw_before_publication(
                    request,
                    finalize,
                    &self.receiver,
                    deadline,
                )
                .await;
        }
        let terminal_before = if matches!(method, Method::Confirm | Method::CancelAcknowledged) {
            Some(self.receiver.terminal_record()?)
        } else {
            None
        };
        let mut export_control = None;
        let (action, write_observation) = if matches!(
            method,
            Method::Prepare | Method::Append | Method::Commit
        ) {
            let (message, facts) = self.observe_partition(frame)?;
            (AndroidTransferAction::Reply(message), Some(facts))
        } else if method == Method::Finalize {
            let V2SecurePayload::Message(envelope) = frame else {
                return Err(ClientError::UnexpectedMessage);
            };
            let v2::Message::TransferFinalize(finalize) = envelope.message else {
                return Err(ClientError::UnexpectedMessage);
            };
            let (ack, facts) = if compare_generated {
                self.receiver
                    .finalize_with_generated_comparison(
                        &finalize,
                        crate::v2_receiver::GeneratedComparisonMode::Require {
                            scoped: compare_scoped,
                        },
                        io,
                    )
                    .await?
            } else {
                self.receiver.finalize_for_runner(&finalize)?
            };
            #[cfg(test)]
            if let Some(rows) = facts.as_ref().and_then(|facts| facts["rows"].as_array()) {
                let _ = SYNTHETIC_GENERATED_COMMIT_COUNTS.try_with(|counts| {
                    let (mut installed, mut replayed) = counts.get();
                    for row in rows {
                        installed += usize::from(row["action"] == "install_stage");
                        replayed += usize::from(row["action"] == "already_installed");
                    }
                    counts.set((installed, replayed));
                });
            }
            (
                AndroidTransferAction::Reply(v2::Message::TransferFinalAcknowledgement(ack)),
                facts,
            )
        } else {
            let action = self.receiver.apply_observing_control(frame, |before, record| {
                    let (state, partitions, bytes) = before;
                    let mut facts = json!({
                        "job": record.request.job_id,
                        "before": [state, partitions.to_string(), bytes.to_string()],
                        "after": [record.state, record.committed_partitions.to_string(), record.committed_bytes.to_string()],
                    });
                    if method == Method::RecordRejection {
                        facts["failure"] = json!(record.failure.as_ref().map(|failure| json!({
                            "job": failure.job_id,
                            "code": failure.code,
                            "phase": failure.phase,
                            "retryable": failure.retryable,
                            "sanitized": failure.details.is_empty() && failure.public_message == "Android rejected the direct export.",
                        })));
                    }
                    #[cfg(test)]
                    if method == Method::RecordProgress && SYNTHETIC_CROSSED_EXPORT_PROGRESS
                        .try_with(|job| *job == record.request.job_id)
                        .unwrap_or(false)
                    {
                        facts["after"][0] = json!("completed");
                    }
                    export_control = Some(facts);
                })?;
            (action, None)
        };
        match action {
            AndroidTransferAction::Continue
                if method == Method::AdmitSession
                    && request.product.product_id() == v2::ProductId::GeneratedFilesV1 =>
            {
                Ok(json!({"ok":true,"generatedPathPages":true}))
            }
            AndroidTransferAction::Continue => Ok(match export_control {
                Some(facts) => json!({"ok": true, "exportControl": facts}),
                None => json!({"ok":true}),
            }),
            AndroidTransferAction::Finished(result) => {
                let reply = match terminal_before {
                    Some(before) => self.terminal_reply(&before, &result)?,
                    None => match export_control {
                        Some(facts) => json!({"ok": true, "exportControl": facts}),
                        None => json!({"ok":true}),
                    },
                };
                self.terminal = Some(result);
                Ok(reply)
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
                        json!({
                            "ok": true,
                            "disposition": disposition,
                            "partitionAdmission": write_observation.ok_or(ClientError::UnexpectedMessage)?,
                        })
                    }
                    v2::Message::TransferPartitionAcknowledgement(_) => json!({
                        "ok": true,
                        "partitionCommit": write_observation.ok_or(ClientError::UnexpectedMessage)?,
                    }),
                    v2::Message::TransferChunkAcknowledgement(_) => json!({
                        "ok": true,
                        "chunkAppend": write_observation.ok_or(ClientError::UnexpectedMessage)?,
                    }),
                    v2::Message::TransferFinalAcknowledgement(_) => {
                        let bytes = encode_v2_plaintext(&v2::Envelope::new(message.clone()))?;
                        let published = self.receiver.published_finalization()?;
                        #[cfg(test)]
                        let published = if SYNTHETIC_CROSSED_FINALIZATION_RECEIPT
                            .try_with(|job| *job == request.job_id)
                            .unwrap_or(false)
                        {
                            let mut crossed = published;
                            crossed["responseSha256"] = json!("0".repeat(64));
                            crossed
                        } else {
                            published
                        };
                        let mut reply = json!({
                            "ok": true,
                            "acknowledgement": STANDARD.encode(bytes),
                            "publishedFinalization": published,
                        });
                        if let Some(facts) = write_observation {
                            #[cfg(test)]
                            let facts = {
                                let mut facts = facts;
                                if facts["rows"][0]["action"] == "already_installed"
                                    && SYNTHETIC_CROSSED_GENERATED_COMMIT_REPLAY
                                        .try_with(|cross| cross.replace(false))
                                        .unwrap_or(false)
                                {
                                    facts["rows"][0]["artifact"] = json!(uuid::Uuid::nil());
                                }
                                facts
                            };
                            reply["generatedFileCommits"] = facts;
                        }
                        reply
                    }
                    _ => json!({"ok":true}),
                };
                self.expected_send = Some(message);
                Ok(reply)
            }
        }
    }

    fn terminal_reply(
        &self,
        before: &crate::v2_job::V2JobRecord,
        result: &Result<V2ArtifactReceipt, ClientError>,
    ) -> Result<Value, ClientError> {
        let after = self.receiver.terminal_record()?;
        let receipt = after.response_artifact.as_ref().map(|value| {
            json!({
                "bytes": value.byte_count.to_string(),
                "sha256": value.sha256,
            })
        });
        let verified = result.as_ref().ok().map(|value| {
            json!({
                "bytes": value.byte_count.to_string(),
                "sha256": value.sha256,
            })
        });
        let outcome = match result {
            Ok(_) => "confirmed",
            Err(ClientError::Cancelled) => "cancelled",
            Err(_) => "failed",
        };
        Ok(json!({
            "ok": true,
            "exportTerminal": {
                "job": after.request.job_id,
                "before": [before.state, before.committed_partitions.to_string(), before.committed_bytes.to_string()],
                "after": [after.state, after.committed_partitions.to_string(), after.committed_bytes.to_string()],
                "receiptPreserved": before.response_artifact == after.response_artifact,
                "receipt": receipt,
                "verified": verified,
                "outcome": outcome,
            }
        }))
    }

    fn observe_partition(
        &mut self,
        frame: V2SecurePayload,
    ) -> Result<(v2::Message, Value), ClientError> {
        let envelope = match frame {
            V2SecurePayload::BinaryTransferFrame(frame) => {
                let (ack, facts) = self.receiver.append_for_runner(&frame)?;
                #[cfg(test)]
                let facts = if SYNTHETIC_CROSSED_CHUNK_APPEND
                    .try_with(|transfer| *transfer == ack.transfer_id)
                    .unwrap_or(false)
                {
                    let mut crossed = facts;
                    crossed["received"] = json!("0");
                    crossed
                } else {
                    facts
                };
                return Ok((v2::Message::TransferChunkAcknowledgement(ack), facts));
            }
            V2SecurePayload::Message(envelope) => envelope,
        };
        match envelope.message {
            v2::Message::TransferOpen(open) => {
                #[cfg(test)]
                let job_id = open.session.job_id;
                let (disposition, facts) = self.receiver.prepare_for_runner(open)?;
                #[cfg(test)]
                let facts = if SYNTHETIC_CROSSED_PARTITION_OBSERVATION
                    .try_with(|job| *job == job_id)
                    .unwrap_or(false)
                {
                    let mut crossed = facts;
                    crossed["spool"] = json!("stale");
                    crossed
                } else {
                    facts
                };
                Ok((v2::Message::TransferDisposition(disposition), facts))
            }
            v2::Message::TransferPartitionComplete(complete) => {
                let (ack, facts) = self.receiver.commit_for_runner(&complete)?;
                #[cfg(test)]
                let facts = if SYNTHETIC_CROSSED_PARTITION_COMMIT
                    .try_with(|pair| *pair == (complete.job_id, complete.partition_index))
                    .unwrap_or(false)
                {
                    let mut crossed = facts;
                    crossed["sha256"] = json!("0".repeat(64));
                    crossed
                } else {
                    facts
                };
                Ok((v2::Message::TransferPartitionAcknowledgement(ack), facts))
            }
            _ => Err(ClientError::UnexpectedMessage),
        }
    }

    fn finish(
        &mut self,
        outcome: Outcome,
    ) -> Result<Result<V2ArtifactReceipt, ClientError>, ClientError> {
        if self.inbound.is_some() || self.expected_send.is_some() {
            return Err(ClientError::UnexpectedMessage);
        }
        match (self.terminal.take(), outcome) {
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
