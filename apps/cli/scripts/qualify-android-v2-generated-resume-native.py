#!/usr/bin/env python3
"""Reconstruct and qualify the private generated native owner from pinned tracked source.

No fixture helper is compiled by an ordinary Cargo target. Templates live under
apps/cli/tests; this script copies them into a private archived graph only.
"""

import argparse
import difflib
import hashlib
import importlib.util
import io
import json
import os
import selectors
import shutil
import signal
import stat
import subprocess
import tarfile
import time
from pathlib import Path

if not __debug__:
    raise SystemExit("Run the qualifier with Python assertions enabled")
ROOT = Path(
    subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"],
        cwd=Path(__file__).resolve().parent,
        text=True,
    ).strip()
)
TEMPLATES = (
    Path(__file__).resolve().parents[1] / "tests/typescript-host/generated-resume"
)
BASE = "8f5a9cdc9a740d018a826a1b8953682838f064bc"
CLIENT = Path("apps/cli/crates/healthmd-client")
OWNER_SHA = "c39864beaabf104a03238972cf19622c421ec11fcc5cdd955a3f90a398fdebee"
NAME = "healthmd-private-generated-atomic-owner"
ARCHIVE = [
    "apps/cli/Cargo.toml",
    "apps/cli/Cargo.lock",
    "apps/cli/rust-toolchain.toml",
    "apps/cli/crates",
    "packages/healthmd-core-rust",
    "packages/contracts",
]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as source:
        for data in iter(lambda: source.read(1048576), b""):
            h.update(data)
    return h.hexdigest()


def save(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def exact(source, before, after):
    assert source.count(before) == 1, repr(before)
    return source.replace(before, after, 1)


def between(source, first, last):
    assert source.count(first) == 1 and source.count(last) == 1, (first, last)
    return source[
        source.index(first) : source.index(last, source.index(first) + len(first))
    ]


def owning_source(relative):
    return subprocess.check_output(
        ["git", "show", BASE + ":" + str(relative)], cwd=ROOT
    ).decode()


def render_owner(peer):
    credentials = between(
        peer, "#[derive(Clone, Default)]\nstruct MemoryCredentials", "fn test_client("
    )
    credentials = exact(
        credentials, "struct MemoryCredentials(", "pub struct MemoryCredentials("
    )
    helpers = credentials + between(
        peer, "fn test_client_with_credentials(", "async fn connect_fake_mobile("
    )
    helpers += between(
        peer, "async fn authenticate_fake_mobile(", "async fn pair_fake_ios("
    )
    helpers += between(
        peer,
        "async fn bind_synthetic_android_listener()",
        "async fn reconcile_retained_android_acknowledgement(",
    )
    helpers += between(
        peer,
        "fn assert_unchanged_android_resume_artifact(",
        "#[tokio::test]\n#[allow(clippy::too_many_lines)]\nasync fn android_raw_resume_reconciles_retained_final_acknowledgement()",
    )
    helpers += between(
        peer,
        "async fn open_android_raw_session(",
        "#[derive(serde::Deserialize)]\nstruct PausedAndroidRawJournal",
    )
    helpers += between(
        peer,
        "// This generated-capable peer",
        "/// Public client recovery after ACK delivery",
    )
    test = peer[
        peer.index(
            "async fn android_generated_resume_reconciles_retained_final_acknowledgement()"
        ) :
    ]
    body = between(
        test, "    let temporary =", "    let (listener, stream, resume_port) ="
    )
    body = exact(
        body,
        "    let temporary = TempDir::new().unwrap();\n",
        (TEMPLATES / "native-setup.rs.txt").read_text(),
    )
    body = exact(
        body,
        "let client = test_client_with_credentials(&temporary, credentials);",
        "let client = test_client_with_credentials(&temporary, credentials.clone());\n    let layout = client.layout.clone();\n    // Retain even failed fixture attempts for independent inspection.\n    let _retained_root = temporary.keep();",
    )
    body = exact(
        body,
        'let destination_path = temporary.path().join("destination");',
        'let destination_path = fixture_root.join("destination");',
    )
    body = body.replace(
        "fs::read(client.layout.identity_path())", "fs::read(layout.identity_path())"
    )
    source = (
        (TEMPLATES / "native-custody.rs.txt").read_text()
        + helpers
        + (TEMPLATES / "native-seal.rs.txt").read_text()
        + "\n"
        + "\n#[allow(clippy::too_many_lines)]\npub async fn run() {\n"
        + body
        + (TEMPLATES / "native-controls.rs.txt").read_text()
    )
    # Explicit source formatter, no cargo/native code execution.
    result = subprocess.run(
        [
            "rustup",
            "run",
            "1.88.0",
            "rustfmt",
            "--edition",
            "2024",
            "--config",
            "skip_children=true",
            "--emit",
            "stdout",
        ],
        input=source,
        text=True,
        capture_output=True,
        check=True,
    ).stdout
    assert digest(result.encode()) == OWNER_SHA, (
        "owner differs from independently passed native source"
    )
    return result


def render_direct(source):
    source = exact(
        source,
        "#[cfg(test)]\ntokio::task_local! {\n    static SYNTHETIC_RESUME_LISTENER",
        "tokio::task_local! {\n    static SYNTHETIC_RESUME_LISTENER",
    )
    source = exact(
        source,
        "    #[cfg(test)]\n    if let Ok(listener) = SYNTHETIC_RESUME_LISTENER.try_with",
        "    SYNTHETIC_RESUME_LISTENER.try_with",
    )
    source = exact(
        source,
        """    }) {
        return listener;
    }

    TcpListener::bind(("0.0.0.0", port))
        .await
        .map_err(connection_error)""",
        """    }).map_err(|_| ClientError::Connection("private generated atomic listener scope required".into()))?""",
    )
    source = exact(
        source,
        """        let _execution = jobs.acquire_execution(request.job_id)?;
        let mut record = jobs.load(request.job_id)?;""",
        """        let execution = jobs.acquire_execution(request.job_id)?;
        self.export_android_with_execution(request, selected, port, timeout, jobs, execution).await
    }

    async fn export_android_with_execution(
        &self, request: v2::ExportRequest, selected: Uuid, port: u16,
        timeout: Duration, jobs: V2JobStore, _execution: crate::job::JobExecutionGuard,
    ) -> Result<AndroidExportResult, ClientError> {
        let mut record = jobs.load(request.job_id)?;""",
    )
    return (
        source
        + '\n#[path="synthetic_generated_atomic.rs"]\npub mod synthetic_generated_atomic;\n'
    )


def example_source():
    return """fn main() {
    if std::env::args_os().len()!=1 { eprintln!("private generated atomic unavailable");std::process::exit(2); }
    let runtime=tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
    runtime.block_on(healthmd_client::direct::synthetic_generated_atomic::run());
}
"""


def stage(output):
    assert not output.exists()
    output.mkdir(mode=0o700)
    source = output / "source"
    source.mkdir()
    archive = subprocess.check_output(["git", "archive", BASE, *ARCHIVE], cwd=ROOT)
    with tarfile.open(fileobj=io.BytesIO(archive)) as bundle:
        for entry in bundle:
            path = Path(entry.name)
            assert not path.is_absolute() and ".." not in path.parts
            if entry.isdir():
                continue
            assert entry.isfile()
            target = source / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(bundle.extractfile(entry).read())
    before = {
        str(p.relative_to(source)): sha(p) for p in source.rglob("*") if p.is_file()
    }
    owner = source / CLIENT / "src/synthetic_generated_atomic.rs"
    owner.write_text(
        render_owner((source / CLIENT / "src/direct_fake_peer_tests.rs").read_text())
    )
    direct = source / CLIENT / "src/direct.rs"
    direct.write_text(render_direct(direct.read_text()))
    example = source / CLIENT / "examples" / f"{NAME}.rs"
    example.parent.mkdir(exist_ok=True)
    example.write_text(example_source())
    subprocess.run(
        [
            "rustup",
            "run",
            "1.88.0",
            "rustfmt",
            "--edition",
            "2024",
            "--config",
            "skip_children=true",
            str(direct),
            str(owner),
            str(example),
        ],
        check=True,
    )
    assert sha(owner) == OWNER_SHA
    after = {
        str(p.relative_to(source)): sha(p) for p in source.rglob("*") if p.is_file()
    }
    changed = [path for path in sorted(after) if before.get(path) != after[path]]
    patch = ""
    for path in changed:
        old = owning_source(path) if path in before else ""
        patch += "".join(
            difflib.unified_diff(
                old.splitlines(True),
                (source / path).read_text().splitlines(True),
                fromfile="a/" + path if old else "/dev/null",
                tofile="b/" + path,
            )
        )
    (output / "overlay.patch").write_text(patch)
    save(
        output / "source-pins.json",
        {
            "baseline": BASE,
            "before": before,
            "after": after,
            "owner_source_sha256": OWNER_SHA,
            "modified": changed,
        },
    )
    save(
        output / "stage-receipt.json",
        {
            "status": "staged",
            "source_pins_sha256": sha(output / "source-pins.json"),
            "owner_source_sha256": OWNER_SHA,
            "modified": changed,
        },
    )


def check_source(output):
    expected = json.loads((output / "source-pins.json").read_text())
    assert expected["owner_source_sha256"] == OWNER_SHA
    source = output / "source"
    assert expected["after"] == {
        str(p.relative_to(source)): sha(p) for p in source.rglob("*") if p.is_file()
    }
    return sha(output / "source-pins.json")


def queue():
    spec = importlib.util.spec_from_file_location(
        "generated_native_queue", ROOT / "scripts/native/verify.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    common = Path(
        module.git(ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir")
    )
    return module.build_lock(common / "healthmd-native-verification.lock", 900)


def build_existing(output):
    pins = check_source(output)
    native = output / "native-roots"
    native.mkdir(mode=0o700)
    (native / "evidence").mkdir(mode=0o700)
    env = os.environ.copy()
    for key in [
        "CARGO_HOME",
        "GRADLE_USER_HOME",
        "RUSTFLAGS",
        "CARGO_ENCODED_RUSTFLAGS",
        "RUSTC",
        "RUSTC_WORKSPACE_WRAPPER",
        "CARGO_BUILD_RUSTFLAGS",
    ]:
        env.pop(key, None)
    env.update(
        CARGO_NET_OFFLINE="true",
        CARGO_TARGET_DIR=str(ROOT / "apps/cli/target"),
        CARGO_BUILD_JOBS="2",
        HEALTHMD_SYNTHETIC_GENERATED_ATOMIC_ROOT=str(native),
        HEALTHMD_SYNTHETIC_GENERATED_ATOMIC_UID=str(os.getuid()),
    )
    command = [
        "rustup",
        "run",
        "1.88.0",
        "cargo",
        "build",
        "--locked",
        "--offline",
        "-p",
        "healthmd-client",
        "--example",
        NAME,
    ]
    receipt = {
        "status": "pending",
        "source_pins_sha256": pins,
        "owner_source_sha256": OWNER_SHA,
        "native_root": str(native),
        "uid": os.getuid(),
        "command": command,
    }
    save(output / "build-receipt.json", receipt)
    try:
        with queue():
            (output / "disk.txt").write_bytes(
                subprocess.check_output(["df", "-h", "/"])
            )
            assert shutil.disk_usage("/").free >= 100 * 1024**3, (
                "Required disk hygiene/devclean preflight pending"
            )
            with (
                (output / "cargo.stdout").open("xb") as stdout,
                (output / "cargo.stderr").open("xb") as stderr,
            ):
                with subprocess.Popen(
                    command,
                    cwd=output / "source/apps/cli",
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=stdout,
                    stderr=stderr,
                    start_new_session=True,
                ) as child:
                    receipt["pid"] = child.pid
                    try:
                        child.wait(timeout=600)
                    except subprocess.TimeoutExpired:
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait()
                        receipt["timeout_seconds"] = 600
                        raise
                    receipt["exit"] = child.returncode
                    assert child.returncode == 0
            check_source(output)
            binary = output / "retained-oracle"
            shutil.copy2(ROOT / "apps/cli/target/debug/examples" / NAME, binary)
        receipt.update(status="passed", binary=str(binary), binary_sha256=sha(binary))
        (output / "rustc-version.txt").write_bytes(
            subprocess.check_output(["rustup", "run", "1.88.0", "rustc", "-Vv"])
        )
    except BaseException:
        receipt["status"] = "failed"
        raise
    finally:
        save(output / "build-receipt.json", receipt)


def inventory(root):
    rows = {}
    for p in sorted(root.rglob("*")):
        s = p.lstat()
        assert not stat.S_ISLNK(s.st_mode)
        value = {
            "mode": stat.S_IMODE(s.st_mode),
            "uid": s.st_uid,
            "dev": s.st_dev,
            "ino": s.st_ino,
            "bytes": s.st_size,
            "mtime_ns": s.st_mtime_ns,
        }
        if stat.S_ISREG(s.st_mode):
            value["sha256"] = sha(p)
        else:
            assert stat.S_ISDIR(s.st_mode)
        rows[str(p.relative_to(root))] = value
    return rows


def one(binary, native, case, label, command):
    case.mkdir(mode=0o700)
    before = set(p.name for p in native.iterdir())
    frame = b""
    rest = b""
    result = {"label": label, "command": command.decode("ascii"), "status": "pending"}
    deadline = time.monotonic() + 30
    with (case / "stderr.bin").open("xb") as stderr:
        with subprocess.Popen(
            [str(binary)],
            cwd=case,
            env={"NO_COLOR": "1", "TERM": "dumb"},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=stderr,
            start_new_session=True,
        ) as child:
            result["pid"] = child.pid
            try:
                with selectors.DefaultSelector() as ready:
                    ready.register(child.stdout, selectors.EVENT_READ)
                    while not frame.endswith(b"\n"):
                        assert time.monotonic() < deadline, "native ready timeout"
                        assert len(frame) < 1024
                        if not ready.select(
                            min(0.1, max(0, deadline - time.monotonic()))
                        ):
                            continue
                        byte = os.read(child.stdout.fileno(), 1)
                        assert byte, "native ended before ready"
                        frame += byte
                (case / "control-frame.bin").write_bytes(frame)
                view = json.loads(frame)
                assert (
                    view["stage"] == "awaiting_peer_acknowledgement"
                    and view["productId"] == "generated_files_v1"
                )
                assert (
                    view["jobId"] == "01234567-89ab-4cde-8012-3456789ac202"
                    and view["committedBytes"] == "5"
                    and view["committedPartitions"] == 1
                )
                assert (
                    view["writeMode"] == "append"
                    and view["receipt"]["status"] == "success"
                )
                fresh = set(p.name for p in native.iterdir()) - before
                assert len(fresh) == 1
                fixture = native / fresh.pop()
                assert (
                    fixture.name.startswith("native-generated-")
                    and fixture.is_dir()
                    and not fixture.is_symlink()
                )
                assert stat.S_IMODE(fixture.stat().st_mode) == 0o700
                before_tree = inventory(fixture)
                save(case / "before-inventory.json", before_tree)
                evidence = native / "evidence" / str(child.pid)
                expected = (evidence / "before-receipt.bin").read_bytes()
                assert (
                    len(expected) == int(view["receipt"]["byteCount"])
                    and hashlib.sha256(expected).hexdigest()
                    == view["receipt"]["sha256"]
                )
                child.stdin.write(command)
                child.stdin.close()
                child.stdin = None
                rest, _ = child.communicate(
                    timeout=max(0.1, deadline - time.monotonic())
                )
                result["exit"] = child.returncode
                assert (
                    child.returncode == 0 and (case / "stderr.bin").stat().st_size == 0
                )
                proof = json.loads((evidence / "proof.json").read_bytes())
                assert (
                    proof["pid"] == child.pid and Path(proof["fixture_root"]) == fixture
                )
                after_tree = inventory(fixture)
                save(case / "after-inventory.json", after_tree)
                job = view["jobId"]
                record = f"state/jobs-v2/{job}/record.json"
                old = json.loads((evidence / "before-record.json").read_bytes())
                new = json.loads((evidence / "after-record.json").read_bytes())
                assert (
                    proof["committed_bytes"] == 5
                    and proof["committed_partitions"] == 1
                    and proof["new_resume_transfer_frames"] == 0
                )
                assert (fixture / "destination/daily.md").read_bytes() == b"old\nfresh"
                assert (fixture / "state/identity.json").read_bytes() == (
                    evidence / "before-identity.json"
                ).read_bytes()
                assert (
                    fixture / "destination/untouched.txt"
                ).read_bytes() == b"unrelated synthetic destination"
                assert (
                    fixture / "state/artifact-spools-v2/unrelated-synthetic/sentinel"
                ).read_bytes() == b"preserve unrelated spool"
                if command == b"resume\n":
                    assert (
                        proof["outcome"] == "completed"
                        and proof["revalidation_under_guard"]
                        and proof["guard_contended_at_confirmation"]
                        and proof["guard_released_after_result"]
                    )
                    assert (
                        proof["new_resume_connections"] == 1
                        and proof["fixed_peer_confirmations"] == 1
                    )
                    assert rest == expected and new["state"] == "completed"
                    assert not (fixture / "state/artifact-spools-v2" / job).exists()
                    assert {
                        k for k in old.keys() | new.keys() if old.get(k) != new.get(k)
                    } <= {"state", "updated_at", "message"}
                else:
                    assert (
                        rest == b""
                        and proof["new_resume_connections"] == 0
                        and proof["fixed_peer_confirmations"] == 0
                    )
                    assert (
                        proof["memory_counts_before_control"]
                        == proof["memory_counts_after_control"]
                    )
                    assert new["state"] == "awaiting_peer_acknowledgement"
                    if command == b"stale\n":
                        assert (
                            proof["outcome"] == "seal_refused"
                            and proof["revalidation_under_guard"]
                        )
                        assert {
                            k
                            for k in old.keys() | new.keys()
                            if old.get(k) != new.get(k)
                        } == {"message"}
                        # Diagnostic save intentionally replaces record and touches parent directory mtimes.
                        assert set(before_tree) == set(after_tree)
                        for key in before_tree:
                            if key == record:
                                continue
                            if "sha256" in before_tree[key]:
                                assert before_tree[key] == after_tree[key]
                            else:
                                assert {
                                    k: v
                                    for k, v in before_tree[key].items()
                                    if k != "mtime_ns"
                                } == {
                                    k: v
                                    for k, v in after_tree[key].items()
                                    if k != "mtime_ns"
                                }
                    else:
                        assert proof["outcome"] == (
                            "job_busy" if command == b"busy\n" else "awaiting_eof"
                        )
                        assert before_tree == after_tree and old == new
                (case / "artifact.bin").write_bytes(rest)
                result.update(
                    status="passed",
                    fixture=str(fixture),
                    evidence=str(evidence),
                    stdout_artifact_bytes=len(rest),
                    stdout_artifact_sha256=hashlib.sha256(rest).hexdigest(),
                )
            finally:
                if child.poll() is None:
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    child.wait()
                result["exit"] = child.returncode
                if child.stdin is not None:
                    try:
                        child.stdin.close()
                    except BrokenPipeError:
                        pass
                    child.stdin = None
                if child.stdout is not None and not child.stdout.closed:
                    try:
                        recovered, _ = child.communicate(timeout=1)
                        if recovered:
                            rest = recovered
                    except (OSError, ValueError, subprocess.TimeoutExpired):
                        pass
                (case / "stdout.bin").write_bytes(frame + rest)
                if result["status"] != "passed":
                    result["status"] = "failed"
                save(case / "receipt.json", result)
    return result


def capture_existing(output):
    receipt = json.loads((output / "build-receipt.json").read_text())
    assert receipt["status"] == "passed" and receipt["owner_source_sha256"] == OWNER_SHA
    assert receipt["source_pins_sha256"] == check_source(output)
    binary = Path(receipt["binary"])
    assert binary.parent == output and sha(binary) == receipt["binary_sha256"]
    native = Path(receipt["native_root"])
    assert native.parent == output and native.is_dir()
    capture = output / "runtime"
    capture.mkdir(mode=0o700)
    report = {
        "status": "pending",
        "owner_source_sha256": OWNER_SHA,
        "build_receipt_sha256": sha(output / "build-receipt.json"),
        "cases": [],
    }
    save(capture / "receipt.json", report)
    try:
        for repeat in [1, 2]:
            for label, command in [
                ("resume", b"resume\n"),
                ("busy", b"busy\n"),
                ("stale", b"stale\n"),
                ("eof", b""),
            ]:
                case = capture / f"{repeat}-{label}"
                with queue():
                    check_source(output)
                    assert sha(binary) == receipt["binary_sha256"]
                    result = one(binary, native, case, label, command)
                    check_source(output)
                report["cases"].append(result)
                save(capture / "receipt.json", report)
        report["status"] = "passed"
    except BaseException:
        report["status"] = "failed"
        raise
    finally:
        save(capture / "receipt.json", report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    for name in ["stage-only", "build-existing", "capture-existing"]:
        group.add_argument("--" + name, action="store_true")
    args = parser.parse_args()
    output = args.output.resolve()
    assert ROOT / ".pi/rn-migration" in output.parents, "task-owned output only"
    if args.stage_only:
        stage(output)
    elif args.build_existing:
        build_existing(output)
    else:
        capture_existing(output)
