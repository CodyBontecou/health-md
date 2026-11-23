//! Post-commit comparison for an isolated Codex setup fixture.

use std::{fs, io::Read as _, os::unix::fs::MetadataExt as _, path::Path, time::Duration};

use healthmd_cli::onboarding::CodexSetupReceipt;
use healthmd_client::direct::PrivateAgentDataRunner;
use healthmd_protocol::{encoding::canonical_json, transfer::sha256_hex};
use serde_json::{Map, Value, json};
use tokio::time::{Instant, timeout_at};
use toml_edit::DocumentMut;
use uuid::Uuid;

include!(env!("HEALTHMD_INSTALLED_CODEX_SETUP_SHADOW_CONFIG"));

const MAXIMUM_FIXTURE_BYTES: u64 = 4096;
const EXPORT_TOOLS: [&str; 4] = [
    "healthmd_export_files",
    "healthmd_export_raw",
    "healthmd_export_job_resume",
    "healthmd_export_job_cancel",
];

pub(super) async fn observe(
    receipt: &CodexSetupReceipt,
    device: Option<Uuid>,
    port: u16,
    outcome: &Value,
    pairing: Option<Value>,
) {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    let Some(argv) = args
        .iter()
        .map(|word| word.to_str())
        .collect::<Option<Vec<_>>>()
    else {
        return;
    };
    if !argv.contains(&"--json")
        || !ADMITTED_ARGV.contains(&argv.as_slice())
        || receipt.command != Path::new(QUALIFICATION_COMMAND)
        || receipt.config_path != Path::new(QUALIFICATION_CONFIGURATION)
    {
        return;
    }
    let Some(settings) = owned_fixture_settings(&receipt.config_path) else {
        return;
    };
    if settings["command"] != json!(receipt.command) || settings["args"] != json!(receipt.args) {
        return;
    }
    let (Ok(settings_bytes), Ok(mut stdout)) = (
        canonical_json(&settings),
        serde_json::to_vec_pretty(outcome),
    ) else {
        return;
    };
    stdout.push(b'\n');
    let mut frame = json!({
        "version": if pairing.is_some() { 2 } else { 1 },
        "role": "codex_setup_configuration_compare", "changed": receipt.changed,
        "binding": { "command": receipt.command, "configPath": receipt.config_path,
                     "deviceId": device.map(|id| id.to_string()), "port": port },
    });
    if let Some(pairing) = pairing {
        frame["pairing"] = pairing;
    }
    let expected = json!({ "settings": digest(&settings_bytes), "stdout": digest(&stdout) });
    let result = compare(frame, expected).await;
    eprintln!("healthmd Codex setup shadow: {result}");
}

#[allow(unexpected_cfgs)]
#[cfg(healthmd_installed_codex_paired_receipt_shadow)]
pub(super) async fn observe_paired(
    receipt: &CodexSetupReceipt,
    pairing: &super::SetupPairing,
    port: u16,
    outcome: &Value,
) {
    let Some(device) = pairing.device_id else {
        return;
    };
    if device.to_string() != QUALIFICATION_PAIRED_DEVICE {
        return;
    }
    let metadata = match pairing.status {
        "already_paired" if pairing.receipt.is_null() => json!({ "status": "already_paired" }),
        "paired" => {
            let Ok(bytes) = canonical_json(&pairing.receipt) else {
                return;
            };
            if sha256_hex(&bytes) != QUALIFICATION_PAIRING_RECEIPT_SHA256
                || pairing.receipt["device"]["installation_id"] != device.to_string()
                || pairing.receipt["device"]["platform"] != "ios"
            {
                return;
            }
            json!({
                "status": "paired",
                "displayName": pairing.receipt["device"]["name"],
                "port": pairing.receipt["listener"]["port"],
                "addresses": pairing.receipt["listener"]["addresses"],
            })
        }
        _ => return,
    };
    observe(receipt, Some(device), port, outcome, Some(metadata)).await;
}

fn digest(bytes: &[u8]) -> Value {
    json!({ "bytes": bytes.len(), "sha256": sha256_hex(bytes) })
}

fn owned_fixture_settings(path: &Path) -> Option<Value> {
    let parent = path.parent()?;
    if parent.canonicalize().ok()? != parent {
        return None;
    }
    let directory = parent.symlink_metadata().ok()?;
    let before = path.symlink_metadata().ok()?;
    if !directory.is_dir()
        || directory.mode() & 0o077 != 0
        || !before.is_file()
        || before.len() > MAXIMUM_FIXTURE_BYTES
        || before.nlink() != 1
        || before.mode() & 0o077 != 0
    {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let held = file.metadata().ok()?;
    if (held.dev(), held.ino()) != (before.dev(), before.ino()) {
        return None;
    }
    let mut text = String::new();
    file.take(MAXIMUM_FIXTURE_BYTES + 1)
        .read_to_string(&mut text)
        .ok()?;
    if text.len() as u64 > MAXIMUM_FIXTURE_BYTES {
        return None;
    }
    let doc = text.parse::<DocumentMut>().ok()?;
    let server = doc.get("mcp_servers")?.get("healthmd")?;
    let args = server
        .get("args")?
        .as_array()?
        .iter()
        .map(toml_edit::Value::as_str)
        .collect::<Option<Vec<_>>>()?;
    let tool_table = server.get("tools")?;
    let tools = EXPORT_TOOLS
        .into_iter()
        .map(|name| {
            let approval = tool_table.get(name)?.get("approval_mode")?.as_str()?;
            Some((name.to_owned(), json!({ "approval_mode": approval })))
        })
        .collect::<Option<Map<String, Value>>>()?;
    Some(json!({
        "command": server.get("command")?.as_str()?, "args": args, "enabled": server.get("enabled")?.as_bool()?,
        "startup_timeout_sec": server.get("startup_timeout_sec")?.as_integer()?,
        "tool_timeout_sec": server.get("tool_timeout_sec")?.as_integer()?,
        "default_tools_approval_mode": server.get("default_tools_approval_mode")?.as_str()?, "tools": tools,
    }))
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
