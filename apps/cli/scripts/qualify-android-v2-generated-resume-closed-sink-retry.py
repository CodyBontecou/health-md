#!/usr/bin/env python3
"""Qualify a native replay of one actual installed generated resume after closed stdout."""

import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile

HERE = Path(__file__).resolve().parent
if not __debug__:
    raise SystemExit("Run the qualifier with Python assertions enabled")
spec = importlib.util.spec_from_file_location(
    "generated_bridge", HERE / "qualify-android-v2-generated-resume-typescript.py"
)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

ROOT = bridge.ROOT
BASE = "8cf6a943db2f3d396d45619f19d9e96b18717dc7"
LANE = ROOT / ".pi/rn-migration/C2-next-same-root"
CLI = Path("apps/cli/crates/healthmd-cli")
CLIENT = Path("apps/cli/crates/healthmd-client/src")
BIN = "healthmd-private-generated-completed-retry"
TEMPLATE = bridge.HOST / "native-completed-retry.rs.txt"
JOB = bridge.JOB
RECEIPT = Path(f"state/response-spools-v2/{JOB}/file-receipt.json")
RECORD = Path(f"state/jobs-v2/{JOB}/record.json")
IDENTITY = Path("state/identity.json")
RUSTFMT = [
    "rustup", "run", "1.88.0", "rustfmt", "--edition", "2024", "--config",
    "skip_children=true",
]


def replace_exact(text, before, after):
    assert text.count(before) == 1, before
    return text.replace(before, after, 1)


def between(text, start, end):
    assert text.count(start) == 1, start
    offset = text.index(start)
    finish = text.index(end, offset + len(start))
    return text[offset:finish]


def owner_source(source):
    custody = (bridge.HOST / "native-custody.rs.txt").read_text()
    seal = (bridge.HOST / "native-seal.rs.txt").read_text()
    peers = (source / CLIENT / "direct_fake_peer_tests.rs").read_text()
    memory = between(
        peers, "#[derive(Clone, Default)]\nstruct MemoryCredentials", "fn test_client("
    )
    memory = replace_exact(memory, "struct MemoryCredentials(", "pub struct MemoryCredentials(")
    body = between(
        peers, "async fn android_generated_resume_reconciles_retained_final_acknowledgement()",
        "\n    let owner_id =",
    )
    trust = between(body, "    let trust = FakeMobileTrust {", "    let mut trusted =")
    trust = replace_exact(trust, "    let trust = ", "    ").rstrip()
    assert trust.endswith("};")
    generated = TEMPLATE.read_text()
    for name, value in {
        "native-custody": custody[custody.index("fn held_private_directory("):].rstrip(),
        "sealed-file": between(
            seal, "#[derive(Clone, Debug, Eq, PartialEq)]\nstruct SealedFileIdentity",
            "struct GeneratedAwaitingSeal",
        ).rstrip(),
        "memory-credential": memory.rstrip(),
        "fixture-trust": "fn fixture_trust() -> FakeMobileTrust {\n" + trust[:-1] + "\n}",
    }.items():
        generated = replace_exact(generated, f"// @{name}@", value)
    return generated


def stage(out):
    source = out / "source"
    source.mkdir(mode=0o700)
    native = bridge.load_tool("native_owner", "qualify-android-v2-generated-resume-native.py")
    archive = subprocess.check_output(["git", "archive", BASE, *native.ARCHIVE], cwd=ROOT)
    with tarfile.open(fileobj=io.BytesIO(archive)) as bundle:
        for entry in bundle:
            path = Path(entry.name)
            assert not path.is_absolute() and ".." not in path.parts
            if entry.isdir():
                continue
            assert entry.isfile(), entry.name
            target = source / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.extractfile(entry) as stream, target.open("xb") as copy:
                shutil.copyfileobj(stream, copy)
    direct = source / CLIENT / "direct.rs"
    code = direct.read_text()
    listener = between(code, "async fn bind_listener(", "#[derive(Clone, Copy, Default)]")
    code = replace_exact(
        code, listener,
        'async fn bind_listener(_port: u16) -> Result<TcpListener, ClientError> {\n'
        '    panic!("private completed replay attempted a listener");\n}\n\n',
    )
    direct.write_text(
        code + '\n#[path = "synthetic_completed_retry.rs"]\npub mod synthetic_completed_retry;\n'
    )
    owner = source / CLIENT / "synthetic_completed_retry.rs"
    owner.write_text(owner_source(source))

    main = source / CLI / "src/main.rs"
    code = main.read_text()
    args = ", ".join(json.dumps(arg) for arg in bridge.ARGV)
    code = replace_exact(
        code, "fn main() -> ExitCode {\n",
        f'''fn main() -> ExitCode {{
    let arguments = std::env::args_os().skip(1).collect::<Vec<_>>();
    if arguments != [{args}].map(std::ffi::OsString::from) {{
        eprintln!("healthmd: private completed replay unavailable");
        return ExitCode::from(1);
    }}
''',
    )
    wake = between(code, "async fn wait_for_wake_window(", "fn pinned_wake_device(")
    code = replace_exact(
        code, wake,
        '''async fn wait_for_wake_window<C: healthmd_client::credentials::CredentialStore>(
    _client: &DirectClient<C>,
    _device: Option<Uuid>,
    _port: u16,
    _options: WakeArgs,
) -> Result<(), CommandError> {
    panic!("private completed replay attempted wake");
}

''',
    )
    resume = between(code, "async fn direct_resume(", "\nasync fn direct_cancel(")
    checked = replace_exact(
        resume, "    let client = DirectClient::open().map_err(client_error)?;\n",
        "    let fixture = healthmd_client::direct::synthetic_completed_retry::RetryFixture::open(job_id).await;\n"
        "    let client = &fixture.client;\n",
    )
    checked = replace_exact(
        checked, '            let exit_code =\n                u8::from(result.receipt.status == "partial_success" && !options.allow_partial);',
        '            fixture.verify(&result);\n            let exit_code =\n'
        '                u8::from(result.receipt.status == "partial_success" && !options.allow_partial);',
    )
    assert checked.count("wait_for_wake_window(&client,") == 2
    checked = checked.replace("wait_for_wake_window(&client,", "wait_for_wake_window(client,")
    main.write_text(replace_exact(code, resume, checked))
    manifest = source / CLI / "Cargo.toml"
    content = replace_exact(
        manifest.read_text(), '\nname = "healthmd"\npath = "src/main.rs"',
        f'\nname = "{BIN}"\npath = "src/main.rs"',
    )
    manifest.write_text(replace_exact(content, 'default-run = "healthmd"', f'default-run = "{BIN}"'))
    subprocess.run([*RUSTFMT, direct, owner, main], check=True)
    return source


def fresh_completed_fixture(installed, native_root, prior):
    proof = json.loads((installed / "receipt.json").read_bytes())
    assert proof["status"] == "passed" and len(proof["checks"]) == 33
    (index, check), = (
        (index, row) for index, row in enumerate(proof["checks"], 1)
        if row["label"] == "first-sink"
    )
    assert check["command"][1:] == bridge.ARGV
    assert check["exit"] == 1 and not check["timed_out"] and check["stdout_bytes"] == 0
    streams = installed / f"{index:02d}-first-sink"
    assert (streams / "stdout.bin").read_bytes() == b""
    assert (streams / "stderr.bin").read_bytes() == bridge.FAIL
    pid = check["pid"]
    first = installed / "first"
    host_path = first / "proof" / f"host-{pid}.json"
    host = json.loads(host_path.read_bytes())
    assert host["release_authorized"] and host["typescript_accepted"]
    assert host["control_validated_before_v8"] and host["child_descriptor_verified"]
    assert host["dispatches"] == 2 and host["awaiting_reads"] == host["resume_calls"] == 1
    assert host["spawned"] == host["reaped"] == 1 and host["child_exit"] == host["node_exit"] == 0
    child_pid = host["child_pid"]
    evidence = native_root / "evidence" / str(child_pid)
    native_path = evidence / "proof.json"
    native = json.loads(native_path.read_bytes())
    assert native["pid"] == child_pid and native["outcome"] == native["final_state"] == "completed"
    assert native["fixed_peer_confirmations"] == native["new_resume_connections"] == 1
    assert native["new_resume_transfer_frames"] == 0
    selected = json.loads((first / f"native-{pid}.json").read_bytes())
    assert selected["host_proof_sha256"] == bridge.sha(host_path)
    assert selected["native_proof_sha256"] == bridge.sha(native_path)
    fixture = Path(selected["fixture"])
    assert fixture == Path(native["fixture_root"]) == fixture.resolve(strict=True)
    assert fixture.parent == native_root and fixture not in prior
    assert re.fullmatch(r"native-generated-[A-Za-z0-9]+", fixture.name)
    info = fixture.lstat()
    assert info.st_uid == os.geteuid() and (info.st_mode & 0o777) == 0o700
    saved = bridge.inventory(fixture)
    assert saved == selected["after_inventory"]
    expected = (evidence / "before-receipt.bin").read_bytes()
    digest = hashlib.sha256(expected).hexdigest()
    assert len(expected) == host["staged_bytes"] == host["expected_receipt_bytes"] == native["receipt_bytes"]
    assert digest == host["expected_receipt_sha256"] == native["receipt_sha256"]
    assert (fixture / RECEIPT).read_bytes() == expected
    assert (fixture / IDENTITY).read_bytes() == (evidence / "before-identity.json").read_bytes()
    actual_record = json.loads((fixture / RECORD).read_bytes())
    assert actual_record == json.loads((evidence / "after-record.json").read_bytes())
    assert actual_record["state"] == "completed" and actual_record["request"]["job_id"] == JOB
    assert (fixture / "destination/daily.md").read_bytes() == b"old\nfresh"
    assert not (fixture / "state/artifact-spools-v2" / JOB).exists()
    return fixture, info, saved, expected, {
        "installed_receipt_sha256": bridge.sha(installed / "receipt.json"),
        "closed_sink_pid": pid,
        "closed_sink_child_pid": child_pid,
        "host_proof_sha256": bridge.sha(host_path),
        "native_proof_sha256": bridge.sha(native_path),
    }


def main(args):
    out = args.output.resolve()
    assert out.parent == LANE and not out.exists()
    installed = bridge.LANE / (out.name + "-installed")
    assert not installed.exists()
    out.mkdir(mode=0o700)
    report = {"status": "pending", "baseline": BASE, "commands": []}
    def save():
        bridge.save(out / "receipt.json", report)

    def run(label, command, cwd, env, timeout, expected_exit, expected_output=None, expected_stderr=b""):
        command = [str(arg) for arg in command]
        actual_pid, code, stdout, stderr, timed_out = bridge.owned(command, cwd, env, timeout=timeout)
        (out / f"{label}.stdout.bin").write_bytes(stdout)
        (out / f"{label}.stderr.bin").write_bytes(stderr)
        report["commands"].append({
            "label": label, "argv": command, "cwd": str(cwd), "pid": actual_pid,
            "exit": code, "timeout": timed_out, "stdout_bytes": len(stdout),
            "stdout_sha256": hashlib.sha256(stdout).hexdigest(),
            "stderr_sha256": hashlib.sha256(stderr).hexdigest(),
        })
        save()
        assert not timed_out and code == expected_exit, label
        if expected_output is not None:
            assert stdout == expected_output and stderr == expected_stderr, label
        return actual_pid

    try:
        source = stage(out)
        files = {
            str(path.relative_to(source)): bridge.sha(path)
            for path in sorted(source.rglob("*")) if path.is_file()
        }
        bridge.save(out / "source-pins.json", files)
        report["source_pins_sha256"] = bridge.sha(out / "source-pins.json")
        passed = json.loads(args.native_build_receipt.read_bytes())
        native_root = Path(passed["native_root"]).resolve(strict=True)
        native_output = args.native_build_receipt.resolve(strict=True).parent
        assert bridge.LANE in native_output.parents
        assert native_root == native_output / "native-roots"
        prior = set(native_root.iterdir())
        bridge.execute(argparse.Namespace(**{**vars(args), "output": installed}))
        fixture, info, before, expected, evidence = fresh_completed_fixture(installed, native_root, prior)
        report.update(evidence)
        report["fixture"] = {"dev": info.st_dev, "ino": info.st_ino, "name": fixture.name}
        report["state_before_sha256"] = hashlib.sha256(json.dumps(before, sort_keys=True).encode()).hexdigest()
        proof = out / "proof"
        proof.mkdir(mode=0o700)
        target = ROOT / "apps/cli/target"
        compiled = target / "debug" / BIN
        runtime = out / "healthmd"
        sanitized = {"NO_COLOR": "1", "TERM": "dumb"}
        build_env = dict(os.environ)
        build_env.pop("RUSTC", None)
        build_env.pop("RUSTDOC", None)
        build_env.update(
            CARGO_TARGET_DIR=str(target), CARGO_NET_OFFLINE="true",
            RUSTC_WRAPPER="", RUSTC_WORKSPACE_WRAPPER="",
            HEALTHMD_SYNTHETIC_GENERATED_ATOMIC_UID=str(os.geteuid()),
            HEALTHMD_REPLAY_PARENT=str(native_root), HEALTHMD_REPLAY_BASENAME=fixture.name,
            HEALTHMD_REPLAY_ROOT_DEV=str(info.st_dev), HEALTHMD_REPLAY_ROOT_INO=str(info.st_ino),
            HEALTHMD_REPLAY_RECORD_SHA=before[str(RECORD)]["sha256"],
            HEALTHMD_REPLAY_IDENTITY_SHA=before[str(IDENTITY)]["sha256"],
            HEALTHMD_REPLAY_RECEIPT_SHA=before[str(RECEIPT)]["sha256"],
            HEALTHMD_REPLAY_PROOF_DIR=str(proof),
        )
        with bridge.queue():
            assert shutil.disk_usage("/").free >= 100 * 1024**3
            run(
                "build", ["rustup", "run", "1.88.0", "cargo", "build", "--locked", "--offline",
                          "-p", "healthmd-cli", "--bin", BIN],
                source / "apps/cli", build_env, 900, 0,
            )
            shutil.copyfile(compiled, runtime)
            runtime.chmod(0o700)
            report["replay_binary_sha256"] = bridge.sha(runtime)
            run(
                "wrong-argv", [runtime, *bridge.ARGV[:-1]], out, sanitized, 30, 1, b"",
                b"healthmd: private completed replay unavailable\n",
            )
            assert not any(proof.iterdir()) and bridge.inventory(fixture) == before
            for label in ("replay-one", "replay-two"):
                pid = run(label, [runtime, *bridge.ARGV], out, sanitized, 30, 0, expected)
                child = proof / f"{pid}.json"
                actual = json.loads(child.read_bytes())
                assert actual["pid"] == pid and actual["state"] == "completed"
                assert actual["listener_calls"] == actual["wake_calls"] == 0
                reads, writes, deletes = actual["trust_before_replay"]
                assert actual["trust_after_replay"] == [reads + 1, writes, deletes]
                assert actual["receipt_bytes"] == len(expected)
                assert actual["receipt_sha256"] == before[str(RECEIPT)]["sha256"]
                assert (fixture.lstat().st_dev, fixture.lstat().st_ino) == (info.st_dev, info.st_ino)
                assert bridge.inventory(fixture) == before
                assert bridge.sha(runtime) == report["replay_binary_sha256"]
                report["commands"][-1]["proof_sha256"] = bridge.sha(child)
                save()
        report["status"] = "passed"
    except BaseException:
        report["status"] = "failed"
        raise
    finally:
        save()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for key in ("output", "core-go", "package", "native-build-receipt", "native-run-receipt",
                "node-prefix", "libuv-prefix"):
        cli.add_argument("--" + key, type=Path, required=True)
    main(cli.parse_args())
