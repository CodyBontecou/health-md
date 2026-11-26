use healthmd_protocol::models::{ExportFailure, ExportProgress};
use serde_json::{Value, json};

use crate::job::JobRecord;

pub(super) fn progress(event: &ExportProgress) -> Value {
    json!({
        "kind":"progress","jobID":event.job_id,"processedDays":event.processed_days.to_string(),
        "totalDays":event.total_days.to_string(),"committedPartitions":event.committed_partitions.to_string(),
        "committedBytes":event.committed_bytes.to_string(),"message":event.message,
    })
}

pub(super) fn rejection(event: &ExportFailure) -> Value {
    json!({"kind":"rejection","jobID":event.job_id,"reason":event.reason,"message":event.message})
}

pub(super) fn record(record: &JobRecord) -> Value {
    json!({
        "processedDays":record.processed_days.to_string(),"totalDays":record.total_days.map(|days| days.to_string()),
        "committedPartitions":record.committed_partitions.to_string(),"committedBytes":record.committed_bytes.to_string(),
    })
}

pub(super) fn updated_progress(job: &JobRecord) -> Value {
    let mut expected = record(job);
    expected["action"] = json!("update_progress");
    expected["state"] = json!(job.state);
    expected["message"] = json!(job.message);
    expected
}

pub(super) fn rejected(record: &JobRecord) -> Value {
    let failure = record.failure.as_ref().unwrap();
    json!({"action":"reject","state":record.state,"message":record.message,
        "failure":{"jobID":failure.job_id,"reason":failure.reason,"message":failure.message}})
}
