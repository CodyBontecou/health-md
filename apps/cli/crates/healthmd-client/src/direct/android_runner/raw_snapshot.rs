//! Read-only comparison for sealed synthetic Android resume fixtures.

use std::{os::unix::fs::MetadataExt as _, time::Duration};

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt as _};
use cap_std::fs::{Dir, OpenOptions};
use healthmd_protocol::v2::{self, RawSnapshotFormat};
use sha2::{Digest as _, Sha256};
use tokio::{sync::mpsc, time::Instant};
use uuid::Uuid;

use super::{AndroidTransferReceiver, PrivateAndroidRunner, V2ArtifactReceipt};

const SOURCE: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abced);
const JOB: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcee);
const LARGE_JOB: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcf2);
const LARGE_PIN: SnapshotPin = SnapshotPin {
    filename: "android-raw-snapshot.ndjson",
    byte_count: 67_175_659,
    sha256: "967610e49d234b3b6554fbe9332cc4fb5b2b85a8f6e7c1d56e75acfd50db11b3",
    logical_sha256: "e0ab3cf8de49634f920632e760f71f968e954793081b9aee6d2e23f750baf936",
};
const SELECTED_JOB: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcf1);
const SELECTED_LOGICAL_SHA256: &str =
    "4b3c0bf0835a7e7065d83d60f0b85b16878435ffa06efbd000004adb51e8ada3";
const LOGICAL_SHA256: &str = "1a05869178387b526881d94a265cac93336f804f4dd3ce7b7a88b2c631ad3869";

struct SnapshotPin {
    filename: &'static str,
    byte_count: u64,
    sha256: &'static str,
    logical_sha256: &'static str,
}

fn snapshot_pin(format: RawSnapshotFormat, selected: bool) -> SnapshotPin {
    match (format, selected) {
        (RawSnapshotFormat::Json, false) => SnapshotPin {
            filename: "android-raw-snapshot.json",
            byte_count: 1242,
            sha256: "549c33f82103a799e92bfdaeac6f25970633994fcc3f3a2cf19b1ff3b2a275e8",
            logical_sha256: LOGICAL_SHA256,
        },
        (RawSnapshotFormat::Ndjson, false) => SnapshotPin {
            filename: "android-raw-snapshot.ndjson",
            byte_count: 1256,
            sha256: "a4796753e0636c6cc26b49bea30f1d383c4bf7acd35e8eec20c7b6106f628ee4",
            logical_sha256: LOGICAL_SHA256,
        },
        (RawSnapshotFormat::Json, true) => SnapshotPin {
            filename: "android-raw-snapshot.json",
            byte_count: 1924,
            sha256: "cef53cf220c8cb3b1a977be2d002031e35ea834688fd4eed097b0a292f0877bc",
            logical_sha256: SELECTED_LOGICAL_SHA256,
        },
        (RawSnapshotFormat::Ndjson, true) => SnapshotPin {
            filename: "android-raw-snapshot.ndjson",
            byte_count: 1966,
            sha256: "7da05b4ba20c6152469698d74f61eb15ef5178f02cedd9f4560b0d92bd78b806",
            logical_sha256: SELECTED_LOGICAL_SHA256,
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
            let expected_logical_sha256 = pin.logical_sha256;
            let result = async {
                let sha256 = pin.sha256;
                let count = pin.byte_count;
                let seconds = if count > crate::v2_receiver::MAXIMUM_IN_MEMORY_JSON_BYTES {
                    180
                } else {
                    15
                };
                let deadline = Instant::now() + Duration::from_secs(seconds);
                let snapshot = tokio::time::timeout_at(
                    deadline,
                    tokio::task::spawn_blocking(move || approved_fixture_copy(&path, &pin)),
                )
                .await
                .ok()?
                .ok()??;
                preview
                    .compare_synthetic_raw_snapshot_stream(
                        tokio::fs::File::from_std(snapshot),
                        count,
                        format,
                        sha256,
                        Some(&binding),
                        deadline,
                    )
                    .await
                    .ok()
            }
            .await;
            permit.send(if result.as_deref() == Some(expected_logical_sha256) {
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
        scope,
        include_exercise_routes: false,
    } = &request.product
    else {
        return None;
    };
    let pin = match (request.job_id, scope) {
        (LARGE_JOB, v2::RawSnapshotScope::AllAuthorizedSupportedData)
            if *format == RawSnapshotFormat::Ndjson =>
        {
            LARGE_PIN
        }
        (JOB, v2::RawSnapshotScope::AllAuthorizedSupportedData) => snapshot_pin(*format, false),
        (
            SELECTED_JOB,
            v2::RawSnapshotScope::SelectedRecordTypes {
                selected_metric_ids,
            },
        ) if selected_metric_ids.as_slice() == ["steps"] => snapshot_pin(*format, true),
        _ => return None,
    };
    (request.source_installation_id == SOURCE
        && request.destination.is_none()
        && provider_id == "health_connect"
        && receipt.product_id == v2::ProductId::AndroidProviderNativeSnapshotV1
        && receipt.status == "success"
        && receipt.byte_count == pin.byte_count
        && receipt.sha256 == pin.sha256
        && receipt.path.is_absolute()
        && receipt
            .path
            .ends_with(format!("{}/{}", request.job_id, pin.filename)))
    .then_some((*format, pin))
}

fn approved_fixture_copy(path: &std::path::Path, pin: &SnapshotPin) -> Option<std::fs::File> {
    use std::io::{Read as _, Seek as _, Write as _};

    let parent = path.parent()?;
    let directory = Dir::open_ambient_dir(parent, cap_std::ambient_authority()).ok()?;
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
    // Feed Node from the same anonymous copy we hash. The durable receipt path can
    // change after observation begins, so never reopen it for the comparison.
    let mut snapshot = tempfile::tempfile_in(parent).ok()?;
    let mut input = file.take(pin.byte_count + 1);
    let mut buffer = vec![0; 65_536];
    let mut digest = Sha256::new();
    let mut count = 0;
    loop {
        let read = input.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        count += read as u64;
        snapshot.write_all(&buffer[..read]).ok()?;
        digest.update(&buffer[..read]);
    }
    if count != pin.byte_count || format!("{:x}", digest.finalize()) != pin.sha256 {
        return None;
    }
    snapshot.rewind().ok()?;
    Some(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v2_receiver::{raw_snapshot_fixture_with_format, selected_raw_resume_fixture};
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn synthetic_raw_receipt_pins_identity_path_and_owned_bytes() {
        for format in [RawSnapshotFormat::Json, RawSnapshotFormat::Ndjson] {
            check_snapshot_pin(format, false);
            check_snapshot_pin(format, true);
        }
    }

    fn check_snapshot_pin(format: RawSnapshotFormat, selected: bool) {
        let pin = snapshot_pin(format, selected);
        let now = chrono::Utc::now();
        let (job, fixture) = if selected {
            (
                SELECTED_JOB,
                selected_raw_resume_fixture(now, SOURCE, Uuid::nil(), SELECTED_JOB, format),
            )
        } else {
            (
                JOB,
                raw_snapshot_fixture_with_format(now, SOURCE, Uuid::nil(), JOB, format),
            )
        };
        assert_eq!(
            fixture.manifest.logical_checksum_sha256.as_deref(),
            Some(pin.logical_sha256)
        );
        let temporary = tempfile::TempDir::new().unwrap();
        let directory = temporary.path().join(job.to_string());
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
        let mut copy = approved_fixture_copy(&path, &pin).unwrap();
        fs::write(&path, []).unwrap();
        let mut copied = Vec::new();
        std::io::Read::read_to_end(&mut copy, &mut copied).unwrap();
        assert_eq!(copied, fixture.snapshot);
        fs::write(&path, &fixture.snapshot).unwrap();
        let mut wrong = fixture.request.clone();
        let v2::ExportProduct::AndroidProviderNativeSnapshotV1 { scope, .. } = &mut wrong.product
        else {
            panic!("expected raw snapshot fixture");
        };
        *scope = v2::RawSnapshotScope::SelectedRecordTypes {
            selected_metric_ids: vec!["weight".into()],
        };
        assert!(synthetic_receipt_pin(&wrong, &receipt).is_none());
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
        assert!(approved_fixture_copy(&path, &pin).is_none());
        fs::remove_file(&path).unwrap();
        symlink(&alias, &path).unwrap();
        assert!(approved_fixture_copy(&path, &pin).is_none());
        fs::remove_file(&path).unwrap();
        fs::write(&path, vec![0; fixture.snapshot.len()]).unwrap();
        assert!(approved_fixture_copy(&path, &pin).is_none());
    }
}
