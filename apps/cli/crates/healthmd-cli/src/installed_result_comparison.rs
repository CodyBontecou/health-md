//! Run a sealed comparison after native settlement without leaving a child on interruption.

use std::{
    fs,
    io::Write as _,
    os::unix::fs::{MetadataExt as _, OpenOptionsExt as _},
    path::Path,
    time::Duration,
};

use healthmd_client::{ClientError, direct::PrivateAgentDataRunner};
use serde_json::Value;
use tokio::time::{Instant, timeout_at};
use tokio_util::sync::CancellationToken;

const STARTUP_LIMIT: Duration = Duration::from_secs(20);
const COMPARISON_LIMIT: Duration = Duration::from_secs(3);

pub(super) async fn compare_settled(
    bundle: &Path,
    manifest: &str,
    frame: Value,
    expected: &Value,
) -> &'static str {
    let Ok(mut interrupt) =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())
    else {
        return "unavailable";
    };
    let cancellation = CancellationToken::new();
    let comparison = compare(bundle, manifest, frame, expected, &cancellation);
    tokio::pin!(comparison);
    tokio::select! {
        biased;
        _ = interrupt.recv() => {
            cancellation.cancel();
            comparison.await
        }
        result = &mut comparison => result,
    }
}

async fn compare(
    bundle: &Path,
    manifest: &str,
    frame: Value,
    expected: &Value,
    cancellation: &CancellationToken,
) -> &'static str {
    let Ok(runner) = PrivateAgentDataRunner::from_installed_bundle(bundle, manifest) else {
        return "unavailable";
    };
    let mut child = match runner
        .start_cancellable(Instant::now() + STARTUP_LIMIT, cancellation)
        .await
    {
        Ok(child) => child,
        Err(ClientError::WaitCancelled) => return "skipped",
        Err(_) => return "unavailable",
    };
    let deadline = Instant::now() + COMPARISON_LIMIT;
    let observed = tokio::select! {
        biased;
        () = cancellation.cancelled() => Err(ClientError::WaitCancelled),
        result = timeout_at(deadline, async {
            child.send(frame).await?;
            child.receive().await
        }) => result.unwrap_or(Err(ClientError::TimedOut)),
    };
    let observed = match observed {
        Ok(receipt) => child
            .close_cancellable(deadline, cancellation)
            .await
            .map(|()| receipt),
        Err(error) => child.terminate().await.and(Err(error)),
    };
    match observed {
        Ok(_) if cancellation.is_cancelled() => "skipped",
        Ok(value) if &value == expected => "match",
        Ok(_) => "mismatch",
        Err(ClientError::WaitCancelled) => "skipped",
        Err(_) => "unavailable",
    }
}

#[allow(dead_code)]
pub(super) fn write_report(root: &Path, name: &str, verdict: &str) {
    // Keep reports out of the public command streams.
    if !root.canonicalize().is_ok_and(|resolved| resolved == root)
        || !root
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
    {
        return;
    }
    let path = root.join(format!("{name}-{}.txt", std::process::id()));
    if let Ok(mut file) = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)
    {
        let _ = writeln!(file, "{verdict}");
    }
}
