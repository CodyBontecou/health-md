//! Compare a native resume result after delivery, using only a bounded receipt.

use std::{ffi::OsString, io::IsTerminal as _, path::Path};

#[cfg(windows)]
use healthmd_client::direct::{WindowsSettledResultFixture, WindowsSettledResultRole};
use healthmd_client::{job::JobRecord, storage::StorageLayout, v2_job::V2JobRecord};
use healthmd_protocol::{
    encoding::canonical_json, models::ResponseMode, transfer::sha256_hex, v2, wire::RawProfile,
};
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[cfg(unix)]
use crate::installed_result_comparison::{compare_settled, write_report};
use crate::{CommandError, CommandOutput, output};

include!(env!(
    "HEALTHMD_INSTALLED_DIRECT_RESUME_RESULT_SHADOW_CONFIG"
));

pub(super) struct Observation {
    args: Vec<OsString>,
    job_id: String,
    product: &'static str,
    format: &'static str,
    status: Option<&'static str>,
    #[cfg(windows)]
    fixture: WindowsSettledResultFixture,
}

pub(super) fn for_v1(record: &JobRecord) -> Option<Observation> {
    let product = if record.request.response_mode == ResponseMode::WriteFiles {
        "v1_generated"
    } else if record.request.raw_profile == Some(RawProfile::HealthDataProjection) {
        "v1_extract"
    } else {
        "v1_raw"
    };
    admit(1, record.request.job_id.0, record, product, "json")
}

pub(super) fn for_v2(record: &V2JobRecord) -> Option<Observation> {
    let (product, format) = match &record.request.product {
        v2::ExportProduct::AndroidProviderNativeSnapshotV1 { format, .. } => (
            "v2_raw",
            match format {
                v2::RawSnapshotFormat::Json => "json",
                v2::RawSnapshotFormat::Ndjson => "jsonl",
            },
        ),
        v2::ExportProduct::GeneratedFilesV1 { .. } => ("v2_generated", "json"),
        v2::ExportProduct::AndroidDailyRecordsV1 { .. } => ("v2_daily_records", "json"),
    };
    admit(2, record.request.job_id, record, product, format)
}

fn admit(
    version: u8,
    job_id: Uuid,
    record: &impl Serialize,
    product: &'static str,
    format: &'static str,
) -> Option<Observation> {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    let argv = args
        .iter()
        .map(|word| word.to_str())
        .collect::<Option<Vec<_>>>()?;
    let job_id = job_id.to_string();
    let (_, _, _, pin) = ADMITTED_RESUMES.iter().find(|(protocol, job, words, _)| {
        *protocol == version && *job == job_id && *words == argv.as_slice()
    })?;
    #[cfg(unix)]
    if !qualification_store() {
        return None;
    }
    if sha256_hex(&canonical_json(record).ok()?) != *pin {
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
    Some(Observation {
        args,
        job_id,
        product,
        format,
        status: None,
        #[cfg(windows)]
        fixture,
    })
}

impl Observation {
    pub(super) fn complete(&mut self, status: &str) {
        self.status = match status {
            "success" => Some("success"),
            "partial_success" => Some("partial_success"),
            _ => None,
        };
    }

    pub(super) fn delivery(&self, output: &CommandOutput) -> Option<Value> {
        let status = self.status?;
        let (format, destination, receipt) = match output {
            CommandOutput::Artifact { output, .. } => (self.format, output, None),
            CommandOutput::JsonlArtifact { output, .. } => (
                "jsonl",
                output,
                Some(if output.is_some() {
                    "sidecar"
                } else {
                    "stderr"
                }),
            ),
            CommandOutput::Json(_) => return None,
            #[allow(unexpected_cfgs)]
            #[cfg(all(unix, feature = "private-direct-query-shadow", healthmd_installed_direct_v3_query_output))]
            CommandOutput::ComparedQuery(..) => return None,
        };
        Some(json!({
            "jobId": self.job_id, "outcome": "delivered", "product": self.product,
            "status": status, "format": format, "destination": if destination.is_some() { "file" } else { "stdout" },
            "receipt": receipt,
        }))
    }

    pub(super) async fn observe_delivery(&self, view: Value, exit: u8) {
        self.observe(view, exit, b"").await;
    }

    pub(super) async fn observe_failure(
        &self,
        error: &CommandError,
        native: &Value,
        mode: output::OutputMode,
    ) {
        let Some(reason) = failure_reason(error) else {
            return;
        };
        let color = output::color_enabled(std::io::stdout().is_terminal());
        let rendered = match mode {
            output::OutputMode::Human => output::render(native, color).into_bytes(),
            output::OutputMode::Json => {
                let Ok(mut bytes) = serde_json::to_vec_pretty(native) else {
                    return;
                };
                bytes.push(b'\n');
                bytes
            }
        };
        self.observe(
            json!({ "jobId": self.job_id, "outcome": "failure", "reason": reason }),
            1,
            &rendered,
        )
        .await;
    }

    async fn observe(&self, view: Value, exit: u8, rendered: &[u8]) {
        let Some(argv) = self
            .args
            .iter()
            .map(|word| word.to_str())
            .collect::<Option<Vec<_>>>()
        else {
            return;
        };
        let terminal = std::io::stdout().is_terminal();
        let frame = json!({
            "version":1, "role":"direct_bound_resume_compare", "argv":argv, "view":view,
            "presentation":{"terminal":terminal,"color":output::color_enabled(terminal),
                            "columns":std::env::var("COLUMNS").ok()},
        });
        let expected = json!({
            "exit":exit, "stdoutBytes":rendered.len(), "stdoutSha256":sha256_hex(rendered),
            "stderrBytes":0, "consumed":1,
        });
        #[cfg(unix)]
        {
            let verdict =
                compare_settled(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST, frame, &expected).await;
            write_report(Path::new(RESULT_REPORT_ROOT), "resume", verdict);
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
                .report(WindowsSettledResultRole::Resume, verdict);
        }
    }
}

fn failure_reason(error: &CommandError) -> Option<&'static str> {
    match error.code {
        "direct_wake_window_expired" => Some("wake_window_expired"),
        "direct_wait_cancelled" => Some("request_cancelled"),
        "invalid_request" => match error.message.as_str() {
            "--format must match the immutable Android raw job format" => {
                Some("immutable_android_raw_format")
            }
            "--format jsonl is available for Android raw snapshot jobs only" => {
                Some("android_jsonl_requires_raw")
            }
            "--format jsonl is available only when resuming canonical extract jobs" => {
                Some("iphone_jsonl_requires_extract")
            }
            _ => None,
        },
        "direct_cancellation_pending"
        | "direct_job_busy"
        | "job_not_found"
        | "job_expired"
        | "direct_job_not_resumable"
        | "direct_device_not_paired"
        | "invalid_direct_response"
        | "invalid_direct_file_receipt"
        | "direct_source_unavailable"
        | "direct_export_paused"
        | "partial_canonical_extraction"
        | "output_write_failed" => Some(error.code),
        _ => None,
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
