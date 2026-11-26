//! Read-only comparison for the existing sealed synthetic Android resume fixture.

use std::{os::unix::fs::MetadataExt as _, time::Duration};

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt as _};
use cap_std::fs::{Dir, OpenOptions};
use healthmd_protocol::{transfer::sha256_hex, v2};
use tokio::{sync::mpsc, time::Instant};
use uuid::Uuid;

use super::{PrivateAndroidRunner, V2ArtifactReceipt};

const SOURCE: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abced);
const JOB: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcee);
const FILE_NAME: &str = "android-raw-snapshot.json";
const BYTE_COUNT: u64 = 1242;
const ARTIFACT_SHA256: &str = "549c33f82103a799e92bfdaeac6f25970633994fcc3f3a2cf19b1ff3b2a275e8";
const LOGICAL_SHA256: &str = "1a05869178387b526881d94a265cac93336f804f4dd3ce7b7a88b2c631ad3869";

/// Result of the private comparison of the pinned synthetic raw snapshot.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SyntheticRawSnapshotComparison {
    Matched,
    Unavailable,
}

impl PrivateAndroidRunner {
    /// Enable observation of only the pinned synthetic raw resume receipt.
    #[doc(hidden)]
    #[must_use]
    pub fn with_synthetic_raw_snapshot_comparison(
        mut self,
        observer: mpsc::Sender<SyntheticRawSnapshotComparison>,
    ) -> Self {
        self.raw_snapshot_comparison = Some(observer);
        self
    }

    pub(super) fn observe_synthetic_raw_snapshot(
        &self,
        request: &v2::ExportRequest,
        receipt: &V2ArtifactReceipt,
    ) {
        let Some(observer) = &self.raw_snapshot_comparison else {
            return;
        };
        if !is_synthetic_receipt(request, receipt) {
            return;
        }
        let Ok(permit) = observer.clone().try_reserve_owned() else {
            return;
        };
        let path = receipt.path.clone();
        let preview = Self {
            installation: self.installation.clone(),
            raw_snapshot_comparison: None,
            #[cfg(test)]
            events: None,
        };
        tokio::spawn(async move {
            let result = async {
                let bytes = tokio::task::spawn_blocking(move || approved_fixture_bytes(&path))
                    .await
                    .ok()??;
                preview
                    .compare_synthetic_raw_snapshot(
                        &bytes,
                        v2::RawSnapshotFormat::Json,
                        ARTIFACT_SHA256,
                        Instant::now() + Duration::from_secs(15),
                    )
                    .await
                    .ok()
            }
            .await;
            permit.send(if result.as_deref() == Some(LOGICAL_SHA256) {
                SyntheticRawSnapshotComparison::Matched
            } else {
                SyntheticRawSnapshotComparison::Unavailable
            });
        });
    }
}

fn is_synthetic_receipt(request: &v2::ExportRequest, receipt: &V2ArtifactReceipt) -> bool {
    request.job_id == JOB
        && request.source_installation_id == SOURCE
        && request.destination.is_none()
        && matches!(
            &request.product,
            v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
                provider_id,
                format: v2::RawSnapshotFormat::Json,
                scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
                include_exercise_routes: false,
            } if provider_id == "health_connect"
        )
        && receipt.product_id == v2::ProductId::AndroidProviderNativeSnapshotV1
        && receipt.status == "success"
        && receipt.byte_count == BYTE_COUNT
        && receipt.sha256 == ARTIFACT_SHA256
        && receipt.path.is_absolute()
        && receipt.path.ends_with(JOB.to_string() + "/" + FILE_NAME)
}

fn approved_fixture_bytes(path: &std::path::Path) -> Option<Vec<u8>> {
    use std::io::Read as _;

    let directory = Dir::open_ambient_dir(path.parent()?, cap_std::ambient_authority()).ok()?;
    let name = path.file_name()?;
    if !directory.symlink_metadata(name).ok()?.is_file() {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    let file = directory.open_with(name, &options).ok()?.into_std();
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() != BYTE_COUNT {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(BYTE_COUNT + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 == BYTE_COUNT && sha256_hex(&bytes) == ARTIFACT_SHA256).then_some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v2_receiver::raw_snapshot_fixture;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn synthetic_raw_receipt_pins_identity_path_and_owned_bytes() {
        let fixture = raw_snapshot_fixture(chrono::Utc::now(), SOURCE, Uuid::nil(), JOB);
        let temporary = tempfile::TempDir::new().unwrap();
        let directory = temporary.path().join(JOB.to_string());
        fs::create_dir(&directory).unwrap();
        let path = directory.join(FILE_NAME);
        fs::write(&path, &fixture.snapshot).unwrap();
        let mut receipt = V2ArtifactReceipt {
            path: path.clone(),
            byte_count: fixture.manifest.byte_count,
            sha256: fixture.manifest.sha256,
            status: "success".into(),
            product_id: v2::ProductId::AndroidProviderNativeSnapshotV1,
        };
        assert!(is_synthetic_receipt(&fixture.request, &receipt));
        assert_eq!(
            approved_fixture_bytes(&path),
            Some(fixture.snapshot.clone())
        );
        let mut wrong = fixture.request.clone();
        wrong.source_installation_id = Uuid::nil();
        assert!(!is_synthetic_receipt(&wrong, &receipt));
        let mut wrong = fixture.request.clone();
        wrong.job_id = Uuid::nil();
        assert!(!is_synthetic_receipt(&wrong, &receipt));
        receipt.path = temporary.path().join(FILE_NAME);
        assert!(!is_synthetic_receipt(&fixture.request, &receipt));
        receipt.path = path.clone();
        receipt.sha256 = "0".repeat(64);
        assert!(!is_synthetic_receipt(&fixture.request, &receipt));

        let alias = temporary.path().join("alias");
        fs::hard_link(&path, &alias).unwrap();
        assert!(approved_fixture_bytes(&path).is_none());
        fs::remove_file(&path).unwrap();
        symlink(&alias, &path).unwrap();
        assert!(approved_fixture_bytes(&path).is_none());
        fs::remove_file(&path).unwrap();
        fs::write(&path, vec![0; fixture.snapshot.len()]).unwrap();
        assert!(approved_fixture_bytes(&path).is_none());
    }
}
