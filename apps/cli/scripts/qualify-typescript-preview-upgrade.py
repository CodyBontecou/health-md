#!/usr/bin/env python3
"""Rehearse a private preview install, upgrade and rollback on a matching desktop OS."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic, sleep
from zipfile import BadZipFile, ZipFile


INSTALLER = Path(__file__).with_name("install-typescript-preview.py").resolve()
ROLES = ("healthmd-js-preview", "healthmd-mcp-js-preview")
DIGEST = re.compile(r"[a-f0-9]{64}")
WINDOWS_TARGET = "x86_64-pc-windows-msvc"
WINDOWS_OPTIONAL_LAUNCHERS = ("oauth", "export")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def read_manifest(path: Path, windows: bool) -> bytes:
    if windows:
        with ZipFile(path) as archive:
            member = archive.getinfo("manifest.json")
            require(not member.is_dir() and member.file_size <= 2 * 1024 * 1024, "invalid manifest entry")
            return archive.read(member)
    with tarfile.open(path, "r:gz") as archive:
        member = archive.getmember("manifest.json")
        require(member.isfile() and member.size <= 2 * 1024 * 1024, "invalid manifest entry")
        source = archive.extractfile(member)
        require(source is not None, "missing manifest")
        return source.read()


def pinned_archive(arguments: list[str], windows: bool = False) -> dict:
    value, archive_digest, manifest_digest = arguments
    require(bool(DIGEST.fullmatch(archive_digest) and DIGEST.fullmatch(manifest_digest)),
            "expected exact lowercase archive and manifest digests")
    path = Path(value).resolve(strict=True)
    require(path.is_file() and path.stat().st_size <= 128 * 1024 * 1024, "invalid archive input")
    with path.open("rb") as archive:
        require(file_digest(archive, "sha256").hexdigest() == archive_digest, "archive pin differs")
    raw = read_manifest(path, windows)
    require(sha256(raw).hexdigest() == manifest_digest, "manifest pin differs")
    return {"path": path, "archive": archive_digest, "manifest": manifest_digest, "metadata": json.loads(raw)}


def windows_inputs(args: argparse.Namespace, windows: bool) -> dict | None:
    inputs = (args.windows_scratch_parent, args.old_windows_launcher, args.candidate_windows_launcher,
              args.windows_dispatcher)
    optional = {
        f"{label}_{role}": getattr(args, f"{label}_windows_{role}_launcher")
        for label in ("old", "candidate")
        for role in WINDOWS_OPTIONAL_LAUNCHERS
    }
    if not windows:
        require(all(value is None for value in (*inputs, *optional.values())), "Windows inputs require a Windows host")
        return None
    require(all(value is not None for value in inputs), "Windows requires a private NTFS parent and three executable pins")
    parent, old_launcher, candidate_launcher, dispatcher = inputs
    parent = parent.resolve(strict=True)
    require(parent.is_dir(), "Windows scratch parent must be an existing directory")

    def executable(pin):
        source, digest = pin
        require(bool(DIGEST.fullmatch(digest)), "expected an exact lowercase executable SHA-256")
        return Path(source).resolve(strict=True), digest

    return {"parent": parent, "old_launcher": executable(old_launcher),
            "candidate_launcher": executable(candidate_launcher), "dispatcher": executable(dispatcher),
            **{key: executable(pin) if pin is not None else None for key, pin in optional.items()}}


def interrupt_child() -> None:
    """Run the stock installer in a qualification child with one synchronized stop point."""
    phase, marker = sys.argv[1:3]
    del sys.argv[1:3]
    installer = runpy.run_path(str(INSTALLER))["main"]

    def stop():
        Path(marker).touch(exist_ok=False)
        Event().wait(60)
        raise RuntimeError("qualification parent did not terminate the installer")

    if sys.platform == "win32":
        sys.path.insert(0, str(INSTALLER.parent))
        from windows_preview_install import InstalledPreview

        activate_slot = InstalledPreview.activate

        def activate(*args, **kwargs):
            if phase == "after-selection":
                activate_slot(*args, **kwargs)
            stop()

        InstalledPreview.activate = activate
    elif phase in ("during-first-slot-write", "during-upgrade-slot-write"):
        write_file = installer.__globals__["write_file"]

        def write(path, data, mode):
            write_file(path, data, mode)
            if path.name == "manifest.json":
                stop()

        installer.__globals__["write_file"] = write
    else:
        prefix = Path(sys.argv[sys.argv.index("--prefix") + 1])
        stop_before_sync = {"before-prefix-flush": prefix.parent, "before-slot-flush": prefix / "versions",
                            "after-selection-before-flush": prefix}[phase]
        sync_directory = installer.__globals__["sync_directory"]

        def sync(path):
            if path == stop_before_sync:
                stop()
            sync_directory(path)

        installer.__globals__["sync_directory"] = sync
    installer()


def terminate_at(phase: str, arguments: tuple, scratch: Path, environment: dict) -> None:
    marker = scratch / phase
    child_entry = 'import runpy,sys; runpy.run_path(sys.argv.pop(1))["interrupt_child"]()'
    with subprocess.Popen(
        [sys.executable, "-B", "-c", child_entry, Path(__file__).resolve(), phase, marker, *arguments],
        cwd=scratch, env=environment, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    ) as child:
        deadline = monotonic() + 55
        while not marker.exists() and child.poll() is None and monotonic() < deadline:
            sleep(0.02)
        reached = marker.is_file() and child.poll() is None
        if child.poll() is None:
            child.kill()
        stdout, stderr = child.communicate(timeout=5)
        require(reached, f"installer failed to reach the {phase} stop point")
        require(child.returncode != 0 and not stdout and not stderr,
                f"terminated installer emitted a receipt or an error at {phase}")


def rehearse(old: dict, candidate: dict, catalog: bytes, windows: dict | None = None, *,
             interruptions: bool = False) -> dict:
    require(old["archive"] != candidate["archive"], "upgrade archives must be distinct")
    target = old["metadata"]["target"]
    require(target == candidate["metadata"]["target"], "upgrade archives must have the same target")
    require((windows is not None) == (target == WINDOWS_TARGET), "archives must match the installation platform")

    parent = windows["parent"] if windows else None
    archive_flags = {}
    activate_flags = ()
    with TemporaryDirectory(prefix="healthmd-upgrade-", dir=parent) as directory:
        scratch = Path(directory).resolve()
        prefix = scratch / "preview Ω"
        suffix = ".exe" if windows else ""
        cli, mcp = (prefix / "bin" / (role + suffix) for role in ROLES)
        environment = {"HOME": str(scratch), "PATH": "", "TMPDIR": str(scratch), "TERM": "dumb",
                       "NODE_OPTIONS": "--definitely-invalid-preview-flag"}
        if windows:
            system_root = os.environ.get("SystemRoot")
            require(bool(system_root), "the Windows host has no SystemRoot")
            environment.update(SystemRoot=system_root, USERPROFILE=str(scratch), TEMP=str(scratch), TMP=str(scratch))
            dispatcher, dispatcher_digest = windows["dispatcher"]
            activate_flags = ("--windows-dispatcher-sha256", dispatcher_digest)
            for label, pin in (("old", old), ("candidate", candidate)):
                launcher = windows[label + "_launcher"]
                flags = ("--windows-launcher", launcher[0], "--windows-launcher-sha256",
                         launcher[1], "--windows-dispatcher", dispatcher, *activate_flags)
                for role in WINDOWS_OPTIONAL_LAUNCHERS:
                    helper = windows[f"{label}_{role}"]
                    require(pin["metadata"].get(f"windows_{role}_launcher_sha256") == (helper[1] if helper else None),
                            f"Windows {role} launcher input differs from the pinned {label} archive")
                    if helper:
                        option = f"--windows-{role}-launcher"
                        flags += (option, helper[0], f"{option}-sha256", helper[1])
                archive_flags[pin["archive"]] = flags

        def execute(*arguments):
            return subprocess.run(arguments, cwd=scratch, env=environment, stdin=subprocess.DEVNULL,
                                  capture_output=True, timeout=60)

        def install_arguments(pin, digest=None, current=None):
            return ("--prefix", prefix, "install", pin["path"], "--sha256", digest or pin["archive"],
                    *archive_flags.get(pin["archive"], ()),
                    *(("--if-current-sha256", current["archive"]) if current else ()))

        def install(pin, digest=None, current=None):
            return execute(sys.executable, "-B", INSTALLER, *install_arguments(pin, digest, current))

        def activate_arguments(pin, current):
            return ("--prefix", prefix, "activate", "--sha256", pin["archive"],
                    "--manifest-sha256", pin["manifest"], "--if-current-sha256", current["archive"],
                    *activate_flags)

        def activate(pin, current):
            return execute(sys.executable, "-B", INSTALLER, *activate_arguments(pin, current))

        def check_mutation(result, pin):
            require(result.returncode == 0 and not result.stderr, "installer refused a qualified archive")
            require(json.loads(result.stdout) == {
                "archive_sha256": pin["archive"], "preview_version": pin["metadata"]["version"],
            }, "unexpected installer receipt")

        def check_stale(result):
            require((result.returncode, result.stdout) == (1, b"")
                    and b"active preview slot differs from the requested current SHA-256" in result.stderr,
                    "stale active archive did not refuse the mutation")

        def check_launch(pin):
            selector = prefix / "current"
            slot = prefix / "versions" / pin["archive"]
            if windows:
                require(selector.read_bytes() == f"{pin['archive']}\n".encode(), "wrong active slot")
            else:
                require(os.readlink(selector) == f"versions/{pin['archive']}", "wrong active slot")
            raw = (slot / "manifest.json").read_bytes()
            require(sha256(raw).hexdigest() == pin["manifest"], "active manifest differs")
            results = (
                (execute(cli, "mcp", "schema", "--data"), catalog),
                (execute(mcp, "--version"), f"{ROLES[1]} {pin['metadata']['version']}\n".encode()),
            )
            for result, stdout in results:
                require((result.returncode, result.stdout, result.stderr) == (0, stdout, b""),
                        "installed role output differs")

        def role_identities():
            stats = (cli.lstat(), mcp.lstat())
            require(all(info.st_ino for info in stats), "cannot identify installed role paths")
            return [(info.st_dev, info.st_ino) for info in stats]

        if interruptions and not windows:
            terminate_at("during-first-slot-write", install_arguments(old), scratch, environment)
            require(not os.path.lexists(prefix), "interrupted staging published the first prefix")
            partial_prefixes = set(scratch.glob(".preview-install-*"))
            require(len(partial_prefixes) == 1, "first install did not leave the interrupted staging directory")
            terminate_at("before-prefix-flush", install_arguments(old), scratch, environment)
            check_launch(old)
            require(set(scratch.glob(".preview-install-*")) == partial_prefixes,
                    "publication changed the existing partial staging directory")
            initial_links = role_identities()
            check_mutation(install(old, current=old), old)
            require(role_identities() == initial_links, "retry replaced the interrupted first installation")
        else:
            check_mutation(install(old), old)
        check_launch(old)
        links = role_identities()
        wrong_archive = install(candidate, old["archive"])
        require(wrong_archive.returncode == 1 and not wrong_archive.stdout, "wrong archive pin succeeded")
        check_launch(old)
        if interruptions and not windows:
            terminate_at("during-upgrade-slot-write", install_arguments(candidate, current=old), scratch, environment)
            check_launch(old)
            require({path.name for path in (prefix / "versions").iterdir()} == {old["archive"]},
                    "interrupted staging entered the retained slot inventory")
            partial_slots = set(prefix.glob(".slot-*"))
            require(len(partial_slots) == 1, "upgrade did not leave the interrupted staging directory")
        if interruptions:
            phase = "before-selection" if windows else "before-slot-flush"
            terminate_at(phase, install_arguments(candidate, current=old), scratch, environment)
            staged = prefix / "versions" / candidate["archive"]
            require(sha256((staged / "manifest.json").read_bytes()).hexdigest() == candidate["manifest"],
                    "interrupted install did not retain the published candidate manifest")
            check_launch(old)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda pin: install(pin, current=old), (candidate, candidate)))
        accepted, stale = sorted(results, key=lambda result: result.returncode)
        check_mutation(accepted, candidate)
        check_stale(stale)
        check_stale(activate(old, old))
        check_launch(candidate)

        # Change a disposable old slot and its local attestations consistently.
        # The independent archive manifest pin must still prevent rollback.
        slot = prefix / "versions" / old["archive"]
        payload, manifest, binding = (slot / name for name in ("licenses/node.LICENSE", "manifest.json", ".archive"))
        original = {path: path.read_bytes() for path in (payload, manifest, binding)}
        tampered = b"synthetic changed retained payload"
        modified = json.loads(original[manifest])
        modified["files"]["licenses/node.LICENSE"].update(bytes=len(tampered), sha256=sha256(tampered).hexdigest())
        tampered_manifest = json.dumps(modified).encode()
        tampered_binding = f"{old['archive']}\n{sha256(tampered_manifest).hexdigest()}\n".encode()

        def overwrite(path, value):
            path.chmod(0o644)
            path.write_bytes(value)
            if not windows:
                path.chmod(0o444)

        for path, value in zip((payload, manifest, binding), (tampered, tampered_manifest, tampered_binding), strict=True):
            overwrite(path, value)
        unpinned = execute(sys.executable, "-B", INSTALLER, "--prefix", prefix, "activate",
                           "--sha256", old["archive"], *activate_flags)
        require(unpinned.returncode == 2 and not unpinned.stdout and b"--manifest-sha256" in unpinned.stderr,
                "activation without an independent manifest pin did not fail")
        refused = activate(old, candidate)
        require(refused.returncode == 1 and not refused.stdout
                and b"retained preview manifest differs from the pinned archive" in refused.stderr,
                "tampered rollback did not fail at the independent manifest pin")
        check_launch(candidate)
        for path, value in original.items():
            overwrite(path, value)
        if interruptions:
            phase = "after-selection" if windows else "after-selection-before-flush"
            terminate_at(phase, activate_arguments(old, candidate), scratch, environment)
            check_launch(old)
            check_stale(activate(old, candidate))
            check_mutation(activate(old, old), old)
        else:
            check_mutation(activate(old, candidate), old)
        check_launch(old)
        require(role_identities() == links, "installed role paths changed")
        require({path.name for path in (prefix / "versions").iterdir()} == {old["archive"], candidate["archive"]},
                "installer did not retain both exact slots")
        if interruptions and not windows:
            require(set(prefix.glob(".slot-*")) == partial_slots,
                    "retry changed the earlier partial staging directory")

    result = {"target": target, "archives": {name: {key: pin[key] for key in ("archive", "manifest")}
                                          for name, pin in (("old", old), ("candidate", candidate))},
              "catalog_sha256": sha256(catalog).hexdigest(), "catalog_bytes": len(catalog),
              "stable_role_paths": True, "concurrent_installs": 2, "wrong_archive_pin_refused": True,
              "guarded_installs_applied": 1, "stale_install_refused": True, "stale_rollback_refused": True,
              "unpinned_rollback_refused": True, "tampered_rollback_refused": True, "rollback_restored": True}
    if interruptions:
        result["process_termination"] = {
            "before_install_selection": "incumbent_launched",
            "after_rollback_selection_before_receipt": "rollback_launched",
        }
        if not windows:
            result["posix_staging"] = {"first_install": "prefix_unpublished", "upgrade": "incumbent_launched",
                                       "retry": "published_exact_slot"}
            result["posix_durability"] = {"first_prefix_rename_before_flush": "retry_preserved_role_paths",
                                          "slot_rename_before_flush": "incumbent_launched",
                                          "rollback_rename_before_flush": "rollback_launched"}
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    for label in ("old", "candidate"):
        parser.add_argument(f"--{label}", nargs=3, metavar=("ARCHIVE", "ARCHIVE_SHA256", "MANIFEST_SHA256"), required=True)
        parser.add_argument(f"--{label}-windows-launcher", nargs=2, metavar=("PATH", "SHA256"))
        for role in WINDOWS_OPTIONAL_LAUNCHERS:
            parser.add_argument(f"--{label}-windows-{role}-launcher", nargs=2, metavar=("PATH", "SHA256"))
    parser.add_argument("--windows-scratch-parent", type=Path, help="Existing private local NTFS directory")
    parser.add_argument("--windows-dispatcher", nargs=2, metavar=("PATH", "SHA256"))
    parser.add_argument("--catalog", type=Path, required=True, help="Frozen incumbent Agent Data catalog stdout")
    parser.add_argument("--interruptions", action="store_true",
                        help="Terminate installer children during publication and selection, then verify guarded retry")
    args = parser.parse_args()
    try:
        require(sys.platform in ("darwin", "linux", "win32"), "qualification requires macOS, GNU/Linux or Windows")
        windows = windows_inputs(args, sys.platform == "win32")
        require(args.catalog.is_file() and args.catalog.stat().st_size <= 2 * 1024 * 1024, "invalid catalog input")
        old = pinned_archive(args.old, windows is not None)
        candidate = pinned_archive(args.candidate, windows is not None)
        result = rehearse(old, candidate, args.catalog.read_bytes(), windows, interruptions=args.interruptions)
        print(json.dumps(result, sort_keys=True))
    except (OSError, ValueError, KeyError, BadZipFile, tarfile.TarError, subprocess.SubprocessError) as error:
        parser.exit(1, f"preview upgrade qualification failed: {error}\n")


if __name__ == "__main__":
    main()
