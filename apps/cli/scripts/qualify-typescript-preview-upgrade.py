#!/usr/bin/env python3
"""Rehearse a private preview install, upgrade and rollback on macOS or GNU/Linux."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import file_digest, sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory


INSTALLER = Path(__file__).with_name("install-typescript-preview.py").resolve()
ROLES = ("healthmd-js-preview", "healthmd-mcp-js-preview")
DIGEST = re.compile(r"[a-f0-9]{64}")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def pinned_archive(arguments: list[str]) -> dict:
    value, archive_digest, manifest_digest = arguments
    require(bool(DIGEST.fullmatch(archive_digest) and DIGEST.fullmatch(manifest_digest)),
            "expected exact lowercase archive and manifest digests")
    path = Path(value).resolve(strict=True)
    require(path.is_file() and path.stat().st_size <= 128 * 1024 * 1024, "invalid archive input")
    with path.open("rb") as archive:
        require(file_digest(archive, "sha256").hexdigest() == archive_digest, "archive pin differs")
    with tarfile.open(path, "r:gz") as archive:
        member = archive.getmember("manifest.json")
        require(member.isfile() and member.size <= 2 * 1024 * 1024, "invalid manifest entry")
        source = archive.extractfile(member)
        require(source is not None, "missing manifest")
        raw = source.read()
    require(sha256(raw).hexdigest() == manifest_digest, "manifest pin differs")
    return {"path": path, "archive": archive_digest, "manifest": manifest_digest, "metadata": json.loads(raw)}


def rehearse(old: dict, candidate: dict, catalog: bytes) -> dict:
    require(old["archive"] != candidate["archive"], "upgrade archives must be distinct")
    target = old["metadata"]["target"]
    require(target == candidate["metadata"]["target"], "upgrade archives must have the same target")

    with TemporaryDirectory(prefix="healthmd-upgrade-") as directory:
        scratch = Path(directory).resolve()
        prefix = scratch / "preview Ω"
        environment = {"HOME": str(scratch), "PATH": "", "TMPDIR": str(scratch), "TERM": "dumb",
                       "NODE_OPTIONS": "--definitely-invalid-preview-flag"}

        def execute(*arguments):
            return subprocess.run(arguments, cwd=scratch, env=environment, stdin=subprocess.DEVNULL,
                                  capture_output=True, timeout=60)

        def install(pin, digest=None):
            return execute(sys.executable, "-B", INSTALLER, "--prefix", prefix,
                           "install", pin["path"], "--sha256", digest or pin["archive"])

        def activate(pin):
            return execute(sys.executable, "-B", INSTALLER, "--prefix", prefix, "activate",
                           "--sha256", pin["archive"], "--manifest-sha256", pin["manifest"])

        def check_mutation(result, pin):
            require(result.returncode == 0 and not result.stderr, "installer refused a qualified archive")
            require(json.loads(result.stdout) == {
                "archive_sha256": pin["archive"], "preview_version": pin["metadata"]["version"],
            }, "unexpected installer receipt")

        def check_launch(pin):
            require(os.readlink(prefix / "current") == f"versions/{pin['archive']}", "wrong active slot")
            raw = (prefix / "current/manifest.json").read_bytes()
            require(sha256(raw).hexdigest() == pin["manifest"], "active manifest differs")
            results = (
                (execute(prefix / "bin" / ROLES[0], "mcp", "schema", "--data"), catalog),
                (execute(prefix / "bin" / ROLES[1], "--version"),
                 f"{ROLES[1]} {pin['metadata']['version']}\n".encode()),
            )
            for result, stdout in results:
                require((result.returncode, result.stdout, result.stderr) == (0, stdout, b""),
                        "installed role output differs")

        check_mutation(install(old), old)
        check_launch(old)
        links = {role: (prefix / "bin" / role).lstat().st_ino for role in ROLES}
        wrong_archive = install(candidate, old["archive"])
        require(wrong_archive.returncode == 1 and not wrong_archive.stdout, "wrong archive pin succeeded")
        check_launch(old)
        with ThreadPoolExecutor(max_workers=2) as pool:
            for result in pool.map(install, (candidate, candidate)):
                check_mutation(result, candidate)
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
            path.chmod(0o444)

        for path, value in zip((payload, manifest, binding), (tampered, tampered_manifest, tampered_binding), strict=True):
            overwrite(path, value)
        refused = activate(old)
        require(refused.returncode == 1 and not refused.stdout
                and b"retained preview manifest differs from the pinned archive" in refused.stderr,
                "tampered rollback did not fail at the independent manifest pin")
        check_launch(candidate)
        for path, value in original.items():
            overwrite(path, value)
        check_mutation(activate(old), old)
        check_launch(old)
        require({role: (prefix / "bin" / role).lstat().st_ino for role in ROLES} == links,
                "installed role paths changed")
        require({path.name for path in (prefix / "versions").iterdir()} == {old["archive"], candidate["archive"]},
                "installer did not retain both exact slots")

    return {"target": target, "archives": {name: {key: pin[key] for key in ("archive", "manifest")}
                                            for name, pin in (("old", old), ("candidate", candidate))},
            "catalog_sha256": sha256(catalog).hexdigest(), "catalog_bytes": len(catalog),
            "stable_role_paths": True, "concurrent_installs": 2, "wrong_archive_pin_refused": True,
            "tampered_rollback_refused": True, "rollback_restored": True}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    for label in ("old", "candidate"):
        parser.add_argument(f"--{label}", nargs=3, metavar=("ARCHIVE", "ARCHIVE_SHA256", "MANIFEST_SHA256"), required=True)
    parser.add_argument("--catalog", type=Path, required=True, help="Frozen incumbent Agent Data catalog stdout")
    args = parser.parse_args()
    try:
        require(sys.platform in ("darwin", "linux"), "qualification requires macOS or GNU/Linux")
        require(args.catalog.is_file() and args.catalog.stat().st_size <= 2 * 1024 * 1024, "invalid catalog input")
        print(json.dumps(rehearse(pinned_archive(args.old), pinned_archive(args.candidate), args.catalog.read_bytes()),
                         sort_keys=True))
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.SubprocessError) as error:
        parser.exit(1, f"preview upgrade qualification failed: {error}\n")


if __name__ == "__main__":
    main()
