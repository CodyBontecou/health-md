use std::cell::RefCell;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_protocol::{
    models::{
        TransferChunk, TransferChunkAcknowledgement, TransferPartition,
        TransferPartitionAcknowledgement, TransferPartitionComplete, TransferSession,
    },
    transfer::sha256_hex,
};
use serde_json::{Value, json};

use super::v1_receive_qualification::{Observation, with_installed};

#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::ClientError;

#[cfg(test)]
pub(super) struct ProgressShadow {
    pub(super) control: ControlShadow,
    pub(super) observation: RefCell<Option<Observation>>,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static PROGRESS_SHADOW: ProgressShadow;
}

fn with_observation(f: impl FnOnce(&RefCell<Option<Observation>>)) {
    let mut f = Some(f);
    if with_installed(|pending| f.take().unwrap()(pending)) {
        return;
    }
    #[cfg(test)]
    let _ = PROGRESS_SHADOW.try_with(|shadow| f.take().unwrap()(&shadow.observation));
}

pub(crate) fn pending(
    session: &TransferSession,
    partition: &TransferPartition,
    next_sequence: i64,
    received_bytes: i64,
) -> Value {
    json!({
        "sessionID": session.session_id, "jobID": session.job_id,
        "partition": {
            "index": partition.index.to_string(), "transferID": partition.transfer_id,
            "sha256": partition.sha256, "byteCount": partition.byte_count.to_string(),
            "chunkCount": partition.chunk_count.to_string(),
        },
        "nextSequence": next_sequence.to_string(), "receivedBytes": received_bytes.to_string(),
    })
}

pub(crate) fn observe_chunk(
    mode: &str,
    snapshot: impl FnOnce() -> Option<Value>,
    chunk: &TransferChunk,
) {
    with_observation(|pending| {
        let frame = json!({
            "version": 1, "role": "direct_v1_partition_progress_compare", "mode": mode,
            "kind": "append", "pending": snapshot(),
            "chunk": {
                "transferID": chunk.transfer_id, "sequence": chunk.sequence.to_string(),
                "sha256": chunk.sha256, "payload": STANDARD.encode(&chunk.data),
            },
        });
        assert!(
            pending
                .replace(Some(Observation::new(Some(frame))))
                .is_none()
        );
    });
}

pub(crate) fn observe_append(next_sequence: i64, received_bytes: i64, data: &[u8]) {
    with_observation(|pending| {
        let append = json!({
            "cursor": {"nextSequence": next_sequence.to_string(), "receivedBytes": received_bytes.to_string()},
            "appendBytes": data.len(), "appendSHA256": sha256_hex(data),
        });
        if let Some(observed) = pending.borrow_mut().as_mut() {
            observed.expected = Some(append);
        }
    });
}

pub(crate) fn observe_complete(
    mode: &str,
    snapshot: impl FnOnce() -> Option<Value>,
    complete: &TransferPartitionComplete,
) {
    with_observation(|pending| {
        let mut completion = json!(complete);
        completion["partitionIndex"] = json!(complete.partition_index.to_string());
        let frame = json!({
            "version": 1, "role": "direct_v1_partition_progress_compare", "mode": mode,
            "kind": "complete", "pending": snapshot(), "completion": completion, "spool": null,
        });
        assert!(
            pending
                .replace(Some(Observation::new(Some(frame))))
                .is_none()
        );
    });
}

pub(crate) fn observe_spool(result: &Result<(i64, String), ClientError>) {
    with_observation(|pending| {
        if let Some(frame) = pending
            .borrow_mut()
            .as_mut()
            .and_then(|observed| observed.frame.as_mut())
        {
            frame["spool"] = match result {
                Ok((length, digest)) => json!({"byteCount": length.to_string(), "sha256": digest}),
                Err(_) => json!("storage_error"),
            };
        }
    });
}

pub(super) fn chunk_comparison(
    observed: Observation,
    native: &Result<TransferChunkAcknowledgement, ClientError>,
) -> Option<(Value, Value)> {
    let expected = match native {
        Ok(ack) => {
            let mut result = observed.expected?;
            let mut acknowledgement = json!(ack);
            acknowledgement["sequence"] = json!(ack.sequence.to_string());
            result["acknowledgement"] = acknowledgement;
            result["status"] = json!("append");
            result
        }
        Err(ClientError::InvalidTransfer(_)) => json!({"status": "invalid_transfer"}),
        _ => return None,
    };
    Some((observed.frame?, expected))
}

pub(super) fn completion_comparison(
    observed: Observation,
    native: &Result<TransferPartitionAcknowledgement, ClientError>,
) -> Option<(Value, Value)> {
    let frame = observed.frame?;
    let expected = match native {
        Ok(ack) => {
            let mut acknowledgement = json!(ack);
            acknowledgement["partitionIndex"] = json!(ack.partition_index.to_string());
            json!({"status": "commit", "acknowledgement": acknowledgement})
        }
        Err(ClientError::InvalidTransfer(_)) => json!({"status": "invalid_transfer"}),
        Err(_) if frame["spool"] == "storage_error" => json!({"status": "storage_error"}),
        _ => return None,
    };
    Some((frame, expected))
}

#[cfg(test)]
pub(super) async fn compare_chunk(native: &Result<TransferChunkAcknowledgement, ClientError>) {
    compare(|observed| chunk_comparison(observed, native)).await;
}

#[cfg(test)]
pub(super) async fn compare_completion(
    native: &Result<TransferPartitionAcknowledgement, ClientError>,
) {
    compare(|observed| completion_comparison(observed, native)).await;
}

#[cfg(test)]
async fn compare(project: impl FnOnce(Observation) -> Option<(Value, Value)>) {
    let Ok((runner, observed)) = PROGRESS_SHADOW
        .try_with(|shadow| (shadow.control.runner.clone(), shadow.observation.take()))
    else {
        return;
    };
    let verdict = match observed.and_then(project) {
        Some((frame, expected)) => replay_with(runner, vec![frame], expected).await,
        None => Verdict::Unavailable,
    };
    PROGRESS_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
