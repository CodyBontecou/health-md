#!/usr/bin/env python3
"""Qualify one installed Rust resume using a pinned, private synthetic source overlay."""

import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import stat
import subprocess
import sys
import tarfile

BASE = "454fc6cbd92f4b21b12daae58960d9e4b724fef1"
CLIENT = Path("apps/cli/crates/healthmd-client/src")
CLI = Path("apps/cli/crates/healthmd-cli")
PRIVATE_BIN = "healthmd-private-android-resume-oracle"
JOB = "01234567-89ab-4cde-8012-3456789abcdf"
SOURCE = "01234567-89ab-4cde-8012-3456789abcde"
ARGV = ["--json", "resume", JOB, "--timeout", "5", "--wake-timeout", "0", "--format", "json"]
ARTIFACT_BYTES = 1242
ARTIFACT_HASH = "549c33f82103a799e92bfdaeac6f25970633994fcc3f3a2cf19b1ff3b2a275e8"
PINS = {
    CLIENT / "direct.rs": "4fce39e7c84e8e6c5cf9ab04db5fe8f21af617fb30cb6c19a8210f7cb10456cf",
    CLIENT / "direct_fake_peer_tests.rs": "2294a1a66b4e8bce8007d99422fea4ff45a2fa3e5ef9214a88bc5d9ecd3f4ac5",
    CLIENT / "v2_receiver.rs": "54ff5a79ab911c3be20bbf7348895d9db9159007e20d52f2724c69c0aefc36c3",
    CLI / "src/main.rs": "bb67939b4d9c407c7629bce7370c57ddbbae7c3db626280f083c4cbc64fa7236",
    CLI / "Cargo.toml": "201d0f70fa97365caf680c0bacaaeebc0a2c56ac41c1e13803f3011798920e1c",
    Path("apps/cli/Cargo.lock"): "104bfcb3bc5dabfe303aaef81b6d94c8e5289e938bb7fd5ba2371ef10007dda8",
}
ARCHIVE = (
    "apps/cli/Cargo.toml", "apps/cli/Cargo.lock", "apps/cli/rust-toolchain.toml",
    "apps/cli/crates", "packages/healthmd-core-rust", "packages/contracts",
)
FIXTURES = Path(__file__).resolve().parents[1] / "tests/typescript-host"
TEMPLATE = FIXTURES / "android-raw-resume-owner.rs.txt"
EXPECTED = FIXTURES / "android-raw-resume-expected.json"


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def sha(path):
    hash_value = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            hash_value.update(chunk)
    return hash_value.hexdigest()


def json_file(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def replace_exact(text, before, after):
    assert text.count(before) == 1, repr(before)
    return text.replace(before, after, 1)


def between(text, first, last):
    assert text.count(first) == 1, first
    start = text.index(first)
    end = text.index(last, start + len(first))
    return text[start:end]


def client_overlay(snapshot):
    direct = snapshot / CLIENT / "direct.rs"
    direct_source = direct.read_text()
    direct_source = replace_exact(
        direct_source, "#[cfg(test)]\ntokio::task_local! {\n    static SYNTHETIC_RESUME_LISTENER",
        "tokio::task_local! {\n    static SYNTHETIC_RESUME_LISTENER",
    )
    original_bind = between(direct_source, "async fn bind_listener(", "#[derive(Clone, Copy, Default)]")
    private_bind = replace_exact(
        original_bind, "    #[cfg(test)]\n    if let Ok(listener) = SYNTHETIC_RESUME_LISTENER.try_with",
        "    SYNTHETIC_RESUME_LISTENER.try_with",
    )
    private_bind = replace_exact(private_bind, """    }) {
        return listener;
    }

    TcpListener::bind(("0.0.0.0", port))
        .await
        .map_err(connection_error)""", """    }).map_err(|_| ClientError::Connection("private resume listener scope required".into()))?""")
    direct_source = replace_exact(direct_source, original_bind, private_bind)
    direct.write_text(direct_source + '''
#[path = "synthetic_installed_resume.rs"]
pub mod synthetic_installed_resume;
''')

    receiver = snapshot / CLIENT / "v2_receiver.rs"
    receiver_source = receiver.read_text()
    fixture = between(
        receiver_source, "    pub(crate) struct RawSnapshotFixture {",
        "    #[test]\n    fn android_raw_snapshot_transfer_is_durable_and_validated",
    )
    (receiver.parent / "synthetic_installed_raw_fixture.rs").write_text('''use chrono::Duration;
use healthmd_protocol::{
    encoding::SwiftUuid, models::TransferChunk, transfer::encode_binary_chunk,
    v2::{ArtifactSchema, DateSelection, ExportProduct, PeerBinding,
         RawSnapshotFormat, RawSnapshotScope, ResolvedRange},
};
use super::*;

''' + fixture)
    receiver.write_text(receiver_source + '''
#[path = "synthetic_installed_raw_fixture.rs"]
mod synthetic_installed_raw_fixture;
pub(crate) use synthetic_installed_raw_fixture::raw_snapshot_fixture as installed_raw_snapshot_fixture;
''')

    peer_source = (snapshot / CLIENT / "direct_fake_peer_tests.rs").read_text()
    reconcile = between(
        peer_source, "async fn reconcile_retained_android_acknowledgement(",
        "fn assert_unchanged_android_resume_artifact(",
    )
    oracle = between(
        peer_source, "async fn android_raw_resume_reconciles_retained_final_acknowledgement()",
        "async fn android_export_rejection_preserves_reason_and_terminal_state()",
    )
    oracle = oracle[:oracle.rindex("\n}")]

    credentials = between(peer_source, "#[derive(Clone, Default)]\nstruct MemoryCredentials", "fn test_client(")
    credentials = replace_exact(credentials, "struct MemoryCredentials(", "pub struct MemoryCredentials(")
    peer = between(reconcile, "    let peer = async {", "    let (result, ())")
    peer = peer.replace("client.identity.installation_id", "owner_id")
    peer = replace_exact(peer, "Some(trust)", "Some(&trust)")
    completion = between(
        oracle + "\n@end\n", "    let mut expected = awaiting.clone();", "\n@end",
    )
    completion = replace_exact(completion, "client.v2_job_record(job_id)", "jobs.load(job_id)")
    completion = replace_exact(completion, "(6, 3, 0)", "(3, 2, 0)")
    template = TEMPLATE.read_text()
    snippets = {
        "credential-and-client": credentials + between(peer_source, "fn test_client_with_credentials(", "async fn connect_fake_mobile("),
        "authentication-and-hello": between(peer_source, "async fn authenticate_fake_mobile(", "async fn pair_fake_ios("),
        "unchanged-artifact-assertion": between(peer_source, "fn assert_unchanged_android_resume_artifact(", "#[tokio::test]"),
        "seed": between(oracle, "    let now = Utc::now()", "    assert!(matches!("),
        "listener": between(reconcile, "    let listener = TcpListener::bind", "    let resume ="),
        "peer": peer,
        "completion": completion,
    }
    for name, snippet in snippets.items():
        marker = f"    // @{name}@" if name in {"seed", "listener", "peer", "completion"} else f"// @{name}@"
        template = replace_exact(template, marker, snippet.rstrip())
    (direct.parent / "synthetic_installed_resume.rs").write_text(template)


def cli_overlay(snapshot):
    cli = snapshot / CLI / "src/main.rs"
    cli_source = cli.read_text()
    manifest = snapshot / CLI / "Cargo.toml"
    private_manifest = replace_exact(
        manifest.read_text(), '\nname = "healthmd"\npath = "src/main.rs"',
        f'\nname = "{PRIVATE_BIN}"\npath = "src/main.rs"',
    )
    manifest.write_text(replace_exact(
        private_manifest, 'default-run = "healthmd"', f'default-run = "{PRIVATE_BIN}"',
    ))
    argv = ", ".join(json.dumps(arg) for arg in ARGV)
    cli_source = replace_exact(cli_source, "fn main() -> ExitCode {\n", f'''fn main() -> ExitCode {{
    let arguments = std::env::args_os().skip(1).collect::<Vec<_>>();
    if arguments != [{argv}].map(std::ffi::OsString::from) {{
        eprintln!("healthmd: private Android resume unavailable");
        return ExitCode::from(1);
    }}
''')
    cli_source = replace_exact(
        cli_source, "async fn wait_for_wake_window(\n    client: &DirectClient,",
        "async fn wait_for_wake_window<C: healthmd_client::credentials::CredentialStore>(\n    client: &DirectClient<C>,",
    )
    begin = cli_source.index("async fn direct_resume(")
    end = cli_source.index("\nasync fn direct_cancel(", begin)
    start, resume, remaining = cli_source[:begin], cli_source[begin:end], cli_source[end:]
    # Scope substitutions to direct_resume's original constructor and leave other commands intact.
    marker = "    let client = DirectClient::open().map_err(client_error)?;\n    match client.v2_job_record(job_id) {"
    assert resume.startswith("async fn direct_resume(")
    assert resume.count(marker) == 1
    original_head, body = resume.split(marker, 1)
    original_head = replace_exact(original_head, "    port: u16,", "    _port: u16,")
    assert body.count("wait_for_wake_window(&client,") == 2
    body = body.replace("wait_for_wake_window(&client,", "wait_for_wake_window(client,")
    cli.write_text(start + original_head + '''    healthmd_client::direct::synthetic_installed_resume::run(|client, port| async move {
        direct_resume_with_fixture(options, device, port, job_id, &client).await
    }).await
}

#[allow(clippy::too_many_lines)]
async fn direct_resume_with_fixture<C: healthmd_client::credentials::CredentialStore>(
    options: ResumeArgs,
    device: Option<Uuid>,
    port: u16,
    job_id: Uuid,
    client: &DirectClient<C>,
) -> Result<CommandSuccess, CommandError> {
    match client.v2_job_record(job_id) {''' + body + remaining)


def stage(repository, output):
    snapshot = output / "source"
    snapshot.mkdir()
    archive = subprocess.check_output(["git", "archive", BASE, *ARCHIVE], cwd=repository)
    with tarfile.open(fileobj=io.BytesIO(archive)) as bundle:
        for entry in bundle:
            path = Path(entry.name)
            assert not path.is_absolute() and ".." not in path.parts
            if entry.isdir():
                continue
            assert entry.isfile(), entry.name
            target = snapshot / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.extractfile(entry) as source, target.open("xb") as copied:
                shutil.copyfileobj(source, copied)
    for path, expected in PINS.items():
        assert sha(snapshot / path) == expected, str(path)
    client_overlay(snapshot)
    cli_overlay(snapshot)
    source_pins = {
        str(path.relative_to(snapshot)): sha(path)
        for path in sorted(snapshot.rglob("*")) if path.is_file()
    }
    json_file(output / "source-pins.json", source_pins)
    return snapshot, source_pins


def inspect(root, stdout):
    assert sorted(path.name for path in root.iterdir()) == [
        "before-identity.json", "before-record.json", "proof.json", "state",
    ]
    state = root / "state"
    before = json.loads((root / "before-record.json").read_bytes())
    after = json.loads((state / "jobs-v2" / JOB / "record.json").read_bytes())
    assert before["version"] == 2
    assert before["request"]["job_id"] == JOB
    assert before["request"]["source_installation_id"] == SOURCE
    assert before["peer_binding"]["source_installation_id"] == SOURCE
    assert before["state"] == "awaiting_peer_acknowledgement"
    assert after["state"] == "completed"
    assert after["message"] == "Android confirmed direct export completion."
    changed = {key for key in before.keys() | after.keys() if before.get(key) != after.get(key)}
    assert changed.issubset({"state", "updated_at", "message"})
    assert before["committed_partitions"] == 1 and before["committed_bytes"] == ARTIFACT_BYTES
    identity = state / "identity.json"
    assert identity.read_bytes() == (root / "before-identity.json").read_bytes()
    artifact = state / "response-spools-v2" / JOB / "android-raw-snapshot.json"
    assert stat.S_ISREG(artifact.lstat().st_mode) and artifact.read_bytes() == stdout
    assert before["response_artifact"] == {
        "path": str(artifact), "byte_count": ARTIFACT_BYTES, "sha256": ARTIFACT_HASH,
        "product_id": before["request"]["product"]["product_id"], "status": "success",
    }
    spools = state / "artifact-spools-v2"
    assert sorted(path.name for path in spools.iterdir()) == ["unrelated-synthetic"]
    assert (spools / "unrelated-synthetic/sentinel").read_bytes() == b"preserve unrelated synthetic spool"
    proof = json.loads((root / "proof.json").read_bytes())
    assert 0 < proof.pop("loopback_port") <= 65535
    assert proof == {
        "fixed_peer_confirmations": 1, "new_transfer_frames": 0, "memory_credential_reads": 3,
        "memory_credential_writes": 2, "memory_credential_deletes": 0,
    }
    return {"before_record_sha256": sha(root / "before-record.json"),
            "after_record_sha256": sha(state / "jobs-v2" / JOB / "record.json"),
            "expected_source": SOURCE, "native_proof": proof}


def run_owned(command, directory, env, timeout, log=None):
    output = subprocess.PIPE if log is None else log
    errors = subprocess.PIPE if log is None else subprocess.STDOUT
    with subprocess.Popen(command, cwd=directory, env=env, stdin=subprocess.DEVNULL,
                          stdout=output, stderr=errors, start_new_session=True) as child:
        try:
            stdout, stderr = child.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.communicate()
            raise
    return subprocess.CompletedProcess(command, child.returncode, stdout, stderr)


def qualify(repository, output, snapshot, source_pins, receipt):
    assert platform.system() == "Darwin"
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location("native_verify", repository / "scripts/native/verify.py")
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    target = repository / "apps/cli/target"
    native_roots = output / "native-roots"
    native_roots.mkdir(mode=0o700)
    env = os.environ.copy()
    for name in ("CARGO_HOME", "GRADLE_USER_HOME", "RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS", "RUSTC",
                 "RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER", "CARGO_BUILD_RUSTFLAGS"):
        env.pop(name, None)
    env.update(CARGO_NET_OFFLINE="true", CARGO_TARGET_DIR=str(target),
               HEALTHMD_SYNTHETIC_RESUME_ROOT=str(native_roots))
    command = ["rustup", "run", "1.88.0", "cargo", "build", "--offline", "--locked",
               "-p", "healthmd-cli", "--bin", PRIVATE_BIN]
    receipt.update(build_command=command, checks=[])
    with verify.build_lock(Path(verify.git(repository, "rev-parse", "--path-format=absolute", "--git-common-dir")) /
                           "healthmd-native-verification.lock", 900):
        receipt["disk"] = subprocess.check_output(["df", "-h", "/"], text=True)
        assert shutil.disk_usage("/").free >= 100 * 1024**3, "Run the documented disk hygiene procedure before building"
        with (output / "cargo.log").open("xb") as log:
            result = run_owned(command, snapshot / "apps/cli", env, timeout=900, log=log)
        receipt["build_exit"] = result.returncode
        assert result.returncode == 0
        assert source_pins == {str(path.relative_to(snapshot)): sha(path)
                               for path in sorted(snapshot.rglob("*")) if path.is_file()}
        oracle = output / "retained-rust-oracle"
        shutil.copy2(target / "debug" / PRIVATE_BIN, oracle)
    receipt["oracle_sha256"] = sha(oracle)
    expected_stdout = EXPECTED.read_bytes()
    assert len(expected_stdout) == ARTIFACT_BYTES and digest(expected_stdout) == ARTIFACT_HASH
    seen = set()
    for name in ("first", "second"):
        trial = output / name
        executable = trial / "bin/healthmd"
        executable.parent.mkdir(parents=True, mode=0o700)
        shutil.copy2(oracle, executable)
        assert sha(executable) == receipt["oracle_sha256"]
        process_env = {"NO_COLOR": "1", "TERM": "dumb"}
        if name == "first":
            denied = run_owned([executable, *ARGV[:-1]], trial, process_env, timeout=15)
            assert denied.returncode == 1 and denied.stdout == b""
            assert denied.stderr == b"healthmd: private Android resume unavailable\n"
            assert not list(native_roots.iterdir())
        command = [str(executable), *ARGV]
        run = run_owned(command, trial, process_env, timeout=20)
        (trial / "stdout.bin").write_bytes(run.stdout)
        (trial / "stderr.bin").write_bytes(run.stderr)
        fresh = set(native_roots.iterdir()) - seen
        assert run.returncode == 0 and run.stderr == b""
        assert len(run.stdout) == ARTIFACT_BYTES and digest(run.stdout) == ARTIFACT_HASH
        assert run.stdout == expected_stdout
        assert len(fresh) == 1
        root = fresh.pop()
        assert root.is_dir() and not root.is_symlink() and root.name.startswith("native-resume-")
        assert stat.S_IMODE(root.stat().st_mode) == 0o700
        seen.add(root)
        receipt["checks"].append({
            "command": command, "cwd": str(trial), "exit": run.returncode,
            "stdout_bytes": len(run.stdout), "stdout_sha256": digest(run.stdout), "stderr_bytes": len(run.stderr),
            **inspect(root, run.stdout),
        })


def main():
    if not __debug__:
        raise SystemExit("Run the qualifier with Python assertions enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--stage-only", action="store_true")
    args = parser.parse_args()
    repository = Path(subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"], cwd=Path(__file__).resolve().parent, text=True,
    ).strip()).resolve()
    allowed = repository / ".pi/rn-migration/desktop-resume-success-next/installed-next"
    output = args.output.resolve()
    if allowed not in output.parents:
        parser.error("--output must be a fresh directory under the private resume proof")
    output.mkdir(mode=0o700, parents=False)
    receipt = {"base": BASE, "argv": ARGV, "qualifier_sha256": sha(Path(__file__)),
               "template_sha256": sha(TEMPLATE), "fixture_sha256": sha(EXPECTED),
               "status": "pending", "unrun": [
                   "Installed TypeScript, production dispatch/signing, real OS credentials, devices and rollback",
                   "Caller-specified port, stdout failure, streaming sizes and file destinations",
               ]}
    try:
        assert receipt["fixture_sha256"] == ARTIFACT_HASH
        snapshot, pins = stage(repository, output)
        receipt["source_pins_sha256"] = sha(output / "source-pins.json")
        if args.stage_only:
            receipt["status"] = "staged"
        else:
            qualify(repository, output, snapshot, pins, receipt)
            receipt["status"] = "passed"
    except BaseException:
        receipt["status"] = "failed"
        raise
    finally:
        json_file(output / "receipt.json", receipt)


if __name__ == "__main__":
    main()
