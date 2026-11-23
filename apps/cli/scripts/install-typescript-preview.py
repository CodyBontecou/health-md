#!/usr/bin/env python3
"""Install and atomically select local macOS or Linux desktop preview archives."""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import ctypes
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import platform
import re
import runpy
import stat
import tarfile
from tempfile import TemporaryDirectory

PACKAGER = runpy.run_path(str(Path(__file__).with_name("package-typescript-preview.py")))
ROLES = PACKAGER["ROLES"]
MIB = 1024 * 1024
DIGEST = re.compile(r"[a-f0-9]{64}")
LAYOUT = b"healthmd.desktop_preview_install/v1\n"


def owned_directory(path: Path) -> None:
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o022:
        raise ValueError(f"unowned or writable installation directory: {path.name}")


def read_regular(path: Path, size: int) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > size:
            raise ValueError(f"invalid installation file: {path.name}")
        data = file.read(size + 1)
        if len(data) > size or len(data) != info.st_size:
            raise ValueError(f"installation file changed size: {path.name}")
        return data


def file_limit(name: str) -> int:
    if name == "manifest.json":
        return 2 * MIB
    return 256 * MIB if name == "runtime/node" else 16 * MIB


def valid_payload(name: str) -> bool:
    if name in {"runtime/node", "licenses/node.LICENSE", "licenses/healthmd.LICENSE",
                "preview/package.json", "preview/README.md", *(f"bin/{role}" for role in ROLES)}:
        return True
    components = name.split("/")
    return (len(name) <= 250 and len(components) >= 3 and components[:2] == ["preview", "dist"]
            and Path(components[-1]).suffix in PACKAGER["PREVIEW_FILE_TYPES"]
            and all(PACKAGER["PORTABLE_COMPONENT"].fullmatch(part) and not part.endswith(".")
                    and not PACKAGER["RESERVED"].match(part) for part in components))


def host_target() -> str:
    if platform.system() == "Darwin":
        arch = {"arm64": "aarch64", "x86_64": "x86_64"}.get(platform.machine())
        if arch:
            return f"{arch}-apple-darwin"
    if platform.system() == "Linux" and platform.machine() in ("aarch64", "x86_64"):
        return f"{platform.machine()}-unknown-linux-gnu"
    raise ValueError("this installer requires macOS or GNU Linux on a supported architecture")


def read_manifest(raw: bytes) -> dict:
    manifest = json.loads(raw)
    if (not isinstance(manifest, dict) or manifest.get("schema") != "healthmd.desktop_preview/v1"
            or manifest.get("target") != host_target() or manifest.get("roles") != ROLES
            or not isinstance(manifest.get("preview_archive_sha256"), str)
            or not DIGEST.fullmatch(manifest["preview_archive_sha256"])):
        raise ValueError("preview manifest does not match the host or roles")
    runtime = PACKAGER["RUNTIMES"][manifest["target"]]
    if manifest.get("runtime") != {"version": PACKAGER["NODE_VERSION"], "archive_sha256": runtime[2]}:
        raise ValueError("preview manifest does not match the pinned runtime")
    files = manifest.get("files")
    required = {"runtime/node", "preview/package.json", "licenses/node.LICENSE", "licenses/healthmd.LICENSE",
                *(f"bin/{role}" for role in ROLES), *(f"preview/{entry}" for entry in ROLES.values())}
    if (not isinstance(files, dict) or not required.issubset(files) or len(files) > 1030
            or not isinstance(manifest.get("version"), str)
            or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", manifest["version"])):
        raise ValueError("incomplete preview manifest")
    seen = set()
    spellings = {}
    total = 0
    for name, item in files.items():
        executable = name.startswith("bin/") or name == "runtime/node"
        if (not valid_payload(name) or name.lower() in seen or not isinstance(item, dict)
                or set(item) != {"mode", "bytes", "sha256"} or item["mode"] != (0o755 if executable else 0o644)
                or type(item["bytes"]) is not int or not 0 <= item["bytes"] <= file_limit(name)
                or not isinstance(item["sha256"], str) or not DIGEST.fullmatch(item["sha256"])):
            raise ValueError("invalid preview manifest member")
        seen.add(name.lower())
        for parent in Path(name).parents:
            key = parent.as_posix()
            if key in files or spellings.setdefault(key.lower(), key) != key:
                raise ValueError("ambiguous preview manifest directory")
        total += item["bytes"]
    if seen.intersection(spellings):
        raise ValueError("preview manifest uses a file as a directory")
    if total > 320 * MIB:
        raise ValueError("preview install exceeds its payload bound")
    return manifest


def verify_member(name: str, data: bytes, entry: dict, version: str) -> None:
    if len(data) != entry["bytes"] or sha256(data).hexdigest() != entry["sha256"]:
        raise ValueError(f"preview member did not match the manifest: {name}")
    for role, source in ROLES.items():
        if name == f"bin/{role}" and data != PACKAGER["launcher"](source, False):
            raise ValueError("unexpected preview launcher bytes")
    if name == "runtime/node":
        PACKAGER["check_image"](data, PACKAGER["RUNTIMES"][host_target()][0])
    if name == "preview/package.json":
        metadata = json.loads(data)
        if (not isinstance(metadata, dict) or metadata.get("name") != "@healthmd/typescript-preview"
                or metadata.get("version") != version or metadata.get("private") is not True
                or metadata.get("type") != "module" or metadata.get("bin") != ROLES):
            raise ValueError("preview package does not match the selected manifest")


def checked_archive(path: Path, identity: str) -> tuple[bytes, dict[str, tuple[int, bytes]]]:
    data = read_regular(path, 128 * MIB)
    if sha256(data).hexdigest() != identity:
        raise ValueError("preview archive does not match the requested SHA-256")
    contents = {}
    total = 0
    with tarfile.open(fileobj=BytesIO(data), mode="r:gz") as archive:
        for item in archive:
            name = item.name
            if (not item.isfile() or name in contents or len(contents) >= 1031
                    or (name != "manifest.json" and not valid_payload(name))
                    or not 0 <= item.size <= file_limit(name)):
                raise ValueError("unexpected preview archive entry")
            total += item.size
            if total > 322 * MIB:
                raise ValueError("preview archive exceeds its payload bound")
            with archive.extractfile(item) as stream:
                contents[name] = (item.mode, stream.read())
    raw = contents.pop("manifest.json", (0, b"null"))[1]
    manifest = read_manifest(raw)
    if contents.keys() != manifest["files"].keys():
        raise ValueError("archive and manifest inventories differ")
    for name, (mode, data) in contents.items():
        record = manifest["files"][name]
        if mode != record["mode"]:
            raise ValueError("archive mode does not match the manifest")
        verify_member(name, data, record, manifest["version"])
    return raw, contents


def write_file(path: Path, data: bytes, mode: int) -> None:
    with path.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fchmod(stream.fileno(), mode)
        os.fsync(stream.fileno())


def sync_directory(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(source: Path, destination: Path) -> None:
    # Ordinary rename can replace an empty destination created outside the install lock.
    libc = ctypes.CDLL(None, use_errno=True)
    old, new = os.fsencode(source), os.fsencode(destination)
    try:
        if platform.system() == "Darwin":
            rename = libc.renamex_np
            rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
            status = rename(old, new, 4)  # RENAME_EXCL
        else:
            rename = libc.renameat2
            rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
            status = rename(-100, old, -100, new, 1)  # AT_FDCWD, RENAME_NOREPLACE
    except AttributeError as error:
        raise ValueError("exclusive directory rename is unavailable") from error
    if status != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), destination)
    sync_directory(destination.parent)


def write_slot(path: Path, identity: str, raw: bytes, files: dict[str, tuple[int, bytes]]) -> None:
    write_file(path / "manifest.json", raw, 0o444)
    write_file(path / ".archive", (identity + "\n" + sha256(raw).hexdigest() + "\n").encode(), 0o444)
    for name, (mode, data) in files.items():
        item = path / name
        item.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        write_file(item, data, mode & ~0o222)
    for directory, _, _ in os.walk(path, topdown=False):
        sync_directory(Path(directory))


def verify_slot(path: Path, identity: str) -> dict:
    owned_directory(path)
    raw = read_regular(path / "manifest.json", file_limit("manifest.json"))
    attestation = (identity + "\n" + sha256(raw).hexdigest() + "\n").encode()
    if read_regular(path / ".archive", 130) != attestation:
        raise ValueError("installed preview slot identity does not match")
    manifest = read_manifest(raw)
    directories = {parent.as_posix() for name in manifest["files"] for parent in Path(name).parents}
    seen = set()
    for directory, dirs, files in os.walk(path, followlinks=False):
        current = Path(directory)
        for name in dirs:
            child = current / name
            if child.relative_to(path).as_posix() not in directories:
                raise ValueError("unexpected directory in the installed preview")
            owned_directory(child)
        for name in files:
            item = current / name
            relative = item.relative_to(path).as_posix()
            if relative in (".archive", "manifest.json"):
                continue
            record = manifest["files"].get(relative)
            if record is None or stat.S_IMODE(item.lstat().st_mode) != record["mode"] & ~0o222:
                raise ValueError("installed preview inventory or permissions differ")
            verify_member(relative, read_regular(item, file_limit(relative)), record, manifest["version"])
            seen.add(relative)
    if seen != manifest["files"].keys():
        raise ValueError("installed preview is missing a payload member")
    return manifest


@contextmanager
def lock_installation(prefix: Path):
    import fcntl
    lock = prefix.parent / f".{prefix.name}.healthmd-preview.lock"
    fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, "r+b") as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or info.st_nlink != 1 or info.st_mode & 0o077):
            raise ValueError("invalid preview installer lock")
        fcntl.flock(stream, fcntl.LOCK_EX)
        yield


def active_slot(prefix: Path) -> str:
    owned_directory(prefix)
    owned_directory(prefix / "versions")
    owned_directory(prefix / "bin")
    if read_regular(prefix / ".layout", 64) != LAYOUT:
        raise ValueError("unknown preview installation layout")
    if set(os.listdir(prefix / "bin")) != ROLES.keys() or any(
        os.readlink(prefix / "bin" / role) != f"../current/bin/{role}" for role in ROLES
    ):
        raise ValueError("preview command links have changed")
    current = os.readlink(prefix / "current")
    match = re.fullmatch(r"versions/([a-f0-9]{64})", current)
    if match is None:
        raise ValueError("invalid active preview slot")
    return match[1]


def activate(prefix: Path, identity: str) -> str:
    active_slot(prefix)
    manifest = verify_slot(prefix / "versions" / identity, identity)
    with TemporaryDirectory(dir=prefix, prefix=".select-") as directory:
        selector = Path(directory) / "current"
        selector.symlink_to(f"versions/{identity}")
        os.replace(selector, prefix / "current")
    sync_directory(prefix)
    return manifest["version"]


def install(prefix: Path, archive: Path, identity: str) -> str:
    raw, files = checked_archive(archive, identity)
    if not os.path.lexists(prefix):
        with TemporaryDirectory(dir=prefix.parent, prefix=".preview-install-") as directory:
            root = Path(directory) / "root"
            slot = root / "versions" / identity
            slot.mkdir(mode=0o700, parents=True)
            write_slot(slot, identity, raw, files)
            (root / "bin").mkdir(mode=0o700)
            for role in ROLES:
                (root / "bin" / role).symlink_to(f"../current/bin/{role}")
            (root / "current").symlink_to(f"versions/{identity}")
            write_file(root / ".layout", LAYOUT, 0o444)
            for parent in (root / "versions", root / "bin", root):
                sync_directory(parent)
            publish(root, prefix)
        return read_manifest(raw)["version"]
    active_slot(prefix)
    path = prefix / "versions" / identity
    if not os.path.lexists(path):
        with TemporaryDirectory(dir=prefix / "versions", prefix=".slot-") as directory:
            staged = Path(directory) / "root"
            staged.mkdir(mode=0o700)
            write_slot(staged, identity, raw, files)
            publish(staged, path)
    return activate(prefix, identity)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prefix", type=Path, required=True)
    commands = parser.add_subparsers(dest="action", required=True)
    provision = commands.add_parser("install")
    provision.add_argument("archive", type=Path)
    provision.add_argument("--sha256", required=True)
    select = commands.add_parser("activate")
    select.add_argument("--sha256", required=True)
    args = parser.parse_args()
    try:
        if not DIGEST.fullmatch(args.sha256):
            raise ValueError("expected an exact lowercase archive SHA-256")
        host_target()
        prefix = args.prefix.absolute()
        if prefix.parent.resolve() != prefix.parent or prefix.name in (".", "..", ""):
            raise ValueError("installation prefix must have a canonical parent")
        owned_directory(prefix.parent)
        with lock_installation(prefix):
            version = install(prefix, args.archive, args.sha256) if args.action == "install" else activate(prefix, args.sha256)
        print(json.dumps({"archive_sha256": args.sha256, "preview_version": version}, sort_keys=True))
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"desktop preview installation failed: {error}\n")


if __name__ == "__main__":
    main()
