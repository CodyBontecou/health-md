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

use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::ClientError;

pub(super) struct ProgressShadow {
    pub(super) control: ControlShadow,
    pub(super) frame: RefCell<Option<Value>>,
    pub(super) append: RefCell<Option<Value>>,
}

tokio::task_local! {
    pub(super) static PROGRESS_SHADOW: ProgressShadow;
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
    let _ = PROGRESS_SHADOW.try_with(|shadow| {
        let frame = json!({
            "version": 1, "role": "direct_v1_partition_progress_compare", "mode": mode,
            "kind": "append", "pending": snapshot(),
            "chunk": {
                "transferID": chunk.transfer_id, "sequence": chunk.sequence.to_string(),
                "sha256": chunk.sha256, "payload": STANDARD.encode(&chunk.data),
            },
        });
        assert!(shadow.frame.replace(Some(frame)).is_none());
    });
}

pub(crate) fn observe_append(next_sequence: i64, received_bytes: i64, data: &[u8]) {
    let _ = PROGRESS_SHADOW.try_with(|shadow| {
        let append = json!({
            "cursor": {"nextSequence": next_sequence.to_string(), "receivedBytes": received_bytes.to_string()},
            "appendBytes": data.len(), "appendSHA256": sha256_hex(data),
        });
        assert!(shadow.append.replace(Some(append)).is_none());
    });
}

pub(crate) fn observe_complete(
    mode: &str,
    snapshot: impl FnOnce() -> Option<Value>,
    complete: &TransferPartitionComplete,
) {
    let _ = PROGRESS_SHADOW.try_with(|shadow| {
        let mut completion = json!(complete);
        completion["partitionIndex"] = json!(complete.partition_index.to_string());
        let frame = json!({
            "version": 1, "role": "direct_v1_partition_progress_compare", "mode": mode,
            "kind": "complete", "pending": snapshot(), "completion": completion, "spool": null,
        });
        assert!(shadow.frame.replace(Some(frame)).is_none());
    });
}

pub(crate) fn observe_spool(result: &Result<(i64, String), ClientError>) {
    let _ = PROGRESS_SHADOW.try_with(|shadow| {
        let mut frame = shadow.frame.borrow_mut();
        frame.as_mut().unwrap()["spool"] = match result {
            Ok((length, digest)) => json!({"byteCount": length.to_string(), "sha256": digest}),
            Err(_) => json!("storage_error"),
        };
    });
}

pub(super) async fn compare_chunk(native: &Result<TransferChunkAcknowledgement, ClientError>) {
    let Ok(append) = PROGRESS_SHADOW.try_with(|shadow| shadow.append.take()) else {
        return;
    };
    let expected = match native {
        Ok(ack) => {
            let mut result = append.unwrap();
            let mut acknowledgement = json!(ack);
            acknowledgement["sequence"] = json!(ack.sequence.to_string());
            result["acknowledgement"] = acknowledgement;
            result["status"] = json!("append");
            Some(result)
        }
        Err(ClientError::InvalidTransfer(_)) => Some(json!({"status": "invalid_transfer"})),
        _ => None,
    };
    compare(expected).await;
}

pub(super) async fn compare_completion(
    native: &Result<TransferPartitionAcknowledgement, ClientError>,
) {
    let Ok(storage_failed) = PROGRESS_SHADOW.try_with(|shadow| {
        shadow
            .frame
            .borrow()
            .as_ref()
            .is_some_and(|frame| frame["spool"] == "storage_error")
    }) else {
        return;
    };
    let expected = match native {
        Ok(ack) => {
            let mut acknowledgement = json!(ack);
            acknowledgement["partitionIndex"] = json!(ack.partition_index.to_string());
            Some(json!({"status": "commit", "acknowledgement": acknowledgement}))
        }
        Err(ClientError::InvalidTransfer(_)) => Some(json!({"status": "invalid_transfer"})),
        Err(_) if storage_failed => Some(json!({"status": "storage_error"})),
        _ => None,
    };
    compare(expected).await;
}

async fn compare(expected: Option<Value>) {
    let (runner, frame) = PROGRESS_SHADOW
        .with(|shadow| (shadow.control.runner.clone(), shadow.frame.take().unwrap()));
    let verdict = match expected {
        Some(expected) => replay_with(runner, vec![frame], expected).await,
        None => Verdict::Unavailable,
    };
    PROGRESS_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
