#!/usr/bin/env python3
"""Inspect the exact old and candidate archives for a signed credential upgrade rehearsal."""

from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

from desktop_executable import TARGET_PLATFORMS, matches_image


SAFE_EXTRACT = Path(__file__).with_name("safe-extract-release.py").resolve()
TARGETS = {
    "aarch64-apple-darwin": (".tar.xz", ""),
    "x86_64-apple-darwin": (".tar.xz", ""),
    "aarch64-unknown-linux-gnu": (".tar.xz", ""),
    "x86_64-unknown-linux-gnu": (".tar.xz", ""),
    "x86_64-pc-windows-msvc": (".zip", ".exe"),
}
SHA256 = re.compile(r"[a-f0-9]{64}")
MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
CHUNK_BYTES = 1024 * 1024


def digest(path: Path) -> str:
    result = sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(CHUNK_BYTES), b""):
            result.update(chunk)
    return result.hexdigest()


def inspect_archive(pin: list[str], target: str, label: str, scratch: Path) -> tuple[dict, dict]:
    value, expected_digest = pin
    extension, suffix = TARGETS[target]
    basename = f"healthmd-cli-{target}{extension}"
    archive = Path(value)
    if not SHA256.fullmatch(expected_digest):
        raise ValueError(f"{label} requires a lowercase SHA-256 pin")
    if archive.name != basename or not archive.is_file():
        raise ValueError(f"{label} archive must be named {basename}")

    private = scratch / label
    private.mkdir(mode=0o700)
    copy = private / basename
    with archive.open("rb") as source, copy.open("xb") as destination:
        if not 0 < source.seek(0, 2) <= MAX_ARCHIVE_BYTES:
            raise ValueError(f"{label} archive size is invalid")
        source.seek(0)
        # Bound the copy even if the input grows after the size check.
        remaining = MAX_ARCHIVE_BYTES
        while remaining:
            chunk = source.read(min(remaining, CHUNK_BYTES))
            if not chunk:
                break
            destination.write(chunk)
            remaining -= len(chunk)
        if source.read(1):
            raise ValueError(f"{label} archive size is invalid")
    if digest(copy) != expected_digest:
        raise ValueError(f"{label} archive differs from its SHA-256 pin")

    unpacked = private / "unpacked"
    result = subprocess.run([sys.executable, "-B", SAFE_EXTRACT, copy, unpacked],
                            capture_output=True, timeout=60)
    if result.returncode:
        raise ValueError(f"{label} archive failed safe extraction")
    executables = {}
    paths = {}
    parents = set()
    for role in ("healthmd", "healthmd-mcp"):
        name = role + suffix
        members = [path for path in unpacked.rglob("*") if path.name.casefold() == name]
        if len(members) != 1 or members[0].name != name or not members[0].is_file():
            raise ValueError(f"{label} archive requires exactly one {name}")
        executable = members[0]
        size = executable.stat().st_size
        if not size or (not suffix and (executable.stat().st_mode & 0o111) == 0):
            raise ValueError(f"{label} archive has an invalid {name}")
        with executable.open("rb") as stream:
            if not matches_image(stream, TARGET_PLATFORMS[target]):
                raise ValueError(f"{label} archive {name} image does not match {target}")
        parents.add(executable.parent)
        paths[role] = executable
        executables[role] = {"bytes": size, "sha256": digest(executable)}
    if len(parents) != 1:
        raise ValueError(f"{label} archive separates the two executable roles")
    return {"archive_sha256": expected_digest, "executables": executables}, paths


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=TARGETS, required=True)
    for label in ("old", "candidate"):
        parser.add_argument(f"--{label}", nargs=2, metavar=("ARCHIVE", "SHA256"), required=True)
    native = parser.add_mutually_exclusive_group()
    native.add_argument("--macos-disposable-account", nargs=2, metavar=("USERNAME", "DEFAULT_KEYCHAIN"),
                        help="Run the native rehearsal in the specified disposable macOS account")
    native.add_argument("--windows-disposable-sid", metavar="SID",
                        help="Run the native rehearsal in the specified disposable Windows account")
    native.add_argument("--linux-disposable-session", nargs=2, metavar=("UID", "DBUS_SOCKET"),
                        help="Run the native rehearsal in the specified disposable GNU/Linux session")
    for label in ("old", "candidate"):
        parser.add_argument(f"--linux-{label}-release", nargs=3, metavar=("VERSION", "CHECKSUMS", "BUNDLE"))
    args = parser.parse_args()
    try:
        if args.old[1] == args.candidate[1]:
            raise ValueError("old and candidate archives require distinct SHA-256 pins")
        if args.macos_disposable_account and (sys.platform != "darwin" or not args.target.endswith("-apple-darwin")):
            raise ValueError("native rehearsal requires a matching macOS host and archive target")
        if args.windows_disposable_sid is not None and (sys.platform != "win32" or args.target != "x86_64-pc-windows-msvc"):
            raise ValueError("native rehearsal requires a matching Windows host and archive target")
        linux_releases = (args.linux_old_release, args.linux_candidate_release)
        if args.linux_disposable_session:
            if sys.platform != "linux" or not args.target.endswith("-unknown-linux-gnu"):
                raise ValueError("native rehearsal requires a matching GNU/Linux host and archive target")
            if not all(linux_releases):
                raise ValueError("both signed Linux release checksum bundles are required")
        elif any(linux_releases):
            raise ValueError("Linux release evidence requires a disposable GNU/Linux session")
        runtime = None
        with TemporaryDirectory(prefix="healthmd-credential-upgrade-") as directory:
            scratch = Path(directory)
            old, old_paths = inspect_archive(args.old, args.target, "old", scratch)
            candidate, candidate_paths = inspect_archive(args.candidate, args.target, "candidate", scratch)
            if old["executables"]["healthmd"] == candidate["executables"]["healthmd"]:
                raise ValueError("old and candidate archives contain the same healthmd executable")
            packages = ((old_paths, old["executables"]), (candidate_paths, candidate["executables"]))
            if args.macos_disposable_account:
                import macos_credential_upgrade

                runtime = macos_credential_upgrade.rehearse(
                    args.target, *args.macos_disposable_account, scratch, packages, digest,
                )
            elif args.windows_disposable_sid is not None:
                import windows_credential_upgrade

                runtime = windows_credential_upgrade.rehearse(args.windows_disposable_sid, scratch, packages, digest)
            elif args.linux_disposable_session:
                import linux_credential_upgrade

                runtime = linux_credential_upgrade.rehearse(
                    args.target, args.linux_disposable_session, linux_releases,
                    (old["archive_sha256"], candidate["archive_sha256"]), scratch, packages, digest,
                )
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"signed credential upgrade preflight failed: {error}\n")
    receipt = {"schema": "healthmd.signed_credential_upgrade_preflight", "schema_version": 1,
               "target": args.target, "old": old, "candidate": candidate,
               "native_signature_verified": runtime is not None, "native_credentials_exercised": runtime is not None}
    if runtime is not None:
        receipt["schema"] = "healthmd.signed_credential_upgrade_rehearsal"
        receipt["rehearsal"] = runtime
    print(json.dumps(receipt, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
