//! Installed comparison for the incumbent Direct export invocation in a synthetic store.

use std::{fs, os::unix::fs::MetadataExt as _, path::Path, time::Duration};

use chrono::{NaiveDate, SecondsFormat};
use healthmd_client::{direct::PrivateAgentDataRunner, storage::StorageLayout};
use healthmd_protocol::{encoding::canonical_json, transfer::sha256_hex, v2};
use serde_json::{Value, json};
use tokio::time::{Instant, timeout_at};
use uuid::Uuid;

use crate::{Detail, ExportArgs, RawArtifactFormat};

include!(env!(
    "HEALTHMD_INSTALLED_DIRECT_EXPORT_INVOCATION_SHADOW_CONFIG"
));

const STARTUP_LIMIT: Duration = Duration::from_secs(20);
const COMPARISON_LIMIT: Duration = Duration::from_secs(3);

pub(super) struct AndroidComparison {
    input: Value,
    mode: &'static str,
    timeout_seconds: u64,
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

pub(super) fn admit(options: &ExportArgs, source_id: Uuid) -> Option<AndroidComparison> {
    if Uuid::parse_str(QUALIFICATION_ANDROID_SOURCE).ok()? != source_id || !qualification_store() {
        return None;
    }
    let arguments = std::env::args_os().skip(1).collect::<Vec<_>>();
    let argv = arguments
        .iter()
        .map(|argument| argument.to_str())
        .collect::<Option<Vec<_>>>()?;
    if !ADMITTED_ANDROID_ARGV.contains(&argv.as_slice()) {
        return None;
    }
    let mut dates = json!({"yesterday": options.dates.yesterday, "all": options.dates.all});
    if let Some(last) = options.dates.last {
        dates["last"] = json!(last);
    }
    if let Some(from) = &options.dates.from {
        dates["from"] = json!(from);
    }
    if let Some(to) = &options.dates.to {
        dates["to"] = json!(to);
    }
    let selection = &options.selection;
    let mut input = json!({
        "dates": dates,
        "selection": {
            "metricIds": selection.metrics, "categories": selection.categories,
            "sourceIds": selection.sources, "fieldPointers": selection.fields,
            "objectPaths": selection.objects, "allMetrics": selection.all_metrics,
            "detail": match selection.detail { Detail::Summary => "summary", Detail::Lossless => "lossless" },
        },
        "timeoutSeconds": options.timeout, "useDeviceSettings": options.use_device_settings,
    });
    if let Some(profile) = &options.profile_id {
        input["profileId"] = json!(profile);
    }
    let mode = if options.raw_mode.raw {
        input["destinationSupplied"] = json!(options.destination.is_some());
        input["fullCorpus"] = json!(options.raw_mode.full_corpus);
        input["provider"] = json!(options.provider);
        input["rawFormat"] = json!(match options.raw_format {
            RawArtifactFormat::Json => "json",
            RawArtifactFormat::Ndjson => "ndjson",
        });
        "raw"
    } else {
        input["outputSupplied"] = json!(options.output.is_some());
        "generated"
    };
    input["mode"] = json!(mode);
    Some(AndroidComparison {
        input,
        mode,
        timeout_seconds: options.timeout,
    })
}

impl AndroidComparison {
    pub(super) async fn observe(mut self, request: &v2::ExportRequest, local_today: NaiveDate) {
        if let Some(destination) = &request.destination {
            self.input["nativeDestination"] = json!({
                "bindingSha256": destination.binding_sha256, "displayName": destination.display_name,
            });
        }
        let envelope = v2::Envelope::new(v2::Message::ExportRequest(request.clone()));
        let (Ok(bytes), Ok(request_sha)) =
            (canonical_json(&envelope), v2::request_fingerprint(request))
        else {
            return;
        };
        let expected = json!({
            "requestSha256": request_sha, "timeoutSeconds": self.timeout_seconds,
            "envelope": { "bytes": bytes.len(), "sha256": sha256_hex(&bytes) },
        });
        let frame = json!({
            "version": 1, "role": "direct_export_invocation_compare", "protocol": 2,
            "mode": self.mode, "input": self.input,
            "context": {
                "jobId": request.job_id.to_string(), "sourceInstallationId": request.source_installation_id.to_string(),
                "localToday": local_today.to_string(), "createdAt": request.created_at.to_rfc3339_opts(SecondsFormat::Secs, true),
            },
        });
        let outcome = compare(frame, expected).await;
        eprintln!("healthmd Direct v2 export invocation shadow: {outcome}");
    }
}

async fn compare(frame: Value, expected: Value) -> &'static str {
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
    if observed == expected {
        "match"
    } else {
        "mismatch"
    }
}
