//! Compare readiness in a pinned private installation after native authentication and wake lookup.

use std::{fs, io::IsTerminal as _, os::unix::fs::MetadataExt as _, path::Path, time::Duration};

use healthmd_client::{
    ClientError,
    direct::{PrivateAgentDataRunner, SourceStatus, StatusResult},
    storage::StorageLayout,
};
use healthmd_protocol::transfer::sha256_hex;
use serde_json::{Value, json};
use tokio::time::{Instant, timeout_at};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{output, requested_output_mode};

include!(env!(
    "HEALTHMD_INSTALLED_DIRECT_SOURCE_STATUS_SHADOW_CONFIG"
));

#[allow(unexpected_cfgs)]
#[cfg(healthmd_installed_direct_source_status_fixture)]
#[path = "installed_direct_source_status_fixture.rs"]
mod fixture;
#[allow(unexpected_cfgs)]
#[cfg(healthmd_installed_direct_source_status_fixture)]
pub(super) use fixture::{fixture_client, fixture_invocation_allowed};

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

pub(super) async fn observe(
    installation: Uuid,
    selected: Option<Uuid>,
    result: &StatusResult,
    incumbent: &Value,
) {
    if installation.to_string() != QUALIFICATION_INSTALLATION
        || selected.is_none_or(|device| device != result.peer_capabilities.installation_id.0)
        || !qualification_store()
    {
        return;
    }
    let arguments = std::env::args_os().skip(1).collect::<Vec<_>>();
    let Some(argv) = arguments
        .iter()
        .map(|word| word.to_str())
        .collect::<Option<Vec<_>>>()
    else {
        return;
    };
    let authenticated = result.peer_capabilities.installation_id.0.to_string();
    let source = match &result.status {
        SourceStatus::Ios(status) => json!({
            "platform": "ios", "name": status.name, "appActive": status.app_active,
            "protectedDataAvailable": status.protected_data_available,
            "activeJobId": status.active_job_id.as_ref().map(|id| id.0.to_string()),
            "canTriggerExports": status.can_trigger_file_exports,
            "canTriggerRawExports": status.can_trigger_raw_exports,
        }),
        SourceStatus::Android(status) => json!({
            "platform": "android", "name": status.source.display_name, "appVersion": status.source.app_version,
            "appActive": status.app_active, "protectedDataAvailable": status.protected_data_available,
            "activeJobId": status.active_job_id.map(|id| id.to_string()),
            "exportInProgress": status.export_in_progress, "availableProducts": status.available_products,
        }),
    };
    let wake_enrolled = match incumbent["wake_window"]["enrollment"]["mode"].as_str() {
        Some("enrolled") => true,
        Some("wait_only") => false,
        _ => return,
    };
    let mut view = json!({
        "installationId": installation.to_string(),
        "protocolVersion": result.application_protocol_version,
        "wakeEnrolled": wake_enrolled,
        "source": source,
    });
    let Ok(encoded) = serde_json::to_vec(&view) else {
        return;
    };
    let digest = sha256_hex(&encoded);
    if !ADMISSIONS.iter().any(|(peer, words, expected)| {
        *peer == authenticated && *words == argv.as_slice() && *expected == digest
    }) {
        return;
    }
    // Attest the complete native view except for the OS-assigned listener port.
    view["port"] = result.port.into();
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
        "version": 1, "role": "direct_source_status_compare", "argv": argv,
        "view": view,
        "presentation": { "terminal": terminal, "color": color, "columns": columns },
    });
    let Ok(mut interrupt) =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())
    else {
        eprintln!("healthmd Direct source status shadow: unavailable");
        return;
    };
    // The native result has already settled. An interrupt only cancels the optional comparison.
    let cancellation = CancellationToken::new();
    let comparison = compare(frame, &receipt, &cancellation);
    tokio::pin!(comparison);
    let result = tokio::select! {
        biased;
        _ = interrupt.recv() => {
            cancellation.cancel();
            comparison.await
        }
        result = &mut comparison => result,
    };
    eprintln!("healthmd Direct source status shadow: {result}");
}

async fn compare(frame: Value, expected: &Value, cancellation: &CancellationToken) -> &'static str {
    let Ok(runner) =
        PrivateAgentDataRunner::from_installed_bundle(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST)
    else {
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
        Ok(receipt) => match child.close_cancellable(deadline, cancellation).await {
            Ok(()) => Ok(receipt),
            Err(error) => Err(error),
        },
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
