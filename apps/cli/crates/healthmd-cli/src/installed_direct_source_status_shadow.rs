//! Compare readiness in a pinned private installation after native authentication and wake lookup.

#[cfg(unix)]
use std::{fs, os::unix::fs::MetadataExt as _};
use std::{io::IsTerminal as _, path::Path};

#[cfg(windows)]
use healthmd_client::direct::{WindowsSettledResultFixture, WindowsSettledResultRole};
use healthmd_client::{
    direct::{SourceStatus, StatusResult},
    storage::StorageLayout,
};
use healthmd_protocol::transfer::sha256_hex;
use serde_json::{Value, json};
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

#[cfg(windows)]
fn open_qualification_store() -> Option<WindowsSettledResultFixture> {
    let root = Path::new(QUALIFICATION_STORE_ROOT);
    if StorageLayout::discover().ok()?.root != root
        || std::env::var_os("HEALTHMD_NO_WAKE").as_deref() != Some("1".as_ref())
    {
        return None;
    }
    WindowsSettledResultFixture::open(
        root,
        Path::new(RESULT_REPORT_ROOT),
        QUALIFICATION_IDENTITY_SHA256,
    )
    .ok()
}

#[cfg(windows)]
fn qualification_store() -> bool {
    open_qualification_store().is_some()
}

pub(super) async fn observe(
    installation: Uuid,
    selected: Option<Uuid>,
    result: &StatusResult,
    incumbent: &Value,
) {
    if installation.to_string() != QUALIFICATION_INSTALLATION
        || selected.is_none_or(|device| device != result.peer_capabilities.installation_id.0)
    {
        return;
    }
    #[cfg(unix)]
    if !qualification_store() {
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
    #[cfg(windows)]
    let Some(fixture) = open_qualification_store() else {
        return;
    };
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
    #[cfg(unix)]
    {
        let result = crate::installed_result_comparison::compare_settled(
            Path::new(BUNDLE_ROOT),
            MANIFEST_DIGEST,
            frame,
            &receipt,
        )
        .await;
        eprintln!("healthmd Direct source status shadow: {result}");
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
        fixture.report(WindowsSettledResultRole::SourceStatus, result);
    }
}
