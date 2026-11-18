//! Native synthetic constructor seam only; never compiled into ordinary CLI.
use async_trait::async_trait;
use healthmd_client::{
    ClientError, credentials::CredentialStore, direct::DirectClient, storage::StorageLayout,
};
use secrecy::SecretString;
use std::{
    fs::{File, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

pub(super) struct NoCredentials {
    proof: Mutex<File>,
    calls: AtomicUsize,
}
impl NoCredentials {
    fn attempted(&self, operation: &str) {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut file) = self.proof.lock() {
            let _ = writeln!(
                file,
                "{{\"phase\":\"credential_attempt\",\"operation\":\"{operation}\"}}"
            );
            let _ = file.sync_all();
        }
    }
}
impl Drop for NoCredentials {
    fn drop(&mut self) {
        if let Ok(file) = self.proof.get_mut() {
            let _ = writeln!(
                file,
                "{{\"phase\":\"drop\",\"credential_calls\":{}}}",
                self.calls.load(Ordering::SeqCst)
            );
            let _ = file.sync_all();
        }
    }
}
#[async_trait]
impl CredentialStore for NoCredentials {
    async fn get(&self, _: &str) -> Result<Option<SecretString>, ClientError> {
        self.attempted("get");
        Err(ClientError::CredentialStore(
            "synthetic credential access denied".into(),
        ))
    }
    async fn set(&self, _: &str, _: SecretString) -> Result<(), ClientError> {
        self.attempted("set");
        Err(ClientError::CredentialStore(
            "synthetic credential access denied".into(),
        ))
    }
    async fn delete(&self, _: &str) -> Result<(), ClientError> {
        self.attempted("delete");
        Err(ClientError::CredentialStore(
            "synthetic credential access denied".into(),
        ))
    }
}
pub(super) fn open() -> Result<DirectClient<NoCredentials>, ClientError> {
    let root = PathBuf::from(env!("HEALTHMD_OLD_JOB_CLI_ROOT"));
    assert!(
        root.is_absolute() && root.ends_with("desktop-old-job-recovery/public-cli/state/current")
    );
    let proof = PathBuf::from(env!("HEALTHMD_OLD_JOB_CLI_PROOF"));
    assert!(proof.is_absolute() && proof.ends_with("desktop-old-job-recovery/public-cli/proof"));
    let meta = std::fs::symlink_metadata(&root)
        .map_err(|_| ClientError::Storage("synthetic root unavailable".into()))?;
    assert!(meta.is_dir() && !meta.file_type().is_symlink());
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(proof.join(format!("{}.jsonl", std::process::id())))
        .map_err(|_| ClientError::Storage("synthetic proof unavailable".into()))?;
    writeln!(file, "{{\"phase\":\"open\"}}")
        .map_err(|_| ClientError::Storage("synthetic proof unavailable".into()))?;
    file.sync_all()
        .map_err(|_| ClientError::Storage("synthetic proof unavailable".into()))?;
    DirectClient::with_credentials(
        StorageLayout { root },
        NoCredentials {
            proof: Mutex::new(file),
            calls: AtomicUsize::new(0),
        },
    )
}
