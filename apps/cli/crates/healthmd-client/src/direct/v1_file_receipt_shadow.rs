use std::cell::RefCell;

use healthmd_protocol::models::TransferFinalAcknowledgement;
use serde_json::{Value, json};

use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::{ClientError, file_receiver::FileExportReceipt};

pub(super) struct FileReceiptShadow {
    pub(super) control: ControlShadow,
    pub(super) frame: RefCell<Option<Value>>,
}

tokio::task_local! {
    pub(super) static FILE_RECEIPT_SHADOW: FileReceiptShadow;
}

pub(crate) fn observe(project: impl FnOnce() -> Value) {
    let _ = FILE_RECEIPT_SHADOW.try_with(|shadow| {
        let frame = if shadow.control.runner.is_some() {
            json!({"version":1,"role":"direct_v1_file_receipt_compare","input":project()})
        } else {
            Value::Null
        };
        assert!(shadow.frame.replace(Some(frame)).is_none());
    });
}

pub(super) async fn compare_rejection(error: &ClientError) {
    compare(|| {
        matches!(error, ClientError::InvalidTransfer(_))
            .then(|| json!({"status":"invalid_transfer"}))
    })
    .await;
}

pub(super) async fn compare_file(receipt: &FileExportReceipt, ack: &TransferFinalAcknowledgement) {
    compare(|| {
        let mut result = json!({
            "status":"written","byteCount":ack.response_byte_count?.to_string(),
            "sha256":ack.response_sha256.as_ref()?,
        });
        if let Some(sidecar) = &receipt.payload.history_sidecar {
            result["sidecar"] = json!({
                "path":sidecar.relative_path,"byteCount":sidecar.byte_count.to_string(),"sha256":sidecar.sha256,
            });
        }
        Some(result)
    })
    .await;
}

async fn compare(expected: impl FnOnce() -> Option<Value>) {
    let Ok((runner, Some(frame))) =
        FILE_RECEIPT_SHADOW.try_with(|shadow| (shadow.control.runner.clone(), shadow.frame.take()))
    else {
        return;
    };
    let verdict = match expected() {
        Some(expected) if !frame.is_null() => replay_with(runner, vec![frame], expected).await,
        _ => Verdict::Unavailable,
    };
    FILE_RECEIPT_SHADOW.with(|shadow| shadow.control.verdicts.borrow_mut().push(verdict));
}
