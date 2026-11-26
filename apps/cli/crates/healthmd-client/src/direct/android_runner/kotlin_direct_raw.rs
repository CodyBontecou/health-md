use healthmd_protocol::v2::{self, RawSnapshotFormat};
use uuid::Uuid;

pub(super) const JOB: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abcf4);
const SOURCE: Uuid = Uuid::from_u128(0x01234567_89ab_4cde_8012_3456789abced);
pub(super) const LOGICAL_SHA256: &str =
    "3179e6a82aaed32a543e10c08e4f16144499a3bcdd3dc9e8276396a8a269ac47";

pub(super) struct Pin {
    pub(super) filename: &'static str,
    pub(super) byte_count: u64,
    pub(super) sha256: &'static str,
}

pub(super) fn pin(format: RawSnapshotFormat) -> Pin {
    match format {
        RawSnapshotFormat::Json => Pin {
            filename: "android-raw-snapshot.json",
            byte_count: 19_984,
            sha256: "c31e5c89c607a572310cde42e0a302a858da513e217306c225353a5b1192a830",
        },
        RawSnapshotFormat::Ndjson => Pin {
            filename: "android-raw-snapshot.ndjson",
            byte_count: 20_077,
            sha256: "c1a620646617af4bd2138064c257ebf07bc7cfc2a1f1eeb0f4e1b50bbd311a66",
        },
    }
}

pub(super) fn request_pin(request: &v2::ExportRequest) -> Option<(RawSnapshotFormat, Pin)> {
    let v2::ExportProduct::AndroidProviderNativeSnapshotV1 {
        provider_id,
        format,
        scope:
            v2::RawSnapshotScope::SelectedRecordTypes {
                selected_metric_ids,
            },
        include_exercise_routes: false,
    } = &request.product
    else {
        return None;
    };
    (request.job_id == JOB
        && request.source_installation_id == SOURCE
        && request.destination.is_none()
        && provider_id == "health_connect"
        && selected_metric_ids.as_slice() == ["steps", "weight"]
        && matches!(&request.date_selection, v2::DateSelection::Exact { start_date, end_date }
            if start_date == "2026-07-01" && end_date == "2026-07-01"))
    .then(|| (*format, pin(*format)))
}
