//! Read-only comparison of completed native MCP results in a sealed preview.

use std::{future::Future, time::Duration};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_client::ClientError;
#[cfg(unix)]
#[doc(hidden)]
pub use healthmd_client::direct::PrivateAgentDataRunner as ExportResultInstallation;
#[cfg(all(windows, target_arch = "x86_64"))]
#[doc(hidden)]
pub use healthmd_client::direct::PrivateExportResultRunner as ExportResultInstallation;
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
#[cfg(unix)]
use tokio::time::timeout_at;
use tokio::{sync::mpsc, time::Instant};
use tokio_util::sync::CancellationToken;

use crate::mcp::{FrozenQueryResult, StdioResultKind, StdioResultObservation, StdioResultObserver};

const MAXIMUM_RESULT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ResultComparison {
    Skipped,
    Match,
    Mismatch,
    Unavailable,
}

pub use ResultComparison as ExportResultComparison;

/// Compare a completed result from the native LocalDirect session. The caller
/// supplies the negotiated Apps mode and retains custody of the native response.
/// This function cannot invoke an export or access its artifacts.
pub async fn compare_export_result(
    installation: &ExportResultInstallation,
    operation: &str,
    apps: bool,
    native: &Value,
    cancellation: &CancellationToken,
) -> ExportResultComparison {
    if crate::mcp::export_operation(operation).is_none() {
        return ResultComparison::Skipped;
    }
    compare_result(
        installation,
        StdioResultKind::Export,
        operation,
        apps,
        native,
        cancellation,
    )
    .await
}

async fn compare_result(
    installation: &ExportResultInstallation,
    kind: StdioResultKind,
    operation: &str,
    apps: bool,
    native: &Value,
    cancellation: &CancellationToken,
) -> ResultComparison {
    use ResultComparison::{Match, Mismatch, Skipped, Unavailable};

    if cancellation.is_cancelled() {
        return Skipped;
    }
    let Some(receipt) = native.pointer("/content/0/text").and_then(Value::as_str) else {
        return Unavailable;
    };
    if native.get("isError").and_then(Value::as_bool).is_none()
        || native.pointer("/content/0/type").and_then(Value::as_str) != Some("text")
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

    let role = match kind {
        StdioResultKind::Export => "mcp_export_result_replay",
        #[cfg(unix)]
        StdioResultKind::Query => "mcp_query_result_replay",
    };
    let frame = json!({
        "version":2, "role":role, "operation":operation, "apps":apps,
        "receipt":STANDARD.encode(receipt),
    });
    let observed = replay(installation, frame, cancellation).await;
    // An opaque query value can carry either native outcome. Compare its presentation
    // with the legacy frame only when the sealed presenter explicitly requests it.
    #[cfg(unix)]
    let observed = match observed {
        Ok(value)
            if matches!(kind, StdioResultKind::Query)
                && value == json!({"requiresLegacyQueryVerdict": true})
                && !cancellation.is_cancelled() =>
        {
            replay(
                installation,
                json!({
                    "version":1, "role":role, "operation":operation, "apps":apps,
                    "receipt":STANDARD.encode(receipt), "isError":native["isError"],
                }),
                cancellation,
            )
            .await
        }
        result => result,
    };
    match observed {
        Ok(_) if cancellation.is_cancelled() => Skipped,
        Ok(observed) if observed == expected => Match,
        Ok(_) => Mismatch,
        Err(ClientError::WaitCancelled) => Skipped,
        Err(_) => Unavailable,
    }
}

#[cfg(unix)]
pub(crate) async fn replay(
    installation: &ExportResultInstallation,
    frame: Value,
    cancellation: &CancellationToken,
) -> Result<Value, ClientError> {
    let mut child = installation
        .start_cancellable(Instant::now() + Duration::from_secs(20), cancellation)
        .await?;
    let deadline = Instant::now() + Duration::from_secs(10);
    let observed = tokio::select! {
        biased;
        () = cancellation.cancelled() => Err(ClientError::WaitCancelled),
        result = timeout_at(deadline, async {
            child.send(frame).await?;
            child.receive().await
        }) => result.unwrap_or(Err(ClientError::TimedOut)),
    };
    match observed {
        Ok(value) => {
            child.close_cancellable(deadline, cancellation).await?;
            Ok(value)
        }
        Err(error) => {
            child.terminate().await?;
            Err(error)
        }
    }
}

#[cfg(all(windows, target_arch = "x86_64"))]
async fn replay(
    installation: &ExportResultInstallation,
    frame: Value,
    cancellation: &CancellationToken,
) -> Result<Value, ClientError> {
    installation
        .replay(
            frame,
            Instant::now() + Duration::from_secs(20),
            Duration::from_secs(10),
            cancellation,
        )
        .await
}

/// Keep one comparison active and one queued. Closing stdio cancels the worker
/// and waits for the attested child to be reaped.
pub(crate) async fn observe_stdio<F: Future<Output = ()>>(
    installation: ExportResultInstallation,
    kind: StdioResultKind,
    witnesses: Option<&'static [FrozenQueryResult]>,
    report: mpsc::Sender<ResultComparison>,
    serve: impl FnOnce(StdioResultObserver) -> F,
) {
    let (sender, mut receiver) = mpsc::channel::<StdioResultObservation>(1);
    let cancellation = CancellationToken::new();
    let _cancel_on_drop = cancellation.clone().drop_guard();
    let worker_cancellation = cancellation.clone();
    let worker = tokio::spawn(async move {
        loop {
            let observation = tokio::select! {
                biased;
                () = worker_cancellation.cancelled() => break,
                next = receiver.recv() => next,
            };
            let Some(observation) = observation else {
                break;
            };
            let Ok(mut reply) = serde_json::from_str::<Value>(&observation.response) else {
                continue;
            };
            let Some(result) = reply
                .as_object_mut()
                .and_then(|reply| reply.remove("result"))
            else {
                continue;
            };
            let outcome = compare_result(
                &installation,
                kind,
                observation.operation,
                observation.apps,
                &result,
                &worker_cancellation,
            )
            .await;
            let _ = report.try_send(outcome);
        }
    });
    serve(StdioResultObserver {
        kind,
        sender,
        witnesses,
    })
    .await;
    cancellation.cancel();
    let _ = worker.await;
}

#[cfg(test)]
pub(crate) mod tests;
