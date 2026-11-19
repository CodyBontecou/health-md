#!/usr/bin/env python3
"""Verify the private installed cold resume of one retained generated Awaiting job."""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys

if not __debug__:
    raise SystemExit("Run qualification with assertions enabled")

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location(
    "generated_cold_bridge", HERE / "qualify-android-v2-generated-resume-typescript.py"
)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
native = bridge.load_tool("generated_cold_native", "qualify-android-v2-generated-resume-native.py")
ROOT = bridge.ROOT
BASE = "bded20d28925e065c1b99ef565d111b206c5c015"
LANE = ROOT / ".pi/rn-migration/C2-next-stateful-assessment/stage/runs"
TEMPLATE = bridge.HOST / "native-cold-awaiting-retry.rs.txt"
JOB = bridge.JOB
PARTITION = f"state/artifact-spools-v2/{JOB}/partition-00000000.bin"
SPOOL = f"state/artifact-spools-v2/{JOB}"
RECORD = f"state/jobs-v2/{JOB}/record.json"
RECEIPT = f"state/response-spools-v2/{JOB}/file-receipt.json"
IDENTITY = "state/identity.json"
TARGET = "destination/daily.md"
SIBLINGS = ["destination/untouched.txt", "state/artifact-spools-v2/unrelated-synthetic/sentinel"]
SEALED = [IDENTITY, RECORD, RECEIPT, TARGET, *SIBLINGS, PARTITION, f"{SPOOL}/receiver-journal.json",
          f"{SPOOL}/artifact-01234567-89ab-4cde-8012-3456789ac204.bin",
          f"{SPOOL}/commit-01234567-89ab-4cde-8012-3456789ac204.stage"]
READ_ONLY = [IDENTITY, RECEIPT, TARGET, *SIBLINGS]
RUSTFMT = ["rustup", "run", "1.88.0", "rustfmt", "--edition", "2024", "--config", "skip_children=true"]
SANITIZED = {"NO_COLOR": "1", "TERM": "dumb"}


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def load_json(path):
    return json.loads(path.read_bytes())


def private_directory(path):
    assert path.resolve(strict=True) == path
    info = path.lstat()
    assert stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700 and info.st_uid == os.geteuid()
    return info


def proof_at(path):
    assert path.resolve(strict=True) == path
    info = path.lstat()
    assert stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o600
    assert info.st_uid == os.geteuid() and info.st_nlink == 1
    return load_json(path)


def sealed_files(inventory):
    return [{
        "name": name, "dev": inventory[name]["dev"], "ino": inventory[name]["ino"],
        "mode": inventory[name]["mode"], "mtime_ns": inventory[name]["mtime_ns"],
        "bytes": inventory[name]["size"], "sha256": inventory[name]["sha256"],
    } for name in SEALED]


def capture_abandon(prefix, executable, native_root, run):
    before = set(native_root.iterdir())
    before_evidence = set((native_root / "evidence").iterdir())
    stdout, stderr, pid = run(prefix.name + "-awaiting-eof", [executable, *bridge.ARGV],
                            prefix, SANITIZED, expected=1)
    assert stdout == b"" and stderr == bridge.FAIL
    host_path = prefix / "proof" / f"host-{pid}.json"
    host = proof_at(host_path)
    child_pid = host["child_pid"]
    evidence = native_root / "evidence" / str(child_pid)
    assert set((native_root / "evidence").iterdir()) - before_evidence == {evidence}
    witness = proof_at(evidence / "proof.json")
    assert host["node_initialized"] and host["abandoned"] and host["child_descriptor_verified"]
    assert host["control_validated_before_v8"]
    assert not host["typescript_accepted"] and not host["release_authorized"]
    assert host["dispatches"] == host["awaiting_reads"] == host["spawned"] == host["reaped"] == 1
    assert host["resume_calls"] == host["staged_bytes"] == host["child_exit"] == 0
    assert witness["pid"] == child_pid and witness["outcome"] == "awaiting_eof"
    assert witness["initial_state"] == witness["final_state"] == "awaiting_peer_acknowledgement"
    assert witness["memory_counts_before_control"] == witness["memory_counts_after_control"] == [3, 2, 0]
    assert witness["new_resume_connections"] == witness["new_resume_transfer_frames"] == witness["fixed_peer_confirmations"] == 0
    root = Path(witness["fixture_root"])
    assert root.parent == native_root and set(native_root.iterdir()) - before == {root}
    assert re.fullmatch(r"native-generated-[A-Za-z0-9]+", root.name)
    info = private_directory(root)
    inventory = bridge.inventory(root)
    record = load_json(root / RECORD)
    assert record == load_json(evidence / "before-record.json") == load_json(evidence / "after-record.json")
    assert record["request"]["job_id"] == JOB and record["state"] == "awaiting_peer_acknowledgement"
    receipt = (root / RECEIPT).read_bytes()
    assert receipt == (evidence / "before-receipt.bin").read_bytes()
    assert 1 <= len(receipt) == witness["receipt_bytes"] == host["expected_receipt_bytes"] <= 65_536
    assert sha(receipt) == witness["receipt_sha256"] == host["expected_receipt_sha256"]
    assert (root / IDENTITY).read_bytes() == (evidence / "before-identity.json").read_bytes()
    note = (root / TARGET).read_bytes()
    assert (root / PARTITION).read_bytes() == (evidence / "before-partition.bin").read_bytes() == b"fresh"
    assert (root / f"{SPOOL}/receiver-journal.json").read_bytes() == (evidence / "before-journal.json").read_bytes()
    assert note == (evidence / "before-stage.bin").read_bytes() == b"old\nfresh"
    bridge.save(prefix / "sealed-awaiting.json", {
        "root": str(root), "dev": info.st_dev, "ino": info.st_ino, "items": inventory,
        "host_pid": pid, "child_pid": child_pid, "host_sha256": bridge.sha(host_path),
        "native_sha256": bridge.sha(evidence / "proof.json"), "receipt_sha256": sha(receipt),
    })
    return root, (info.st_dev, info.st_ino), inventory, record, receipt, {pid, child_pid}


def bound_pins(prefix, fixture, root, evidence):
    _, (device, inode), inventory, _, _, _ = fixture
    return {"native_cwd": str(prefix / "native"), "parent": str(root.parent), "basename": root.name,
            "dev": device, "ino": inode, "files": sealed_files(inventory), "evidence": str(evidence)}


def stage_cold_graph(out, pins, run):
    graph = out / "cold-native"
    native.stage(graph)
    source = graph / "source"
    owner = source / native.CLIENT / "src/synthetic_generated_atomic.rs"
    original = owner.read_text()
    heading = "#[allow(clippy::too_many_lines)]\npub async fn run() {"
    assert original.count(heading) == 1
    original = original[:original.index(heading)]
    owner.write_text(original + TEMPLATE.read_text())
    subprocess.run([*RUSTFMT, owner], check=True)
    bridge.save(owner.with_name("synthetic_generated_cold_roots.json"), pins)
    manifest = {
        str(path.relative_to(source)): bridge.sha(path)
        for path in sorted(source.rglob("*")) if path.is_file()
    }
    bridge.save(graph / "cold-source-pins.json", manifest)
    target = ROOT / "apps/cli/target"
    env = {name: os.environ[name] for name in ("PATH", "HOME", "TMPDIR") if name in os.environ}
    env.update(CARGO_TARGET_DIR=str(target), CARGO_NET_OFFLINE="true", CARGO_BUILD_JOBS="2",
               RUSTC_WRAPPER="", RUSTC_WORKSPACE_WRAPPER="",
               HEALTHMD_SYNTHETIC_GENERATED_ATOMIC_UID=str(os.geteuid()))
    run("cold-build", ["rustup", "run", "1.88.0", "cargo", "build", "--locked", "--offline",
                       "-p", "healthmd-client", "--example", native.NAME],
        source / "apps/cli", env, timeout=600)
    compiled = graph / "cold-owner"
    shutil.copyfile(target / "debug/examples" / native.NAME, compiled)
    compiled.chmod(0o700)
    return compiled


def mutate_fixture_record(root, record):
    path = root / RECORD
    original = path.read_bytes()
    message = '"message":' + json.dumps(record["message"], ensure_ascii=False)
    old = message.encode("utf-8")
    assert original.count(old) == 1
    current = original.replace(old, b'"message":"synthetic cold stale checkpoint"')
    assert json.loads(current) == {**record, "message": "synthetic cold stale checkpoint"}
    temporary = path.with_name("record.fixture-stale")
    with temporary.open("xb") as file:
        file.write(current)
    temporary.chmod(0o600)
    temporary.replace(path)
    return current


def check_cold(prefix, executable, fixture, candidate, evidence, expectation, native_root, run, report):
    root, physical, before, old_record, expected_output, previous_pids = fixture
    before_dirs = set(native_root.iterdir())
    before_records = set((native_root / "evidence").iterdir())
    seen_original = bridge.inventory(root)
    seen_candidate = bridge.inventory(candidate)
    assert not list(evidence.iterdir())
    completed = expectation == "completed"
    stdout, stderr, pid = run(prefix.name + "-cold", [executable, *bridge.ARGV],
                            prefix, SANITIZED, expected=0 if completed else 1)
    identity = private_directory(root)
    assert (identity.st_dev, identity.st_ino) == physical
    assert pid not in previous_pids
    assert set(native_root.iterdir()) == before_dirs and set((native_root / "evidence").iterdir()) == before_records
    path = prefix / "proof" / f"host-{pid}.json"
    host = proof_at(path)
    child = host["child_pid"]
    assert child not in previous_pids and child != pid
    proof_path = evidence / f"proof-{child}.json"
    proof = proof_at(proof_path)
    assert set(evidence.iterdir()) == {proof_path}
    assert host["node_initialized"] and host["spawned"] == host["reaped"] == 1
    assert host["awaiting_reads"] == 1
    assert proof["pid"] == child and proof["outcome"] == expectation
    after = bridge.inventory(root)
    if completed:
        assert candidate == root and seen_original == seen_candidate == before
        assert host["typescript_accepted"] and host["release_authorized"] and host["child_descriptor_verified"]
        assert host["control_validated_before_v8"] and host["child_exit"] == host["node_exit"] == 0
        assert host["resume_calls"] == 1 and host["dispatches"] == 2
        assert host["staged_bytes"] == len(stdout) == len(expected_output)
        assert stdout == expected_output and stderr == b""
        assert host["expected_receipt_sha256"] == proof["receipt_sha256"] == sha(expected_output)
        assert host["expected_receipt_bytes"] == proof["receipt_bytes"] == len(expected_output)
        assert proof["fixture_root"] == str(root) and (proof["dev"], proof["ino"]) == physical
        assert proof["revalidated_under_guard"] and proof["credential_seeded"]
        assert proof["native_continuations"] == proof["resume_connections"] == proof["confirmations"] == 1
        assert proof["transfer_frames"] == 0 and re.fullmatch(r"[0-9a-f]{64}", proof["request_fingerprint"])
        for name in READ_ONLY:
            assert before[name] == after[name], name
        assert set(before) - set(after) == {name for name in before if name == SPOOL or name.startswith(SPOOL + "/")}
        assert not (set(after) - set(before))
        allowed = {RECORD, str(Path(RECORD).parent), str(Path(SPOOL).parent), "state/.storage-reservations"}
        assert all(before[name] == after[name] for name in set(after) - allowed)
        changed = load_json(root / RECORD)
        assert changed["state"] == "completed" and changed["updated_at"] >= old_record["updated_at"]
        assert changed["message"] == "Android confirmed direct export completion."
        assert changed == {**old_record, "state": changed["state"], "updated_at": changed["updated_at"],
                           "message": changed["message"]}
    else:
        assert host["dispatches"] == 1 and host["resume_calls"] == host["staged_bytes"] == 0
        assert not host["typescript_accepted"] and not host["release_authorized"]
        assert not host["control_validated_before_v8"] and not proof["credential_seeded"]
        assert proof["native_continuations"] == proof["resume_connections"] == proof["confirmations"] == proof["transfer_frames"] == 0
        assert stdout == b"" and stderr == bridge.FAIL
        assert after == seen_original and bridge.inventory(candidate) == seen_candidate
    report.setdefault("cold_outcomes", []).append({
        "case": prefix.name, "host_pid": pid, "native_pid": child,
        "root": str(root), "candidate": str(candidate), "dev": physical[0], "ino": physical[1],
        "host_proof_sha256": bridge.sha(path), "native_proof_sha256": bridge.sha(proof_path),
        "state": load_json(root / RECORD)["state"], "output_bytes": len(stdout),
        "output_sha256": sha(stdout), "inventory": after,
    })


def cold_fixture(out, native_root, build, run, report):
    first = out / "first"
    cohorts = {"a": first, "b": out / "second-abandon", "stale": out / "stale-abandon"}
    first_host = build(first, "abandon")
    installed = first / "node_modules/@healthmd/typescript-preview/dist/desktop/android-generated-resume-conformance.js"
    fixtures = {}
    for label, prefix in cohorts.items():
        host = first_host if label == "a" else build(prefix, "abandon", installed)
        fixtures[label] = capture_abandon(prefix, host, native_root, run)
    assert len({fixture[0] for fixture in fixtures.values()}) == 3
    original = fixtures["a"][0]
    substitute = native_root / "synthetic-substitute"
    shutil.copytree(original, substitute)
    assert private_directory(substitute).st_ino != private_directory(original).st_ino
    clone = bridge.inventory(substitute)
    assert {p: i.get("sha256") for p, i in clone.items()} == {
        p: i.get("sha256") for p, i in fixtures["a"][2].items()
    }
    stale = fixtures["stale"]
    edited = mutate_fixture_record(stale[0], stale[3])
    cases = [
        ("substitute-root", fixtures["a"], substitute, "root_refused"),
        ("stale-record", stale, stale[0], "seal_refused"),
        ("first-reopen", fixtures["a"], original, "completed"),
        ("second-reopen", fixtures["b"], fixtures["b"][0], "completed"),
    ]
    evidence = out / "cold-proofs"
    evidence.mkdir(mode=0o700)
    pins = [bound_pins(out / case, fixture, candidate, evidence) for case, fixture, candidate, _ in cases]
    compiled = stage_cold_graph(out, pins, run)
    report["cold_binary_sha256"] = bridge.sha(compiled)
    report["cold_source_pins_sha256"] = bridge.sha(out / "cold-native/cold-source-pins.json")
    report["cold_preimages_sha256"] = bridge.sha(
        out / "cold-native/source" / native.CLIENT / "src/synthetic_generated_cold_roots.json"
    )
    for case, fixture, candidate, outcome in cases:
        prefix = out / case
        host = build(prefix, "valid", installed, child_binary=compiled)
        # Each proof directory is shared by only these sequential, PID-bound children.
        # Archive the just-completed child proof before the next case starts.
        check_cold(prefix, host, fixture, candidate, evidence, outcome, native_root, run, report)
        (proof,) = evidence.iterdir()
        proof.rename(prefix / proof.name)
        bridge.save(out / "receipt.json", report)
    assert bridge.inventory(substitute) == clone
    assert (stale[0] / RECORD).read_bytes() == edited
    assert bridge.sha(compiled) == report["cold_binary_sha256"]


def qualify(args):
    assert re.fullmatch(r"[a-z0-9][a-z0-9-]{0,29}", args.run_id)
    subprocess.run(["git", "merge-base", "--is-ancestor", BASE, "HEAD"], cwd=ROOT, check=True)
    LANE.mkdir(mode=0o700, exist_ok=True)
    out = LANE / args.run_id
    assert not os.path.lexists(out)
    assert shutil.disk_usage("/").free >= 100 * 1024**3
    out.mkdir(mode=0o700)
    seed = out / "seed-native"
    native.stage(seed)
    native.build_existing(seed)
    native.capture_existing(seed)
    # Limit the maintained installed runner to this new owned namespace.
    bridge.LANE = out
    bridge.execute(argparse.Namespace(
        output=out / "installed", core_go=args.core_go, package=args.package,
        native_build_receipt=seed / "build-receipt.json", native_run_receipt=seed / "runtime/receipt.json",
        node_prefix=args.node_prefix, libuv_prefix=args.libuv_prefix,
    ), cold_fixture=cold_fixture)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", required=True)
    for name in ("core-go", "package", "node-prefix", "libuv-prefix"):
        parser.add_argument("--" + name, required=True, type=Path)
    qualify(parser.parse_args())
