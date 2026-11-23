//! Compare the incumbent cancellation result in a pinned synthetic CLI installation.

use std::{fs, os::unix::fs::MetadataExt as _, path::Path, time::Duration};

use healthmd_client::{direct::PrivateAgentDataRunner, job::JobState, storage::StorageLayout};
use healthmd_protocol::{encoding::canonical_json, transfer::sha256_hex};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::time::{Instant, timeout_at};
use uuid::Uuid;

use crate::{CommandError, guidance};

include!(env!("HEALTHMD_INSTALLED_DIRECT_CANCELLATION_SHADOW_CONFIG"));

pub(super) struct Comparison {
    protocol: u8,
    job_id: String,
    initially_cancelled: bool,
}

pub(super) fn admit(
    protocol: u8,
    job_id: Uuid,
    state: JobState,
    record: &impl Serialize,
) -> Option<Comparison> {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    let argv = args
        .iter()
        .map(|word| word.to_str())
        .collect::<Option<Vec<_>>>()?;
    if !argv.contains(&"--json") {
        return None;
    }
    let job_id = job_id.to_string();
    let mut matching = ADMITTED_CANCELLATIONS
        .iter()
        .filter(|(version, id, words, _)| {
            *version == protocol && *id == job_id && *words == argv.as_slice()
        })
        .peekable();
    matching.peek()?;
    if !qualification_store() {
        return None;
    }
    let record = sha256_hex(&canonical_json(record).ok()?);
    if !matching.any(|(_, _, _, pin)| *pin == record) {
        return None;
    }
    Some(Comparison {
        protocol,
        job_id,
        initially_cancelled: state == JobState::Cancelled,
    })
}

impl Comparison {
    pub(super) async fn observe(
        &self,
        result: &Result<Value, CommandError>,
        context: &guidance::ErrorContext,
    ) {
        let (outcome, exit, native) = match result {
            Ok(value) if value["status"] == "cancelled" => {
                let outcome = if self.initially_cancelled {
                    "terminal_replay"
                } else {
                    "acknowledged"
                };
                (outcome, 0, value.clone())
            }
            Err(error) if error.code == "direct_cancellation_pending" => (
                "cancellation_pending",
                1,
                guidance::command_error(error, context),
            ),
            _ => return,
        };
        let Ok(mut stdout) = serde_json::to_vec_pretty(&native) else {
            return;
        };
        stdout.push(b'\n');
        let expected = json!({ "exit": exit, "stdoutBytes": stdout.len(),
            "stdoutSha256": sha256_hex(&stdout), "stderrBytes": 0 });
        let frame = json!({ "version": 1, "role": "direct_cancellation_compare",
            "protocol": self.protocol, "jobId": self.job_id, "outcome": outcome });
        let verdict = compare(frame, expected).await;
        eprintln!(
            "healthmd Direct v{} cancellation shadow: {verdict}",
            self.protocol
        );
    }
}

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

async fn compare(frame: Value, expected: Value) -> &'static str {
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
    if observed == expected {
        "match"
    } else {
        "mismatch"
    }
}
