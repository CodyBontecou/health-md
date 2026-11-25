//! Read-only Windows preview comparison after the native result has settled.

use std::path::Path;

use healthmd_client::{ClientError, direct::PrivateExportResultRunner};
use serde_json::Value;

pub(super) async fn compare_settled(
    root: &Path,
    archive_digest: &str,
    manifest_digest: &str,
    frame: Value,
    expected: &Value,
) -> &'static str {
    use std::time::Duration;
    use tokio::time::Instant;
    use tokio_util::sync::CancellationToken;

    let Ok(runner) =
        PrivateExportResultRunner::from_installed_slot(root, archive_digest, manifest_digest)
    else {
        return "unavailable";
    };
    let Ok(mut interrupt) = tokio::signal::windows::ctrl_c() else {
        return "unavailable";
    };
    let cancellation = CancellationToken::new();
    let comparison = runner.replay(
        frame,
        Instant::now() + Duration::from_secs(20),
        Duration::from_secs(3),
        &cancellation,
    );
    tokio::pin!(comparison);
    let result = tokio::select! {
        biased;
        _ = interrupt.recv() => {
            cancellation.cancel();
            comparison.await
        }
        result = &mut comparison => result,
    };
    match result {
        Ok(_) if cancellation.is_cancelled() => "skipped",
        Ok(value) if &value == expected => "match",
        Ok(_) => "mismatch",
        Err(ClientError::WaitCancelled) => "skipped",
        Err(_) => "unavailable",
    }
}
