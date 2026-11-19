#!/usr/bin/env python3
"""Verify the private installed cold resume of one retained generated Awaiting job."""

import argparse
from functools import partial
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
INTERRUPTED_BASE = "5b549314f76f2f0c98a12368a546f9f720fd8797"
ASSESSMENT = ROOT / ".pi/rn-migration/C2-next-stateful-assessment"
OVERWRITE_LANE = ASSESSMENT / "overwrite-assessment"
OVERWRITE_BASE = "a601dcea98885308bd548c5827b78eaf88d9a24c"
OVERWRITE_ORACLE_SHA = "4918669a6cecefec8df5e5e5726cfb652e1d7695f3d68287261338040f72a322"
OVERWRITE_CONTROL_SHAS = ('c82bb23039f9892053007849ae15267dbcc5f97aa5a9c8e35ab7ae06a9682ca6', 'c64d90cdcacc56b8784744ce633c91e44a93372f6dbb57afbba31ed73aa6868d')
MERGE_LANE = ASSESSMENT / "merge-markdown-assessment"
MERGE_BASE = "640b035e3bca5f4f0c523388f83f26c30f7d8b66"
MERGE_ORACLE_SHA = "2db1d013838892c8e742c1afa4faefe19756c285e9e76d802568b5755f4ce436"
MERGE_COLD_OWNER_SHA = "b955b9eec63b3c58f4f6de2f47ff725839410a161382af6b4ccc3b17f1dd444e"
MERGE_CONTROL_SHAS = ('c941c89e3ec383436b280edd375cdda40649306449fc5c955390455fc612e208', '255aa206d946c13f7dc1016760ba163741ef952b8f7abd6199124ff7edbfb824')
LANE = ASSESSMENT / "stage/runs"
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


def verify_native_oracle(receipt_path, *, merge_markdown):
    if merge_markdown:
        lane, oracle_sha = MERGE_LANE / "seed-stage/runs", MERGE_ORACLE_SHA
        owner_sha, controls = native.MERGE_OWNER_SHA, MERGE_CONTROL_SHAS
        mode, frame_bytes, receipt_bytes = "merge_markdown", 524, 483
    else:
        lane, oracle_sha = OVERWRITE_LANE / "stage/runs", OVERWRITE_ORACLE_SHA
        owner_sha, controls = native.OVERWRITE_OWNER_SHA, OVERWRITE_CONTROL_SHAS
        mode, frame_bytes, receipt_bytes = "overwrite", 518, 473
    assert receipt_path.resolve(strict=True) == receipt_path and lane in receipt_path.parents
    assert receipt_path.name == "receipt.json" and receipt_path.parent.name == "runtime"
    assert bridge.sha(receipt_path) == oracle_sha
    receipt = load_json(receipt_path)
    assert receipt["status"] == "passed" and receipt["owner_source_sha256"] == owner_sha
    build = receipt_path.parent.parent / "build-receipt.json"
    assert bridge.sha(build) == receipt["build_receipt_sha256"]
    assert load_json(build)["owner_source_sha256"] == owner_sha
    assert [row["label"] for row in receipt["cases"]] == ["resume", "busy", "stale", "eof"] * 2
    for row in receipt["cases"]:
        assert row["status"] == "passed" and row["exit"] == 0
    receipt_shas = []
    for number, frame_sha in enumerate(controls, 1):
        directory = receipt_path.parent / f"{number}-resume"
        row = receipt["cases"][(number - 1) * 4]
        assert load_json(directory / "receipt.json") == row
        raw = (directory / "control-frame.bin").read_bytes()
        control = json.loads(raw)
        assert len(raw) == frame_bytes and sha(raw) == frame_sha
        assert control["writeMode"] == mode
        artifact = (directory / "artifact.bin").read_bytes()
        assert len(artifact) == row["stdout_artifact_bytes"] == receipt_bytes
        assert sha(artifact) == row["stdout_artifact_sha256"] == control["receipt"]["sha256"]
        evidence = Path(row["evidence"])
        assert evidence.parent == build.parent / "native-roots/evidence"
        assert evidence.name == str(row["pid"]) and evidence.resolve(strict=True) == evidence
        assert (evidence / "before-receipt.bin").read_bytes() == artifact
        before = load_json(directory / "before-inventory.json")
        after = load_json(directory / "after-inventory.json")
        if merge_markdown:
            native.verify_merge_control(raw, artifact)
            proof_sha = verify_merge_wire(evidence, control, artifact, before, after, row["pid"])
            assert proof_sha == row["merge_markdown_wire_proof_sha256"]
        else:
            proof_sha = native.verify_overwrite_wire(evidence, control, artifact, before, after, row["pid"])
            assert proof_sha == row["overwrite_wire_proof_sha256"]
        assert (directory / "stdout.bin").read_bytes() == raw + artifact
        receipt_shas.append(sha(artifact))
    assert len(set(receipt_shas)) == 2


def verify_merge_wire(evidence, control, receipt, before, after, pid):
    return native.verify_generated_write(
        evidence / "merge-markdown-wire-proof.json", control, receipt, before, after, pid,
        "merge_markdown", native.MERGE_BEFORE, native.MERGE_INCOMING, native.MERGE_COMMITTED,
    )


def capture_abandon(prefix, executable, native_root, run, *, overwrite=False, merge_markdown=False):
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
    incoming = native.MERGE_INCOMING if merge_markdown else b"fresh"
    committed = native.MERGE_COMMITTED if merge_markdown else b"fresh" if overwrite else b"old\nfresh"
    assert (root / PARTITION).read_bytes() == (evidence / "before-partition.bin").read_bytes() == incoming
    assert (root / f"{SPOOL}/receiver-journal.json").read_bytes() == (evidence / "before-journal.json").read_bytes()
    assert note == (evidence / "before-stage.bin").read_bytes() == committed
    write_proof = {}
    if overwrite:
        snapshot = native.inventory(root)
        digest = native.verify_overwrite_wire(evidence, {"jobId": JOB}, receipt, snapshot, snapshot, child_pid)
        write_proof = {"overwrite_wire_proof_sha256": digest}
    if merge_markdown:
        assert witness["committed_bytes"] == record["committed_bytes"] == len(incoming)
        snapshot = native.inventory(root)
        digest = verify_merge_wire(evidence, {"jobId": JOB}, receipt, snapshot, snapshot, child_pid)
        write_proof = {"merge_markdown_wire_proof_sha256": digest}
    bridge.save(prefix / "sealed-awaiting.json", {
        "root": str(root), "dev": info.st_dev, "ino": info.st_ino, "items": inventory,
        "host_pid": pid, "child_pid": child_pid, "host_sha256": bridge.sha(host_path),
        "native_sha256": bridge.sha(evidence / "proof.json"), "receipt_sha256": sha(receipt),
        **write_proof,
    })
    return root, (info.st_dev, info.st_ino), inventory, record, receipt, {pid, child_pid}


def bound_pins(prefix, fixture, root, evidence, outcome):
    _, (device, inode), inventory, _, _, _ = fixture
    return {"native_cwd": str(prefix / "native"), "parent": str(root.parent), "basename": root.name,
            "dev": device, "ino": inode, "files": sealed_files(inventory), "evidence": str(evidence),
            "disposition": "disconnect" if outcome == "interrupted" else "confirm"}


def source_manifest(source):
    return {str(path.relative_to(source)): bridge.sha(path)
            for path in sorted(source.rglob("*")) if path.is_file()}


def render_merge_cold_owner(source):
    merged = "b" + json.dumps(native.MERGE_COMMITTED.decode("ascii"))
    incoming = "b" + json.dumps(native.MERGE_INCOMING.decode("ascii"))
    source = native.exact(source, '"writeMode":"append"', '"writeMode":"merge_markdown"')
    source = native.exact(source, 'assert_eq!(seal.partition, b"fresh");',
                          f"assert_eq!(seal.partition, {incoming});")
    source = native.exact(source, "assert_eq!(record.committed_bytes, 5);",
                          "assert_eq!(record.committed_bytes, 97);")
    append_bytes = r'b"old\nfresh"'
    assert source.count(append_bytes) == 2
    source = source.replace(append_bytes, merged)
    for index in (16, 20):
        indent = "\n" + " " * index
        for before, after in [(5, 97), (9, 130)]:
            source = native.exact(source, indent + f"{before},\n", indent + f"{after},\n")
    for destination in ("destination", "self.destination"):
        source = native.exact(source, f"read_held(&mut {destination}, 9)",
                              f"read_held(&mut {destination}, 130)")
    return source


def stage_cold_graph(out, pins, run, *, retry=False, overwrite=False, merge_markdown=False):
    graph = out / "cold-native"
    source = graph / "source"
    owner = source / native.CLIENT / "src/synthetic_generated_atomic.rs"
    if retry:
        base_manifest = load_json(graph / "cold-source-pins.json")
        assert base_manifest == source_manifest(source)
    else:
        native.stage(graph)
        original = owner.read_text()
        heading = "#[allow(clippy::too_many_lines)]\npub async fn run() {"
        assert original.count(heading) == 1
        original = original[:original.index(heading)]
        source_text = original + TEMPLATE.read_text()
        if overwrite:
            source_text = native.exact(source_text, '"writeMode":"append"', '"writeMode":"overwrite"')
            append_bytes = r'b"old\nfresh"'
            assert source_text.count(append_bytes) == 2
            source_text = source_text.replace(append_bytes, 'b"fresh"')
        if merge_markdown:
            source_text = render_merge_cold_owner(source_text)
        owner.write_text(source_text)
        subprocess.run([*RUSTFMT, owner], check=True)
        if merge_markdown:
            assert bridge.sha(owner) == MERGE_COLD_OWNER_SHA
    pin_table = owner.with_name("synthetic_generated_cold_roots.json")
    suffix = "-after-interruption" if retry else ""
    archived_pins = graph / f"preimage-table{suffix}.json"
    bridge.save(archived_pins, pins)
    shutil.copyfile(archived_pins, pin_table)
    manifest_path = graph / f"cold-source-pins{suffix}.json"
    manifest = source_manifest(source)
    if retry:
        pin_name = str(pin_table.relative_to(source))
        assert manifest == {**base_manifest, pin_name: bridge.sha(archived_pins)}
    bridge.save(manifest_path, manifest)
    target = ROOT / "apps/cli/target"
    env = {name: os.environ[name] for name in ("PATH", "HOME", "TMPDIR") if name in os.environ}
    env.update(CARGO_TARGET_DIR=str(target), CARGO_NET_OFFLINE="true", CARGO_BUILD_JOBS="2",
               RUSTC_WRAPPER="", RUSTC_WORKSPACE_WRAPPER="",
               HEALTHMD_SYNTHETIC_GENERATED_ATOMIC_UID=str(os.geteuid()))
    run(f"cold-build{suffix}", ["rustup", "run", "1.88.0", "cargo", "build", "--locked", "--offline",
                       "-p", "healthmd-client", "--example", native.NAME],
        source / "apps/cli", env, timeout=600)
    compiled = graph / f"cold-owner{suffix}"
    shutil.copyfile(target / "debug/examples" / native.NAME, compiled)
    compiled.chmod(0o700)
    assert source_manifest(source) == load_json(manifest_path)
    return compiled, manifest_path, archived_pins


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
    interrupted = expectation == "interrupted"
    before_record_bytes = (root / RECORD).read_bytes() if interrupted else None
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
    if completed or interrupted:
        assert candidate == root and seen_original == seen_candidate == before
        assert host["control_validated_before_v8"] and host["child_descriptor_verified"]
        assert host["child_exit"] == 0 and host["resume_calls"] == 1 and host["dispatches"] == 2
        assert proof["fixture_root"] == str(root) and (proof["dev"], proof["ino"]) == physical
        assert proof["revalidated_under_guard"] and proof["credential_seeded"]
        assert proof["native_continuations"] == proof["resume_connections"] == 1
        assert proof["transfer_frames"] == 0 and re.fullmatch(r"[0-9a-f]{64}", proof["request_fingerprint"])
        assert host["expected_receipt_sha256"] == proof["receipt_sha256"] == sha(expected_output)
        assert host["expected_receipt_bytes"] == proof["receipt_bytes"] == len(expected_output)

    if completed:
        assert host["typescript_accepted"] and host["release_authorized"] and host["node_exit"] == 0
        assert host["staged_bytes"] == len(stdout) == len(expected_output)
        assert stdout == expected_output and stderr == b""
        assert proof["confirmations"] == 1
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
    elif interrupted:
        assert host["node_exit"] == 1 and not host["abandoned"]
        assert not host["typescript_accepted"] and not host["release_authorized"]
        assert host["staged_bytes"] == 0 and stdout == b"" and stderr == bridge.FAIL
        assert proof["error"] == "export_paused" and proof["job_id"] == JOB
        assert proof["confirmations"] == 0 and proof["guard_reacquired_after_failure"]
        after_record_bytes = (root / RECORD).read_bytes()
        assert after_record_bytes == before_record_bytes and load_json(root / RECORD) == old_record
        assert before[RECORD]["sha256"] == after[RECORD]["sha256"] == proof["record_sha256"] == sha(after_record_bytes)
        assert before[RECORD]["ino"] == proof["old_record_inode"] != proof["new_record_inode"] == after[RECORD]["ino"]
        assert set(before) == set(after)
        # Allow native atomic replacement of this file and its two known bookkeeping directories.
        allowed_dirs = {str(Path(RECORD).parent), "state/.storage-reservations"}
        assert all(before[name] == after[name] for name in set(after) - allowed_dirs - {RECORD})
        for name in allowed_dirs | {RECORD}:
            ignored = {"mtime_ns", "ino"} if name == RECORD else {"mtime_ns", "size"}
            assert {key: value for key, value in before[name].items() if key not in ignored} == {
                key: value for key, value in after[name].items() if key not in ignored
            }, name
        (prefix / "record-before-interrupt.json").write_bytes(before_record_bytes)
        (prefix / "record-after-interrupt.json").write_bytes(after_record_bytes)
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
        "request_fingerprint": proof.get("request_fingerprint"),
    })
    if interrupted:
        # All remaining sealed files kept their first-phase physical identity.
        return root, physical, after, old_record, expected_output, previous_pids | {pid, child}


def check_wrong_write_mode(prefix, executable, fixture, evidence, run, report, refusal_mode):
    root, physical, before, _, _, prior_pids = fixture
    assert bridge.inventory(root) == before and not list(evidence.iterdir())
    stdout, stderr, pid = run(prefix.name, [executable, *bridge.ARGV],
                              prefix, SANITIZED, expected=1)
    assert stdout == b"" and stderr == bridge.FAIL and pid not in prior_pids
    identity = private_directory(root)
    assert (identity.st_dev, identity.st_ino) == physical and bridge.inventory(root) == before
    host = proof_at(prefix / "proof" / f"host-{pid}.json")
    assert host["node_initialized"] and host["dispatches"] == 1
    assert host["spawned"] == host["reaped"] == 1 and host["child_pid"] not in prior_pids | {pid}
    assert host["awaiting_reads"] == 1 and host["resume_calls"] == host["staged_bytes"] == 0
    assert not host["control_validated_before_v8"] and not host["release_authorized"]
    assert not host["typescript_accepted"] and host["node_exit"] == 1 and not list(evidence.iterdir())
    report[f"{refusal_mode}_refusal_host_proof_sha256"] = bridge.sha(prefix / "proof" / f"host-{pid}.json")
    return (*fixture[:-1], prior_pids | {pid, host["child_pid"]})


def cold_fixture(out, native_root, build, run, report, *, post_dispatch=False, overwrite=False, merge_markdown=False):
    first = out / "first"
    cohorts = {"a": first, "b": out / "second-abandon", "stale": out / "stale-abandon"}
    first_host = build(first, "abandon")
    if post_dispatch:
        stdout, stderr, pid = run("wrong-argv", [first_host, *bridge.ARGV[:-1]],
                                  first, SANITIZED, expected=1)
        assert stdout == b"" and stderr == bridge.FAIL
        wrong = proof_at(first / "proof" / f"host-{pid}.json")
        assert not wrong["node_initialized"] and not wrong["release_authorized"]
        assert wrong["spawned"] == wrong["dispatches"] == wrong["staged_bytes"] == 0
    installed = first / "node_modules/@healthmd/typescript-preview/dist/desktop/android-generated-resume-conformance.js"
    fixtures = {}
    for label, prefix in cohorts.items():
        host = first_host if label == "a" else build(prefix, "abandon", installed)
        fixtures[label] = capture_abandon(prefix, host, native_root, run, overwrite=overwrite, merge_markdown=merge_markdown)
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
    ]
    next_outcome = "interrupted" if post_dispatch else "completed"
    for name, label in (("first", "a"), ("second", "b")):
        fixture = fixtures[label]
        cases.append((f"{name}-interrupt" if post_dispatch else f"{name}-reopen",
                      fixture, fixture[0], next_outcome))
    evidence = out / "cold-proofs"
    evidence.mkdir(mode=0o700)
    opposite_modes = {}
    if overwrite:
        opposite_modes = {"append-refuses-overwrite": "append"}
    if merge_markdown:
        opposite_modes = {"append-refuses-merge": "append", "overwrite-refuses-merge": "overwrite"}
    cases = [(case, fixtures["a"], fixtures["a"][0], "completed") for case in opposite_modes] + cases

    def qualify_cases(cases, *, retry=False):
        pins = [bound_pins(out / case, fixture, candidate, evidence, outcome)
                for case, fixture, candidate, outcome in cases]
        compiled, manifest, preimages = stage_cold_graph(
            out, pins, run, retry=retry, overwrite=overwrite, merge_markdown=merge_markdown,
        )
        key = "cold_retry" if retry else "cold"
        report[f"{key}_binary_sha256"] = bridge.sha(compiled)
        report[f"{key}_source_pins_sha256"] = bridge.sha(manifest)
        report[f"{key}_preimages_sha256"] = bridge.sha(preimages)
        returned = {}
        wrong_mode_pids = set()
        for case, fixture, candidate, outcome in cases:
            prefix = out / case
            refusal_mode = opposite_modes.get(case)
            host = build(prefix, "valid", installed, child_binary=compiled, refusal_mode=refusal_mode)
            if wrong_mode_pids and fixture[0] == fixtures["a"][0]:
                fixture = (*fixture[:-1], fixture[-1] | wrong_mode_pids)
            if refusal_mode:
                wrong_mode_pids = check_wrong_write_mode(
                    prefix, host, fixture, evidence, run, report, refusal_mode,
                )[-1]
                continue
            returned[case] = check_cold(prefix, host, fixture, candidate, evidence, outcome,
                                        native_root, run, report)
            (proof,) = evidence.iterdir()
            proof.rename(prefix / proof.name)
            bridge.save(out / "receipt.json", report)
        assert bridge.sha(compiled) == report[f"{key}_binary_sha256"]
        return returned

    interrupted = qualify_cases(cases)
    if overwrite or merge_markdown:
        positive = [row for row in report["cold_outcomes"] if row["case"] in {"first-reopen", "second-reopen"}]
        assert len(positive) == 2
        all_pids = fixtures["a"][-1] | fixtures["b"][-1] | {
            pid for row in positive for pid in (row["host_pid"], row["native_pid"])
        }
        assert len(all_pids) == 8
    if post_dispatch:
        retries = [(f"{name}-reopen", interrupted[f"{name}-interrupt"],
                    interrupted[f"{name}-interrupt"][0], "completed") for name in ("first", "second")]
        qualify_cases(retries, retry=True)
        by_case = {row["case"]: row for row in report["cold_outcomes"]}
        for name in ("first", "second"):
            lost, resumed = by_case[f"{name}-interrupt"], by_case[f"{name}-reopen"]
            assert lost["request_fingerprint"] == resumed["request_fingerprint"]
            assert (lost["root"], lost["dev"], lost["ino"]) == (resumed["root"], resumed["dev"], resumed["ino"])
    assert bridge.inventory(substitute) == clone
    assert (stale[0] / RECORD).read_bytes() == edited


def qualify(args):
    assert re.fullmatch(r"[a-z0-9][a-z0-9-]{0,29}", args.run_id)
    assert args.overwrite == (args.overwrite_oracle is not None)
    assert args.merge_markdown == (args.merge_oracle is not None)
    baseline = (
        MERGE_BASE if args.merge_markdown else OVERWRITE_BASE if args.overwrite
        else INTERRUPTED_BASE if args.post_dispatch else BASE
    )
    subprocess.run(["git", "merge-base", "--is-ancestor", baseline, "HEAD"], cwd=ROOT, check=True)
    if args.merge_markdown:
        verify_native_oracle(ROOT / args.merge_oracle, merge_markdown=True)
        lane = MERGE_LANE / "installed-stage/runs"
    elif args.overwrite:
        verify_native_oracle(ROOT / args.overwrite_oracle, merge_markdown=False)
        lane = OVERWRITE_LANE / "installed-stage/runs"
    else:
        lane = ASSESSMENT / "post-dispatch-assessment/stage/runs" if args.post_dispatch else LANE
    lane.mkdir(mode=0o700, exist_ok=True)
    out = lane / args.run_id
    assert not os.path.lexists(out)
    assert shutil.disk_usage("/").free >= 100 * 1024**3
    out.mkdir(mode=0o700)
    seed = out / "seed-native"
    native.stage(seed, overwrite=args.overwrite, merge_markdown=args.merge_markdown)
    native.build_existing(seed, overwrite=args.overwrite, merge_markdown=args.merge_markdown)
    native.capture_existing(seed, overwrite=args.overwrite, merge_markdown=args.merge_markdown)
    # Limit the maintained installed runner to this new owned namespace.
    bridge.LANE = out
    bridge.execute(argparse.Namespace(
        output=out / "installed", core_go=args.core_go, package=args.package,
        native_build_receipt=seed / "build-receipt.json", native_run_receipt=seed / "runtime/receipt.json",
        node_prefix=args.node_prefix, libuv_prefix=args.libuv_prefix,
    ), cold_fixture=partial(
        cold_fixture, post_dispatch=args.post_dispatch, overwrite=args.overwrite,
        merge_markdown=args.merge_markdown,
    ), overwrite=args.overwrite, merge_markdown=args.merge_markdown)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--post-dispatch", action="store_true")
    mode.add_argument("--overwrite", action="store_true")
    mode.add_argument("--merge-markdown", action="store_true")
    parser.add_argument("--overwrite-oracle", type=Path)
    parser.add_argument("--merge-oracle", type=Path)
    for name in ("core-go", "package", "node-prefix", "libuv-prefix"):
        parser.add_argument("--" + name, required=True, type=Path)
    qualify(parser.parse_args())
