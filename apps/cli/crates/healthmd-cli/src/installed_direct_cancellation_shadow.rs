//! Compare the incumbent cancellation result in a pinned synthetic CLI installation.

use std::{ffi::OsString, io::IsTerminal as _, path::Path};

#[cfg(unix)]
use healthmd_client::direct::PrivateAgentDataRunner;
#[cfg(windows)]
use healthmd_client::direct::{WindowsSettledResultFixture, WindowsSettledResultRole};
use healthmd_client::{job::JobState, storage::StorageLayout};
use healthmd_protocol::{encoding::canonical_json, transfer::sha256_hex};
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{CommandError, guidance, output, requested_output_mode};

include!(env!("HEALTHMD_INSTALLED_DIRECT_CANCELLATION_SHADOW_CONFIG"));

pub(super) struct Comparison {
    protocol: u8,
    job_id: String,
    initially_cancelled: bool,
    arguments: Vec<OsString>,
    #[cfg(windows)]
    fixture: WindowsSettledResultFixture,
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
    let job_id = job_id.to_string();
    let mut matching = ADMITTED_CANCELLATIONS
        .iter()
        .filter(|(version, id, words, _)| {
            *version == protocol && *id == job_id && *words == argv.as_slice()
        })
        .peekable();
    matching.peek()?;
    #[cfg(unix)]
    if !qualification_store() {
        return None;
    }
    let record = sha256_hex(&canonical_json(record).ok()?);
    if !matching.any(|(_, _, _, pin)| *pin == record) {
        return None;
    }
    #[cfg(windows)]
    let fixture = {
        let root = Path::new(QUALIFICATION_STORE_ROOT);
        if StorageLayout::discover().ok()?.root != root {
            return None;
        }
        WindowsSettledResultFixture::open(
            root,
            Path::new(RESULT_REPORT_ROOT),
            QUALIFICATION_IDENTITY_SHA256,
        )
        .ok()?
    };
    Some(Comparison {
        protocol,
        job_id,
        initially_cancelled: state == JobState::Cancelled,
        arguments: args,
        #[cfg(windows)]
        fixture,
    })
}

impl Comparison {
    pub(super) async fn observe(
        &self,
        result: Result<&Value, &CommandError>,
        context: &guidance::ErrorContext,
    ) {
        let (view, exit, native) = match result {
            Ok(value) if value["status"] == "cancelled" => {
                let outcome = if self.initially_cancelled {
                    "terminal_replay"
                } else {
                    "acknowledged"
                };
                (
                    json!({ "jobId": self.job_id, "outcome": outcome,
                    "protocol": self.protocol, "error": null }),
                    0,
                    value.clone(),
                )
            }
            Err(error)
                if matches!(
                    error.code,
                    "direct_cancellation_pending"
                        | "direct_job_busy"
                        | "job_not_found"
                        | "job_expired"
                        | "direct_job_not_resumable"
                        | "direct_device_not_paired"
                ) =>
            {
                (
                    json!({ "jobId": self.job_id, "outcome": "failure",
                    "protocol": null, "error": error.code }),
                    1,
                    guidance::command_error(error, context),
                )
            }
            _ => return,
        };
        let terminal = std::io::stdout().is_terminal();
        let color = output::color_enabled(terminal);
        let columns = std::env::var("COLUMNS").ok();
        let stdout = match requested_output_mode(&self.arguments) {
            output::OutputMode::Human => output::render(&native, color).into_bytes(),
            output::OutputMode::Json => {
                let Ok(mut bytes) = serde_json::to_vec_pretty(&native) else {
                    return;
                };
                bytes.push(b'\n');
                bytes
            }
        };
        let Some(argv) = self
            .arguments
            .iter()
            .map(|word| word.to_str())
            .collect::<Option<Vec<_>>>()
        else {
            return;
        };
        let expected = json!({ "exit": exit, "stdoutBytes": stdout.len(),
            "stdoutSha256": sha256_hex(&stdout), "stderrBytes": 0, "consumed": 1 });
        let frame = json!({ "version": 1, "role": "direct_bound_cancellation_compare",
            "argv": argv, "view": view,
            "presentation": { "terminal": terminal, "color": color, "columns": columns } });
        #[cfg(unix)]
        {
            let verdict = compare(frame, expected).await;
            eprintln!(
                "healthmd Direct v{} cancellation shadow: {verdict}",
                self.protocol
            );
        }
        #[cfg(windows)]
        {
            let verdict = crate::installed_windows_result_comparison::compare_settled(
                Path::new(BUNDLE_ROOT),
                ARCHIVE_DIGEST,
                MANIFEST_DIGEST,
                frame,
                &expected,
            )
            .await;
            self.fixture
                .report(WindowsSettledResultRole::Cancellation, verdict);
        }
    }
}

#[cfg(unix)]
fn qualification_store() -> bool {
    use std::{fs, os::unix::fs::MetadataExt as _};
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

#[cfg(unix)]
async fn compare(frame: Value, expected: Value) -> &'static str {
    use std::time::Duration;
    use tokio::time::{Instant, timeout_at};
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
