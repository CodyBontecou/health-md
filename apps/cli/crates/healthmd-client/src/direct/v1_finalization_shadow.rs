use std::cell::RefCell;

use healthmd_protocol::models::{
    ExportOutcome, TransferFinalAcknowledgement, TransferFinalize, TransferPartition,
    TransferSession,
};
use serde_json::{Value, json};

use super::v1_receive_qualification::{Observation, with_installed};

#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::{ClientError, file_receiver::FileExportReceipt, raw_receiver::RawReceiveArtifact};

#[cfg(test)]
pub(super) struct FinalizationShadow {
    pub(super) control: ControlShadow,
    pub(super) frame: RefCell<Option<Observation>>,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static FINALIZATION_SHADOW: FinalizationShadow;
}

fn with_frame(f: impl FnOnce(&RefCell<Option<Observation>>)) {
    let mut f = Some(f);
    if with_installed(|pending| f.take().unwrap()(pending)) {
        return;
    }
    #[cfg(test)]
    let _ = FINALIZATION_SHADOW.try_with(|shadow| f.take().unwrap()(&shadow.frame));
}

pub(crate) fn journal(
    session: &TransferSession,
    partitions: &[TransferPartition],
    dates: Option<&[String]>,
) -> Value {
    let mut projection = json!({
        "mode": if dates.is_some() {"file"} else {"raw"},
        "sessionID": session.session_id, "jobID": session.job_id,
        "requestFingerprint": session.request_fingerprint,
        "partitionByteCounts": partitions.iter().map(|part| part.byte_count.to_string()).collect::<Vec<_>>(),
    });
    if let Some(last) = partitions.last() {
        projection["finalPartitionSHA256"] = json!(last.sha256);
    }
    if let Some(dates) = dates {
        projection["resolvedDates"] = json!(dates);
        projection["historyPathConflict"] = json!(false);
    }
    projection
}

pub(crate) fn observe(request: &TransferFinalize, snapshot: impl FnOnce() -> Option<Value>) {
    with_frame(|pending| {
        let mut projection = json!(request);
        projection["totalPartitions"] = json!(request.total_partitions.to_string());
        projection["totalBytes"] = json!(request.total_bytes.to_string());
        if let Some(outcome) = &request.outcome {
            projection["outcome"] = outcome_projection(outcome);
        }
        let frame = json!({
            "version":1, "role":"direct_v1_finalization_compare",
            "journal":snapshot(), "request":projection, "inspection":null, "durable":null,
        });
        assert!(
            pending
                .replace(Some(Observation::new(Some(frame))))
                .is_none()
        );
    });
}

fn outcome_projection(outcome: &ExportOutcome) -> Value {
    json!({
        "status":outcome.status, "successCount":outcome.success_count.to_string(),
        "totalCount":outcome.total_count.to_string(), "failedDateIdentifiers":outcome.failed_date_identifiers,
    })
}

pub(crate) fn observe_history_conflict() {
    with_frame(|pending| {
        if let Some(frame) = pending
            .borrow_mut()
            .as_mut()
            .and_then(|observed| observed.frame.as_mut())
        {
            frame["journal"]["historyPathConflict"] = json!(true);
        }
    });
}

pub(crate) fn observe_inspection<T>(result: &Result<T, ClientError>) {
    with_frame(|pending| {
        if let Some(frame) = pending
            .borrow_mut()
            .as_mut()
            .and_then(|observed| observed.frame.as_mut())
        {
            frame["inspection"] = json!(match result {
                Ok(_) => "verified",
                Err(ClientError::InvalidTransfer(_)) => "invalid_transfer",
                Err(_) => "storage_error",
            });
        }
    });
}

pub(super) fn rejection(frame: Value, error: &ClientError) -> Option<(Value, Value)> {
    let expected = match error {
        ClientError::InvalidTransfer(_) => json!({"status":"invalid_transfer"}),
        _ if frame["inspection"] == "storage_error" => json!({"status":"storage_error"}),
        _ => return None,
    };
    Some((frame, expected))
}

pub(super) fn raw(
    mut frame: Value,
    artifact: &RawReceiveArtifact,
    ack: &TransferFinalAcknowledgement,
) -> (Value, Value) {
    frame["durable"] =
        json!({"mode":"raw","byteCount":artifact.byte_count.to_string(),"sha256":artifact.sha256});
    let expected = json!({"status":"assemble_raw","acknowledgement":ack_projection(ack)});
    (frame, expected)
}

pub(super) fn file(
    mut frame: Value,
    receipt: &FileExportReceipt,
    ack: &TransferFinalAcknowledgement,
) -> (Value, Value) {
    frame["durable"] = json!({
        "mode":"file", "byteCount":receipt.response_byte_count.to_string(), "sha256":receipt.response_sha256,
        "skippedNotes":!receipt.payload.skipped_relative_paths.is_empty(),
    });
    let payload = &receipt.payload;
    let expected = json!({
        "status":"commit_files", "acknowledgement":ack_projection(ack),
        "outcome":{
            "status":payload.status,"successCount":payload.success_count.to_string(),
            "totalCount":payload.total_count.to_string(),"failedDateIdentifiers":payload.failed_date_identifiers,
        },
    });
    (frame, expected)
}

#[cfg(test)]
pub(super) async fn compare_rejection(error: &ClientError) {
    compare(|frame| rejection(frame, error)).await;
}

#[cfg(test)]
pub(super) async fn compare_raw(artifact: &RawReceiveArtifact, ack: &TransferFinalAcknowledgement) {
    compare(|frame| Some(raw(frame, artifact, ack))).await;
}

#[cfg(test)]
pub(super) async fn compare_file(receipt: &FileExportReceipt, ack: &TransferFinalAcknowledgement) {
    compare(|frame| Some(file(frame, receipt, ack))).await;
}

fn ack_projection(ack: &TransferFinalAcknowledgement) -> Value {
    let mut projection = json!(ack);
    projection["totalPartitions"] = json!(ack.total_partitions.to_string());
    projection["totalBytes"] = json!(ack.total_bytes.to_string());
    if let Some(bytes) = ack.response_byte_count {
        projection["responseByteCount"] = json!(bytes.to_string());
    }
    projection
}

#[cfg(test)]
async fn compare(project: impl FnOnce(Value) -> Option<(Value, Value)>) {
    let Ok((runner, observation)) =
        FINALIZATION_SHADOW.try_with(|shadow| (shadow.control.runner.clone(), shadow.frame.take()))
    else {
        return;
    };
    let verdict = match observation
        .and_then(|observed| observed.frame)
        .and_then(project)
    {
        Some((frame, expected)) => replay_with(runner, vec![frame], expected).await,
        None => Verdict::Unavailable,
    };
    FINALIZATION_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
