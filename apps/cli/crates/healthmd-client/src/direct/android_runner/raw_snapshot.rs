//! Read-only comparison for sealed synthetic Android resume fixtures.

use std::time::Duration;

use healthmd_protocol::v2::{self, RawSnapshotFormat};
use tokio::{sync::mpsc, time::Instant};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{
    AndroidTransferReceiver, PrivateAndroidRunner, SyntheticRawSnapshotComparison,
    V2ArtifactReceipt, until_preview_deadline,
};
use crate::{limits::StorageReservation, v2_receiver::RawSnapshotCopySource};

const SOURCE: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abced);
const JOB: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcee);
const PARTIAL_JOB: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcf3);
const LARGE_JOB: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcf2);
const LARGE_PIN: SnapshotPin = SnapshotPin {
    receipt_status: "success",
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
    receipt_status: &'static str,
    filename: &'static str,
    byte_count: u64,
    sha256: &'static str,
    logical_sha256: &'static str,
}

pub(super) enum PrepublicationObserver {
    Channel(mpsc::Sender<SyntheticRawSnapshotComparison>),
    Report(fn(SyntheticRawSnapshotComparison)),
}

impl PrepublicationObserver {
    fn reserve(&self) -> Option<impl FnOnce(SyntheticRawSnapshotComparison) + '_> {
        let (permit, report) = match self {
            Self::Channel(sender) => (Some(sender.try_reserve().ok()?), None),
            Self::Report(report) => (None, Some(*report)),
        };
        Some(move |comparison| {
            if let Some(permit) = permit {
                permit.send(comparison);
            }
            if let Some(report) = report {
                report(comparison);
            }
        })
    }
}

impl From<super::kotlin_direct_raw::Pin> for SnapshotPin {
    fn from(pin: super::kotlin_direct_raw::Pin) -> Self {
        Self {
            receipt_status: "partial_success",
            filename: pin.filename,
            byte_count: pin.byte_count,
            sha256: pin.sha256,
            logical_sha256: super::kotlin_direct_raw::LOGICAL_SHA256,
        }
    }
}

fn snapshot_pin(format: RawSnapshotFormat, selected: bool) -> SnapshotPin {
    match (format, selected) {
        (RawSnapshotFormat::Json, false) => SnapshotPin {
            receipt_status: "success",
            filename: "android-raw-snapshot.json",
            byte_count: 1242,
            sha256: "549c33f82103a799e92bfdaeac6f25970633994fcc3f3a2cf19b1ff3b2a275e8",
            logical_sha256: LOGICAL_SHA256,
        },
        (RawSnapshotFormat::Ndjson, false) => SnapshotPin {
            receipt_status: "success",
            filename: "android-raw-snapshot.ndjson",
            byte_count: 1256,
            sha256: "a4796753e0636c6cc26b49bea30f1d383c4bf7acd35e8eec20c7b6106f628ee4",
            logical_sha256: LOGICAL_SHA256,
        },
        (RawSnapshotFormat::Json, true) => SnapshotPin {
            receipt_status: "success",
            filename: "android-raw-snapshot.json",
            byte_count: 1924,
            sha256: "cef53cf220c8cb3b1a977be2d002031e35ea834688fd4eed097b0a292f0877bc",
            logical_sha256: SELECTED_LOGICAL_SHA256,
        },
        (RawSnapshotFormat::Ndjson, true) => SnapshotPin {
            receipt_status: "success",
            filename: "android-raw-snapshot.ndjson",
            byte_count: 1966,
            sha256: "7da05b4ba20c6152469698d74f61eb15ef5178f02cedd9f4560b0d92bd78b806",
            logical_sha256: SELECTED_LOGICAL_SHA256,
        },
    }
}

fn partial_pin(format: RawSnapshotFormat) -> SnapshotPin {
    let (filename, byte_count, sha256) = match format {
        RawSnapshotFormat::Json => (
            "android-raw-snapshot.json",
            2075,
            "f631100a1c52937566d01d6d151d0f3fd9bf468aab38d2a975164b8b45f9d623",
        ),
        RawSnapshotFormat::Ndjson => (
            "android-raw-snapshot.ndjson",
            2143,
            "1ce39f9f78e094bed042bf71e9e42549d6b92b50f5c7f8f4464d388acbfae116",
        ),
    };
    SnapshotPin {
        receipt_status: "partial_success",
        filename,
        byte_count,
        sha256,
        logical_sha256: "3aabf731221149a750e51eff580123be2a7de388f831f1715515a94ff475564a",
    }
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

    /// Compare an exact synthetic snapshot before the native receiver publishes it.
    #[doc(hidden)]
    #[must_use]
    pub fn with_synthetic_raw_prepublication_comparison(
        mut self,
        observer: mpsc::Sender<SyntheticRawSnapshotComparison>,
    ) -> Self {
        self.raw_snapshot_before_publication = Some(PrepublicationObserver::Channel(observer));
        self
    }

    /// Report the pinned synthetic comparison synchronously, before native publication.
    #[doc(hidden)]
    #[must_use]
    pub fn with_synthetic_raw_prepublication_reporter(
        mut self,
        report: fn(SyntheticRawSnapshotComparison),
    ) -> Self {
        self.raw_snapshot_before_publication = Some(PrepublicationObserver::Report(report));
        self
    }

    pub(super) async fn compare_synthetic_raw_before_publication(
        &self,
        request: &v2::ExportRequest,
        finalize: &v2::TransferFinalize,
        receiver: &AndroidTransferReceiver<'_>,
        transfer_deadline: Instant,
    ) {
        let Some(observer) = &self.raw_snapshot_before_publication else {
            return;
        };
        let Some((format, pin)) = synthetic_request_pin(request) else {
            return;
        };
        let large = pin.byte_count > crate::v2_receiver::MAXIMUM_IN_MEMORY_JSON_BYTES;
        let native_headroom = Duration::from_secs(if large { 20 } else { 2 });
        let Some(deadline) = transfer_deadline.checked_sub(native_headroom) else {
            return;
        };
        let now = Instant::now();
        if now >= deadline {
            return;
        }
        let comparison_budget = Duration::from_secs(if large { 90 } else { 8 });
        let deadline = deadline.min(now + comparison_budget);
        let Some(report) = observer.reserve() else {
            return;
        };
        let expected_status = if pin.receipt_status == "partial_success" {
            "PARTIAL"
        } else {
            "COMPLETE"
        };
        let Some((binding, copy)) =
            receiver.raw_snapshot_before_publication(finalize, pin.filename, |manifest| {
                manifest.provider_id.as_deref() == Some("health_connect")
                    && manifest.sha256 == pin.sha256
                    && manifest.byte_count == pin.byte_count
                    && manifest.logical_checksum_sha256.as_deref() == Some(pin.logical_sha256)
                    && manifest.snapshot_status.as_deref() == Some(expected_status)
            })
        else {
            return;
        };
        let reservation_bytes = self.raw_comparison_reservation_bytes(pin.byte_count);
        let cancellation = CancellationToken::new();
        let _cancel_on_drop = cancellation.clone().drop_guard();
        let compare = async {
            let (snapshot, _lease) =
                copy_snapshot(copy, reservation_bytes, deadline, &cancellation).await?;
            self.compare_raw_snapshot_stream(
                tokio::fs::File::from_std(snapshot),
                pin.byte_count,
                format,
                pin.sha256,
                Some(&binding),
                deadline,
                &cancellation,
            )
            .await
            .ok()
        };
        tokio::pin!(compare);
        let result = tokio::select! {
            result = &mut compare => result,
            () = receiver.wait_for_cancellation() => {
                cancellation.cancel();
                compare.await
            }
        };
        report(comparison_result(result.as_deref(), pin.logical_sha256));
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
        let Some((binding, copy)) = receiver.raw_snapshot_after_confirmation(receipt) else {
            permit.send(SyntheticRawSnapshotComparison::Unavailable);
            return;
        };
        let reservation_bytes = self.raw_comparison_reservation_bytes(pin.byte_count);
        let preview = Self {
            installation: self.installation.clone(),
            raw_snapshot_comparison: None,
            raw_snapshot_before_publication: None,
            #[cfg(test)]
            events: None,
            #[cfg(test)]
            deny_raw_snapshot_comparison_storage: false,
            #[cfg(test)]
            raw_comparison_events: None,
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
                let cancellation = CancellationToken::new();
                let _cancel_on_drop = cancellation.clone().drop_guard();
                let (snapshot, _lease) =
                    copy_snapshot(copy, reservation_bytes, deadline, &cancellation).await?;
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
            permit.send(comparison_result(
                result.as_deref(),
                expected_logical_sha256,
            ));
        });
    }
    fn raw_comparison_reservation_bytes(&self, byte_count: u64) -> u64 {
        #[cfg(test)]
        if self.deny_raw_snapshot_comparison_storage {
            return crate::limits::MAXIMUM_RETAINED_STORAGE_BYTES + 1;
        }
        byte_count
    }
}

fn comparison_result(observed: Option<&str>, expected: &str) -> SyntheticRawSnapshotComparison {
    if observed == Some(expected) {
        SyntheticRawSnapshotComparison::Matched
    } else {
        SyntheticRawSnapshotComparison::Unavailable
    }
}

fn synthetic_request_pin(request: &v2::ExportRequest) -> Option<(RawSnapshotFormat, SnapshotPin)> {
    if let Some((format, pin)) = super::kotlin_direct_raw::request_pin(request) {
        return Some((format, pin.into()));
    }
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
        (PARTIAL_JOB, v2::RawSnapshotScope::AllAuthorizedSupportedData) => partial_pin(*format),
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
        && provider_id == "health_connect")
        .then_some((*format, pin))
}

fn synthetic_receipt_pin(
    request: &v2::ExportRequest,
    receipt: &V2ArtifactReceipt,
) -> Option<(RawSnapshotFormat, SnapshotPin)> {
    let (format, pin) = synthetic_request_pin(request)?;
    (receipt.product_id == v2::ProductId::AndroidProviderNativeSnapshotV1
        && receipt.status == pin.receipt_status
        && receipt.byte_count == pin.byte_count
        && receipt.sha256 == pin.sha256
        && receipt.path.is_absolute()
        && receipt
            .path
            .ends_with(format!("{}/{}", request.job_id, pin.filename)))
    .then_some((format, pin))
}

async fn copy_snapshot(
    source: RawSnapshotCopySource,
    reservation_bytes: u64,
    deadline: Instant,
    cancellation: &CancellationToken,
) -> Option<(std::fs::File, StorageReservation)> {
    let copy_cancellation = cancellation.clone();
    let mut copy = tokio::task::spawn_blocking(move || {
        source.copy_to_reserved_file(deadline.into_std(), reservation_bytes, &copy_cancellation)
    });
    match until_preview_deadline(deadline, cancellation, async {
        (&mut copy)
            .await
            .map_err(|_| crate::ClientError::UnexpectedMessage)
    })
    .await
    {
        Ok(copied) => copied,
        Err(_) => {
            cancellation.cancel();
            copy.abort();
            let _ = tokio::time::timeout(Duration::from_secs(1), copy).await;
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v2_receiver::{
        kotlin_direct_raw_fixture, partial_raw_resume_fixture, raw_snapshot_fixture_with_format,
        selected_raw_resume_fixture,
    };
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn synthetic_raw_receipt_pins_identity_path_and_owned_bytes() {
        let now = chrono::Utc::now();
        for format in [RawSnapshotFormat::Json, RawSnapshotFormat::Ndjson] {
            for (expected_pin, fixture) in [
                (
                    snapshot_pin(format, false),
                    raw_snapshot_fixture_with_format(now, SOURCE, Uuid::nil(), JOB, format),
                ),
                (
                    snapshot_pin(format, true),
                    selected_raw_resume_fixture(now, SOURCE, Uuid::nil(), SELECTED_JOB, format),
                ),
                (
                    partial_pin(format),
                    partial_raw_resume_fixture(now, SOURCE, Uuid::nil(), PARTIAL_JOB, format),
                ),
                (
                    super::super::kotlin_direct_raw::pin(format).into(),
                    kotlin_direct_raw_fixture(
                        now,
                        SOURCE,
                        Uuid::nil(),
                        super::super::kotlin_direct_raw::JOB,
                        format,
                    ),
                ),
            ] {
                check_snapshot_pin(format, expected_pin, fixture);
            }
        }
    }

    #[test]
    fn kotlin_direct_comparison_refuses_a_crossed_request_date() {
        let mut fixture = kotlin_direct_raw_fixture(
            chrono::Utc::now(),
            SOURCE,
            Uuid::nil(),
            super::super::kotlin_direct_raw::JOB,
            RawSnapshotFormat::Json,
        );
        assert!(synthetic_request_pin(&fixture.request).is_some());
        fixture.request.date_selection = v2::DateSelection::Exact {
            start_date: "2026-07-01".into(),
            end_date: "2026-07-02".into(),
        };
        assert!(synthetic_request_pin(&fixture.request).is_none());
    }

    fn check_snapshot_pin(
        format: RawSnapshotFormat,
        pin: SnapshotPin,
        fixture: crate::v2_receiver::RawSnapshotFixture,
    ) {
        assert_eq!(
            fixture.manifest.logical_checksum_sha256.as_deref(),
            Some(pin.logical_sha256)
        );
        let temporary = tempfile::TempDir::new().unwrap();
        let directory = temporary.path().join(fixture.request.job_id.to_string());
        fs::create_dir(&directory).unwrap();
        let path = directory.join(pin.filename);
        fs::write(&path, &fixture.snapshot).unwrap();
        let mut receipt = V2ArtifactReceipt {
            path: path.clone(),
            byte_count: fixture.manifest.byte_count,
            sha256: fixture.manifest.sha256,
            status: pin.receipt_status.into(),
            product_id: v2::ProductId::AndroidProviderNativeSnapshotV1,
        };
        assert_eq!(
            synthetic_receipt_pin(&fixture.request, &receipt).map(|(format, _)| format),
            Some(format)
        );
        receipt.status = if pin.receipt_status == "success" {
            "partial_success"
        } else {
            "success"
        }
        .into();
        assert!(synthetic_receipt_pin(&fixture.request, &receipt).is_none());
        receipt.status = pin.receipt_status.into();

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
        let copy = || {
            RawSnapshotCopySource::published(
                temporary.path().to_owned(),
                path.clone(),
                pin.byte_count,
                pin.sha256.into(),
            )
            .unwrap()
            .copy_to_reserved_file(
                std::time::Instant::now() + Duration::from_secs(5),
                pin.byte_count,
                &CancellationToken::new(),
            )
        };
        let (mut held, _lease) = copy().unwrap();
        fs::write(&path, []).unwrap();
        let mut copied = Vec::new();
        std::io::Read::read_to_end(&mut held, &mut copied).unwrap();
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
        assert!(copy().is_none());
        fs::remove_file(&path).unwrap();
        symlink(&alias, &path).unwrap();
        assert!(copy().is_none());
        fs::remove_file(&path).unwrap();
        fs::write(&path, vec![0; fixture.snapshot.len()]).unwrap();
        assert!(copy().is_none());
    }
}
