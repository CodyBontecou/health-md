//! Compare an already emitted native trust result for an exact synthetic installation.

use std::{fs, io::IsTerminal as _, os::unix::fs::MetadataExt as _, path::Path};

use healthmd_client::storage::StorageLayout;
use healthmd_protocol::transfer::sha256_hex;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    Cli, Command, DirectArgs, DirectCommand,
    installed_result_comparison::{compare_settled, write_report},
    output,
};

include!(env!("HEALTHMD_INSTALLED_DIRECT_TRUST_RESULT_SHADOW_CONFIG"));

pub(super) struct Observation {
    arguments: Vec<String>,
    command: &'static str,
    device_id: Option<Uuid>,
}

impl Observation {
    pub(super) fn admit(cli: &Cli) -> Option<Self> {
        let (command, device_id) = match &cli.command {
            Command::Direct(DirectArgs {
                command:
                    Some(DirectCommand::Unpair {
                        device_id: Some(id),
                    }),
            }) => ("unpair", Some(*id)),
            Command::Direct(DirectArgs {
                command: Some(DirectCommand::ResetTrust { confirm: true }),
            }) => ("reset-trust", None),
            _ => return None,
        };
        let arguments = std::env::args_os()
            .skip(1)
            .map(|word| word.into_string().ok())
            .collect::<Option<Vec<_>>>()?;
        if !ADMITTED_ARGV
            .iter()
            .any(|argv| *argv == arguments.as_slice())
            || !qualified_store()
        {
            return None;
        }
        Some(Self {
            arguments,
            command,
            device_id,
        })
    }

    pub(super) async fn observe(
        &self,
        native: &Value,
        mode: output::OutputMode,
        exit: u8,
        outcome: &'static str,
    ) {
        match (outcome, exit) {
            ("success", 0) => {}
            (
                "direct_trust_invalid"
                | "direct_storage_unavailable"
                | "direct_storage_outcome_unknown",
                1,
            ) => {}
            ("direct_device_not_found", 1) if self.device_id.is_some() => {}
            _ => return,
        }
        let terminal = std::io::stdout().is_terminal();
        let color = output::color_enabled(terminal);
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
        let frame = json!({
            "version": 1,
            "role": "direct_trust_result_compare",
            "argv": self.arguments,
            "view": {"command": self.command, "deviceId": self.device_id, "outcome": outcome},
            "presentation": {"terminal": terminal, "color": color, "columns": std::env::var("COLUMNS").ok()},
        });
        let expected = json!({
            "exit": exit, "stdoutBytes": rendered.len(), "stdoutSha256": sha256_hex(&rendered),
            "stderrBytes": 0, "consumed": 1,
        });
        let verdict =
            compare_settled(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST, frame, &expected).await;
        write_report(Path::new(RESULT_REPORT_ROOT), "trust", verdict);
    }
}

fn qualified_store() -> bool {
    let root = Path::new(QUALIFICATION_STORE_ROOT);
    if !StorageLayout::discover().is_ok_and(|layout| layout.root == root)
        || !root.canonicalize().is_ok_and(|resolved| resolved == root)
        || !root
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_dir() && metadata.mode() & 0o077 == 0)
    {
        return false;
    }
    let identity = root.join("identity.json");
    identity
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.nlink() == 1 && metadata.len() <= 4096)
        && fs::read(identity).is_ok_and(|bytes| sha256_hex(&bytes) == QUALIFICATION_IDENTITY_SHA256)
}
