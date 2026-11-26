use super::*;
use crate::direct::v1_export_control_projection as project;
use chrono::Timelike as _;
use healthmd_protocol::models::ExportProgress;
use serde_json::{Value, json};
use tempfile::TempDir;

#[test]
fn synthetic_direct_v1_export_control_oracle() {
    let temporary = TempDir::new().unwrap();
    let jobs = JobStore::new(StorageLayout {
        root: temporary.path().join("state"),
    })
    .unwrap();
    let mut record = progress_test_record();
    record.request.created_at = record.request.created_at.with_nanosecond(0).unwrap();
    let id = record.request.job_id;
    let base = ExportProgress {
        job_id: id,
        processed_days: 1,
        total_days: 2,
        current_date: None,
        committed_partitions: 0,
        committed_bytes: 0,
        message: "synthetic progress".into(),
    };
    let mut rows = Vec::new();
    for (name, expected) in [
        ("preparing", "update_progress"),
        ("leading-peer", "update_progress"),
        ("lagging-peer", "update_progress"),
        ("durable-local-frontier", "update_progress"),
        ("reported-bytes-only", "update_progress"),
        ("ignored-date", "update_progress"),
        ("byte-and-partition-limit", "update_progress"),
        ("maximum-days", "update_progress"),
        ("zero-days", "update_progress"),
        ("multibyte-message-limit", "update_progress"),
        ("space-message", "update_progress"),
        ("mismatched-total", "unexpected_message"),
        ("processed-beyond-total", "unexpected_message"),
        ("negative-processed", "unexpected_message"),
        ("negative-total", "unexpected_message"),
        ("days-over-limit", "unexpected_message"),
        ("partitions-over-limit", "unexpected_message"),
        ("negative-partitions", "unexpected_message"),
        ("bytes-over-limit", "unexpected_message"),
        ("negative-bytes", "unexpected_message"),
        ("wrong-job", "unexpected_message"),
        ("empty-message", "unexpected_message"),
        ("multibyte-message-over-limit", "unexpected_message"),
        ("ascii-control", "unexpected_message"),
        ("c1-control", "unexpected_message"),
    ] {
        let mut saved = record.clone();
        let mut event = base.clone();
        match name {
            "preparing" => (),
            "leading-peer" => {
                event.committed_partitions = 4;
                event.committed_bytes = 512;
            }
            "lagging-peer" => {
                saved.processed_days = 2;
                saved.total_days = Some(2);
            }
            "durable-local-frontier" => {
                saved.committed_partitions = 3;
                saved.committed_bytes = 128;
            }
            "reported-bytes-only" => event.committed_bytes = 1,
            "ignored-date" => event.current_date = Some("not a date".into()),
            "byte-and-partition-limit" => {
                event.committed_partitions = i64::try_from(MAXIMUM_PARTITIONS_PER_JOB).unwrap();
                event.committed_bytes = i64::try_from(MAXIMUM_JOB_BYTES).unwrap();
            }
            "maximum-days" => event.total_days = i64::try_from(MAXIMUM_DATES_PER_JOB).unwrap(),
            "zero-days" => {
                event.total_days = 0;
                event.processed_days = 0;
            }
            "multibyte-message-limit" => event.message = "é".repeat(256),
            "space-message" => event.message = " ".into(),
            "mismatched-total" => saved.total_days = Some(3),
            "processed-beyond-total" => event.processed_days = 3,
            "negative-processed" => event.processed_days = -1,
            "negative-total" => event.total_days = -1,
            "days-over-limit" => {
                event.total_days = i64::try_from(MAXIMUM_DATES_PER_JOB + 1).unwrap()
            }
            "partitions-over-limit" => {
                event.committed_partitions = i64::try_from(MAXIMUM_PARTITIONS_PER_JOB + 1).unwrap()
            }
            "negative-partitions" => event.committed_partitions = -1,
            "bytes-over-limit" => {
                event.committed_bytes = i64::try_from(MAXIMUM_JOB_BYTES + 1).unwrap()
            }
            "negative-bytes" => event.committed_bytes = -1,
            "wrong-job" => event.job_id = SwiftUuid(Uuid::nil()),
            "empty-message" => event.message.clear(),
            "multibyte-message-over-limit" => event.message = format!("{}a", "é".repeat(256)),
            "ascii-control" => event.message = "line\nbreak".into(),
            "c1-control" => event.message = "control\u{0085}".into(),
            _ => unreachable!(),
        }
        jobs.save(&saved).unwrap();
        let before = jobs.load(id.0).unwrap();
        let result = record_ios_progress(&jobs, id, &event);
        let after = jobs.load(id.0).unwrap();
        let preview = match result {
            Ok(()) => {
                assert_eq!(
                    (after.committed_partitions, after.committed_bytes),
                    (before.committed_partitions, before.committed_bytes)
                );
                project::updated_progress(&after)
            }
            Err(ClientError::UnexpectedMessage) => {
                assert_eq!(after, before);
                json!({"action":"unexpected_message"})
            }
            other => panic!("synthetic progress {name}: {other:?}"),
        };
        assert_eq!(preview["action"], expected, "{name}");
        rows.push(json!({"name":name,"jobID":id,"event":project::progress(&event),"record":project::record(&before),"expected":preview}));
    }

    use ExportFailureReason as Reason;
    for (name, peer_job, reason, message, expected) in [
        (
            "unsupported",
            Some(id),
            Reason::UnsupportedPeer,
            "synthetic diagnostic",
            "reject",
        ),
        (
            "invalid-request",
            Some(id),
            Reason::InvalidRequest,
            "synthetic diagnostic",
            "reject",
        ),
        (
            "unavailable",
            None,
            Reason::HealthKitUnavailable,
            "synthetic diagnostic",
            "reject",
        ),
        (
            "unauthorized",
            None,
            Reason::HealthKitNotAuthorized,
            "synthetic diagnostic",
            "reject",
        ),
        (
            "protected",
            Some(id),
            Reason::ProtectedDataUnavailable,
            "synthetic diagnostic",
            "reject",
        ),
        (
            "limit",
            Some(id),
            Reason::ExportLimitReached,
            "synthetic diagnostic",
            "reject",
        ),
        (
            "in-progress",
            Some(id),
            Reason::RequestInProgress,
            "synthetic diagnostic",
            "reject",
        ),
        (
            "cancelled",
            Some(id),
            Reason::Cancelled,
            "synthetic diagnostic",
            "reject",
        ),
        (
            "internal",
            Some(id),
            Reason::InternalFailure,
            "synthetic diagnostic",
            "reject",
        ),
        (
            "wrong-rejection-job",
            Some(SwiftUuid(Uuid::nil())),
            Reason::Cancelled,
            "synthetic diagnostic",
            "unexpected_message",
        ),
        (
            "empty-rejection",
            None,
            Reason::InternalFailure,
            "",
            "unexpected_message",
        ),
        (
            "controlled-rejection",
            Some(id),
            Reason::InternalFailure,
            "synthetic\tbad",
            "unexpected_message",
        ),
    ] {
        jobs.save(&record).unwrap();
        let before = jobs.load(id.0).unwrap();
        let event = ExportFailure {
            job_id: peer_job,
            reason,
            message: message.into(),
        };
        let result = record_ios_rejection(&jobs, id, event.clone());
        let after = jobs.load(id.0).unwrap();
        let preview = match result {
            Ok(()) => {
                let snapshot = project::rejected(&after);
                assert_ne!(snapshot["message"], event.message);
                assert_eq!(snapshot["message"], snapshot["failure"]["message"]);
                snapshot
            }
            Err(ClientError::UnexpectedMessage) => {
                assert_eq!(after, before);
                json!({"action":"unexpected_message"})
            }
            other => panic!("synthetic rejection {name}: {other:?}"),
        };
        assert_eq!(preview["action"], expected, "{name}");
        rows.push(json!({"name":name,"jobID":id,"event":project::rejection(&event),"record":Value::Null,"expected":preview}));
    }
    assert_eq!(rows.len(), 37);
    if let Some(path) = std::env::var_os("HEALTHMD_TEST_DIRECT_V1_EXPORT_CONTROL_ORACLE") {
        std::fs::write(path, serde_json::to_vec(&rows).unwrap()).unwrap();
    }
}
