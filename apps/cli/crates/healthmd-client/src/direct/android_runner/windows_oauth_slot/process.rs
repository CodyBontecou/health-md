use std::{
    fs,
    os::windows::fs::MetadataExt as _,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_protocol::{
    transfer::sha256_hex,
    v2::{self, RawSnapshotFormat},
};
use serde_json::{Value, json};
use tokio::{
    io::BufReader,
    process::{Child, ChildStdin, ChildStdout, Command},
    time::Instant,
};
use tokio_util::sync::CancellationToken;
use winsafe::co;

use crate::{
    direct::android_transfer::AndroidTransferReceiver, storage::StorageLayout,
    v2_receiver::V2ArtifactReceipt,
};

use super::{
    super::{
        MAX_REPORTED_LIBRARIES, RunnerStartup, SyntheticRawSnapshotComparison, kotlin_direct_raw,
        read_frame, until_preview_deadline, verify_blocking, write_frame,
    },
    ClientError, WindowsInstalledOAuthSlot, is_sha256, loader_path_key,
};

/// An explicitly pinned installed Windows slot for the private OAuth process.
#[doc(hidden)]
pub struct PrivateOAuthPreviewRunner(SlotSelection);

#[derive(Clone)]
struct SlotSelection {
    path: PathBuf,
    archive: String,
    manifest: String,
}

impl SlotSelection {
    fn new(path: &Path, archive: &str, manifest: &str) -> Result<Self, ClientError> {
        if !path.is_absolute() || !is_sha256(archive) || !is_sha256(manifest) {
            return Err(ClientError::UnexpectedMessage);
        }
        Ok(Self {
            path: path.into(),
            archive: archive.into(),
            manifest: manifest.into(),
        })
    }

    async fn start(
        self,
        role: LauncherRole,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<
        (
            (Child, ChildStdin, BufReader<ChildStdout>),
            WindowsInstalledOAuthSlot,
        ),
        ClientError,
    > {
        let slot = verify_blocking(deadline, cancellation, move |budget| {
            WindowsInstalledOAuthSlot::open_with_budget(
                &self.path,
                &self.archive,
                &self.manifest,
                budget,
            )
        })
        .await?;
        let launcher = match role {
            LauncherRole::OAuth => slot.launcher_path(),
            LauncherRole::Export => slot.export_launcher_path(),
        }
        .ok_or(ClientError::UnexpectedMessage)?;
        let system = PathBuf::from(
            winsafe::GetSystemDirectory().map_err(|_| ClientError::UnexpectedMessage)?,
        );
        let node = slot.runtime_path();
        let mut command = Command::new(launcher);
        command
            .current_dir(&system)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .kill_on_drop(true);

        if cancellation.is_cancelled() {
            return Err(ClientError::WaitCancelled);
        }
        if Instant::now() >= deadline {
            return Err(ClientError::TimedOut);
        }
        let mut child = command
            .spawn()
            .map_err(|_| ClientError::UnexpectedMessage)?;
        let result =
            until_preview_deadline(deadline, cancellation, attest(&mut child, node, system)).await;
        match result {
            Ok((input, output)) => Ok(((child, input, output), slot)),
            Err(error) => {
                // The helper owns Node in a kill-on-close job. Keep the slot until
                // the helper itself has ended, including after an expired startup.
                let _ = child.start_kill();
                child
                    .wait()
                    .await
                    .map_err(|_| ClientError::UnexpectedMessage)?;
                Err(error)
            }
        }
    }
}

enum LauncherRole {
    OAuth,
    Export,
}

impl PrivateOAuthPreviewRunner {
    pub fn from_installed_slot(
        path: &Path,
        archive: &str,
        manifest: &str,
    ) -> Result<Self, ClientError> {
        SlotSelection::new(path, archive, manifest).map(Self)
    }

    /// The caller holds the returned slot until the protected child has been reaped.
    pub async fn start(
        self,
        deadline: Instant,
        cancellation: &CancellationToken,
    ) -> Result<
        (
            (Child, ChildStdin, BufReader<ChildStdout>),
            WindowsInstalledOAuthSlot,
        ),
        ClientError,
    > {
        self.0
            .start(LauncherRole::OAuth, deadline, cancellation)
            .await
    }
}

/// A pinned Windows slot holding the dedicated offline export presentation launcher.
#[doc(hidden)]
#[derive(Clone)]
pub struct PrivateExportResultRunner(SlotSelection);

impl PrivateExportResultRunner {
    pub fn from_installed_slot(
        path: &Path,
        archive: &str,
        manifest: &str,
    ) -> Result<Self, ClientError> {
        SlotSelection::new(path, archive, manifest).map(Self)
    }

    /// Perform one bounded exchange. The task owns slot custody through process exit.
    pub async fn replay(
        &self,
        frame: serde_json::Value,
        startup_deadline: Instant,
        exchange_timeout: std::time::Duration,
        cancellation: &CancellationToken,
    ) -> Result<serde_json::Value, ClientError> {
        self.exchange(
            std::iter::once(frame),
            false,
            startup_deadline,
            exchange_timeout,
            cancellation,
        )
        .await
    }

    #[cfg(any(test, feature = "private-android-typescript"))]
    pub(crate) async fn replay_synthetic_direct_control_frames(
        &self,
        frames: Vec<Value>,
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        self.exchange(
            frames.into_iter(),
            true,
            deadline,
            Duration::from_secs(25),
            &CancellationToken::new(),
        )
        .await
    }

    #[cfg(test)]
    pub(crate) async fn replay_synthetic_generated_path_admission(
        &self,
        candidate: (uuid::Uuid, &str),
        retained: &[(uuid::Uuid, String)],
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        let frames = super::super::synthetic_generated_path_admission_frames(candidate, retained)?;
        self.exchange(
            frames,
            true,
            deadline,
            Duration::from_secs(25),
            &CancellationToken::new(),
        )
        .await
    }

    #[cfg(test)]
    pub(crate) async fn replay_synthetic_protected_generated_file_stage(
        &self,
        mode: v2::FileWriteMode,
        existing: Option<&[u8]>,
        source: &[u8],
        deadline: Instant,
    ) -> Result<Value, ClientError> {
        let input = super::super::synthetic_generated_file_stage_input(mode, existing, source)?;
        let first = json!({"version":1,"role":"direct_generated_file_stage","input":input});
        let chunks = super::super::synthetic_generated_file_stage_chunks(mode, existing, source)
            .collect::<Vec<_>>();
        self.exchange(
            std::iter::once(first).chain(chunks),
            true,
            deadline,
            Duration::from_secs(25),
            &CancellationToken::new(),
        )
        .await
    }

    #[cfg(test)]
    pub(crate) async fn replay_synthetic_scoped_note_plan(
        &self,
        inject_sections: bool,
        plan: &Value,
        startup_deadline: Instant,
        exchange_timeout: Duration,
        cancellation: &CancellationToken,
    ) -> Result<Value, ClientError> {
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
        let request = json!({"version":1,"role":"direct_scoped_note_stage","input":{
            "kind":kind,"byteCount":plan.len(),"sha256":sha256_hex(&plan),
        }});
        let mut offset = 0;
        let chunks = std::iter::from_fn(move || {
            let end = (offset + 65_536).min(plan.len());
            if offset == end {
                return None;
            }
            let frame = json!({"chunk": STANDARD.encode(&plan[offset..end])});
            offset = end;
            Some(frame)
        });
        let frames = std::iter::once(request)
            .chain(chunks)
            .chain(std::iter::once(json!({"end":true})));
        self.exchange(
            frames,
            true,
            startup_deadline,
            exchange_timeout,
            cancellation,
        )
        .await
    }

    /// Compare only the exact pinned Kotlin Direct capture through the offline installed launcher.
    pub async fn compare_kotlin_raw_snapshot(
        &self,
        format: RawSnapshotFormat,
        bytes: &[u8],
        startup_deadline: Instant,
        exchange_timeout: std::time::Duration,
        cancellation: &CancellationToken,
    ) -> Result<(), ClientError> {
        let pin = kotlin_direct_raw::pin(format);
        if bytes.len() as u64 != pin.byte_count || sha256_hex(bytes) != pin.sha256 {
            return Err(ClientError::UnexpectedMessage);
        }
        let format = match format {
            RawSnapshotFormat::Json => "JSON",
            RawSnapshotFormat::Ndjson => "NDJSON",
        };
        let mut frames =
            vec![json!({"version":1,"role":"direct_kotlin_raw_snapshot_compare","format":format})];
        frames.extend(
            bytes
                .chunks(65_536)
                .map(|chunk| json!({"chunk":STANDARD.encode(chunk)})),
        );
        frames.push(json!({"end":true}));
        let reply = self
            .exchange(
                frames.into_iter(),
                false,
                startup_deadline,
                exchange_timeout,
                cancellation,
            )
            .await?;
        let expected = json!({"rawSnapshot":{
            "artifactSha256":pin.sha256,
            "logicalSha256":kotlin_direct_raw::LOGICAL_SHA256,
        }});
        if reply == expected {
            Ok(())
        } else {
            Err(ClientError::UnexpectedMessage)
        }
    }

    pub(in crate::direct) async fn compare_kotlin_raw_before_publication(
        &self,
        request: &v2::ExportRequest,
        finalize: &v2::TransferFinalize,
        receiver: &AndroidTransferReceiver<'_>,
        transfer_deadline: Instant,
        observer: &tokio::sync::mpsc::Sender<SyntheticRawSnapshotComparison>,
    ) {
        let Some((format, pin)) = kotlin_direct_raw::request_pin(request) else {
            return;
        };
        let now = Instant::now();
        let Some(deadline) = transfer_deadline
            .checked_sub(Duration::from_secs(2))
            .map(|bound| bound.min(now + Duration::from_secs(8)))
        else {
            return;
        };
        if now >= deadline {
            return;
        }
        let Ok(permit) = observer.try_reserve() else {
            return;
        };
        let Some((directory, segments)) =
            receiver.windows_raw_snapshot_before_publication(finalize, pin.filename, |manifest| {
                manifest.provider_id.as_deref() == Some("health_connect")
                    && manifest.byte_count == pin.byte_count
                    && manifest.sha256 == pin.sha256
                    && manifest.snapshot_status.as_deref() == Some("PARTIAL")
                    && manifest.logical_checksum_sha256.as_deref()
                        == Some(kotlin_direct_raw::LOGICAL_SHA256)
            })
        else {
            return;
        };
        let cancellation = CancellationToken::new();
        let _cancel_on_drop = cancellation.clone().drop_guard();
        let compare = async {
            let bytes = verify_blocking(deadline, &cancellation, move |budget| {
                super::ntfs::copy_pinned_partitions(&directory, &segments, &pin, budget)
            })
            .await?;
            self.compare_kotlin_raw_snapshot(
                format,
                &bytes,
                deadline,
                Duration::from_secs(5),
                &cancellation,
            )
            .await
        };
        tokio::pin!(compare);
        // A stopped exchange retains its own launcher and slot until the worker reaps it.
        let result = tokio::select! {
            result = &mut compare => result,
            () = tokio::time::sleep_until(deadline) => Err(ClientError::TimedOut),
            () = receiver.wait_for_cancellation() => Err(ClientError::WaitCancelled),
        };
        permit.send(comparison_result(result));
    }

    pub(in crate::direct) fn observe_kotlin_raw_snapshot(
        &self,
        layout: &StorageLayout,
        request: &v2::ExportRequest,
        receipt: &V2ArtifactReceipt,
        observer: &tokio::sync::mpsc::Sender<SyntheticRawSnapshotComparison>,
    ) {
        let Some((format, pin)) = kotlin_direct_raw::request_pin(request) else {
            return;
        };
        let directory = layout
            .v2_response_spools_dir()
            .join(request.job_id.to_string());
        let path = directory.join(pin.filename);
        if !path.is_absolute()
            || receipt.path != path
            || receipt.product_id != v2::ProductId::AndroidProviderNativeSnapshotV1
            || receipt.status != "partial_success"
            || receipt.byte_count != pin.byte_count
            || receipt.sha256 != pin.sha256
        {
            return;
        }
        let Ok(permit) = observer.clone().try_reserve_owned() else {
            return;
        };
        let runner = self.clone();
        tokio::spawn(async move {
            let deadline = Instant::now() + std::time::Duration::from_secs(30);
            let cancellation = CancellationToken::new();
            let compared = async {
                let bytes = verify_blocking(deadline, &cancellation, move |budget| {
                    super::ntfs::copy_pinned_snapshot(&directory, &pin, budget)
                })
                .await?;
                runner
                    .compare_kotlin_raw_snapshot(
                        format,
                        &bytes,
                        deadline,
                        std::time::Duration::from_secs(5),
                        &cancellation,
                    )
                    .await
            }
            .await;
            permit.send(comparison_result(compared));
        });
    }

    async fn exchange(
        &self,
        frames: impl Iterator<Item = Value> + Send + 'static,
        close_before_reply: bool,
        startup_deadline: Instant,
        exchange_timeout: std::time::Duration,
        cancellation: &CancellationToken,
    ) -> Result<Value, ClientError> {
        let selected = self.0.clone();
        let owned = cancellation.child_token();
        let _cancel_on_drop = owned.clone().drop_guard();
        tokio::spawn(async move {
            let ((mut child, mut input, mut output), slot) = selected
                .start(LauncherRole::Export, startup_deadline, &owned)
                .await?;
            let deadline = Instant::now() + exchange_timeout;
            let result = until_preview_deadline(deadline, &owned, async {
                for frame in frames {
                    write_frame(&mut input, frame).await?;
                }
                let received: Value = if close_before_reply {
                    write_frame(&mut input, json!({"close":true})).await?;
                    drop(input);
                    read_frame(&mut output).await?
                } else {
                    let received = read_frame(&mut output).await?;
                    write_frame(&mut input, json!({"close":true})).await?;
                    drop(input);
                    received
                };
                let mut byte = [0];
                let length = tokio::io::AsyncReadExt::read(&mut output, &mut byte)
                    .await
                    .map_err(|_| ClientError::UnexpectedMessage)?;
                let status = child
                    .wait()
                    .await
                    .map_err(|_| ClientError::UnexpectedMessage)?;
                if length == 0 && status.success() {
                    Ok(received)
                } else {
                    Err(ClientError::UnexpectedMessage)
                }
            })
            .await;
            if result.is_err() {
                let _ = child.start_kill();
                child
                    .wait()
                    .await
                    .map_err(|_| ClientError::UnexpectedMessage)?;
            }
            drop(slot);
            result
        })
        .await
        .map_err(|_| ClientError::UnexpectedMessage)?
    }
}

fn comparison_result(result: Result<(), ClientError>) -> SyntheticRawSnapshotComparison {
    if result.is_ok() {
        SyntheticRawSnapshotComparison::Matched
    } else {
        SyntheticRawSnapshotComparison::Unavailable
    }
}

async fn attest(
    child: &mut Child,
    node: PathBuf,
    system: PathBuf,
) -> Result<(ChildStdin, BufReader<ChildStdout>), ClientError> {
    let mut input = child.stdin.take().ok_or(ClientError::UnexpectedMessage)?;
    let mut output = BufReader::new(child.stdout.take().ok_or(ClientError::UnexpectedMessage)?);
    write_frame(&mut input, json!({"probe": 1})).await?;
    let report: RunnerStartup = read_frame(&mut output).await?;
    if report.version != 1
        || report.loaded_libraries.is_empty()
        || report.loaded_libraries.len() > MAX_REPORTED_LIBRARIES
    {
        return Err(ClientError::UnexpectedMessage);
    }
    tokio::task::spawn_blocking(move || attest_loader(&node, &system, report.loaded_libraries))
        .await
        .map_err(|_| ClientError::UnexpectedMessage)??;
    Ok((input, output))
}

fn attest_loader(node: &Path, system: &Path, reported: Vec<PathBuf>) -> Result<(), ClientError> {
    let invalid = ClientError::UnexpectedMessage;
    let node_key = canonical_key(node)?;
    let system_key = canonical_key(system)?;
    let mut saw_system_library = false;
    for path in reported {
        let key = path
            .to_str()
            .and_then(loader_path_key)
            .ok_or(ClientError::UnexpectedMessage)?;
        let kind = super::loader_member(&key, &node_key, &system_key)
            .ok_or(ClientError::UnexpectedMessage)?;
        let metadata = fs::symlink_metadata(&path).map_err(|_| ClientError::UnexpectedMessage)?;
        if !metadata.is_file()
            || metadata.file_attributes() & co::FILE_ATTRIBUTE::REPARSE_POINT.raw() != 0
            || canonical_key(&path)? != key
        {
            return Err(invalid);
        }
        saw_system_library |= kind == super::LoaderMember::System;
    }
    if !saw_system_library {
        return Err(invalid);
    }
    Ok(())
}

fn canonical_key(path: &Path) -> Result<String, ClientError> {
    fs::canonicalize(path)
        .ok()
        .as_deref()
        .and_then(Path::to_str)
        .and_then(loader_path_key)
        .ok_or(ClientError::UnexpectedMessage)
}
