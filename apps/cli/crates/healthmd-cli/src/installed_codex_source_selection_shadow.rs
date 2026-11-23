//! Compare a completed native selection only for a compile-time admitted synthetic snapshot.

use std::{fs, os::unix::fs::MetadataExt as _, path::Path, time::Duration};

use healthmd_client::direct::PrivateAgentDataRunner;
use healthmd_protocol::{encoding::canonical_json, transfer::sha256_hex, wire::PeerPlatform};
use serde_json::{Value, json};
use tokio::time::{Instant, timeout_at};
use uuid::Uuid;

use super::CommandError;

struct AdmittedCase {
    argv: &'static [&'static str],
    codex_home: &'static str,
    data_root: &'static str,
    sources: &'static [(&'static str, Option<&'static str>)],
}

include!(env!("HEALTHMD_INSTALLED_CODEX_SOURCE_SELECTION_CONFIG"));

pub(super) async fn observe(
    sources: impl IntoIterator<Item = (Uuid, Option<PeerPlatform>)>,
    requested: Option<Uuid>,
    selection: &Result<Option<Uuid>, CommandError>,
) {
    let raw_args = std::env::args_os().skip(1).collect::<Vec<_>>();
    let Some(argv) = raw_args
        .iter()
        .map(|word| word.to_str())
        .collect::<Option<Vec<_>>>()
    else {
        return;
    };
    let Some(case) = ADMITTED_CASES.iter().find(|case| {
        argv == case.argv
            && admits_directory("CODEX_HOME", case.codex_home)
            && admits_directory("HEALTHMD_CLI_DATA_DIR", case.data_root)
    }) else {
        return;
    };
    if healthmd_cli::onboarding::current_invocation_executable()
        .ok()
        .as_deref()
        != Some(Path::new(QUALIFICATION_COMMAND))
    {
        return;
    }

    let mut snapshot = sources
        .into_iter()
        .take(case.sources.len() + 1)
        .map(|(id, platform)| {
            let tag = platform.map(|platform| match platform {
                PeerPlatform::Ios => "ios",
                PeerPlatform::Android => "android",
                PeerPlatform::Cli => "cli",
            });
            (id.to_string(), tag)
        });
    let mut admitted = Vec::with_capacity(case.sources.len());
    for &(id, platform) in case.sources {
        let Some((actual_id, actual_platform)) = snapshot.next() else {
            return;
        };
        if actual_id != id || actual_platform != platform {
            return;
        }
        admitted.push(json!({ "installationId": id, "platform": platform }));
    }
    if snapshot.next().is_some() {
        return;
    }

    let native = match selection {
        Ok(Some(id)) => json!({ "status": "already_paired", "deviceId": id.to_string() }),
        Ok(None) => json!({ "status": "pair_required" }),
        Err(error) => json!({ "status": "refused", "code": error.code, "message": error.message }),
    };
    let Ok(bytes) = canonical_json(&native) else {
        return;
    };
    let frame = json!({
        "version": 1, "role": "codex_source_selection_compare",
        "sources": admitted, "requested": requested.map(|id| id.to_string()),
    });
    let expected = json!({ "bytes": bytes.len(), "sha256": sha256_hex(&bytes) });
    let result = compare(frame, expected).await;
    eprintln!("healthmd Codex source selection shadow: {result}");
}

fn admits_directory(variable: &str, expected: &str) -> bool {
    let path = Path::new(expected);
    std::env::var_os(variable).as_deref() == Some(path.as_os_str())
        && path.canonicalize().ok().as_deref() == Some(path)
        && fs::symlink_metadata(path)
            .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
}

async fn compare(frame: Value, expected: Value) -> &'static str {
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
        return "unavailable";
    };
    let deadline = Instant::now() + Duration::from_secs(10);
    let Ok(mut child) = runner.start(deadline).await else {
        return "unavailable";
    };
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
