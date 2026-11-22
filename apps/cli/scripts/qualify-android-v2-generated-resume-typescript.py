#!/usr/bin/env python3
"""Private installed generated C2 candidate. Requires explicit passed core gate; not run in staging."""

import argparse
import hashlib
import importlib.util
import json
import os
import platform
import shutil
import signal
import stat
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
if not __debug__:
    raise SystemExit("Run the qualifier with Python assertions enabled")
ROOT = Path(
    subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"], cwd=HERE, text=True
    ).strip()
)
HOST = Path(__file__).resolve().parents[1] / "tests/typescript-host/generated-resume"
LANE = ROOT / ".pi/rn-migration/C2-generated-resume-qualification"
OWNER_SHA = "c39864beaabf104a03238972cf19622c421ec11fcc5cdd955a3f90a398fdebee"


def load_tool(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


PORT_SOURCE_SHA = "950e695417ac072df0471fe2e44b8a073fb49c7ac90eaecb19d3cb9dc5167519"
PORT_TEST_SHA = "11d388bf1350f91fb7a6508b7ff332afe49836a57c9af6112fbe46838eac6580"
OVERWRITE_PORT_SOURCE_SHA = "09425f892d9fa8da5e39c68ef0973b996603c63f141d8961162929e9f9535cf6"
OVERWRITE_PORT_TEST_SHA = "371888055920e5474febe720e3152ee1dc00b375b75c4fb3299f1b90f872f944"
MERGE_PORT_SOURCE_SHA = "0901fce3a800dcf4b4f33a10798f4b42c98c862aeee5cb0345ea4a9a02a0df9e"
MERGE_PORT_TEST_SHA = "05c96ad869e4a2bc595bf0748882c7370b640f6264d4df3a9d7d25a246be6d56"
ARGV = [
    "--json",
    "resume",
    "01234567-89ab-4cde-8012-3456789ac202",
    "--timeout",
    "5",
    "--wake-timeout",
    "0",
]
JOB = ARGV[2]
FAIL = b"healthmd: private Android generated resume unavailable\n"


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for data in iter(lambda: f.read(1048576), b""):
            h.update(data)
    return h.hexdigest()


def save(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def queue():
    spec = importlib.util.spec_from_file_location(
        "generated_bridge_queue", ROOT / "scripts/native/verify.py"
    )
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    common = Path(
        m.git(ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir")
    )
    return m.build_lock(common / "healthmd-native-verification.lock", 900)


def inventory(root):
    result = {}
    for path in sorted(root.rglob("*")):
        s = path.lstat()
        assert not stat.S_ISLNK(s.st_mode)
        value = {
            "mode": stat.S_IMODE(s.st_mode),
            "uid": s.st_uid,
            "dev": s.st_dev,
            "ino": s.st_ino,
            "size": s.st_size,
            "mtime_ns": s.st_mtime_ns,
        }
        if stat.S_ISREG(s.st_mode):
            value["sha256"] = sha(path)
        else:
            assert stat.S_ISDIR(s.st_mode)
        result[str(path.relative_to(root))] = value
    return result


def owned(command, cwd, env, timeout=120, closed_sink=False):
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        read_fd = write_fd = None
        if closed_sink:
            read_fd, write_fd = os.pipe()
            os.close(read_fd)
            read_fd = None
        try:
            with subprocess.Popen(
                [str(x) for x in command],
                cwd=cwd,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=write_fd if closed_sink else out,
                stderr=err,
                start_new_session=True,
            ) as child:
                if write_fd is not None:
                    os.close(write_fd)
                    write_fd = None
                timed_out = False
                try:
                    child.wait(timeout=timeout)
                except subprocess.TimeoutExpired:
                    timed_out = True
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    child.wait()
                out.seek(0)
                err.seek(0)
                return child.pid, child.returncode, out.read(), err.read(), timed_out
        finally:
            if write_fd is not None:
                os.close(write_fd)


def execute(args, *, cold_fixture=None, overwrite=False, merge_markdown=False):
    assert not (overwrite and merge_markdown)
    assert not (overwrite or merge_markdown) or cold_fixture is not None
    assert platform.system() == "Darwin" and platform.machine() == "arm64"
    out = args.output.resolve()
    assert LANE in out.parents and not out.exists()
    go = json.loads(args.core_go.read_bytes())
    assert go["status"] == "passed"
    assert sha(ROOT / go["core_receipt"]) == go["core_receipt_sha256"]
    write_scope = "merge_markdown" if merge_markdown else "overwrite" if overwrite else "append"
    append_pins = (PORT_SOURCE_SHA, PORT_TEST_SHA)
    overwrite_pins = (OVERWRITE_PORT_SOURCE_SHA, OVERWRITE_PORT_TEST_SHA)
    merge_pins = (MERGE_PORT_SOURCE_SHA, MERGE_PORT_TEST_SHA)
    pins_by_mode = {"append": append_pins, "overwrite": overwrite_pins, "merge_markdown": merge_pins}
    assert (go["port_source_sha256"], go["port_test_sha256"]) == pins_by_mode[write_scope]
    if overwrite or merge_markdown:
        portable = ROOT / "packages/healthmd-typescript"
        current = (
            sha(portable / "src/desktop/android-generated-resume-conformance.ts"),
            sha(portable / "tests/android-generated-resume-conformance.test.mjs"),
        )
        # The older private packages remain exact retained regressions while the current
        # source also carries the independently qualified post-install port.
        post_install_pins = (
            "43f34ae192288df39d80c11e5128011c1f020df5d2d524595b8ccd61fc2007d8",
            MERGE_PORT_TEST_SHA,
        )
        retained = {merge_pins, post_install_pins}
        if overwrite:
            retained.add(overwrite_pins)
        assert current in retained
    package = args.package.resolve()
    assert sha(package) == go["package_tarball_sha256"]
    native_receipt = json.loads(args.native_build_receipt.read_bytes())
    assert native_receipt["status"] == "passed"
    native = Path(native_receipt["binary"])
    assert sha(native) == native_receipt["binary_sha256"]
    native_root = Path(native_receipt["native_root"])
    assert native_root.is_dir() and not native_root.is_symlink()
    # A freshly reconstructed owner must pass its actual eight native cases before this bridge.
    native_run = json.loads(args.native_run_receipt.read_bytes())
    owner = load_tool(
        "maintained_generated_owner", "qualify-android-v2-generated-resume-native.py"
    )
    owner_sha = owner.owner_source_sha(overwrite, merge_markdown)
    assert native_receipt["owner_source_sha256"] == native_run["owner_source_sha256"] == owner_sha
    assert native_run["status"] == "passed" and native_run[
        "build_receipt_sha256"
    ] == sha(args.native_build_receipt)
    assert len(native_run["cases"]) == 8 and all(
        case["status"] == "passed" and case["exit"] == 0 for case in native_run["cases"]
    )
    assert {
        name: sum(case["label"] == name for case in native_run["cases"])
        for name in ["resume", "busy", "stale", "eof"]
    } == {"resume": 2, "busy": 2, "stale": 2, "eof": 2}
    assert (
        owner.check_source(args.native_build_receipt.resolve().parent, overwrite=overwrite, merge_markdown=merge_markdown)
        == native_receipt["source_pins_sha256"]
    )
    node_root = args.node_prefix.resolve()
    uv = args.libuv_prefix.resolve()
    node = node_root / "bin/node"
    npm = node_root / "bin/npm"
    out.mkdir(mode=0o700)
    generated = out / "generated-host"
    generated.mkdir(mode=0o700)
    generator = load_tool(
        "maintained_generated_launcher",
        "generate-android-v2-generated-resume-launcher.py",
    )
    launcher = generated / "android-generated-resume-launcher.cc"
    generator.generate(launcher)
    fixture = HOST / "fixtures/native-controls-v1.json"
    assert (
        sha(fixture)
        == "299ffd0b3794512e477a5ab44d4cddc1b821046999cbd3685462640198c443e8"
    )
    vectors = json.loads(fixture.read_bytes())
    header = "#pragma once\n#include <string_view>\n"
    for number, case in enumerate(vectors["cases"], 1):
        for field, kind in [("control", "Frame"), ("receipt", "Receipt")]:
            value = case[field + "_utf8"]
            raw = value.encode()
            assert (
                len(raw) == case[field + "_bytes"]
                and hashlib.sha256(raw).hexdigest() == case[field + "_sha256"]
            )
            header += (
                f"inline constexpr std::string_view k{kind}{number} = "
                + json.dumps(value)
                + ";\n"
            )
    (generated / "android-generated-capture-vectors.h").write_text(header)
    user_config = out / "npm-user.conf"
    global_config = out / "npm-global.conf"
    for path in (user_config, global_config):
        path.touch(mode=0o600, exist_ok=False)
    env = os.environ.copy()
    env.update(
        PATH=str(node_root / "bin") + os.pathsep + env.get("PATH", ""),
        npm_config_offline="true",
        npm_config_userconfig=str(user_config),
        npm_config_globalconfig=str(global_config),
    )
    report = {
        "status": "pending",
        "core_go_sha256": sha(args.core_go),
        "package_sha256": sha(package),
        "native_build_receipt_sha256": sha(args.native_build_receipt),
        "native_run_receipt_sha256": sha(args.native_run_receipt),
        "native_binary_sha256": sha(native),
        "checks": [],
    }
    report["inputs"] = {
        str(path): sha(path)
        for path in [
            ROOT / "packages/healthmd-typescript/node_modules/typescript/bin/tsc",
            ROOT / "packages/healthmd-typescript/package-lock.json",
            node,
            node_root / "lib/libnode.147.dylib",
            uv / "lib/libuv.dylib",
            *sorted(HOST.rglob("*")),
            *sorted(generated.iterdir()),
            HERE / "generate-android-v2-generated-resume-launcher.py",
            HERE / "qualify-android-v2-generated-resume-native.py",
        ]
        if path.is_file()
    }
    protected = {
        str(path): inventory(path)
        for path in native_root.iterdir()
        if path.is_dir() and path.name != "evidence"
    }
    protected_evidence = {
        str(path): inventory(path)
        for path in (native_root / "evidence").iterdir()
        if path.is_dir()
    }
    save(out / "receipt.json", report)

    def check_inputs():
        assert all(sha(Path(path)) == value for path, value in report["inputs"].items())
        assert sha(native) == native_receipt["binary_sha256"]
        assert all(inventory(Path(path)) == value for path, value in protected.items())
        assert all(
            inventory(Path(path)) == value for path, value in protected_evidence.items()
        )

    def run(label, command, cwd=out, runtime_env=None, expected=0, sink=False, timeout=120):
        check_inputs()
        row = {"label": label, "command": [str(x) for x in command], "cwd": str(cwd)}
        report["checks"].append(row)
        save(out / "receipt.json", report)
        pid, code, stdout, stderr, timed_out = owned(
            command, cwd, env if runtime_env is None else runtime_env, timeout=timeout, closed_sink=sink
        )
        folder = out / f"{len(report['checks']):02d}-{label}"
        folder.mkdir(mode=0o700)
        (folder / "stdout.bin").write_bytes(stdout)
        (folder / "stderr.bin").write_bytes(stderr)
        row.update(
            pid=pid,
            exit=code,
            timed_out=timed_out,
            stdout_bytes=len(stdout),
            stdout_sha256=sha(folder / "stdout.bin"),
            stderr_sha256=sha(folder / "stderr.bin"),
        )
        save(out / "receipt.json", report)
        check_inputs()
        assert not timed_out and code == expected, label
        return stdout, stderr, pid

    compiler = ROOT / "packages/healthmd-typescript/node_modules/typescript/bin/tsc"

    def build(prefix, operation, installed=None, *, child_binary=None, refusal_mode=None):
        allowed_refusals = {"append"} if overwrite else {"append", "overwrite"} if merge_markdown else set()
        assert refusal_mode is None or refusal_mode in allowed_refusals
        control_mode = write_scope if refusal_mode is None else refusal_mode
        entrypoint, compile_flags = {
            "append": ("resumeFixedAwaitingGeneratedJob", []),
            "overwrite": ("resumeFixedAwaitingGeneratedOverwriteJob",
                          ["-DHEALTHMD_SYNTHETIC_GENERATED_RESUME_OVERWRITE=1"]),
            "merge_markdown": ("resumeFixedAwaitingGeneratedMergeMarkdownJob",
                               ["-DHEALTHMD_SYNTHETIC_GENERATED_RESUME_MERGE_MARKDOWN=1"]),
        }[control_mode]
        prefix.mkdir(mode=0o700)
        for name in ["native", "proof", "include", "bootstrap"]:
            (prefix / name).mkdir(mode=0o700)
        package_root = prefix if installed is None or child_binary is not None else out / "first"
        child = package_root / "native/healthmd-generated-atomic-owner"
        source_binary = native if child_binary is None else child_binary
        if package_root == prefix:
            shutil.copyfile(source_binary, child)
            child.chmod(0o700)
        assert sha(child) == sha(source_binary)
        if installed is None:
            save(prefix / "package.json", {"private": True, "type": "module"})
            run(
                prefix.name + "-install",
                [
                    npm,
                    "install",
                    "--offline",
                    "--ignore-scripts",
                    "--no-audit",
                    "--no-fund",
                    "--package-lock=false",
                    package,
                ],
                prefix,
            )
            installed = (
                prefix
                / "node_modules/@healthmd/typescript-preview/dist/desktop/android-generated-resume-conformance.js"
            )
            assert sha(installed) == go["installed_operation_sha256"]
        working = prefix / "bootstrap"
        (working / "input").mkdir(mode=0o700)
        shutil.copyfile(installed, working / "input/operation.js")
        save(working / "package.json", {"type": "commonjs"})
        save(
            working / "tsconfig.json",
            {
                "compilerOptions": {
                    "target": "ES2022",
                    "module": "NodeNext",
                    "moduleResolution": "NodeNext",
                    "allowJs": True,
                    "checkJs": False,
                    "declaration": False,
                    "rootDir": "input",
                    "outDir": "compiled",
                    "skipLibCheck": True,
                },
                "files": ["input/operation.js"],
            },
        )
        run(
            prefix.name + "-transcode",
            [node, compiler, "-p", working / "tsconfig.json"],
            working,
        )
        module = (working / "compiled/operation.js").read_text()
        assert f"exports.{entrypoint} =" in module
        assert not any(
            x in module
            for x in ["require(", "import(", "import.meta", "eval(", "new Function"]
        )
        entry = f"const result=exports.{entrypoint}(globalThis.__healthmdAndroidGeneratedResume);"
        if operation == "abandon":
            entry = 'globalThis.__healthmdAndroidGeneratedResume.readFixedAwaitingGeneratedJob();throw Error("private decline");'
        if operation == "extra-argument":
            entry = 'globalThis.__healthmdAndroidGeneratedResume.readFixedAwaitingGeneratedJob(1);throw Error("private decline");'
        if operation == "resume-first":
            entry = 'globalThis.__healthmdAndroidGeneratedResume.resumeFixedAwaitingGeneratedJob();throw Error("private decline");'
        if operation == "duplicate":
            entry += "globalThis.__healthmdAndroidGeneratedResume.resumeFixedAwaitingGeneratedJob();"
        bootstrap = (
            '"use strict";(()=>{const exports=Object.create(null);\n'
            + module
            + "\ntry{"
            + entry
            + '\nif(result.version!==1||result.outcome!=="completed"||!Object.isFrozen(result))throw Error("private result");Object.defineProperty(globalThis,"__healthmdAndroidGeneratedResumeAccepted",{value:true});}catch{process.exitCode=1;}})();\n'
        )
        if operation in ["abandon", "extra-argument", "resume-first"]:
            # The entry unconditionally throws; no unreachable result identifier is emitted.
            bootstrap = bootstrap.replace(
                'if(result.version!==1||result.outcome!=="completed"||!Object.isFrozen(result))throw Error("private result");',
                "",
            )
        script = working / "bootstrap.cjs"
        script.write_text(bootstrap)
        run(prefix.name + "-syntax", [node, "--check", script], prefix)
        assert ')HMD_GEN"' not in bootstrap
        header = prefix / "include/android-generated-resume-conformance-config.h"
        values = {
            "healthmd_android_generated_resume_package_root": str(package_root),
            "healthmd_android_generated_resume_oracle_sha256": sha(source_binary),
            "healthmd_android_generated_resume_proof_root": str(prefix / "proof"),
        }
        header.write_text(
            "#pragma once\n"
            + "".join(
                f"inline constexpr char {key}[] = {json.dumps(value)};\n"
                for key, value in values.items()
            )
            + 'inline constexpr char healthmd_android_generated_resume_bootstrap[] = R"HMD_GEN('
            + bootstrap
            + ')HMD_GEN";\n'
        )
        binary = prefix / "healthmd"
        run(
            prefix.name + "-compile",
            [
                "clang++",
                "-std=c++20",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1",
                *compile_flags,
                "-I" + str(prefix / "include"),
                "-I" + str(HOST),
                "-I" + str(generated),
                "-isystem",
                node_root / "include/node",
                "-isystem",
                uv / "include",
                launcher,
                node_root / "lib/libnode.147.dylib",
                uv / "lib/libuv.dylib",
                "-o",
                binary,
            ],
            prefix,
        )
        save(
            prefix / "bundle-receipt.json",
            {
                "installed_operation_sha256": sha(installed),
                "package_sha256": sha(package),
                "bootstrap_sha256": sha(script),
                "native_binary_sha256": sha(child),
                "host_sha256": sha(binary),
                "mode": operation,
                **({"write_mode": control_mode} if overwrite or merge_markdown else {}),
            },
        )
        return binary

    def probe(
        prefix,
        binary,
        expected_success,
        fresh=True,
        abandon=False,
        sink=False,
        argv=None,
        invalid_executable=None,
    ):
        previous = set(native_root.iterdir())
        proofs = set((prefix / "proof").iterdir())
        old_evidence = set((native_root / "evidence").iterdir())
        poison = prefix / "must-not-preload.cjs"
        if not poison.exists():
            poison.write_text('throw Error("private preload must not run");\n')
        case = invalid_executable or (
            "sink" if sink else "valid" if fresh else "wrong-argv"
        )
        stdout, stderr, pid = run(
            f"{prefix.name}-{case}",
            [binary, *(ARGV if argv is None else argv)],
            prefix,
            {
                "NO_COLOR": "1",
                "TERM": "dumb",
                "NODE_OPTIONS": "--require=" + str(poison),
            },
            expected=0 if expected_success and not sink else 1,
            sink=sink,
        )
        assert stderr == (b"" if expected_success and not sink else FAIL)
        new = set((prefix / "proof").iterdir()) - proofs
        assert len(new) == 1
        hostproof = new.pop()
        event = json.loads(hostproof.read_bytes())
        assert (
            hostproof.name == f"host-{pid}.json"
            and stat.S_IMODE(hostproof.stat().st_mode) == 0o600
        )
        assert event["node_initialized"] == fresh
        assert (
            event["spawned"]
            == event["reaped"]
            == int(
                fresh
                and invalid_executable is None
                and prefix.name not in ["extra-argument", "resume-first"]
            )
        )
        if not fresh:
            assert (
                stdout == b""
                and set(native_root.iterdir()) == previous
                and set((native_root / "evidence").iterdir()) == old_evidence
            )
            return
        if event["spawned"] == 0:
            if invalid_executable is not None:
                assert event["dispatches"] == event["awaiting_reads"] == 1
                assert event["resume_calls"] == event["staged_bytes"] == 0
                assert event["child_pid"] == event["child_exit"] == -1
                assert (
                    not event["typescript_accepted"]
                    and not event["control_validated_before_v8"]
                    and not event["child_descriptor_verified"]
                    and not event["release_authorized"]
                )
            assert (
                stdout == b""
                and set(native_root.iterdir()) == previous
                and set((native_root / "evidence").iterdir()) == old_evidence
            )
            return
        child_pid = event["child_pid"]
        evidence = native_root / "evidence" / str(child_pid)
        proof = json.loads((evidence / "proof.json").read_bytes())
        fixture = Path(proof["fixture_root"])
        assert set(native_root.iterdir()) - previous == {fixture}
        assert proof["pid"] == child_pid
        expected = (evidence / "before-receipt.bin").read_bytes()
        assert (
            event["control_validated_before_v8"] and event["child_descriptor_verified"]
        )
        assert (
            event["expected_receipt_bytes"] == len(expected)
            and event["expected_receipt_sha256"] == hashlib.sha256(expected).hexdigest()
        )
        assert (fixture / "destination/daily.md").read_bytes() == b"old\nfresh"
        assert (fixture / "state/identity.json").read_bytes() == (
            evidence / "before-identity.json"
        ).read_bytes()
        if abandon:
            assert (
                event["abandoned"]
                and proof["outcome"] == "awaiting_eof"
                and stdout == b""
            )
            assert (evidence / "before-record.json").read_bytes() == (
                evidence / "after-record.json"
            ).read_bytes()
        else:
            assert (
                proof["outcome"] == "completed"
                and proof["fixed_peer_confirmations"] == 1
                and proof["new_resume_transfer_frames"] == 0
            )
            assert (
                fixture / "state/response-spools-v2" / JOB / "file-receipt.json"
            ).read_bytes() == expected
            assert not (fixture / "state/artifact-spools-v2" / JOB).exists()
            assert stdout == (expected if expected_success and not sink else b"")
            # A failed public sink still leaves real Completed + retained exact response receipt.
            if sink:
                assert (
                    event["release_authorized"] and proof["final_state"] == "completed"
                )
        save(
            prefix / f"native-{pid}.json",
            {
                "host_proof_sha256": sha(hostproof),
                "native_proof_sha256": sha(evidence / "proof.json"),
                "fixture": str(fixture),
                "after_inventory": inventory(fixture),
            },
        )

    try:
        with queue():
            assert shutil.disk_usage("/").free >= 100 * 1024**3, (
                "Required disk hygiene preflight pending"
            )
            assert run("node-version", [node, "--version"])[0] == b"v26.13.0\n"
            test = out / "generated-control-test"
            run(
                "control-compile",
                [
                    "clang++",
                    "-std=c++20",
                    "-Wall",
                    "-Wextra",
                    "-Werror",
                    "-I" + str(HOST),
                    "-I" + str(generated),
                    HOST / "android-generated-control-test.cc",
                    "-o",
                    test,
                ],
            )
            run("control-test", [test])
            if cold_fixture is not None:
                cold_fixture(out, native_root, build, run, report)
                report["status"] = "passed"
                return
            first = out / "first"
            one = build(first, "valid")
            probe(first, one, False, False, argv=ARGV[:-1])
            # Flip ONLY an owned copied executable. The native digest guard must refuse before spawn;
            # never invoke the modified child directly. Restore bytes even if the test fails.
            copied = first / "native/healthmd-generated-atomic-owner"
            with copied.open("r+b") as changed:
                original = changed.read(1)
                assert len(original) == 1
                changed.seek(0)
                changed.write(bytes([original[0] ^ 1]))
                changed.flush()
                os.fsync(changed.fileno())
            try:
                probe(first, one, False, invalid_executable="bad-native")
            finally:
                with copied.open("r+b") as changed:
                    changed.write(original)
                    changed.flush()
                    os.fsync(changed.fileno())
                assert sha(copied) == sha(native)
            # Same genuine bytes and inode, but the executable entry is a symlink.
            # Only the fresh first installation is altered, and it is restored before reuse.
            assert copied.parent.resolve(strict=True) == first / "native"
            for directory in (first, copied.parent):
                info = directory.lstat()
                assert stat.S_ISDIR(info.st_mode)
                assert info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700
            before_link = inventory(copied.parent)
            executable = before_link[copied.name]
            assert set(before_link) == {copied.name}
            assert executable["mode"] == 0o700 and executable["uid"] == os.geteuid()
            assert executable["sha256"] == sha(native) and copied.lstat().st_nlink == 1
            backup = copied.with_name(copied.name + ".original")
            copied.rename(backup)
            try:
                copied.symlink_to(backup.name)
                assert copied.readlink() == Path(backup.name)
                linked = copied.lstat()
                assert stat.S_ISLNK(linked.st_mode) and linked.st_uid == os.geteuid()
                assert {path.name for path in copied.parent.iterdir()} == {
                    backup.name,
                    copied.name,
                }
                assert copied.resolve(strict=True) == backup
                assert os.path.samestat(copied.stat(), backup.stat())
                assert sha(backup) == executable["sha256"]
                probe(first, one, False, invalid_executable="linked-native")
            finally:
                copied.unlink(missing_ok=True)
                backup.rename(copied)
                restored = inventory(copied.parent)
                report["linked_native_custody"] = {
                    "before": before_link,
                    "restored": restored,
                }
                save(out / "receipt.json", report)
                assert restored == before_link and copied.lstat().st_nlink == 1
            probe(first, one, True)
            second = out / "second"
            two = build(second, "valid")
            probe(second, two, True)
            installed = (
                first
                / "node_modules/@healthmd/typescript-preview/dist/desktop/android-generated-resume-conformance.js"
            )
            for label, mode in [
                ("abandon", "abandon"),
                ("duplicate", "duplicate"),
                ("extra-argument", "extra-argument"),
                ("resume-first", "resume-first"),
            ]:
                prefix = out / label
                host = build(prefix, mode, installed)
                probe(prefix, host, False, abandon=label == "abandon")
            probe(first, one, True, sink=True)
        report["status"] = "passed"
    except BaseException:
        report["status"] = "failed"
        raise
    finally:
        save(out / "receipt.json", report)


def prepare_core(args):
    out = args.output.resolve()
    assert LANE in out.parents and not out.exists()
    out.mkdir(mode=0o700)
    node_root = args.node_prefix.resolve()
    node = node_root / "bin/node"
    npm = node_root / "bin/npm"
    package = ROOT / "packages/healthmd-typescript"
    assert (
        sha(package / "src/desktop/android-generated-resume-conformance.ts")
        == PORT_SOURCE_SHA
    )
    assert (
        sha(package / "tests/android-generated-resume-conformance.test.mjs")
        == PORT_TEST_SHA
    )
    configs = [out / "npm-user.conf", out / "npm-global.conf"]
    for path in configs:
        path.touch(mode=0o600, exist_ok=False)
    env = os.environ.copy()
    env.update(
        PATH=str(node_root / "bin") + os.pathsep + env.get("PATH", ""),
        npm_config_offline="true",
        npm_config_userconfig=str(configs[0]),
        npm_config_globalconfig=str(configs[1]),
    )
    receipt = {
        "status": "pending",
        "scope": "focused new+old private portable admission and installed package source; not all app/release tests",
        "checks": [],
    }

    def run(label, command, cwd=package):
        pid, code, stdout, stderr, timed_out = owned(command, cwd, env)
        (out / (label + ".stdout")).write_bytes(stdout)
        (out / (label + ".stderr")).write_bytes(stderr)
        receipt["checks"].append(
            {
                "label": label,
                "command": [str(x) for x in command],
                "pid": pid,
                "exit": code,
                "timed_out": timed_out,
                "stdout_sha256": sha(out / (label + ".stdout")),
                "stderr_sha256": sha(out / (label + ".stderr")),
            }
        )
        save(out / "core-receipt.json", receipt)
        assert not timed_out and code == 0, label
        return stdout

    try:
        with queue():
            assert shutil.disk_usage("/").free >= 100 * 1024**3, (
                "Required disk hygiene preflight pending"
            )
            assert run("node-version", [node, "--version"]) == b"v26.13.0\n"
            run("package-build", [npm, "run", "build"])
            run(
                "portable-private-core",
                [
                    node,
                    "--test",
                    "tests/android-generated-resume-conformance.test.mjs",
                    "tests/android-raw-resume-conformance.test.mjs",
                ],
            )
            packed = json.loads(
                run(
                    "package-pack",
                    [
                        npm,
                        "pack",
                        "--offline",
                        "--ignore-scripts",
                        "--json",
                        "--pack-destination",
                        out,
                    ],
                )
            )
            tarball = out / packed[0]["filename"]
            operation = package / "dist/desktop/android-generated-resume-conformance.js"
            receipt.update(
                status="passed",
                port_source_sha256=PORT_SOURCE_SHA,
                port_test_sha256=PORT_TEST_SHA,
                package_tarball_sha256=sha(tarball),
                installed_operation_sha256=sha(operation),
            )
        save(out / "core-receipt.json", receipt)
        save(
            out / "core-go.json",
            {
                "status": "passed",
                "core_receipt": str((out / "core-receipt.json").relative_to(ROOT)),
                "core_receipt_sha256": sha(out / "core-receipt.json"),
                "port_source_sha256": PORT_SOURCE_SHA,
                "port_test_sha256": PORT_TEST_SHA,
                "package_tarball_sha256": sha(tarball),
                "installed_operation_sha256": sha(operation),
                "archive": str(tarball.relative_to(ROOT)),
            },
        )
    except BaseException:
        receipt["status"] = "failed"
        save(out / "core-receipt.json", receipt)
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--node-prefix", type=Path, required=True)
    parser.add_argument("--prepare-core", action="store_true")
    for name in [
        "core-go",
        "package",
        "native-build-receipt",
        "native-run-receipt",
        "libuv-prefix",
    ]:
        parser.add_argument("--" + name, type=Path)
    args = parser.parse_args()
    if args.prepare_core:
        prepare_core(args)
    else:
        if any(
            getattr(args, name) is None
            for name in [
                "core_go",
                "package",
                "native_build_receipt",
                "native_run_receipt",
                "libuv_prefix",
            ]
        ):
            parser.error(
                "qualification needs core-Go/package/native build+runtime/SDK receipts"
            )
        execute(args)
