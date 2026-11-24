//! Read-only comparison of one completed native MCP export result in a sealed preview.

use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_client::{ClientError, direct::PrivateAgentDataRunner};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use tokio::time::{Instant, timeout_at};
use tokio_util::sync::CancellationToken;

const MAXIMUM_RESULT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExportResultComparison {
    Skipped,
    Match,
    Mismatch,
    Unavailable,
}

/// Compare a completed result from the native LocalDirect session. The caller
/// supplies the negotiated Apps mode and retains custody of the native response.
/// This function cannot invoke an export or access its artifacts.
pub async fn compare_export_result(
    installation: &PrivateAgentDataRunner,
    operation: &str,
    apps: bool,
    native: &Value,
    cancellation: &CancellationToken,
) -> ExportResultComparison {
    use ExportResultComparison::{Match, Mismatch, Skipped, Unavailable};

    if cancellation.is_cancelled()
        || !matches!(
            operation,
            "healthmd_export_files"
                | "healthmd_export_raw"
                | "healthmd_export_job_status"
                | "healthmd_export_job_resume"
                | "healthmd_export_job_cancel"
        )
    {
        return Skipped;
    }
    let Some(receipt) = native.pointer("/content/0/text").and_then(Value::as_str) else {
        return Unavailable;
    };
    let Some(is_error) = native.get("isError").and_then(Value::as_bool) else {
        return Unavailable;
    };
    if native.pointer("/content/0/type").and_then(Value::as_str) != Some("text")
        || receipt.len() > MAXIMUM_RESULT_BYTES
    {
        return Unavailable;
    }
    let Ok(bytes) = serde_json::to_vec(native) else {
        return Unavailable;
    };
    if bytes.len() > MAXIMUM_RESULT_BYTES {
        return Unavailable;
    }
    let expected = json!({
        "resultBytes": bytes.len(),
        "resultSha256": format!("{:x}", Sha256::digest(&bytes)),
    });

    let mut child = match installation
        .start_cancellable(Instant::now() + Duration::from_secs(20), cancellation)
        .await
    {
        Ok(child) => child,
        Err(ClientError::WaitCancelled) => return Skipped,
        Err(_) => return Unavailable,
    };
    let deadline = Instant::now() + Duration::from_secs(10);
    let observed = tokio::select! {
        () = cancellation.cancelled() => None,
        result = timeout_at(deadline, async {
            child.send(json!({
                "version":1, "role":"mcp_export_result_replay", "operation":operation, "apps":apps,
                "isError":is_error, "receipt":STANDARD.encode(receipt),
            })).await?;
            child.receive().await
        }) => result.ok().and_then(Result::ok),
    };
    let Some(observed) = observed else {
        if child.terminate().await.is_err() {
            return Unavailable;
        }
        return if cancellation.is_cancelled() {
            Skipped
        } else {
            Unavailable
        };
    };
    match child.close_cancellable(deadline, cancellation).await {
        Ok(()) if cancellation.is_cancelled() => Skipped,
        Ok(()) if observed == expected => Match,
        Ok(()) => Mismatch,
        Err(ClientError::WaitCancelled) => Skipped,
        Err(_) => Unavailable,
    }
}

#[cfg(test)]
mod tests;
