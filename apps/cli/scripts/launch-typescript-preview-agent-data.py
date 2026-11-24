#!/usr/bin/env python3
"""Run a private Agent Data role from an explicitly pinned active preview slot."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import platform
import runpy
import stat

INSTALLER = runpy.run_path(str(Path(__file__).with_name("install-typescript-preview.py")))
ENTRIES = {
    "database": "private-agent-data-sqlite-serve-main.mjs",
    "directory": "private-agent-data-directory-serve-main.mjs",
    "object-store-url": "private-agent-data-object-serve-main.mjs",
}
OBJECT_ENVIRONMENT = (
    "HEALTHMD_OBJECT_STORE_ACCESS_KEY_ID",
    "HEALTHMD_OBJECT_STORE_SECRET_ACCESS_KEY",
    "HEALTHMD_OBJECT_STORE_CA_CERT",
)
UNAVAILABLE = "private installed Agent Data role unavailable"


def exact_path(path: Path, *, directory: bool = False) -> Path:
    if not path.is_absolute() or "*" in str(path) or path.resolve(strict=True) != path:
        raise ValueError(UNAVAILABLE)
    mode = path.lstat().st_mode
    if not (stat.S_ISDIR(mode) if directory else stat.S_ISREG(mode)):
        raise ValueError(UNAVAILABLE)
    return path


def pinned_entry(prefix: Path, archive_digest: str, manifest_digest: str, role: str) -> tuple[Path, Path]:
    return pinned_dist_entry(prefix, archive_digest, manifest_digest, ENTRIES[role])


def pinned_dist_entry(prefix: Path, archive_digest: str, manifest_digest: str, entry: str) -> tuple[Path, Path]:
    if not all(INSTALLER["DIGEST"].fullmatch(value) for value in (archive_digest, manifest_digest)):
        raise ValueError(UNAVAILABLE)
    exact_path(prefix, directory=True)
    INSTALLER["owned_directory"](prefix.parent)
    with INSTALLER["lock_installation"](prefix):
        if INSTALLER["active_slot"](prefix) != archive_digest:
            raise ValueError(UNAVAILABLE)
        slot = prefix / "versions" / archive_digest
        manifest = INSTALLER["verify_slot"](slot, archive_digest, manifest_sha256=manifest_digest)
        relative = "preview/dist/desktop/internal/" + entry
        if relative not in manifest["files"]:
            raise ValueError(UNAVAILABLE)
    # The installer retains previously selected slots. Use the immutable path after releasing
    # the selector lock so new activation does not retarget a live session.
    return slot, slot / relative


def invocation(args: argparse.Namespace) -> tuple[Path, list[str], dict[str, str]]:
    if platform.system() == "Windows":
        raise ValueError(UNAVAILABLE)
    role = next(name for name in ENTRIES if getattr(args, name.replace("-", "_")) is not None)
    slot, entry = pinned_entry(args.prefix, args.sha256, args.manifest_sha256, role)
    grant = exact_path(args.grant)
    read = [slot / "preview", grant]
    write = []
    environment = {}
    backing = getattr(args, role.replace("-", "_"))
    options = [f"--{role}", str(backing), "--grant", str(grant)]
    http = args.serve_transport == "streamable-http"
    if http:
        options.append("--serve-transport=streamable-http")
        if args.bind is not None:
            options.append(f"--bind={args.bind}")
        options.extend(f"--allowed-host={host}" for host in args.allowed_host)
        options.extend(f"--allowed-origin={origin}" for origin in args.allowed_origin)
    elif args.bind is not None or args.allowed_host or args.allowed_origin:
        raise ValueError(UNAVAILABLE)

    if role == "object-store-url":
        if args.bucket is None:
            raise ValueError(UNAVAILABLE)
        options += ["--bucket", args.bucket]
        if args.object_prefix is not None:
            options += ["--prefix=" + args.object_prefix]
        environment = {key: os.environ[key] for key in OBJECT_ENVIRONMENT if key in os.environ}
        if backing.startswith("https://") and OBJECT_ENVIRONMENT[2] in environment:
            ca = exact_path(Path(environment[OBJECT_ENVIRONMENT[2]]))
            read.append(ca)
    else:
        if args.bucket is not None or args.object_prefix is not None:
            raise ValueError(UNAVAILABLE)
        backing = exact_path(Path(backing), directory=role == "directory")
        read.append(backing)

    if role == "database":
        if args.index is not None:
            raise ValueError(UNAVAILABLE)
    else:
        if args.index is None or not args.index.is_absolute() or "*" in str(args.index):
            raise ValueError(UNAVAILABLE)
        parent = exact_path(args.index.parent, directory=True)
        INSTALLER["owned_directory"](parent)
        authorities = [grant, *(read[2:] if role == "object-store-url" else [])]
        if (any(path.is_relative_to(parent) for path in authorities)
                or parent.is_relative_to(args.prefix) or args.prefix.is_relative_to(parent)
                or (role == "directory" and (grant.is_relative_to(backing) or parent.is_relative_to(backing)
                                              or backing.is_relative_to(parent)))):
            raise ValueError(UNAVAILABLE)
        if os.path.lexists(args.index):
            existing = exact_path(args.index)
            if any(existing.samefile(path) for path in authorities):
                raise ValueError(UNAVAILABLE)
        read.append(parent)
        write.append(parent)
        options += ["--index", str(args.index)]

    runtime = slot / "runtime" / "node"
    flags = ["--permission", "--no-warnings"]
    if role == "object-store-url" or http:
        flags.append("--allow-net")
    flags += [f"--allow-fs-read={path}" for path in read]
    flags += [f"--allow-fs-write={path}" for path in write]
    return runtime, [str(runtime), *flags, str(entry), "mcp", "serve-data", *options], environment


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--prefix", type=Path, required=True, help="Private preview installation prefix")
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--manifest-sha256", required=True)
    parser.add_argument("--grant", type=Path, required=True)
    parser.add_argument("--index", type=Path, help="Explicit cache path for the directory and object roles")
    roles = parser.add_mutually_exclusive_group(required=True)
    roles.add_argument("--database")
    roles.add_argument("--directory")
    roles.add_argument("--object-store-url")
    parser.add_argument("--bucket")
    parser.add_argument("--object-prefix")
    parser.add_argument("--serve-transport", choices=("stdio", "streamable-http"), default="stdio")
    parser.add_argument("--bind")
    parser.add_argument("--allowed-host", action="append", default=[])
    parser.add_argument("--allowed-origin", action="append", default=[])
    args, rejected = parser.parse_known_args()
    if rejected:
        parser.exit(2, UNAVAILABLE + "\n")
    try:
        runtime, command, environment = invocation(args)
        os.execve(runtime, command, environment)
    except (ValueError, OSError):
        parser.exit(1, UNAVAILABLE + "\n")


if __name__ == "__main__":
    main()
