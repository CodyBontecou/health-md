//! Private installed comparison after the incumbent has read and validated a synthetic v1 job.

use std::{fs, io::IsTerminal as _, os::unix::fs::MetadataExt as _, path::Path, time::Duration};

use chrono::SecondsFormat;
use healthmd_client::{direct::PrivateAgentDataRunner, job::JobRecord, storage::StorageLayout};
use healthmd_protocol::transfer::sha256_hex;
use serde_json::{Value, json};
use tokio::time::{Instant, timeout_at};

use crate::{output, requested_output_mode};

include!(env!("HEALTHMD_INSTALLED_DIRECT_V1_STATUS_SHADOW_CONFIG"));

const STARTUP_LIMIT: Duration = Duration::from_secs(20);
const COMPARISON_LIMIT: Duration = Duration::from_secs(3);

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

fn snapshot(record: &JobRecord) -> Value {
    let utc =
        |date: chrono::DateTime<chrono::Utc>| date.to_rfc3339_opts(SecondsFormat::AutoSi, true);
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

pub(super) async fn observe(record: &JobRecord, incumbent: &Value) {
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
    let job = record.request.job_id.0.to_string();
    let Some((_, _, pinned_snapshot)) = ADMISSIONS
        .iter()
        .find(|(id, expected, _)| *id == job && *expected == argv.as_slice())
    else {
        return;
    };
    let view = snapshot(record);
    if !serde_json::to_vec(&view).is_ok_and(|bytes| sha256_hex(&bytes) == *pinned_snapshot) {
        return;
    }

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
        "version": 1, "role": "direct_v1_job_status_replay", "argv": argv,
        "view": view, "presentation": { "terminal": terminal, "color": color, "columns": columns },
    });
    let result = compare(frame, &receipt).await;
    eprintln!("healthmd Direct v1 status shadow: {result}");
}

async fn compare(frame: Value, expected: &Value) -> &'static str {
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
        return "unavailable";
    };
    let Ok(mut child) = runner.start(Instant::now() + STARTUP_LIMIT).await else {
        return "unavailable";
    };
    let deadline = Instant::now() + COMPARISON_LIMIT;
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
