#[cfg(test)]
use std::cell::RefCell;

use healthmd_protocol::models::TransferFinalAcknowledgement;
use serde_json::{Value, json};

use super::v1_receive_qualification::with_artifact;
#[cfg(test)]
use super::v3_query_shadow::{ControlShadow, Verdict, replay_with};
use crate::{ClientError, file_receiver::FileExportReceipt};

#[cfg(test)]
pub(super) struct FileReceiptShadow {
    pub(super) control: ControlShadow,
    pub(super) frame: RefCell<Option<Value>>,
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static FILE_RECEIPT_SHADOW: FileReceiptShadow;
}

pub(crate) fn observe(project: impl FnOnce() -> Value) {
    let mut project = Some(project);
    if with_artifact(|artifact| {
        let frame = json!({"version":1,"role":"direct_v1_file_receipt_compare",
                           "input":project.take().unwrap()()});
        assert!(artifact.file.replace(Some(frame)).is_none());
    }) {
        return;
    }
    #[cfg(test)]
    let _ = FILE_RECEIPT_SHADOW.try_with(|shadow| {
        let frame = if shadow.control.runner.is_some() {
            json!({"version":1,"role":"direct_v1_file_receipt_compare","input":project.take().unwrap()()})
        } else {
            Value::Null
        };
        assert!(shadow.frame.replace(Some(frame)).is_none());
    });
}

fn expected(receipt: &FileExportReceipt, ack: &TransferFinalAcknowledgement) -> Option<Value> {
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
}

#[cfg(unix)]
pub(super) fn comparison(
    artifact: super::v1_receive_qualification::ArtifactObservation,
    result: &Result<FileExportReceipt, ClientError>,
    request: &healthmd_protocol::models::TransferFinalize,
) -> Option<(Vec<Value>, Value)> {
    let frame = artifact.file.into_inner()?;
    let outcome = match result {
        Ok(receipt) => expected(
            receipt,
            &crate::file_receiver::FileReceiver::final_acknowledgement(request, receipt),
        )?,
        Err(ClientError::InvalidTransfer(_)) => json!({"status":"invalid_transfer"}),
        Err(_) => return None,
    };
    Some((vec![frame], outcome))
}

#[cfg(test)]
pub(super) async fn compare_rejection(error: &ClientError) {
    compare(|| {
        matches!(error, ClientError::InvalidTransfer(_))
            .then(|| json!({"status":"invalid_transfer"}))
    })
    .await;
}

#[cfg(test)]
pub(super) async fn compare_file(receipt: &FileExportReceipt, ack: &TransferFinalAcknowledgement) {
    compare(|| expected(receipt, ack)).await;
}

#[cfg(test)]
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
