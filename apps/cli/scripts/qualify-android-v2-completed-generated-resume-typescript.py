#!/usr/bin/env python3
"""Run the private installed TS completed admission on the sealed native receipt."""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat

HERE = Path(__file__).resolve().parent
if not __debug__:
    raise SystemExit("Run the qualifier with Python assertions enabled")

spec = importlib.util.spec_from_file_location(
    "awaiting_bridge", HERE / "qualify-android-v2-generated-resume-typescript.py"
)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
ROOT = bridge.ROOT
LANE = ROOT / ".pi/rn-migration/C2-completed-typescript-next"
REPLAY_LANE = ROOT / ".pi/rn-migration/C2-next-same-root"
PACKAGE = ROOT / "packages/healthmd-typescript"
MODULE = "android-completed-generated-resume-conformance.js"
RAW = ROOT / "apps/cli/tests/typescript-host/android-raw-resume-launcher.cc"
OWNER = "healthmd-completed-generated-replay"
HOST_CONFIG = "android-completed-generated-resume-conformance-config.h"
UNAVAILABLE = b"healthmd: private Android completed generated resume unavailable\n"
EMPTY_SHA = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
RAW_SHA = "e872f1de0490af430a6091e1725db52b936aa2f7cb19a1a08ae5a8c091d4aa37"
LAUNCHER_SHA = "4984961f8bb680abea7169b4f23185e16a8049892051028bb4aa79ee09ad690d"


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def file_json(path):
    return json.loads(path.read_bytes())


def private_directory(path):
    info = path.lstat()
    assert stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700
    assert path.resolve(strict=True) == path and info.st_uid == os.geteuid()
    return info


def file_identity(path):
    info = path.lstat()
    assert stat.S_ISREG(info.st_mode) and info.st_nlink == 1
    assert info.st_uid == os.geteuid() and not (info.st_mode & 0o022)
    assert path.resolve(strict=True) == path
    return info


def sealed_receipt(path, lane, filename):
    path = path.absolute()
    assert path.name == filename and path.parent.parent == lane
    private_directory(path.parent)
    file_identity(path)
    return path


def verify_archive(root, manifest, inputs):
    assert isinstance(manifest, dict) and manifest
    entries = {}
    for path in root.rglob("*"):
        info = path.lstat()
        assert not stat.S_ISLNK(info.st_mode)
        if stat.S_ISDIR(info.st_mode):
            continue
        file_identity(path)
        digest = bridge.sha(path)
        entries[str(path.relative_to(root))] = digest
        inputs[str(path)] = digest
    assert entries == manifest


def reviewed_input(args):
    inputs = {str(RAW): RAW_SHA}

    def pin(path, expected=None):
        file_identity(path)
        digest = bridge.sha(path)
        if expected is not None:
            assert digest == expected, path
        inputs[str(path)] = digest
        return path

    replay_path = sealed_receipt(args.same_root_receipt, REPLAY_LANE, "receipt.json")
    replay = file_json(pin(replay_path, args.same_root_receipt_sha256))
    replay_root = replay_path.parent
    source_pins = file_json(pin(replay_root / "source-pins.json", replay["source_pins_sha256"]))
    verify_archive(replay_root / "source", source_pins, inputs)
    installed_root = bridge.LANE / (replay_root.name + "-installed")
    private_directory(installed_root)
    installed = file_json(pin(installed_root / "receipt.json", replay["installed_receipt_sha256"]))
    assert replay["status"] == installed["status"] == "passed"

    build_path = sealed_receipt(args.native_build_receipt, bridge.LANE, "build-receipt.json")
    assert args.native_build_receipt_sha256 == installed["native_build_receipt_sha256"]
    build = file_json(pin(build_path, args.native_build_receipt_sha256))
    native_output = build_path.parent
    native_pins = file_json(pin(native_output / "source-pins.json", build["source_pins_sha256"]))
    verify_archive(native_output / "source", native_pins["after"], inputs)
    assert native_pins["owner_source_sha256"] == build["owner_source_sha256"] == bridge.OWNER_SHA
    assert build["status"] == "passed" and build["exit"] == 0 and build["uid"] == os.geteuid()
    assert build["binary_sha256"] == installed["native_binary_sha256"]
    native_binary = native_output / "retained-oracle"
    assert Path(build["binary"]) == native_binary
    pin(native_binary, build["binary_sha256"])

    runtime = native_output / "runtime"
    private_directory(runtime)
    native_run = file_json(pin(runtime / "receipt.json", installed["native_run_receipt_sha256"]))
    assert native_run["status"] == "passed" and native_run["owner_source_sha256"] == bridge.OWNER_SHA
    assert native_run["build_receipt_sha256"] == args.native_build_receipt_sha256
    labels = ("resume", "busy", "stale", "eof")
    assert [case["label"] for case in native_run["cases"]] == list(labels) * 2
    for index, case in enumerate(native_run["cases"]):
        directory = runtime / f"{index // len(labels) + 1}-{case['label']}"
        private_directory(directory)
        assert file_json(pin(directory / "receipt.json")) == case
        assert case["status"] == "passed" and case["exit"] == 0
        artifact = pin(directory / "artifact.bin", case["stdout_artifact_sha256"]).read_bytes()
        assert len(artifact) == case["stdout_artifact_bytes"]
        frame = pin(directory / "control-frame.bin").read_bytes()
        assert pin(directory / "stdout.bin").read_bytes() == frame + artifact
        assert pin(directory / "stderr.bin").read_bytes() == b""

    assert len(installed["checks"]) == 33
    for index, check in enumerate(installed["checks"], 1):
        label = check["label"]
        assert re.fullmatch(r"[a-z0-9-]+", label)
        archived = installed_root / f"{index:02d}-{label}"
        private_directory(archived)
        pin(archived / "stdout.bin", check["stdout_sha256"])
        pin(archived / "stderr.bin", check["stderr_sha256"])
    (sink,) = [check for check in installed["checks"] if check["label"] == "first-sink"]
    assert not sink["timed_out"] and sink["exit"] == 1 and sink["pid"] == replay["closed_sink_pid"]
    assert sink["stdout_bytes"] == 0 and sink["stdout_sha256"] == EMPTY_SHA
    assert sink["stderr_sha256"] == sha(bridge.FAIL)
    assert sink["command"] == [str(installed_root / "first/healthmd"), *bridge.ARGV]

    binary = pin(replay_root / "healthmd", replay["replay_binary_sha256"])
    assert stat.S_IMODE(file_identity(binary).st_mode) == 0o700
    native_root = native_output / "native-roots"
    assert Path(build["native_root"]) == native_root
    private_directory(native_root)
    name = replay["fixture"]["name"]
    assert re.fullmatch(r"native-generated-[A-Za-z0-9]+", name)
    fixture = native_root / name
    info = private_directory(fixture)
    assert replay["fixture"] == {"dev": info.st_dev, "ino": info.st_ino, "name": fixture.name}
    inventory = bridge.inventory(fixture)
    assert sha(json.dumps(inventory, sort_keys=True).encode()) == replay["state_before_sha256"]
    host = installed_root / "first/proof" / f"host-{sink['pid']}.json"
    child_pid = replay["closed_sink_child_pid"]
    assert isinstance(child_pid, int) and child_pid > 0
    native = native_root / "evidence" / str(child_pid)
    private_directory(native)
    host_proof = file_json(pin(host, replay["host_proof_sha256"]))
    native_proof = file_json(pin(native / "proof.json", replay["native_proof_sha256"]))
    assert host_proof["release_authorized"] and host_proof["child_pid"] == child_pid
    assert host_proof["typescript_accepted"] and host_proof["control_validated_before_v8"]
    assert host_proof["child_descriptor_verified"] and host_proof["spawned"] == host_proof["reaped"] == 1
    assert native_proof["pid"] == child_pid and native_proof["fixture_root"] == str(fixture)
    assert native_proof["outcome"] == native_proof["final_state"] == "completed"
    assert native_proof["new_resume_connections"] == native_proof["fixed_peer_confirmations"] == 1
    assert native_proof["new_resume_transfer_frames"] == 0
    selection = file_json(pin(installed_root / "first" / f"native-{sink['pid']}.json"))
    assert selection == {
        "host_proof_sha256": replay["host_proof_sha256"],
        "native_proof_sha256": replay["native_proof_sha256"],
        "fixture": str(fixture),
        "after_inventory": inventory,
    }
    expected = pin(native / "before-receipt.bin", host_proof["expected_receipt_sha256"]).read_bytes()
    assert 0 < len(expected) <= 65536 and host_proof["expected_receipt_bytes"] == len(expected)
    assert native_proof["receipt_bytes"] == len(expected) and native_proof["receipt_sha256"] == sha(expected)
    assert (fixture / "state/response-spools-v2" / bridge.JOB / "file-receipt.json").read_bytes() == expected
    assert (fixture / "destination/daily.md").read_bytes() == b"old\nfresh"
    assert (fixture / "state/identity.json").read_bytes() == pin(native / "before-identity.json").read_bytes()
    saved_job = file_json(fixture / "state/jobs-v2" / bridge.JOB / "record.json")
    assert saved_job == file_json(pin(native / "after-record.json"))
    awaiting = file_json(pin(native / "before-record.json"))
    assert awaiting["state"] == "awaiting_peer_acknowledgement"
    assert saved_job["state"] == "completed" and saved_job["request"]["job_id"] == bridge.JOB
    changed = {field for field in awaiting.keys() | saved_job.keys()
               if awaiting.get(field) != saved_job.get(field)}
    assert "state" in changed and changed <= {"state", "message", "updated_at"}
    response = saved_job["response_artifact"]
    assert response["product_id"] == "generated_files_v1" and response["status"] == "success"
    assert response["byte_count"] == len(expected) and response["sha256"] == sha(expected)
    assert response["path"] == str(fixture / "state/response-spools-v2" / bridge.JOB / "file-receipt.json")

    notes = replay_root / "proof"
    private_directory(notes)
    assert [check["label"] for check in replay["commands"]] == [
        "build", "wrong-argv", "replay-one", "replay-two",
    ]
    for check in replay["commands"]:
        label = check["label"]
        pin(replay_root / f"{label}.stdout.bin", check["stdout_sha256"])
        pin(replay_root / f"{label}.stderr.bin", check["stderr_sha256"])
        assert not check["timeout"]
        if label == "build":
            assert check["exit"] == 0
            continue
        if label == "wrong-argv":
            assert check["argv"] == [str(binary), *bridge.ARGV[:-1]]
            assert check["exit"] == 1 and check["stdout_bytes"] == 0
            continue
        assert check["exit"] == 0
        assert check["argv"] == [str(binary), *bridge.ARGV]
        assert check["stdout_sha256"] == sha(expected) and check["stdout_bytes"] == len(expected)
        assert check["stderr_sha256"] == EMPTY_SHA
        proof = file_json(pin(notes / f"{check['pid']}.json", check["proof_sha256"]))
        assert proof["pid"] == check["pid"] and proof["state"] == "completed"
        assert proof["listener_calls"] == proof["wake_calls"] == 0
        reads, writes, deletes = proof["trust_before_replay"]
        assert proof["trust_after_replay"] == [reads + 1, writes, deletes]
        assert proof["receipt_sha256"] == sha(expected) and proof["receipt_bytes"] == len(expected)
    return binary, fixture, info, inventory, expected, notes, inputs


def exact(source, before, after):
    assert source.count(before) == 1, before
    return source.replace(before, after, 1)


def current_raw_branch(source):
    branch = "#if defined(HEALTHMD_SYNTHETIC_INTERRUPTED_RESUME_ROUTER)"
    lines = []
    depth = 0
    keep = True
    removed = 0
    for line in source.splitlines(keepends=True):
        directive = line.rstrip()
        if depth == 0 and directive == branch:
            depth, keep = 1, False
            removed += 1
        elif depth and directive == "#endif":
            depth -= 1
        elif depth == 1 and directive == "#else":
            keep = True
        elif depth and directive.startswith("#if"):
            depth += 1
        elif depth == 0 or keep:
            lines.append(line)
    assert depth == 0 and removed == 8
    return "".join(lines)


def launcher():
    assert bridge.sha(RAW) == RAW_SHA
    code = current_raw_branch(RAW.read_text())
    code = code.replace("healthmd_android_raw_resume", "healthmd_android_completed_generated_resume")
    code = code.replace("healthmdAndroidRawResume", "healthmdAndroidCompletedGeneratedResume")
    code = code.replace("android-raw-resume", "android-completed-generated-resume")
    code = code.replace("Android raw resume", "Android completed generated resume")
    code = exact(code, "healthmd-android-completed-generated-resume-oracle", OWNER)
    code = exact(code, "01234567-89ab-4cde-8012-3456789abcdf", bridge.JOB)
    code = exact(code, ', "--format", "json"', "")
    code = exact(code, "resumeFixedAndroidRawJob", "readFixedCompletedGeneratedJob")
    start = code.index("constexpr char kArtifactSha256[]")
    end = code.index("constexpr off_t kMaxExecutableBytes", start)
    code = code[:start] + '''constexpr auto& kArtifactSha256 = healthmd_android_completed_generated_resume_receipt_sha256;
constexpr std::size_t kArtifactBytes = healthmd_android_completed_generated_resume_receipt_bytes;
static_assert(kArtifactBytes > 0 && kArtifactBytes <= 65536);
static_assert(sizeof(kArtifactSha256) == 65);
''' + code[end:]
    code = exact(
        code, "         first.st_size == second.st_size;",
        """         first.st_size == second.st_size && first.st_mode == second.st_mode &&
         first.st_uid == second.st_uid && first.st_nlink == second.st_nlink &&
         first.st_mtimespec.tv_sec == second.st_mtimespec.tv_sec &&
         first.st_mtimespec.tv_nsec == second.st_mtimespec.tv_nsec &&
         first.st_ctimespec.tv_sec == second.st_ctimespec.tv_sec &&
         first.st_ctimespec.tv_nsec == second.st_ctimespec.tv_nsec;""",
    )
    code = exact(
        code, "  std::size_t staged_bytes = 0;",
        "  std::size_t staged_bytes = 0;\n  struct stat child_before{};",
    )
    code = exact(
        code, "  proof.staged_bytes = stdout_size;",
        "  proof.staged_bytes = stdout_size;\n  proof.child_before = before;",
    )
    # The staged native bytes and executable are checked again after Node has stopped.
    marker = "bool ExactInvocation(int argc, char** argv) {"
    code = exact(
        code, marker,
        '''bool VerifyRelease(const Proof& proof) {
  Fd package(::open(healthmd_android_completed_generated_resume_package_root,
                    O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  if (!PrivateDirectory(package.value)) return false;
  Fd native(::openat(package.value, "native", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC));
  struct stat after{};
  return PrivateDirectory(native.value) &&
         VerifyOracle(native.value, &proof.child_before, after, Clock::now() + std::chrono::seconds(5));
}

''' + marker,
    )
    code = exact(code, "proof.staged_bytes == kArtifactBytes;", "proof.staged_bytes == kArtifactBytes && VerifyRelease(proof);")
    code = exact(
        code, "  // One spare byte detects overlong output, including any stderr at all.\n",
        "  // One spare byte detects overlong output, including any stderr at all.\n"
        "  if (size > limit) return false;\n",
    )
    assert "android-raw" not in code and "INTERRUPTED_RESUME_ROUTER" not in code
    return code


def compile_host(working, package_root, output, source, module, args, inputs, mode, run):
    working.mkdir(mode=0o700)
    proof = working / "proof"
    proof.mkdir(mode=0o700)
    binary, receipt_bytes, receipt_sha = inputs
    port = "globalThis.__healthmdAndroidCompletedGeneratedResume"
    replay = "exports.readFixedCompletedGeneratedJob"
    marker = "__healthmdAndroidCompletedGeneratedResumeAccepted"
    write_accept = f'Object.defineProperty(globalThis,"{marker}",{{value:true}});'
    selection = {
        "valid": f"const result={replay}({port});",
        "domain": f"const result={replay}(Object.freeze({{readFixedAwaitingGeneratedJob:{port}.readFixedCompletedGeneratedJob}}));",
        "extra-argument": f"const result={port}.readFixedCompletedGeneratedJob(1);",
        "duplicate": f"const result={replay}({port});{port}.readFixedCompletedGeneratedJob();",
        "wrong-output": f"const result={replay}({port});",
    }[mode]
    bootstrap = (
        '"use strict";(()=>{const exports=Object.create(null);\n' + module
        + "\ntry{\n" + selection
        + '\nif(!Object.isFrozen(result)||result.version!==1||result.outcome!=="completed")throw Error("private result");'
        + write_accept + "\n}catch{process.exitCode=1;}})();\n"
    )
    assert ')HMD_COMPLETE"' not in bootstrap
    source_js = working / "bootstrap.cjs"
    source_js.write_text(bootstrap)
    run(f"{mode}-syntax", [args.node_prefix / "bin/node", "--check", source_js])
    fields = {
        "package_root": str(package_root),
        "proof_root": str(proof),
        "oracle_sha256": bridge.sha(binary),
        "receipt_sha256": receipt_sha if mode != "wrong-output" else "0" * 64,
    }
    (working / HOST_CONFIG).write_text(
        "#pragma once\n"
        + "".join(
            f"inline constexpr char healthmd_android_completed_generated_resume_{key}[] = {json.dumps(value)};\n"
            for key, value in fields.items()
        )
        + f"inline constexpr unsigned healthmd_android_completed_generated_resume_receipt_bytes = {receipt_bytes};\n"
        + 'inline constexpr char healthmd_android_completed_generated_resume_bootstrap[] = R"HMD_COMPLETE('
        + bootstrap + ')HMD_COMPLETE";\n'
    )
    run(f"{mode}-compile", [
        "clang++", "-std=c++20", "-Wall", "-Wextra", "-Werror",
        "-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1", "-I" + str(working),
        "-isystem", args.node_prefix / "include/node", "-isystem", args.libuv_prefix / "include",
        source, args.node_prefix / "lib/libnode.147.dylib", args.libuv_prefix / "lib/libuv.dylib",
        "-o", output,
    ])
    return proof


def qualify(args):
    assert platform.system() == "Darwin" and platform.machine() == "arm64"
    out = args.output.resolve()
    assert out.parent == LANE and not out.exists()
    assert shutil.disk_usage("/").free >= 100 * 1024**3
    binary, fixture, identity, before, expected, notes, pins = reviewed_input(args)
    package = args.package.resolve(strict=True)
    assert bridge.sha(package) == args.package_sha256
    executable = args.node_prefix / "bin/node"
    npm = args.node_prefix / "bin/npm"
    compiler = PACKAGE / "node_modules/typescript/bin/tsc"
    built_module = PACKAGE / "dist/desktop" / MODULE
    tooling = [
        executable, args.node_prefix / "lib/libnode.147.dylib",
        args.libuv_prefix / "lib/libuv.dylib", compiler, built_module,
    ]
    pins.update({str(path): bridge.sha(path) for path in [package, *tooling]})
    out.mkdir(mode=0o700)
    record = {
        "status": "pending", "same_root": {"dev": identity.st_dev, "ino": identity.st_ino},
        "receipt_bytes": len(expected), "receipt_sha256": sha(expected),
        "fixture_inventory_sha256": sha(json.dumps(before, sort_keys=True).encode()),
        "inputs": pins, "checks": [],
    }

    def save():
        bridge.save(out / "receipt.json", record)

    def run(label, command, *, cwd=out, env=None, expect=0, stdout=None, stderr=None, closed_sink=False):
        args = [str(value) for value in command]
        row = {"label": label, "args": args, "cwd": str(cwd)}
        if closed_sink:
            row["stdout_sink"] = "pipe-read-end-closed-before-spawn"
        record["checks"].append(row)
        save()
        pid, code, actual, errors, timeout = bridge.owned(
            args, cwd, env or tool_env, timeout=180, closed_sink=closed_sink
        )
        prefix = out / label
        prefix.mkdir(mode=0o700)
        (prefix / "stdout.bin").write_bytes(actual)
        (prefix / "stderr.bin").write_bytes(errors)
        row.update(pid=pid, exit=code, timed_out=timeout, stdout_bytes=len(actual),
                   stdout_sha256=sha(actual), stderr_sha256=sha(errors))
        save()
        assert code == expect and not timeout, label
        if stdout is not None:
            assert actual == stdout
        if stderr is not None:
            assert errors == stderr
        return pid

    tool_env = dict(os.environ)
    configs = [out / "npm-user.conf", out / "npm-global.conf"]
    for path in configs:
        path.touch(mode=0o600, exist_ok=False)
    tool_env.update(
        PATH=str(args.node_prefix / "bin") + os.pathsep + tool_env.get("PATH", ""),
        npm_config_offline="true", npm_config_userconfig=str(configs[0]),
        npm_config_globalconfig=str(configs[1]),
    )
    runtime_env = {"NO_COLOR": "1", "TERM": "dumb"}
    package_root = out / "installed"
    source = out / "android-completed-generated-launcher.cc"
    try:
        with bridge.queue():
            owned_notes = bridge.inventory(notes)

            def probe(label, host, proof, *, cli=bridge.ARGV, success=False, dispatches=1, spawned=0,
                      closed_sink=False):
                assert not closed_sink or (success and cli == bridge.ARGV and spawned == dispatches == 1)
                deliver = success and not closed_sink
                prior = bridge.inventory(notes)
                assert all(prior.get(name) == value for name, value in owned_notes.items())
                pid = run(
                    label, [host, *cli], cwd=package_root, env=runtime_env,
                    expect=0 if deliver else 1, stdout=expected if deliver else b"",
                    stderr=b"" if deliver else UNAVAILABLE, closed_sink=closed_sink,
                )
                host_proof = proof / f"host-{pid}.json"
                result = file_json(host_proof)
                assert result["node_initialized"] == (cli == bridge.ARGV)
                assert result["release_authorized"] == success
                if success:
                    assert result["typescript_accepted"] and result["node_exit"] == 0
                assert result["dispatches"] == dispatches
                assert result["spawned"] == result["reaped"] == spawned
                following = bridge.inventory(notes)
                assert all(following.get(name) == value for name, value in prior.items())
                if spawned:
                    assert result["child_exit"] == 0
                    child = f"{result['child_pid']}.json"
                    assert set(following) - set(prior) == {child}
                    native = file_json(notes / child)
                    assert native["pid"] == result["child_pid"] and native["state"] == "completed"
                    record["checks"][-1]["native_pid"] = native["pid"]
                    assert native["wake_calls"] == native["listener_calls"] == 0
                    reads, writes, deletes = native["trust_before_replay"]
                    assert native["trust_after_replay"] == [reads + 1, writes, deletes]
                    assert native["receipt_bytes"] == len(expected) and native["receipt_sha256"] == sha(expected)
                    record["checks"][-1]["native_proof_sha256"] = bridge.sha(notes / child)
                else:
                    assert following == prior
                assert (fixture.lstat().st_dev, fixture.lstat().st_ino) == (identity.st_dev, identity.st_ino)
                assert bridge.inventory(fixture) == before
                assert result["staged_bytes"] == (len(expected) if success or label == "duplicate" else 0)
                record["checks"][-1]["host_proof_sha256"] = bridge.sha(host_proof)
                save()
                return pid, result["child_pid"]

            run("node-version", [executable, "--version"], stdout=b"v26.13.0\n", stderr=b"")
            package_root.mkdir(mode=0o700)
            (package_root / "native").mkdir(mode=0o700)
            copied = package_root / "native" / OWNER
            shutil.copyfile(binary, copied)
            copied.chmod(0o700)
            bridge.save(package_root / "package.json", {"private": True, "type": "module"})
            run("package-install", [npm, "install", "--offline", "--ignore-scripts", "--no-audit",
                "--no-fund", "--package-lock=false", package], cwd=package_root)
            module = package_root / "node_modules/@healthmd/typescript-preview/dist/desktop" / MODULE
            assert bridge.sha(module) == pins[str(built_module)]
            working = out / "transcode"
            (working / "input").mkdir(parents=True, mode=0o700)
            shutil.copyfile(module, working / "input/operation.js")
            bridge.save(working / "package.json", {"type": "commonjs"})
            bridge.save(working / "tsconfig.json", {
                "compilerOptions": {"target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext",
                    "allowJs": True, "checkJs": False, "declaration": False, "rootDir": "input", "outDir": "compiled"},
                "files": ["input/operation.js"],
            })
            run("transcode-build", [executable, compiler, "-p", "tsconfig.json"], cwd=working)
            compiled = (working / "compiled/operation.js").read_text()
            assert "exports.readFixedCompletedGeneratedJob" in compiled
            assert not any(word in compiled for word in ("require(", "import(", "import.meta", "eval(", "new Function"))
            code = launcher()
            assert sha(code.encode()) == LAUNCHER_SHA
            source.write_text(code)
            record["launcher_source_sha256"] = LAUNCHER_SHA
            record["installed_module_sha256"] = bridge.sha(module)
            actual = {}
            for mode in ("valid", "domain", "extra-argument", "duplicate", "wrong-output"):
                host = out / f"healthmd-{mode}"
                proof = compile_host(out / f"{mode}-build", package_root, host, source, compiled, args,
                                     (binary, len(expected), sha(expected)), mode, run)
                actual[mode] = (host, proof)

            probe("wrong-argv", *actual["valid"], cli=bridge.ARGV[:-1], dispatches=0)
            alternate = [*bridge.ARGV[:2], "01234567-89ab-4cde-8012-3456789ac203", *bridge.ARGV[3:]]
            probe("alternate-job", *actual["valid"], cli=alternate, dispatches=0)
            original = bridge.inventory(copied.parent)
            assert original[copied.name]["sha256"] == bridge.sha(binary)
            saved = copied.with_name(copied.name + ".original")
            copied.rename(saved)
            try:
                probe("open-missing", *actual["valid"])
                try:
                    copied.symlink_to(saved.name)
                    assert copied.resolve(strict=True) == saved
                    probe("open-symlink", *actual["valid"])
                finally:
                    copied.unlink(missing_ok=True)
                try:
                    copied.write_bytes(b"unrelated owned test bytes")
                    copied.chmod(0o700)
                    probe("open-hash", *actual["valid"])
                finally:
                    copied.unlink(missing_ok=True)
            finally:
                saved.rename(copied)
                assert bridge.inventory(copied.parent) == original

            probe("domain", *actual["domain"], dispatches=0)
            probe("extra-argument", *actual["extra-argument"])
            probe("duplicate", *actual["duplicate"], dispatches=2, spawned=1)
            probe("wrong-output", *actual["wrong-output"], spawned=1)
            # Use the same installed launcher for a rejected public write and both fresh replays.
            closed = probe("completed-closed-stdout", *actual["valid"], success=True, spawned=1,
                           closed_sink=True)
            first = probe("first", *actual["valid"], success=True, spawned=1)
            second = probe("second", *actual["valid"], success=True, spawned=1)
            assert len(set(closed + first + second)) == 6
            assert all(bridge.sha(Path(path)) == expected for path, expected in pins.items())
        record["status"] = "passed"
    except BaseException:
        record["status"] = "failed"
        raise
    finally:
        save()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("output", "package", "node-prefix", "libuv-prefix",
                 "same-root-receipt", "native-build-receipt"):
        cli.add_argument("--" + name, type=Path, required=True)
    for name in ("package-sha256", "same-root-receipt-sha256", "native-build-receipt-sha256"):
        cli.add_argument("--" + name, required=True)
    qualify(cli.parse_args())
