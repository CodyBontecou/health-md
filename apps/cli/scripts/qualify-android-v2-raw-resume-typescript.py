#!/usr/bin/env python3
"""Qualify one installed TypeScript resume while the native owner retains artifact custody."""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import shutil
import stat
import subprocess

ROOT = Path(__file__).resolve().parents[3]
PACKAGE = ROOT / "packages/healthmd-typescript"
HOST = ROOT / "apps/cli/tests/typescript-host"
LANE = ROOT / ".pi/rn-migration/desktop-resume-success-next/installed-next"
MODULE = "android-raw-resume-conformance.js"
FIXED_ERROR = b"healthmd: private Android raw resume unavailable\n"


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def sha(path):
    with path.open("rb") as source:
        digest = hashlib.sha256()
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
        return digest.hexdigest()


def save(path, data):
    path.write_text(json.dumps(data, indent=2) + "\n")


def make_bootstrap(installed, working, node, run):
    inputs = working / "input"
    inputs.mkdir()
    shutil.copyfile(installed, inputs / MODULE)
    save(working / "package.json", {"type": "commonjs"})
    save(working / "tsconfig.json", {
        "compilerOptions": {
            "target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext",
            "allowJs": True, "checkJs": False, "declaration": False, "sourceMap": False,
            "rootDir": "input", "outDir": "compiled", "skipLibCheck": True,
        },
        "files": ["input/" + MODULE],
    })
    run("commonjs", [node, PACKAGE / "node_modules/typescript/bin/tsc", "-p", working / "tsconfig.json"], working)
    compiled = (working / "compiled" / MODULE).read_text()
    assert "exports.resumeFixedAndroidRawJob" in compiled
    assert not any(token in compiled for token in ("require(", "import(", "import.meta", "eval(", "new Function"))
    bootstrap = """(() => {
'use strict';
const exports = Object.create(null);
""" + compiled + """
try {
  const result = exports.resumeFixedAndroidRawJob(globalThis.__healthmdAndroidRawResume);
  if (result.version !== 1 || result.outcome !== 'completed' || !Object.isFrozen(result)) {
    throw new Error('Unexpected private resume outcome');
  }
  Object.defineProperty(globalThis, '__healthmdAndroidRawResumeAccepted', { value: true });
} catch {
  process.exitCode = 1;
}
})();
"""
    (working / "bootstrap.cjs").write_text(bootstrap)
    run("bootstrap-syntax", [node, "--check", working / "bootstrap.cjs"], working)
    return bootstrap


def verify_host_proof(proof, previous, release, size):
    current = set(proof.iterdir())
    new = current - previous
    assert len(new) == 1
    path = new.pop()
    assert path.name.startswith("host-") and path.suffix == ".json" and not path.is_symlink()
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    record = json.loads(path.read_bytes())
    pid = record["child_pid"]
    assert isinstance(pid, int) and (pid > 0 if release else pid == -1)
    assert record == {
        "node_initialized": release, "typescript_accepted": release,
        "dispatches": int(release), "spawned": int(release), "reaped": int(release),
        "child_exit": 0 if release else -1, "child_pid": pid,
        "node_exit": 0 if release else -1, "staged_bytes": size if release else 0,
        "release_authorized": release,
    }
    previous.update(current)
    return {"sha256": sha(path), "counters": record}


def inspect_new_native_root(roots, seen, oracle, fixture):
    new = set(roots.iterdir()) - seen
    assert len(new) == 1
    root = new.pop()
    assert root.name.startswith("native-resume-") and root.is_dir() and not root.is_symlink()
    assert stat.S_IMODE(root.stat().st_mode) == 0o700
    seen.add(root)
    return oracle.inspect(root, fixture)


def run_trial(number, output, native_roots, seen, receipt, oracle, fixture, owner, tarball,
              node, npm, node_prefix, uv_prefix, node_dylib, uv_dylib, launcher, run):
    label = f"installed-{number}"
    trial = output / label
    trial.mkdir(mode=0o700)
    native, proof, include = (trial / name for name in ("native", "proof", "include"))
    for directory in (native, proof, include):
        directory.mkdir(mode=0o700)
    installed_owner = native / "healthmd-android-raw-resume-oracle"
    shutil.copyfile(owner, installed_owner)
    installed_owner.chmod(0o700)
    assert sha(installed_owner) == receipt["oracle_binary_sha256"]
    save(trial / "package.json", {"private": True, "type": "module"})
    run(label + "-install", [npm, "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
                             "--package-lock=false", tarball], trial)
    installed = trial / "node_modules/@healthmd/typescript-preview/dist/desktop" / MODULE
    compiled = trial / "build"
    compiled.mkdir(mode=0o700)
    bootstrap = make_bootstrap(installed, compiled, node, run)
    header = include / "android-raw-resume-conformance-config.h"
    assert ')HMD_JS"' not in bootstrap
    header.write_text("#pragma once\n" + "".join(
        f"inline constexpr char {name}[] = {json.dumps(value)};\n" for name, value in (
            ("healthmd_android_raw_resume_package_root", str(trial)),
            ("healthmd_android_raw_resume_oracle_sha256", receipt["oracle_binary_sha256"]),
            ("healthmd_android_raw_resume_proof_root", str(proof)),
        )
    ) + 'inline constexpr char healthmd_android_raw_resume_bootstrap[] = R"HMD_JS(' +
        bootstrap + ')HMD_JS";\n')
    binary = trial / "healthmd"
    run(label + "-compile", [
        "clang++", "-std=c++20", "-Wall", "-Wextra", "-Werror",
        "-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1", "-I" + str(include),
        "-isystem", node_prefix / "include/node", "-isystem", uv_prefix / "include",
        launcher, node_dylib, uv_dylib, "-o", binary,
    ], trial)
    inherited = trial / "must-not-preload.cjs"
    inherited.write_text("throw new Error('private preload unexpectedly ran');\n")
    runtime_env = {"NO_COLOR": "1", "TERM": "dumb", "NODE_OPTIONS": "--require=" + str(inherited)}
    rejected = run(label + "-wrong-argv", [binary, *oracle.ARGV[:-1]], trial,
                   expected=1, runtime_env=runtime_env)
    assert rejected.stdout == b"" and rejected.stderr == FIXED_ERROR
    assert set(native_roots.iterdir()) == seen
    proofs = set()
    refusal = verify_host_proof(proof, proofs, release=False, size=len(fixture))
    success = run(label + "-resume", [binary, *oracle.ARGV], trial, runtime_env=runtime_env)
    assert success.stdout == fixture and success.stderr == b""
    accepted = verify_host_proof(proof, proofs, release=True, size=len(fixture))
    receipt.setdefault("installed_replays", []).append({
        "binary_sha256": sha(binary), "installed_module_sha256": sha(installed),
        "bootstrap_sha256": sha(compiled / "bootstrap.cjs"), "wrong_argv_proof": refusal,
        "host_proof": accepted, "native_state": inspect_new_native_root(native_roots, seen, oracle, success.stdout),
    })
    if number == 1:
        read_fd, write_fd = os.pipe()
        os.close(read_fd)
        command = [str(binary), *oracle.ARGV]
        with os.fdopen(write_fd, "wb") as sink:
            failed_sink = subprocess.run(command, cwd=trial, env=runtime_env, stdin=subprocess.DEVNULL,
                                         stdout=sink, stderr=subprocess.PIPE, timeout=30, check=False)
        assert failed_sink.returncode == 1 and failed_sink.stderr == FIXED_ERROR
        (trial / "closed-stdout.stderr").write_bytes(failed_sink.stderr)
        receipt["closed_stdout"] = {
            "command": command, "exit": failed_sink.returncode,
            "host_proof": verify_host_proof(proof, proofs, release=True, size=len(fixture)),
            "native_state": inspect_new_native_root(native_roots, seen, oracle, fixture),
        }


def main():
    if not __debug__:
        raise SystemExit("Run the qualifier with Python assertions enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("output", "oracle-run", "node-prefix", "libuv-prefix"):
        parser.add_argument("--" + name, required=True, type=Path)
    args = parser.parse_args()
    output, prior = args.output.resolve(), args.oracle_run.resolve()
    assert LANE in output.parents and LANE in prior.parents and platform.system() == "Darwin"
    assert platform.machine() == "arm64"
    output.mkdir(mode=0o700)
    receipt_path = output / "receipt.json"
    oracle = load_module("rust_oracle", Path(__file__).with_name("qualify-android-v2-raw-resume-oracle.py"))
    verify = load_module("native_verify", ROOT / "scripts/native/verify.py")
    prior_receipt = json.loads((prior / "receipt.json").read_bytes())
    owner = prior / "retained-rust-oracle"
    native_roots = prior / "native-roots"
    fixture = (HOST / "android-raw-resume-expected.json").read_bytes()
    assert prior_receipt["status"] == "passed" and len(prior_receipt["checks"]) == 2
    assert len(fixture) == oracle.ARTIFACT_BYTES and hashlib.sha256(fixture).hexdigest() == oracle.ARTIFACT_HASH
    assert sha(owner) == prior_receipt["oracle_sha256"]
    assert native_roots.resolve() == native_roots and stat.S_IMODE(native_roots.stat().st_mode) == 0o700
    assert all(check["exit"] == 0 and check["stdout_bytes"] == len(fixture) and
               check["stdout_sha256"] == oracle.ARTIFACT_HASH and check["stderr_bytes"] == 0
               for check in prior_receipt["checks"])
    node_prefix, uv_prefix = args.node_prefix.resolve(), args.libuv_prefix.resolve()
    node, npm = node_prefix / "bin/node", node_prefix / "bin/npm"
    node_dylib, uv_dylib = node_prefix / "lib/libnode.147.dylib", uv_prefix / "lib/libuv.dylib"
    launcher = HOST / "android-raw-resume-launcher.cc"
    env = os.environ.copy()
    env.update(PATH=str(node.parent) + os.pathsep + env["PATH"], npm_config_offline="true")
    receipt = {
        "status": "running", "source": verify.snapshot(ROOT), "checks": [],
        "oracle_receipt_sha256": sha(prior / "receipt.json"), "oracle_binary_sha256": sha(owner),
        "fixture_sha256": oracle.ARTIFACT_HASH, "node_sha256": sha(node),
        "node_library_sha256": sha(node_dylib), "libuv_sha256": sha(uv_dylib),
        "unrun": ["Production launch, real OS credentials, caller ports, devices, signing and unbounded streaming"],
    }

    def run(label, args, cwd=ROOT, expected=0, runtime_env=None):
        command = list(map(str, args))
        details = {"command": command, "cwd": str(cwd)}
        receipt["checks"].append(details)
        save(receipt_path, receipt)
        result = oracle.run_owned(command, cwd, env if runtime_env is None else runtime_env, timeout=120)
        index = len(receipt["checks"])
        log = output / f"{index:02}-{label}"
        log.with_suffix(".stdout").write_bytes(result.stdout)
        log.with_suffix(".stderr").write_bytes(result.stderr)
        details.update(exit=result.returncode, stdout_sha256=sha(log.with_suffix(".stdout")),
                       stderr_sha256=sha(log.with_suffix(".stderr")))
        assert result.returncode == expected, label
        return result

    try:
        with verify.build_lock(ROOT / ".git/healthmd-native-verification.lock", 900):
            assert verify.snapshot(ROOT) == receipt["source"]
            assert shutil.disk_usage(ROOT).free >= 100 * 1024**3
            assert run("node-version", [node, "--version"]).stdout == b"v26.13.0\n"
            run("package-build", [npm, "run", "build"], PACKAGE)
            packed = run("npm-pack", [npm, "pack", "--offline", "--ignore-scripts", "--json",
                                     "--pack-destination", output], PACKAGE)
            tarball = output / json.loads(packed.stdout)[0]["filename"]
            receipt["tarball_sha256"] = sha(tarball)
            seen = set(native_roots.iterdir())
            for number in (1, 2):
                run_trial(number, output, native_roots, seen, receipt, oracle, fixture, owner, tarball,
                          node, npm, node_prefix, uv_prefix, node_dylib, uv_dylib, launcher, run)
            for key in ("installed_module_sha256", "bootstrap_sha256"):
                assert len({trial[key] for trial in receipt["installed_replays"]}) == 1
            receipt["source_after"] = verify.snapshot(ROOT)
            assert receipt["source_after"] == receipt["source"]
        receipt["status"] = "passed"
    except BaseException:
        receipt["status"] = "failed"
        raise
    finally:
        save(receipt_path, receipt)
    print(receipt_path)


if __name__ == "__main__":
    main()
