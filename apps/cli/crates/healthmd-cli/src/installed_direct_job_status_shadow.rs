//! Private installed comparison after the incumbent has read and validated a synthetic job.

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
use std::time::Duration;
#[cfg(unix)]
use std::{fs, os::unix::fs::MetadataExt as _};
use std::{io::IsTerminal as _, path::Path};

use chrono::SecondsFormat;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
use healthmd_client::direct::PrivateAgentDataRunner;
#[cfg(windows)]
use healthmd_client::direct::{WindowsSettledResultFixture, WindowsSettledResultRole};
use healthmd_client::storage::StorageLayout;
use healthmd_protocol::transfer::sha256_hex;
use serde_json::{Value, json};
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
use tokio::time::{Instant, timeout_at};

use crate::{output, requested_output_mode};

#[cfg(all(
    feature = "private-direct-v2-status-shadow",
    healthmd_installed_direct_v2_status_shadow
))]
include!(env!("HEALTHMD_INSTALLED_DIRECT_V2_STATUS_SHADOW_CONFIG"));
#[cfg(not(all(
    feature = "private-direct-v2-status-shadow",
    healthmd_installed_direct_v2_status_shadow
)))]
include!(env!("HEALTHMD_INSTALLED_DIRECT_V1_STATUS_SHADOW_CONFIG"));

#[cfg(unix)]
fn qualification_store() -> bool {
    let expected = Path::new(QUALIFICATION_STORE_ROOT);
    if !StorageLayout::discover().is_ok_and(|layout| layout.root == expected)
        || !expected.canonicalize().is_ok_and(|path| path == expected)
        || !expected
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
    {
        return false;
    }
    let identity = expected.join("identity.json");
    identity
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.nlink() == 1 && metadata.len() <= 4096)
        && fs::read(identity).is_ok_and(|bytes| sha256_hex(&bytes) == QUALIFICATION_IDENTITY_SHA256)
}

fn utc(date: chrono::DateTime<chrono::Utc>) -> String {
    date.to_rfc3339_opts(SecondsFormat::AutoSi, true)
}

#[cfg(all(
    feature = "private-direct-v1-status-shadow",
    healthmd_installed_direct_v1_status_shadow
))]
pub(super) async fn observe_v1(record: &healthmd_client::job::JobRecord, incumbent: &Value) {
    observe("v1", record.request.job_id.0, incumbent, || {
        v1_snapshot(record)
    })
    .await;
}

#[cfg(all(
    feature = "private-direct-v1-status-shadow",
    healthmd_installed_direct_v1_status_shadow
))]
fn v1_snapshot(record: &healthmd_client::job::JobRecord) -> Value {
    json!({
        "jobId": record.request.job_id.0.to_string(),
        "state": record.state,
        "sessionId": record.session_id.map(|id| id.0.to_string()),
        "createdAt": utc(record.created_at),
        "updatedAt": utc(record.updated_at),
        "expiresAt": utc(record.expires_at),
        "processedDays": record.processed_days.to_string(),
        "totalDays": record.total_days.map(|total| total.to_string()),
        "committedPartitions": record.committed_partitions.to_string(),
        "committedBytes": record.committed_bytes.to_string(),
        "destinationPath": record.request.destination.as_ref().map(|destination| &destination.root_path),
        "failureReason": record.failure.as_ref().map(|failure| failure.reason),
    })
}

#[cfg(all(
    feature = "private-direct-v2-status-shadow",
    healthmd_installed_direct_v2_status_shadow
))]
pub(super) async fn observe_v2(record: &healthmd_client::v2_job::V2JobRecord, incumbent: &Value) {
    observe("v2", record.request.job_id, incumbent, || json!({
        "jobId": record.request.job_id.to_string(),
        "productId": record.request.product.product_id(),
        "state": record.state,
        "createdAt": utc(record.request.created_at),
        "updatedAt": utc(record.updated_at),
        "expiresAt": utc(record.request.expires_at),
        "committedPartitions": record.committed_partitions.to_string(),
        "committedBytes": record.committed_bytes.to_string(),
        "destinationPath": record.destination_root,
        "failure": record.failure.as_ref().map(|failure| json!({
            "jobId": failure.job_id, "code": failure.code, "phase": failure.phase, "retryable": failure.retryable,
        })),
    })).await;
}

async fn observe(
    protocol: &str,
    job_id: uuid::Uuid,
    incumbent: &Value,
    snapshot: impl FnOnce() -> Value,
) {
    #[cfg(unix)]
    if !qualification_store() {
        return;
    }
    let arguments = std::env::args_os().skip(1).collect::<Vec<_>>();
    let Some(argv) = arguments
        .iter()
        .map(|argument| argument.to_str())
        .collect::<Option<Vec<_>>>()
    else {
        return;
    };
    let job = job_id.to_string();
    let Some((_, _, pinned_snapshot)) = ADMISSIONS
        .iter()
        .find(|(id, expected, _)| *id == job && *expected == argv.as_slice())
    else {
        return;
    };
    let view = snapshot();
    if !serde_json::to_vec(&view).is_ok_and(|bytes| sha256_hex(&bytes) == *pinned_snapshot) {
        return;
    }
    #[cfg(windows)]
    let fixture = {
        let root = Path::new(QUALIFICATION_STORE_ROOT);
        if !StorageLayout::discover().is_ok_and(|layout| layout.root == root) {
            return;
        }
        let Ok(fixture) = WindowsSettledResultFixture::open(
            root,
            Path::new(RESULT_REPORT_ROOT),
            QUALIFICATION_IDENTITY_SHA256,
        ) else {
            return;
        };
        fixture
    };

    let terminal = std::io::stdout().is_terminal();
    let color = output::color_enabled(terminal);
    let columns = std::env::var("COLUMNS").ok();
    let expected = match requested_output_mode(&arguments) {
        output::OutputMode::Human => output::render(incumbent, color).into_bytes(),
        output::OutputMode::Json => {
            let Ok(mut bytes) = serde_json::to_vec_pretty(incumbent) else {
                return;
            };
            bytes.push(b'\n');
            bytes
        }
    };
    let receipt = json!({
        "exit": 0, "stdoutBytes": expected.len(), "stdoutSha256": sha256_hex(&expected),
        "stderrBytes": 0, "consumed": 1,
    });
    let frame = json!({
        "version": 1, "role": format!("direct_{protocol}_job_status_replay"), "argv": argv,
        "view": view, "presentation": { "terminal": terminal, "color": color, "columns": columns },
    });
    #[cfg(unix)]
    {
        let result = compare(frame, &receipt).await;
        eprintln!("healthmd Direct {protocol} status shadow: {result}");
    }
    #[cfg(windows)]
    {
        let result = crate::installed_windows_result_comparison::compare_settled(
            Path::new(BUNDLE_ROOT),
            ARCHIVE_DIGEST,
            MANIFEST_DIGEST,
            frame,
            &receipt,
        )
        .await;
        fixture.report(WindowsSettledResultRole::JobStatus, result);
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
async fn compare(frame: Value, expected: &Value) -> &'static str {
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
        return "unavailable";
    };
    let Ok(mut child) = runner.start(Instant::now() + Duration::from_secs(20)).await else {
        return "unavailable";
    };
    let deadline = Instant::now() + Duration::from_secs(3);
    let Ok(Ok(observed)) = timeout_at(deadline, async {
        child.send(frame).await?;
        child.receive().await
    })
    .await
    else {
        let _ = child.terminate().await;
        return "unavailable";
    };
    if child.close(deadline).await.is_err() {
        return "unavailable";
    }
    if &observed == expected {
        "match"
    } else {
        "mismatch"
    }
}

#[cfg(any(target_os = "linux", all(target_os = "macos", target_arch = "x86_64")))]
async fn compare(frame: Value, expected: &Value) -> &'static str {
    crate::installed_result_comparison::compare_settled(
        Path::new(BUNDLE_ROOT),
        MANIFEST_DIGEST,
        frame,
        expected,
    )
    .await
}
