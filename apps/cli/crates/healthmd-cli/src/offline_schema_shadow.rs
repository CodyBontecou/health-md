// Build-only developer checkpoint. The ordinary build omits this whole module.
use std::{
    ffi::OsString,
    fs::{self, File, Metadata, OpenOptions},
    io::{Read as _, Write as _},
    os::unix::fs::{MetadataExt as _, OpenOptionsExt as _},
    path::Path,
    process::Stdio,
    time::{Duration, Instant},
};

use serde_json::Value;
use sha2::{Digest as _, Sha256};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

use crate::{McpSchemaArgs, output::OutputMode};

// The trusted local build recipe supplies a reviewed fixed bootstrap and tool path.
// Nothing in the ordinary command's environment or arguments can choose either.
include!(env!("HEALTHMD_DEV_SCHEMA_SHADOW_CONFIG"));

const SELECTOR: [&str; 5] = ["--json", "mcp", "schema", "--data", "healthmd_data_catalog"];
const RESPONSE_BYTES: usize = 1_762;
const FRAME_LIMIT: usize = RESPONSE_BYTES + 1;
const SCRIPT_LIMIT: usize = 512 * 1024;
const DEADLINE: Duration = Duration::from_secs(3);
const REAP_GRACE: Duration = Duration::from_millis(100);

pub(super) fn eligible(
    argv: &[OsString],
    options: &McpSchemaArgs,
    mode: OutputMode,
    terminal: bool,
) -> bool {
    !terminal
        && mode == OutputMode::Json
        && options.data
        && options.tool.as_deref() == Some(SELECTOR[4])
        && argv.len() == SELECTOR.len()
        && argv
            .iter()
            .zip(SELECTOR)
            .all(|(word, expected)| word.as_os_str() == std::ffi::OsStr::new(expected))
}

fn stable(left: &Metadata, right: &Metadata) -> bool {
    left.dev() == right.dev()
        && left.ino() == right.ino()
        && left.uid() == right.uid()
        && left.gid() == right.gid()
        && left.mode() == right.mode()
        && left.nlink() == right.nlink()
        && left.len() == right.len()
        && left.mtime() == right.mtime()
        && left.mtime_nsec() == right.mtime_nsec()
        && left.ctime() == right.ctime()
        && left.ctime_nsec() == right.ctime_nsec()
}

fn authenticate_node(path: &Path, started: Instant) -> Option<()> {
    if path.canonicalize().ok()? != path {
        return None;
    }
    let metadata = path.symlink_metadata().ok()?;
    if !metadata.is_file() || metadata.mode() & 0o022 != 0 || metadata.len() != NODE_BYTES {
        return None;
    }
    let mut tool = File::open(path).ok()?;
    if !stable(&metadata, &tool.metadata().ok()?) {
        return None;
    }
    let mut hasher = Sha256::new();
    let mut remaining = NODE_BYTES;
    let mut block = vec![0; 64 * 1024];
    loop {
        if started.elapsed() >= DEADLINE {
            return None;
        }
        let size = tool.read(&mut block).ok()?;
        if size == 0 {
            break;
        }
        remaining = remaining.checked_sub(u64::try_from(size).ok()?)?;
        hasher.update(&block[..size]);
    }
    let digest: [u8; 32] = hasher.finalize().into();
    (remaining == 0
        && digest == NODE_SHA256
        && stable(&metadata, &tool.metadata().ok()?)
        && stable(&metadata, &path.symlink_metadata().ok()?))
    .then_some(())
}

struct Observation {
    outcome: &'static str,
    pid: Option<u32>,
    timed_out: bool,
    kill_requested: bool,
    reaped: bool,
}

impl Observation {
    const fn unavailable() -> Self {
        Self {
            outcome: "unavailable",
            pid: None,
            timed_out: false,
            kill_requested: false,
            reaped: false,
        }
    }
}

async fn run_node(path: &Path, expected: &[u8], remaining: Duration) -> Observation {
    let Ok(mut child) = tokio::process::Command::new(path)
        .args(["--permission", "--input-type=commonjs", "-"])
        .env_clear()
        .current_dir(PROOF_ROOT)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
    else {
        return Observation::unavailable();
    };
    let pid = child.id();
    let capture = tokio::time::timeout(remaining, async {
        let mut input = child.stdin.take().ok_or(io_error())?;
        let mut output = child
            .stdout
            .take()
            .ok_or(io_error())?
            .take(FRAME_LIMIT as u64);
        let mut errors = child.stderr.take().ok_or(io_error())?.take(1);
        let mut candidate = Vec::new();
        let mut unexpected = Vec::new();
        let write = async move { input.write_all(BOOTSTRAP).await };
        let (_, _, _, status) = tokio::try_join!(
            write,
            output.read_to_end(&mut candidate),
            errors.read_to_end(&mut unexpected),
            child.wait(),
        )?;
        Ok::<_, std::io::Error>((status, candidate, unexpected))
    })
    .await;
    match capture {
        Ok(Ok((status, bytes, stderr))) => Observation {
            outcome: if !status.success() || !stderr.is_empty() {
                "unavailable"
            } else if bytes == expected {
                "match"
            } else {
                "mismatch"
            },
            pid,
            timed_out: false,
            kill_requested: false,
            reaped: true,
        },
        error => {
            let kill_requested = child.start_kill().is_ok();
            let reaped = matches!(
                tokio::time::timeout(REAP_GRACE, child.wait()).await,
                Ok(Ok(_))
            );
            Observation {
                outcome: "unavailable",
                pid,
                timed_out: error.is_err(),
                kill_requested,
                reaped,
            }
        }
    }
}

fn io_error() -> std::io::Error {
    std::io::Error::other("closed shadow stream")
}

fn owned_proof_root() -> Option<&'static Path> {
    let root = Path::new(PROOF_ROOT);
    let metadata = root.symlink_metadata().ok()?;
    (root.canonicalize().ok()? == root
        && metadata.is_dir()
        && metadata.mode() & 0o777 == 0o700
        && metadata.dev() == PROOF_DEVICE
        && metadata.ino() == PROOF_INODE
        && metadata.uid() == PROOF_UID)
        .then_some(root)
}

fn proof(root: &Path, report: Observation) -> Option<()> {
    // The local harness owns this directory and reads only process counts/status.
    // This code never writes to the command output streams.
    let report = serde_json::json!({
        "candidate_invocations": u8::from(report.pid.is_some()),
        "candidate_pid": report.pid,
        "outcome": report.outcome,
        "timed_out": report.timed_out,
        "kill_requested": report.kill_requested,
        "reaped": report.reaped,
    });
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(root.join(format!("shadow-{}.json", std::process::id())))
        .ok()?;
    serde_json::to_writer(&mut file, &report).ok()?;
    file.write_all(b"\n").ok()
}

pub(super) fn observe(value: &Value) {
    let Some(root) = owned_proof_root() else {
        return;
    };
    let started = Instant::now();
    let result = (|| {
        if BOOTSTRAP.is_empty() || BOOTSTRAP.len() > SCRIPT_LIMIT {
            return None;
        }
        let mut incumbent = serde_json::to_vec_pretty(value).ok()?;
        incumbent.push(b'\n');
        if incumbent.len() != RESPONSE_BYTES {
            return None;
        }
        let node = Path::new(NODE_PATH);
        authenticate_node(node, started)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .ok()?;
        let remaining = DEADLINE.checked_sub(started.elapsed())?;
        Some(runtime.block_on(run_node(node, &incumbent, remaining)))
    })()
    .unwrap_or_else(Observation::unavailable);
    if owned_proof_root() == Some(root) {
        let _ = proof(root, result);
    }
}
