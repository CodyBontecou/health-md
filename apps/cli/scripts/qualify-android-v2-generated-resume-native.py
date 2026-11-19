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
OVERWRITE_OWNER_SHA = "06024cf58a6df5b2916b1883b2b49959c9268867d21d6fa8268a563b0f8f9035"
MERGE_OWNER_SHA = "2870da93ad55e7b85b679cfa242e512685bd580ece47fb68f1dbbf6c56651066"
MERGE_BEFORE = b"---\nnote: keep\nlabel: before\n---\n# Old\n## Activity\nprevious\n## Journal\npersonal\n"
MERGE_INCOMING = b"---\nlabel: after\nsource: generated\n---\n# New report\n## Activity\nfresh replacement\n## Sleep\nadded\n"
MERGE_COMMITTED = b"---\nnote: keep\nlabel: after\nsource: generated\n---\n# New report\n## Activity\nfresh replacement\n## Journal\npersonal\n\n## Sleep\nadded\n\n"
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
    result = format_owner(source)
    assert digest(result.encode()) == OWNER_SHA, (
        "owner differs from independently passed native source"
    )
    return result


def format_owner(source):
    # Explicit source formatter, no cargo/native code execution.
    return subprocess.run(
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


def render_overwrite_owner(append_owner):
    assert digest(append_owner.encode()) == OWNER_SHA
    owner = exact(
        append_owner,
        '    fs::write(&target, b"old").unwrap();',
        '''    fs::write(&target, b"obsolete").unwrap();
    let initial_root = held_fixture.open_dir_nofollow("destination").unwrap();
    let initial_root_info = initial_root.dir_metadata().unwrap();
    let mut original = open_sealed_regular(&held_fixture, "destination/daily.md");
    let original_info = file_identity(&original.metadata().unwrap());
    let original_bytes = read_held(&mut original, 8);
    assert_eq!(original_bytes, b"obsolete");''',
    )
    owner = exact(owner, "write_mode: Some(v2::FileWriteMode::Append),",
                  "write_mode: Some(v2::FileWriteMode::Overwrite),")
    owner = exact(owner, '"writeMode":"append"', '"writeMode":"overwrite"')
    append_bytes = r'b"old\nfresh"'
    assert owner.count(append_bytes) == 4
    owner = owner.replace(append_bytes, 'b"fresh"')
    owner = exact(
        owner,
        "        send_android_raw_partition_chunk(&mut channel, &session, &partition, payload).await;",
        '''        send_android_raw_partition_chunk(&mut channel, &session, &partition, payload).await;
        let mut unchanged = open_sealed_regular(&held_fixture, "destination/daily.md");
        assert_eq!(file_identity(&unchanged.metadata().unwrap()), original_info);
        assert_eq!(read_held(&mut unchanged, 8), original_bytes);
        assert!(!fixture_root.join(format!("state/response-spools-v2/{job_id}/file-receipt.json")).exists());''',
    )
    owner = exact(
        owner,
        "    let target_metadata = fs::symlink_metadata(&target).unwrap();",
        '''    let target_metadata = fs::symlink_metadata(&target).unwrap();
    let mut installed = open_sealed_regular(&held_fixture, "destination/daily.md");
    let installed_info = file_identity(&installed.metadata().unwrap());
    assert_eq!(installed_info.dev, original_info.dev);
    assert_ne!(installed_info.ino, original_info.ino);
    assert_eq!(read_held(&mut original, 8), original_bytes);
    let installed_bytes = read_held(&mut installed, 5);
    assert_eq!(installed_bytes, b"fresh");
    let named_root = held_fixture.open_dir_nofollow("destination").unwrap();
    let named_root_info = named_root.dir_metadata().unwrap();
    assert_eq!(
        (named_root_info.dev(), named_root_info.ino()),
        (initial_root_info.dev(), initial_root_info.ino())
    );
    let journal: serde_json::Value = serde_json::from_slice(&read_regular(
        &held_fixture,
        &format!("state/artifact-spools-v2/{job_id}/receiver-journal.json"),
        1048576,
    )).unwrap();
    let manifest_bytes = serde_json::to_value(&manifest).unwrap();
    assert_eq!(journal["manifests"][manifest.artifact_id.to_string().as_str()], manifest_bytes);
    publish(&evidence, "overwrite-wire-proof.json", &serde_json::to_vec(&json!({
        "pid":std::process::id(),"manifest":manifest_bytes,"ack":ack,
        "request_fingerprint":v2::request_fingerprint(&request).unwrap(),
        "destination_dev":named_root_info.dev(),"destination_ino":named_root_info.ino(),
        "preimage":{"dev":original_info.dev,"ino":original_info.ino,
            "bytes":original_bytes.len(),"sha256":sha256_hex(&original_bytes)},
        "installed":{"dev":installed_info.dev,"ino":installed_info.ino,
            "bytes":installed_bytes.len(),"sha256":sha256_hex(&installed_bytes)}
    })).unwrap());''',
    )
    return format_owner(owner)


def render_merge_markdown_owner(overwrite_owner):
    assert digest(overwrite_owner.encode()) == OVERWRITE_OWNER_SHA
    owner = overwrite_owner
    for name, body in [
        ("MERGE_BEFORE", MERGE_BEFORE),
        ("MERGE_INCOMING", MERGE_INCOMING),
        ("MERGE_COMMITTED", MERGE_COMMITTED),
    ]:
        owner = f"const {name}: &[u8] = b{json.dumps(body.decode('ascii'))};\n" + owner
    for before, after in [
        ('"writeMode":"overwrite"', '"writeMode":"merge_markdown"'),
        ('"overwrite-wire-proof.json"', '"merge-markdown-wire-proof.json"'),
        ("write_mode: Some(v2::FileWriteMode::Overwrite),",
         "write_mode: Some(v2::FileWriteMode::MergeMarkdown),"),
        ('let payload = b"fresh";', "let payload = MERGE_INCOMING;"),
        ('assert_eq!(seal.partition, b"fresh");', "assert_eq!(seal.partition, MERGE_INCOMING);"),
        ("let installed_bytes = read_held(&mut installed, 5);",
         "let installed_bytes = read_held(&mut installed, 130);"),
        ("read_held(&mut destination, 9)", "read_held(&mut destination, 130)"),
        ("read_held(&mut self.destination, 9)", "read_held(&mut self.destination, 130)"),
        ("assert_eq!(record.committed_bytes, 5);", "assert_eq!(record.committed_bytes, 97);"),
        ("assert_eq!(awaiting.committed_bytes, 5);", "assert_eq!(awaiting.committed_bytes, 97);"),
        ("assert_eq!(ack.total_bytes, 5);", "assert_eq!(ack.total_bytes, 97);"),
        ("total_bytes: 5,", "total_bytes: 97,"),
        ("read_held(&mut unchanged, 8)", "read_held(&mut unchanged, 80)"),
    ]:
        owner = exact(owner, before, after)
    for before, after, count in [
        ('b"obsolete"', "MERGE_BEFORE", 2),
        ('b"fresh"', "MERGE_COMMITTED", 5),
        ("read_held(&mut original, 8)", "read_held(&mut original, 80)", 2),
        ("byte_count: 5,", "byte_count: 97,", 2),
        ('"committed_bytes":5', '"committed_bytes":97', 2),
    ]:
        assert owner.count(before) == count, before
        owner = owner.replace(before, after)
    # These six reads are only the held partition/stage byte bounds, never a timeout.
    for indentation in (12, 16, 20):
        for before, after in [(5, 97), (9, 130)]:
            spacing = "\n" + " " * indentation
            owner = exact(owner, spacing + f"{before},\n", spacing + f"{after},\n")
    return format_owner(owner)


def owner_source_sha(overwrite, merge_markdown):
    assert not (overwrite and merge_markdown)
    if merge_markdown:
        return MERGE_OWNER_SHA
    return OVERWRITE_OWNER_SHA if overwrite else OWNER_SHA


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


def stage(output, *, overwrite=False, merge_markdown=False):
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
    owner_source = render_owner((source / CLIENT / "src/direct_fake_peer_tests.rs").read_text())
    owner_sha = owner_source_sha(overwrite, merge_markdown)
    if overwrite or merge_markdown:
        owner_source = render_overwrite_owner(owner_source)
    if merge_markdown:
        owner_source = render_merge_markdown_owner(owner_source)
    owner.write_text(owner_source)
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
    assert sha(owner) == owner_sha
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
            "owner_source_sha256": owner_sha,
            "modified": changed,
        },
    )
    save(
        output / "stage-receipt.json",
        {
            "status": "staged",
            "source_pins_sha256": sha(output / "source-pins.json"),
            "owner_source_sha256": owner_sha,
            "modified": changed,
        },
    )


def check_source(output, *, overwrite=False, merge_markdown=False):
    expected = json.loads((output / "source-pins.json").read_text())
    owner_sha = owner_source_sha(overwrite, merge_markdown)
    assert expected["owner_source_sha256"] == owner_sha
    source = output / "source"
    assert sha(source / CLIENT / "src/synthetic_generated_atomic.rs") == owner_sha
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


def build_existing(output, *, overwrite=False, merge_markdown=False):
    pins = check_source(output, overwrite=overwrite, merge_markdown=merge_markdown)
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
        "owner_source_sha256": owner_source_sha(overwrite, merge_markdown),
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
            check_source(output, overwrite=overwrite, merge_markdown=merge_markdown)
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


def one(binary, native, case, label, command, *, overwrite=False, merge_markdown=False):
    assert not (overwrite and merge_markdown)
    if merge_markdown:
        write_mode, payload_bytes, expected_target = "merge_markdown", len(MERGE_INCOMING), MERGE_COMMITTED
    else:
        write_mode = "overwrite" if overwrite else "append"
        payload_bytes, expected_target = 5, b"fresh" if overwrite else b"old\nfresh"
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
                    and view["committedBytes"] == str(payload_bytes)
                    and view["committedPartitions"] == 1
                )
                assert (
                    view["writeMode"] == write_mode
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
                    proof["committed_bytes"] == payload_bytes
                    and proof["committed_partitions"] == 1
                    and proof["new_resume_transfer_frames"] == 0
                )
                target = "destination/daily.md"
                assert (fixture / target).read_bytes() == expected_target
                if overwrite:
                    result["overwrite_wire_proof_sha256"] = verify_overwrite_wire(
                        evidence, view, expected, before_tree, after_tree, child.pid,
                    )
                if merge_markdown:
                    receipt_value = {
                        "destination_path": str(fixture / "destination"),
                        "files_written": 1,
                        "job_id": view["jobId"],
                        "message": "Android export files were committed to the explicit destination.",
                        "platform": "android",
                        "relative_paths": ["daily.md"],
                        "schema": "healthmd.android_direct_file_receipt",
                        "schema_version": 1,
                        "status": "success",
                    }
                    assert expected == json.dumps(
                        receipt_value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                    ).encode("utf-8")
                    verify_merge_control(frame, expected)
                    result["merge_markdown_wire_proof_sha256"] = verify_generated_write(
                        evidence / "merge-markdown-wire-proof.json", view, expected, before_tree,
                        after_tree, child.pid, "merge_markdown", MERGE_BEFORE, MERGE_INCOMING,
                        MERGE_COMMITTED,
                    )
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


def verify_merge_control(frame, receipt):
    expected = {
        "artifactSchema": "healthmd.generated-files",
        "artifactSchemaMajor": 1,
        "committedBytes": "97",
        "committedPartitions": 1,
        "jobId": "01234567-89ab-4cde-8012-3456789ac202",
        "jobRecordVersion": 2,
        "productId": "generated_files_v1",
        "receipt": {
            "byteCount": str(len(receipt)),
            "schema": "healthmd.android_direct_file_receipt",
            "sha256": digest(receipt),
            "status": "success",
            "version": 1,
        },
        "settingsPolicy": "saved_device_settings",
        "stage": "awaiting_peer_acknowledgement",
        "version": 1,
        "writeMode": "merge_markdown",
    }
    assert frame == json.dumps(expected, sort_keys=True, separators=(",", ":")).encode() + b"\n"


def verify_overwrite_wire(evidence, control, receipt, before, after, pid):
    return verify_generated_write(
        evidence / "overwrite-wire-proof.json", control, receipt, before, after, pid,
        "overwrite", b"obsolete", b"fresh", b"fresh",
    )


def verify_generated_write(path, control, receipt, before, after, pid, mode, original, incoming, committed):
    wire = json.loads(path.read_bytes())
    stage = (path.parent / "before-stage.bin").read_bytes()
    partition = (path.parent / "before-partition.bin").read_bytes()
    target = "destination/daily.md"
    assert wire["pid"] == pid and stage == committed and partition == incoming
    assert before[target] == after[target]
    assert before["destination"] == after["destination"]
    installed = before[target]
    for key in ("dev", "ino", "bytes", "sha256"):
        assert wire["installed"][key] == installed[key]
    old = wire["preimage"]
    assert old["dev"] == installed["dev"] and old["ino"] != installed["ino"]
    assert old["bytes"] == len(original) and old["sha256"] == digest(original)
    assert installed["bytes"] == len(committed) and installed["sha256"] == digest(committed)
    assert (wire["destination_dev"], wire["destination_ino"]) == (
        before["destination"]["dev"], before["destination"]["ino"],
    )
    manifest = wire["manifest"]
    assert manifest["relative_path"] == "daily.md" and manifest["write_mode"] == mode
    assert manifest["byte_count"] == len(partition) and manifest["sha256"] == digest(partition)
    assert manifest["job_id"] == control["jobId"]
    journal = json.loads((path.parent / "before-journal.json").read_bytes())
    artifact = manifest["artifact_id"]
    assert journal["manifests"] == {artifact: manifest}
    assert journal["accepted"]["request_fingerprint"] == journal["session"]["request_fingerprint"] == wire["request_fingerprint"]
    assert list(journal["commit_plans"]) == [artifact]
    plan = journal["commit_plans"][artifact]
    assert plan["committed"] and plan["relative_path"] == target.removeprefix("destination/")
    assert plan["before_sha256"] == old["sha256"] and plan["after_sha256"] == installed["sha256"]
    ack = wire["ack"]
    assert ack["accepted"] and ack["job_id"] == control["jobId"]
    assert ack["session_id"] == journal["session"]["session_id"]
    assert ack["total_partitions"] == 1 and ack["total_bytes"] == len(partition)
    assert ack["final_partition_sha256"] == digest(partition)
    assert ack["response_byte_count"] == len(receipt) and ack["response_sha256"] == digest(receipt)
    return sha(path)


def capture_existing(output, *, overwrite=False, merge_markdown=False):
    receipt = json.loads((output / "build-receipt.json").read_text())
    owner_sha = owner_source_sha(overwrite, merge_markdown)
    assert receipt["status"] == "passed" and receipt["owner_source_sha256"] == owner_sha
    assert receipt["source_pins_sha256"] == check_source(output, overwrite=overwrite, merge_markdown=merge_markdown)
    binary = Path(receipt["binary"])
    assert binary.parent == output and sha(binary) == receipt["binary_sha256"]
    native = Path(receipt["native_root"])
    assert native.parent == output and native.is_dir()
    capture = output / "runtime"
    capture.mkdir(mode=0o700)
    report = {
        "status": "pending",
        "owner_source_sha256": owner_sha,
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
                    check_source(output, overwrite=overwrite, merge_markdown=merge_markdown)
                    assert sha(binary) == receipt["binary_sha256"]
                    result = one(
                        binary, native, case, label, command,
                        overwrite=overwrite, merge_markdown=merge_markdown,
                    )
                    check_source(output, overwrite=overwrite, merge_markdown=merge_markdown)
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
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--overwrite", action="store_true")
    mode.add_argument("--merge-markdown", action="store_true")
    group = parser.add_mutually_exclusive_group(required=True)
    for name in ["stage-only", "build-existing", "capture-existing"]:
        group.add_argument("--" + name, action="store_true")
    args = parser.parse_args()
    output = args.output.resolve()
    assert ROOT / ".pi/rn-migration" in output.parents, "task-owned output only"
    if args.overwrite or args.merge_markdown:
        assessment = ROOT / ".pi/rn-migration/C2-next-stateful-assessment"
        lane = assessment / (
            "merge-markdown-assessment/seed-stage/runs" if args.merge_markdown
            else "overwrite-assessment/stage/runs"
        )
        assert output.parent == lane
        lane.mkdir(mode=0o700, exist_ok=True)
    if args.stage_only:
        action = stage
    elif args.build_existing:
        action = build_existing
    else:
        action = capture_existing
    action(output, overwrite=args.overwrite, merge_markdown=args.merge_markdown)
