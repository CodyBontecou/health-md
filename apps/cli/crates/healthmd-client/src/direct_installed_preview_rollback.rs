use std::{fs, path::PathBuf};

use super::PrivateAndroidRunner;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PreviewRollback {
    prefix: PathBuf,
    pub(super) candidate: PreviewSlot,
    pub(super) predecessor: PreviewSlot,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PreviewSlot {
    pub(super) archive_sha256: String,
    bundle: PathBuf,
    bundle_sha256: String,
}

impl PreviewRollback {
    pub(super) fn read(variable: &str) -> Self {
        let path = std::env::var_os(variable).expect("explicit preview rollback configuration");
        let rollback: Self = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_ne!(
            rollback.candidate.archive_sha256,
            rollback.predecessor.archive_sha256
        );
        assert_ne!(
            rollback.candidate.bundle_sha256,
            rollback.predecessor.bundle_sha256
        );
        rollback
    }

    pub(super) fn runner(&self, slot: &PreviewSlot) -> PrivateAndroidRunner {
        assert!(healthmd_protocol::transfer::is_sha256(&slot.archive_sha256));
        assert_eq!(
            fs::read_link(self.prefix.join("current")).unwrap(),
            PathBuf::from("versions").join(&slot.archive_sha256),
        );
        PrivateAndroidRunner::from_installed_bundle(&slot.bundle, &slot.bundle_sha256).unwrap()
    }
}
