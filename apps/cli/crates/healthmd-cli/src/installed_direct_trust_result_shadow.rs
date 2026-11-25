//! Compare an already emitted native trust result for an exact synthetic installation.

use std::{io::IsTerminal as _, path::Path};

use healthmd_client::storage::StorageLayout;
#[cfg(windows)]
use healthmd_client::{
    ClientError,
    direct::{PrivateExportResultRunner, WindowsTrustResultFixture},
};
use healthmd_protocol::transfer::sha256_hex;
use serde_json::{Value, json};
use uuid::Uuid;

#[cfg(unix)]
use crate::installed_result_comparison::{compare_settled, write_report};
use crate::{Cli, Command, DirectArgs, DirectCommand, output};

include!(env!("HEALTHMD_INSTALLED_DIRECT_TRUST_RESULT_SHADOW_CONFIG"));

pub(super) struct Observation {
    arguments: Vec<String>,
    command: &'static str,
    device_id: Option<Uuid>,
    #[cfg(windows)]
    fixture: WindowsTrustResultFixture,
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
        {
            return None;
        }
        #[cfg(unix)]
        if !qualified_store() {
            return None;
        }
        #[cfg(windows)]
        let fixture = {
            let root = Path::new(QUALIFICATION_STORE_ROOT);
            if StorageLayout::discover().ok()?.root != root {
                return None;
            }
            WindowsTrustResultFixture::open(
                root,
                Path::new(RESULT_REPORT_ROOT),
                QUALIFICATION_IDENTITY_SHA256,
            )
            .ok()?
        };
        Some(Self {
            arguments,
            command,
            device_id,
            #[cfg(windows)]
            fixture,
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
        #[cfg(unix)]
        {
            let verdict =
                compare_settled(Path::new(BUNDLE_ROOT), MANIFEST_DIGEST, frame, &expected).await;
            write_report(Path::new(RESULT_REPORT_ROOT), "trust", verdict);
        }
        #[cfg(windows)]
        self.fixture.report(compare_windows(frame, &expected).await);
    }
}

#[cfg(unix)]
fn qualified_store() -> bool {
    use std::{fs, os::unix::fs::MetadataExt as _};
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

#[cfg(windows)]
async fn compare_windows(frame: Value, expected: &Value) -> &'static str {
    use std::time::Duration;
    use tokio::time::Instant;
    use tokio_util::sync::CancellationToken;

    let Ok(runner) = PrivateExportResultRunner::from_installed_slot(
        Path::new(BUNDLE_ROOT),
        ARCHIVE_DIGEST,
        MANIFEST_DIGEST,
    ) else {
        return "unavailable";
    };
    let Ok(mut interrupt) = tokio::signal::windows::ctrl_c() else {
        return "unavailable";
    };
    let cancellation = CancellationToken::new();
    let comparison = runner.replay(
        frame,
        Instant::now() + Duration::from_secs(20),
        Duration::from_secs(3),
        &cancellation,
    );
    tokio::pin!(comparison);
    let result = tokio::select! {
        biased;
        _ = interrupt.recv() => {
            cancellation.cancel();
            comparison.await
        }
        result = &mut comparison => result,
    };
    match result {
        Ok(_) if cancellation.is_cancelled() => "skipped",
        Ok(value) if &value == expected => "match",
        Ok(_) => "mismatch",
        Err(ClientError::WaitCancelled) => "skipped",
        Err(_) => "unavailable",
    }
}
