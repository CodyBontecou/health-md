//! Installed comparison for the incumbent Direct export invocation in a synthetic store.

use std::{fs, os::unix::fs::MetadataExt as _, path::Path, time::Duration};

use chrono::{NaiveDate, SecondsFormat};
use healthmd_client::{direct::PrivateAgentDataRunner, storage::StorageLayout};
use healthmd_protocol::{
    encoding::canonical_json, models::ExportRequest, transfer::sha256_hex, v2,
};
use serde_json::{Value, json};
use tokio::time::{Instant, timeout_at};
use uuid::Uuid;

use crate::{DateArgs, Detail, ExportArgs, ExtractArgs, RawArtifactFormat, SelectionArgs};

include!(env!(
    "HEALTHMD_INSTALLED_DIRECT_EXPORT_INVOCATION_SHADOW_CONFIG"
));

const STARTUP_LIMIT: Duration = Duration::from_secs(20);
const COMPARISON_LIMIT: Duration = Duration::from_secs(3);

pub(super) struct ExportComparison {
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

fn admits(source_id: Uuid, expected: &str, admissions: &[&[&str]]) -> bool {
    if Uuid::parse_str(expected).ok() != Some(source_id) || !qualification_store() {
        return false;
    }
    let arguments = std::env::args_os().skip(1).collect::<Vec<_>>();
    arguments
        .iter()
        .map(|argument| argument.to_str())
        .collect::<Option<Vec<_>>>()
        .is_some_and(|argv| admissions.contains(&argv.as_slice()))
}

fn request_input(options: &DateArgs, selection: &SelectionArgs, timeout: u64) -> Value {
    let mut dates = json!({"yesterday": options.yesterday, "all": options.all});
    if let Some(last) = options.last {
        dates["last"] = json!(last);
    }
    if let Some(from) = &options.from {
        dates["from"] = json!(from);
    }
    if let Some(to) = &options.to {
        dates["to"] = json!(to);
    }
    json!({
        "dates": dates,
        "selection": {
            "metricIds": selection.metrics, "categories": selection.categories,
            "sourceIds": selection.sources, "fieldPointers": selection.fields,
            "objectPaths": selection.objects, "allMetrics": selection.all_metrics,
            "detail": match selection.detail { Detail::Summary => "summary", Detail::Lossless => "lossless" },
        },
        "timeoutSeconds": timeout,
    })
}

pub(super) fn admit(options: &ExportArgs, source_id: Uuid) -> Option<ExportComparison> {
    if !admits(
        source_id,
        QUALIFICATION_ANDROID_SOURCE,
        ADMITTED_ANDROID_ARGV,
    ) {
        return None;
    }
    let mut input = request_input(&options.dates, &options.selection, options.timeout);
    input["useDeviceSettings"] = json!(options.use_device_settings);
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
    Some(ExportComparison {
        input,
        mode,
        timeout_seconds: options.timeout,
    })
}

pub(super) fn admit_v1_export(options: &ExportArgs, source_id: Uuid) -> Option<ExportComparison> {
    if !admits(source_id, QUALIFICATION_IOS_SOURCE, ADMITTED_IOS_ARGV) {
        return None;
    }
    let mut input = request_input(&options.dates, &options.selection, options.timeout);
    input["useDeviceSettings"] = json!(options.use_device_settings);
    let mode = if options.raw_mode.raw {
        input["fullCorpus"] = json!(options.raw_mode.full_corpus);
        input["destinationSupplied"] = json!(options.destination.is_some());
        input["profileSupplied"] = json!(options.profile_id.is_some());
        "raw"
    } else {
        if let Some(profile) = &options.profile_id {
            input["profile"] = json!({"profileID": profile.trim()});
        }
        "generated"
    };
    Some(ExportComparison {
        input,
        mode,
        timeout_seconds: options.timeout,
    })
}

pub(super) fn admit_v1_extract(options: &ExtractArgs, source_id: Uuid) -> Option<ExportComparison> {
    admits(source_id, QUALIFICATION_IOS_SOURCE, ADMITTED_IOS_ARGV).then(|| ExportComparison {
        input: request_input(&options.dates, &options.selection, options.timeout),
        mode: "extract",
        timeout_seconds: options.timeout,
    })
}

fn digest(bytes: &[u8]) -> Value {
    json!({"bytes": bytes.len(), "sha256": sha256_hex(bytes)})
}

impl ExportComparison {
    pub(super) async fn observe_v1(
        mut self,
        request: &ExportRequest,
        local_today: NaiveDate,
        projection: Option<&[String]>,
    ) {
        if let Some(destination) = &request.destination {
            self.input["nativeDestination"] = json!({
                "rootPath": destination.root_path,
                "absolute": Path::new(&destination.root_path).is_absolute(),
            });
        }
        let Ok(request_bytes) = canonical_json(request) else {
            return;
        };
        let mut expected =
            json!({"request": digest(&request_bytes), "timeoutSeconds": self.timeout_seconds});
        if let Some(pointers) = projection {
            let Ok(bytes) = canonical_json(&pointers) else {
                return;
            };
            expected["projection"] = digest(&bytes);
        }
        let frame = json!({
            "version": 1, "role": "direct_export_invocation_compare", "protocol": 1,
            "mode": self.mode, "input": self.input,
            "context": {
                "jobId": request.job_id.0.to_string(), "localToday": local_today.to_string(),
                "createdAt": request.created_at.to_rfc3339_opts(SecondsFormat::Secs, true),
            },
        });
        let outcome = compare(frame, expected).await;
        eprintln!("healthmd Direct v1 export invocation shadow: {outcome}");
    }

    pub(super) async fn observe_v2(mut self, request: &v2::ExportRequest, local_today: NaiveDate) {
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
            "envelope": digest(&bytes),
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
