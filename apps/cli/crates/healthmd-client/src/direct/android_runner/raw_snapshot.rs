//! Read-only comparison for the existing sealed synthetic Android resume fixture.

use std::{os::unix::fs::MetadataExt as _, time::Duration};

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt as _};
use cap_std::fs::{Dir, OpenOptions};
use healthmd_protocol::{
    transfer::sha256_hex,
    v2::{self, RawSnapshotFormat},
};
use tokio::{sync::mpsc, time::Instant};
use uuid::Uuid;

use super::{AndroidTransferReceiver, PrivateAndroidRunner, V2ArtifactReceipt};

const SOURCE: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abced);
const JOB: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcee);
const LOGICAL_SHA256: &str = "1a05869178387b526881d94a265cac93336f804f4dd3ce7b7a88b2c631ad3869";

struct SnapshotPin {
    filename: &'static str,
    byte_count: u64,
    sha256: &'static str,
}

fn snapshot_pin(format: RawSnapshotFormat) -> SnapshotPin {
    match format {
        RawSnapshotFormat::Json => SnapshotPin {
            filename: "android-raw-snapshot.json",
            byte_count: 1242,
            sha256: "549c33f82103a799e92bfdaeac6f25970633994fcc3f3a2cf19b1ff3b2a275e8",
        },
        RawSnapshotFormat::Ndjson => SnapshotPin {
            filename: "android-raw-snapshot.ndjson",
            byte_count: 1256,
            sha256: "a4796753e0636c6cc26b49bea30f1d383c4bf7acd35e8eec20c7b6106f628ee4",
        },
    }
}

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
        receiver: &AndroidTransferReceiver<'_>,
    ) {
        let Some(observer) = &self.raw_snapshot_comparison else {
            return;
        };
        let Some((format, pin)) = synthetic_receipt_pin(request, receipt) else {
            return;
        };
        let Ok(permit) = observer.clone().try_reserve_owned() else {
            return;
        };
        let Some(binding) = receiver.raw_snapshot_comparison_binding(receipt) else {
            permit.send(SyntheticRawSnapshotComparison::Unavailable);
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
                let sha256 = pin.sha256;
                let bytes =
                    tokio::task::spawn_blocking(move || approved_fixture_bytes(&path, &pin))
                        .await
                        .ok()??;
                preview
                    .compare_synthetic_raw_snapshot(
                        &bytes,
                        format,
                        sha256,
                        Some(&binding),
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

fn synthetic_receipt_pin(
    request: &v2::ExportRequest,
    receipt: &V2ArtifactReceipt,
) -> Option<(RawSnapshotFormat, SnapshotPin)> {
    let v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
        provider_id,
        format,
        scope: v2::RawSnapshotScope::AllAuthorizedSupportedData,
        include_exercise_routes: false,
    } = &request.product
    else {
        return None;
    };
    let pin = snapshot_pin(*format);
    (request.job_id == JOB
        && request.source_installation_id == SOURCE
        && request.destination.is_none()
        && provider_id == "health_connect"
        && receipt.product_id == v2::ProductId::AndroidProviderNativeSnapshotV1
        && receipt.status == "success"
        && receipt.byte_count == pin.byte_count
        && receipt.sha256 == pin.sha256
        && receipt.path.is_absolute()
        && receipt.path.ends_with(format!("{JOB}/{}", pin.filename)))
    .then_some((*format, pin))
}

fn approved_fixture_bytes(path: &std::path::Path, pin: &SnapshotPin) -> Option<Vec<u8>> {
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
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() != pin.byte_count {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(pin.byte_count + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 == pin.byte_count && sha256_hex(&bytes) == pin.sha256).then_some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v2_receiver::raw_snapshot_fixture_with_format;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn synthetic_raw_receipt_pins_identity_path_and_owned_bytes() {
        for format in [RawSnapshotFormat::Json, RawSnapshotFormat::Ndjson] {
            check_snapshot_pin(format);
        }
    }

    fn check_snapshot_pin(format: RawSnapshotFormat) {
        let pin = snapshot_pin(format);
        let fixture =
            raw_snapshot_fixture_with_format(chrono::Utc::now(), SOURCE, Uuid::nil(), JOB, format);
        let temporary = tempfile::TempDir::new().unwrap();
        let directory = temporary.path().join(JOB.to_string());
        fs::create_dir(&directory).unwrap();
        let path = directory.join(pin.filename);
        fs::write(&path, &fixture.snapshot).unwrap();
        let mut receipt = V2ArtifactReceipt {
            path: path.clone(),
            byte_count: fixture.manifest.byte_count,
            sha256: fixture.manifest.sha256,
            status: "success".into(),
            product_id: v2::ProductId::AndroidProviderNativeSnapshotV1,
        };
        assert_eq!(
            synthetic_receipt_pin(&fixture.request, &receipt).map(|(format, _)| format),
            Some(format)
        );
        let mut other_format = fixture.request.clone();
        let v2::ExportProduct::AndroidProviderNativeSnapshotV1 { format: other, .. } =
            &mut other_format.product
        else {
            panic!("expected raw snapshot fixture");
        };
        *other = match format {
            RawSnapshotFormat::Json => RawSnapshotFormat::Ndjson,
            RawSnapshotFormat::Ndjson => RawSnapshotFormat::Json,
        };
        assert!(synthetic_receipt_pin(&other_format, &receipt).is_none());
        assert_eq!(
            approved_fixture_bytes(&path, &pin),
            Some(fixture.snapshot.clone())
        );
        let mut wrong = fixture.request.clone();
        wrong.source_installation_id = Uuid::nil();
        assert!(synthetic_receipt_pin(&wrong, &receipt).is_none());
        let mut wrong = fixture.request.clone();
        wrong.job_id = Uuid::nil();
        assert!(synthetic_receipt_pin(&wrong, &receipt).is_none());
        receipt.path = temporary.path().join(pin.filename);
        assert!(synthetic_receipt_pin(&fixture.request, &receipt).is_none());
        receipt.path = path.clone();
        receipt.sha256 = "0".repeat(64);
        assert!(synthetic_receipt_pin(&fixture.request, &receipt).is_none());

        let alias = temporary.path().join("alias");
        fs::hard_link(&path, &alias).unwrap();
        assert!(approved_fixture_bytes(&path, &pin).is_none());
        fs::remove_file(&path).unwrap();
        symlink(&alias, &path).unwrap();
        assert!(approved_fixture_bytes(&path, &pin).is_none());
        fs::remove_file(&path).unwrap();
        fs::write(&path, vec![0; fixture.snapshot.len()]).unwrap();
        assert!(approved_fixture_bytes(&path, &pin).is_none());
    }
}
