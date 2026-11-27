#!/usr/bin/env python3
"""Exercise both exact desktop preview launchers in an isolated synthetic process."""

from __future__ import annotations

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import runpy
import signal
import subprocess
from tempfile import TemporaryDirectory
import time

INSTALLER = runpy.run_path(str(Path(__file__).with_name("install-typescript-preview.py")))
PACKAGER = INSTALLER["PACKAGER"]
WINDOWS_TARGET = PACKAGER["WINDOWS_TARGET"]
ARGS = ["", "two words", 'literal"quote', "space and trailing\\", "&|<>^%TEMP%!", "週 Δ"]
STDIN = b"first\0line\r\nlast\n"
START_TIMEOUT = 10
FIXTURE_TIMEOUT = 15

TRANSPORT_FIXTURE = """
const fs = require("node:fs");
if (process.argv[2] === "--wait") {
  const ready = process.argv[3];
  const control = process.platform === "win32" ? "SIGBREAK" : "SIGTERM";
  process.once(control, () => {
    fs.writeSync(1, control + "\\n");
    process.exit(93);
  });
  setTimeout(() => process.exit(99), %d);
  fs.closeSync(fs.openSync(ready, "wx"));
} else {
  const ambient = ["NODE_OPTIONS", "NODE_PATH", "NODE_V8_COVERAGE", "NODE_COMPILE_CACHE"]
    .filter(name => Object.hasOwn(process.env, name));
  fs.writeSync(1, JSON.stringify({role: %s, args: process.argv.slice(2),
                                 stdin: fs.readFileSync(0).toString("hex"), ambient}) + "\\n");
  fs.writeSync(2, "fixture stderr\\n");
  process.exitCode = 37;
}
"""


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def isolated_environment(root: Path, windows: bool) -> dict[str, str]:
    result = {key: str(root) for key in ("HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP")}
    result.update(PATH="", NO_COLOR="1", NODE_OPTIONS="--definitely-invalid-preview-flag",
                  NODE_PATH=str(root), NODE_V8_COVERAGE=str(root / "unexpected-coverage"),
                  NODE_COMPILE_CACHE=str(root / "unexpected-cache"))
    if windows:
        system_root = os.environ.get("SystemRoot")
        require(bool(system_root), "the Windows host has no SystemRoot")
        result["SystemRoot"] = system_root
    return result


def write_bundle(root: Path, contents: dict[str, tuple[int, bytes]]) -> None:
    for name, (mode, data) in contents.items():
        destination = root / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
        destination.chmod(mode)


def control_probe(executable: Path, work: Path, env: dict[str, str], action: str) -> None:
    ready = work / f"{executable.stem}-{action}.ready"
    flags = subprocess.CREATE_NEW_PROCESS_GROUP if action == "ctrl_break" else 0
    with subprocess.Popen([executable, "--wait", ready], cwd=work, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=flags) as child:
        try:
            deadline = time.monotonic() + START_TIMEOUT
            while not ready.is_file() and child.poll() is None and time.monotonic() < deadline:
                time.sleep(0.025)
            require(ready.is_file() and child.poll() is None, f"{action}: fixture did not become ready")
            if action == "supervisor_kill":
                child.kill()
                stdout, stderr = child.communicate(timeout=4)
                require(child.returncode not in (0, 99) and stdout == stderr == b"",
                        "supervisor shutdown did not close the child process and its streams")
            else:
                event = signal.CTRL_BREAK_EVENT if action == "ctrl_break" else signal.SIGTERM
                child.send_signal(event)
                stdout, stderr = child.communicate(timeout=4)
                report = b"SIGBREAK\n" if action == "ctrl_break" else b"SIGTERM\n"
                require((child.returncode, stdout, stderr) == (93, report, b""), f"{action}: signal or exit differed")
        finally:
            if child.poll() is None:
                child.kill()
            # The fixture also exits on its own after a bounded interval if job teardown fails.
            child.communicate(timeout=FIXTURE_TIMEOUT + 2)


def installed_dispatch_probe(home: Path, fixture: Path, runtime: str, role_paths: dict[str, str],
                             dispatcher: bytes, env: dict[str, str]) -> None:
    prefix = home / "installed preview %!& Ω"
    write_bundle(prefix, {path: (0o755, dispatcher) for path in role_paths.values()})
    identities = {"older": "a" * 64, "candidate": "b" * 64}
    for version, digest in identities.items():
        slot = prefix / "versions" / digest
        bundled_runtime = slot / runtime
        bundled_runtime.parent.mkdir(parents=True)
        os.link(fixture / runtime, bundled_runtime)
        for role, entry in PACKAGER["ROLES"].items():
            path = slot / "preview" / entry
            path.parent.mkdir(parents=True, exist_ok=True)
            line = json.dumps(f"{role} {version}\n")
            path.write_text(f"process.stdout.write({line});\n", encoding="utf-8")
    selector = prefix / "current"
    for label in ("older", "candidate", "invalid", "older"):
        staged = prefix / ".next"
        staged.write_bytes((identities.get(label, "../older") + "\n").encode())
        staged.replace(selector)
        for role, path in role_paths.items():
            process = subprocess.run([prefix / path], cwd=home, env=env, capture_output=True,
                                     stdin=subprocess.DEVNULL, timeout=START_TIMEOUT)
            if label == "invalid":
                require(process.returncode == 1 and not process.stdout, f"{role}: invalid selector ran a slot")
            else:
                require((process.returncode, process.stdout, process.stderr) == (0, f"{role} {label}\n".encode(), b""),
                        f"{role}: did not start the selected installed slot")


def qualify(args: argparse.Namespace) -> dict:
    windows = args.target == WINDOWS_TARGET
    if platform.system() == "Windows":
        require(platform.machine().lower() in ("amd64", "x86_64"), "qualification requires Windows x64")
        local_target = WINDOWS_TARGET
    else:
        local_target = INSTALLER["host_target"]()
    require(args.target == local_target, "launcher qualification requires a matching desktop host")
    require(not args.windows_console or windows, "--windows-console requires Windows")
    require(bool(INSTALLER["DIGEST"].fullmatch(args.schema_sha256)), "expected an exact lowercase schema SHA-256")
    native = PACKAGER["read_windows_executable"](args.target, args.windows_launcher, args.windows_launcher_sha256)
    dispatcher = PACKAGER["read_windows_executable"](args.target, args.windows_dispatcher, args.windows_dispatcher_sha256)
    oauth = PACKAGER["read_windows_executable"](
        args.target, args.windows_oauth_launcher, args.windows_oauth_launcher_sha256,
    )
    export = PACKAGER["read_windows_executable"](
        args.target, args.windows_export_launcher, args.windows_export_launcher_sha256,
    )
    require(not windows or native is not None, "Windows qualification requires the exact native launcher")
    source = PACKAGER["bounded_input"](args.archive, 128 * INSTALLER["MIB"], args.sha256)
    manifest_bytes, manifest, contents = INSTALLER["checked_archive"](
        source, args.target, native, dispatcher, oauth, export,
    )
    role_paths = PACKAGER["executable_paths"](args.target, native is not None)
    runtime = INSTALLER["runtime_path"](args.target)
    observations = {}

    with TemporaryDirectory(prefix="healthmd-launcher-") as temp:
        home = Path(temp)
        exact = home / "exact preview %!& Ω"
        fixture = home / "synthetic preview %!& Ω"
        env = isolated_environment(home, windows)
        write_bundle(exact, contents)
        write_bundle(fixture, {path: contents[path] for path in (*role_paths.values(), runtime)})

        for role, path in role_paths.items():
            version = subprocess.run([exact / path, "--version"], cwd=home, env=env, capture_output=True,
                                     stdin=subprocess.DEVNULL, timeout=START_TIMEOUT)
            version_line = f"{role} {manifest['version']}\n".encode()
            require((version.returncode, version.stdout, version.stderr) == (0, version_line, b""),
                    f"{role}: exact preview version differed")

            entry = fixture / "preview" / PACKAGER["ROLES"][role]
            entry.parent.mkdir(parents=True, exist_ok=True)
            entry.write_text(TRANSPORT_FIXTURE % (FIXTURE_TIMEOUT * 1000, json.dumps(role)), encoding="utf-8")
            process = subprocess.run([fixture / path, *ARGS], cwd=home, env=env, input=STDIN,
                                     capture_output=True, timeout=START_TIMEOUT)
            require(process.returncode == 37 and process.stderr == b"fixture stderr\n",
                    f"{role}: synthetic stderr or exit status differed")
            require(json.loads(process.stdout) == {"role": role, "args": ARGS, "stdin": STDIN.hex(), "ambient": []},
                    f"{role}: synthetic arguments, stdin or environment differed")
            controls = ["supervisor_kill"] if windows else ["sigterm", "supervisor_kill"]
            if args.windows_console:
                controls.append("ctrl_break")
            for action in controls:
                control_probe(fixture / path, home, env, action)
            observations[role] = {"exact_version": True, "synthetic_streams_args_and_exit": True, "controls": controls}

        cli = exact / role_paths["healthmd-js-preview"]
        schema = subprocess.run([cli, "mcp", "schema", "--data"], cwd=home, env=env, capture_output=True,
                                stdin=subprocess.DEVNULL, timeout=START_TIMEOUT)
        require(schema.returncode == 0 and not schema.stderr and sha256(schema.stdout).hexdigest() == args.schema_sha256,
                "exact native schema checksum differed")
        require(not (home / "unexpected-coverage").exists() and not (home / "unexpected-cache").exists(),
                "launcher left ambient Node outputs")
        if dispatcher is not None:
            installed_dispatch_probe(home, fixture, runtime, role_paths, dispatcher, env)
    report = {"target": args.target, "archive_sha256": args.sha256, "manifest_sha256": sha256(manifest_bytes).hexdigest(),
              "schema_bytes": len(schema.stdout), "schema_sha256": args.schema_sha256, "roles": observations}
    if dispatcher is not None:
        report["installed_dispatch"] = "older, candidate, invalid rejected, older"
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--target", choices=PACKAGER["RUNTIMES"], required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--schema-sha256", required=True)
    parser.add_argument("--windows-launcher", type=Path)
    parser.add_argument("--windows-launcher-sha256")
    parser.add_argument("--windows-dispatcher", type=Path)
    parser.add_argument("--windows-dispatcher-sha256")
    parser.add_argument("--windows-oauth-launcher", type=Path)
    parser.add_argument("--windows-oauth-launcher-sha256")
    parser.add_argument("--windows-export-launcher", type=Path)
    parser.add_argument("--windows-export-launcher-sha256")
    parser.add_argument("--windows-console", action="store_true")
    args = parser.parse_args()
    try:
        print(json.dumps(qualify(args), sort_keys=True))
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        parser.exit(1, f"desktop preview qualification failed: {error}\n")


if __name__ == "__main__":
    main()
