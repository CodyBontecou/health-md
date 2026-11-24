use std::{
    fs,
    os::windows::fs::MetadataExt as _,
    path::{Path, PathBuf},
    process::Stdio,
};

use serde_json::json;
use tokio::{
    io::BufReader,
    process::{Child, ChildStdin, ChildStdout, Command},
    time::Instant,
};
use tokio_util::sync::CancellationToken;
use winsafe::co;

use super::{
    super::{
        MAX_REPORTED_LIBRARIES, RunnerStartup, read_frame, until_preview_deadline, write_frame,
    },
    ClientError, WindowsInstalledOAuthSlot, is_sha256, loader_path_key,
};

/// An explicitly pinned installed Windows slot for the private OAuth process.
#[doc(hidden)]
pub struct PrivateOAuthPreviewRunner {
    path: PathBuf,
    archive: String,
    manifest: String,
}

impl PrivateOAuthPreviewRunner {
    /// Bind both independent digests before opening or starting a selected slot.
    pub fn from_installed_slot(
        path: &Path,
        archive: &str,
        manifest: &str,
    ) -> Result<Self, ClientError> {
        if !path.is_absolute() || !is_sha256(archive) || !is_sha256(manifest) {
            return Err(ClientError::UnexpectedMessage);
        }
        Ok(Self {
            path: path.into(),
            archive: archive.into(),
            manifest: manifest.into(),
        })
    }

    /// Start and attest the child. The caller must keep slot custody through process reaping.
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
        let slot = until_preview_deadline(deadline, cancellation, async move {
            tokio::task::spawn_blocking(move || {
                WindowsInstalledOAuthSlot::open(&self.path, &self.archive, &self.manifest)
            })
            .await
            .map_err(|_| ClientError::UnexpectedMessage)?
        })
        .await?;
        let launcher = slot.launcher_path().ok_or(ClientError::UnexpectedMessage)?;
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
