#!/usr/bin/env python3
"""Verify desktop preview archives or install them at a private desktop prefix."""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import ctypes
from functools import partial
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
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile
from zlib import error as CompressionError

PACKAGER = runpy.run_path(str(Path(__file__).with_name("package-typescript-preview.py")))
ROLES = PACKAGER["ROLES"]
MIB = 1024 * 1024
DIGEST = re.compile(r"[a-f0-9]{64}")
WINDOWS_TARGET = PACKAGER["WINDOWS_TARGET"]
WINDOWS_DISPATCHER = PACKAGER["WINDOWS_DISPATCHER"]
WINDOWS_OAUTH_LAUNCHER = PACKAGER["WINDOWS_OAUTH_LAUNCHER"]
WINDOWS_EXPORT_LAUNCHER = PACKAGER["WINDOWS_EXPORT_LAUNCHER"]
WINDOWS_EXPORT_ENTRY = PACKAGER["WINDOWS_EXPORT_ENTRY"]
WINDOWS_OAUTH_ENTRY = PACKAGER["WINDOWS_OAUTH_ENTRY"]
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
    if name in ("manifest.json", WINDOWS_EXPORT_LAUNCHER):
        return 2 * MIB
    return 256 * MIB if name in ("runtime/node", "runtime/node.exe") else 16 * MIB


def runtime_path(target: str) -> str:
    return "runtime/node.exe" if target == WINDOWS_TARGET else "runtime/node"


def valid_payload(name: str, executable_names: set[str]) -> bool:
    if name in executable_names or name in {"licenses/node.LICENSE", "licenses/healthmd.LICENSE",
                                            "preview/package.json", "preview/README.md"}:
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


def unique_fields(pairs: list[tuple[str, object]]) -> dict:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate JSON field")
    return fields


def executable_names(target: str, has_launcher: bool, has_dispatcher: bool, has_oauth: bool = False,
                     has_export: bool = False) -> set[str]:
    names = {runtime_path(target), *PACKAGER["executable_paths"](target, has_launcher).values()}
    if has_dispatcher:
        names.add(WINDOWS_DISPATCHER)
    if has_oauth:
        names.add(WINDOWS_OAUTH_LAUNCHER)
    if has_export:
        names.add(WINDOWS_EXPORT_LAUNCHER)
    return names


def read_manifest(raw: bytes, target: str, launcher_digest: str | None = None,
                  dispatcher_digest: str | None = None, oauth_digest: str | None = None,
                  export_digest: str | None = None) -> dict:
    manifest = json.loads(raw, object_pairs_hook=unique_fields)
    if (not isinstance(manifest, dict) or manifest.get("schema") != "healthmd.desktop_preview/v1"
            or manifest.get("target") != target or manifest.get("roles") != ROLES
            or not isinstance(manifest.get("preview_archive_sha256"), str)
            or not DIGEST.fullmatch(manifest["preview_archive_sha256"])):
        raise ValueError("preview manifest does not match the target or roles")
    runtime = PACKAGER["RUNTIMES"][target]
    if manifest.get("runtime") != {"version": PACKAGER["NODE_VERSION"], "archive_sha256": runtime[2]}:
        raise ValueError("preview manifest does not match the pinned runtime")
    if manifest.get("windows_launcher_sha256") != launcher_digest:
        raise ValueError("preview manifest does not match the pinned Windows launcher")
    if manifest.get("windows_dispatcher_sha256") != dispatcher_digest:
        raise ValueError("preview manifest does not match the pinned Windows dispatcher")
    if (manifest.get("windows_oauth_launcher_sha256") != oauth_digest
            or oauth_digest is not None and (target != WINDOWS_TARGET or dispatcher_digest is None
                                              or oauth_digest in (launcher_digest, dispatcher_digest))):
        raise ValueError("preview manifest does not match the pinned Windows OAuth launcher")
    if (manifest.get("windows_export_launcher_sha256") != export_digest
            or export_digest is not None and (target != WINDOWS_TARGET or dispatcher_digest is None
                                                or export_digest in (launcher_digest, dispatcher_digest, oauth_digest))):
        raise ValueError("preview manifest does not match the pinned Windows export launcher")
    files = manifest.get("files")
    executables = executable_names(target, launcher_digest is not None, dispatcher_digest is not None,
                                   oauth_digest is not None, export_digest is not None)
    required = {*executables, "preview/package.json", "licenses/node.LICENSE", "licenses/healthmd.LICENSE",
                *(f"preview/{entry}" for entry in ROLES.values())}
    if oauth_digest is not None:
        required.add(f"preview/{WINDOWS_OAUTH_ENTRY}")
    if export_digest is not None:
        required.add(f"preview/{WINDOWS_EXPORT_ENTRY}")
    if (not isinstance(files, dict) or not required.issubset(files) or len(files) > 1030
            or not isinstance(manifest.get("version"), str)
            or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", manifest["version"])):
        raise ValueError("incomplete preview manifest")
    seen = set()
    spellings = {}
    total = 0
    for name, item in files.items():
        if (not valid_payload(name, executables) or name.lower() in seen or not isinstance(item, dict)
                or set(item) != {"mode", "bytes", "sha256"}
                or type(item["mode"]) is not int or item["mode"] != (0o755 if name in executables else 0o644)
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


def verify_member(name: str, data: bytes, entry: dict, version: str, target: str,
                  windows_launcher: bytes | None = None, windows_dispatcher: bytes | None = None,
                  windows_oauth_launcher: bytes | None = None, windows_export_launcher: bytes | None = None) -> None:
    if len(data) != entry["bytes"] or sha256(data).hexdigest() != entry["sha256"]:
        raise ValueError(f"preview member did not match the manifest: {name}")
    for role, executable in PACKAGER["executable_paths"](target, windows_launcher is not None).items():
        if name != executable:
            continue
        expected = (windows_launcher if windows_launcher is not None
                    else PACKAGER["launcher"](ROLES[role], target == WINDOWS_TARGET))
        if data != expected:
            raise ValueError("unexpected preview launcher bytes")
    if name == runtime_path(target):
        PACKAGER["check_image"](data, PACKAGER["RUNTIMES"][target][0])
    if name == WINDOWS_DISPATCHER and data != windows_dispatcher:
        raise ValueError("unexpected Windows dispatcher bytes")
    if name == WINDOWS_OAUTH_LAUNCHER and data != windows_oauth_launcher:
        raise ValueError("unexpected Windows OAuth launcher bytes")
    if name == WINDOWS_EXPORT_LAUNCHER and data != windows_export_launcher:
        raise ValueError("unexpected Windows export launcher bytes")
    if name == "preview/package.json":
        metadata = json.loads(data, object_pairs_hook=unique_fields)
        if (not isinstance(metadata, dict) or metadata.get("name") != "@healthmd/typescript-preview"
                or metadata.get("version") != version or metadata.get("private") is not True
                or metadata.get("type") != "module" or metadata.get("bin") != ROLES):
            raise ValueError("preview package does not match the selected manifest")


def archive_members(data: bytes, windows: bool):
    if windows:
        with ZipFile(BytesIO(data)) as archive:
            for item in archive.infolist():
                mode = item.external_attr >> 16
                regular = (item.filename == item.orig_filename and not item.is_dir() and stat.S_ISREG(mode)
                           and item.compress_type == ZIP_DEFLATED and not item.flag_bits & 1)
                yield item.filename, regular, item.file_size, stat.S_IMODE(mode), partial(archive.open, item)
    else:
        with tarfile.open(fileobj=BytesIO(data), mode="r:gz") as archive:
            for item in archive:
                regular = item.type in (tarfile.REGTYPE, tarfile.AREGTYPE)
                yield item.name, regular, item.size, item.mode, partial(archive.extractfile, item)


def checked_archive(data: bytes, target: str, windows_launcher: bytes | None = None,
                    windows_dispatcher: bytes | None = None, windows_oauth_launcher: bytes | None = None,
                    windows_export_launcher: bytes | None = None
                    ) -> tuple[bytes, dict, dict[str, tuple[int, bytes]]]:
    if windows_dispatcher is not None and (target != WINDOWS_TARGET or windows_launcher is None):
        raise ValueError("Windows dispatcher requires native launcher inputs")
    if windows_dispatcher is not None and windows_dispatcher == windows_launcher:
        raise ValueError("Windows dispatcher requires the installed build variant")
    contents = {}
    total = 0
    executables = executable_names(target, windows_launcher is not None, windows_dispatcher is not None,
                                   windows_oauth_launcher is not None, windows_export_launcher is not None)
    for name, regular, size, mode, open_member in archive_members(data, target == WINDOWS_TARGET):
        if (not regular or name in contents or len(contents) >= 1031
                or (name != "manifest.json" and not valid_payload(name, executables))
                or not 0 <= size <= file_limit(name)):
            raise ValueError("unexpected preview archive entry")
        total += size
        if total > 322 * MIB:
            raise ValueError("preview archive exceeds its payload bound")
        with open_member() as stream:
            contents[name] = (mode, stream.read(size + 1))
        if len(contents[name][1]) != size:
            raise ValueError("preview member size differs from archive header")
    manifest_mode, raw = contents.pop("manifest.json", (0, b""))
    if manifest_mode != 0o644:
        raise ValueError("missing or invalid archive manifest")
    launcher_digest = sha256(windows_launcher).hexdigest() if windows_launcher is not None else None
    dispatcher_digest = sha256(windows_dispatcher).hexdigest() if windows_dispatcher is not None else None
    oauth_digest = sha256(windows_oauth_launcher).hexdigest() if windows_oauth_launcher is not None else None
    export_digest = sha256(windows_export_launcher).hexdigest() if windows_export_launcher is not None else None
    manifest = read_manifest(raw, target, launcher_digest, dispatcher_digest, oauth_digest, export_digest)
    if contents.keys() != manifest["files"].keys():
        raise ValueError("archive and manifest inventories differ")
    for name, (mode, data) in contents.items():
        record = manifest["files"][name]
        if mode != record["mode"]:
            raise ValueError("archive mode does not match the manifest")
        verify_member(name, data, record, manifest["version"], target,
                      windows_launcher, windows_dispatcher, windows_oauth_launcher, windows_export_launcher)
    return raw, manifest, contents


def verify_archive(args: argparse.Namespace) -> dict:
    launcher = PACKAGER["read_windows_executable"](args.target, args.windows_launcher, args.windows_launcher_sha256)
    dispatcher = PACKAGER["read_windows_executable"](args.target, args.windows_dispatcher, args.windows_dispatcher_sha256)
    oauth = PACKAGER["read_windows_executable"](args.target, args.windows_oauth_launcher, args.windows_oauth_launcher_sha256)
    export = PACKAGER["read_windows_executable"](args.target, args.windows_export_launcher, args.windows_export_launcher_sha256)
    data = PACKAGER["bounded_input"](args.archive, 128 * MIB, args.sha256)
    raw, manifest, files = checked_archive(data, args.target, launcher, dispatcher, oauth, export)
    runtime, extension, digest = PACKAGER["RUNTIMES"][args.target]
    upstream = PACKAGER["bounded_input"](args.node_archive, 128 * MIB, digest)
    image, license_bytes = PACKAGER["unpack_runtime"](upstream, runtime, extension)
    if files[runtime_path(args.target)][1] != image or files["licenses/node.LICENSE"][1] != license_bytes:
        raise ValueError("bundled runtime or license differs from the pinned Node archive")
    preview = PACKAGER["bounded_input"](args.preview_archive, 8 * MIB, args.preview_sha256)
    version, package_files = PACKAGER["unpack_preview"](preview)
    bundled = {name.removeprefix("preview/"): contents for name, (_, contents) in files.items()
               if name.startswith("preview/")}
    if (manifest["preview_archive_sha256"] != args.preview_sha256 or manifest["version"] != version
            or bundled != package_files):
        raise ValueError("bundled preview differs from the pinned npm archive")
    if files["licenses/healthmd.LICENSE"][1] != (Path(__file__).resolve().parents[1] / "LICENSE").read_bytes():
        raise ValueError("bundled Health.md license differs from the source checkout")
    return {"archive_sha256": args.sha256, "manifest_sha256": sha256(raw).hexdigest(),
            "target": args.target, "preview_version": version, "members": len(files)}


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


def verify_slot(path: Path, identity: str, *, manifest_sha256: str) -> dict:
    owned_directory(path)
    raw = read_regular(path / "manifest.json", file_limit("manifest.json"))
    digest = sha256(raw).hexdigest()
    if digest != manifest_sha256:
        raise ValueError("retained preview manifest differs from the pinned archive")
    attestation = (identity + "\n" + digest + "\n").encode()
    if read_regular(path / ".archive", 130) != attestation:
        raise ValueError("installed preview slot identity does not match")
    target = host_target()
    manifest = read_manifest(raw, target)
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
            verify_member(relative, read_regular(item, file_limit(relative)), record, manifest["version"], target)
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


def require_active_slot(current: str | None, expected: str | None) -> None:
    if expected is not None and current != expected:
        raise ValueError("active preview slot differs from the requested current SHA-256")


def activate(prefix: Path, identity: str, *, manifest_sha256: str, if_current_sha256: str | None = None) -> str:
    require_active_slot(active_slot(prefix), if_current_sha256)
    manifest = verify_slot(prefix / "versions" / identity, identity, manifest_sha256=manifest_sha256)
    # An interrupted publication can leave an exact slot or prefix visible before its parent was flushed.
    sync_directory(prefix / "versions")
    sync_directory(prefix.parent)
    with TemporaryDirectory(dir=prefix, prefix=".select-") as directory:
        selector = Path(directory) / "current"
        selector.symlink_to(f"versions/{identity}")
        sync_directory(selector.parent)
        os.replace(selector, prefix / "current")
    sync_directory(prefix)
    return manifest["version"]


def install(prefix: Path, archive: Path, identity: str, *, if_current_sha256: str | None = None) -> str:
    target = host_target()
    archive_data = read_regular(archive, 128 * MIB)
    if sha256(archive_data).hexdigest() != identity:
        raise ValueError("preview archive does not match the requested SHA-256")
    raw, manifest, files = checked_archive(archive_data, target)
    manifest_sha256 = sha256(raw).hexdigest()
    if not os.path.lexists(prefix):
        require_active_slot(None, if_current_sha256)
        with TemporaryDirectory(dir=prefix.parent, prefix=".preview-install-") as directory:
            root = Path(directory)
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
            require_active_slot(active_slot(root), identity)
            verify_slot(slot, identity, manifest_sha256=manifest_sha256)
            publish(root, prefix)
        return manifest["version"]
    require_active_slot(active_slot(prefix), if_current_sha256)
    path = prefix / "versions" / identity
    if not os.path.lexists(path):
        # A terminated writer can leave this directory behind. Keep it outside the retained slots.
        with TemporaryDirectory(dir=prefix, prefix=".slot-") as directory:
            staged = Path(directory)
            write_slot(staged, identity, raw, files)
            verify_slot(staged, identity, manifest_sha256=manifest_sha256)
            publish(staged, path)
    return activate(prefix, identity, manifest_sha256=manifest_sha256, if_current_sha256=if_current_sha256)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prefix", type=Path)
    commands = parser.add_subparsers(dest="action", required=True)
    provision = commands.add_parser("install")
    provision.add_argument("archive", type=Path)
    provision.add_argument("--sha256", required=True)
    select = commands.add_parser("activate")
    select.add_argument("--sha256", required=True)
    select.add_argument("--manifest-sha256", required=True, help="Expected manifest digest from archive verification")
    for action in (provision, select):
        action.add_argument("--if-current-sha256", help="Refuse to change a different active archive")
    verify = commands.add_parser("verify")
    verify.add_argument("archive", type=Path)
    verify.add_argument("--sha256", required=True)
    verify.add_argument("--target", choices=PACKAGER["RUNTIMES"], required=True)
    verify.add_argument("--node-archive", type=Path, required=True)
    verify.add_argument("--preview-archive", type=Path, required=True)
    verify.add_argument("--preview-sha256", required=True)
    for archive_command in (provision, verify):
        archive_command.add_argument("--windows-launcher", type=Path)
        archive_command.add_argument("--windows-launcher-sha256")
        archive_command.add_argument("--windows-dispatcher", type=Path)
        archive_command.add_argument("--windows-oauth-launcher", type=Path)
        archive_command.add_argument("--windows-oauth-launcher-sha256")
        archive_command.add_argument("--windows-export-launcher", type=Path)
        archive_command.add_argument("--windows-export-launcher-sha256")
    for action in (provision, select, verify):
        action.add_argument("--windows-dispatcher-sha256")
    args = parser.parse_args()
    if args.action == "verify" and args.prefix is not None:
        parser.error("verify does not use an installation prefix")
    if args.action != "verify" and args.prefix is None:
        parser.error("install and activate require --prefix")
    try:
        if not DIGEST.fullmatch(args.sha256):
            raise ValueError("expected an exact lowercase archive SHA-256")
        if args.action == "activate" and not DIGEST.fullmatch(args.manifest_sha256):
            raise ValueError("expected an exact lowercase manifest SHA-256")
        if args.action == "verify":
            if not DIGEST.fullmatch(args.preview_sha256):
                raise ValueError("expected an exact lowercase preview SHA-256")
            print(json.dumps(verify_archive(args), sort_keys=True))
            return
        if args.if_current_sha256 is not None and not DIGEST.fullmatch(args.if_current_sha256):
            raise ValueError("expected an exact lowercase current archive SHA-256")
        prefix = args.prefix.absolute()
        if prefix.parent.resolve() != prefix.parent or prefix.name in (".", "..", ""):
            raise ValueError("installation prefix must have a canonical parent")
        if platform.system() == "Windows":
            from windows_preview_install import run_windows
            args.prefix = prefix
            version = run_windows(args)
        else:
            if any(value is not None for name, value in vars(args).items() if name.startswith("windows_")):
                raise ValueError("Windows executable inputs require a Windows installation host")
            host_target()
            owned_directory(prefix.parent)
            with lock_installation(prefix):
                if args.action == "install":
                    version = install(prefix, args.archive, args.sha256, if_current_sha256=args.if_current_sha256)
                else:
                    version = activate(prefix, args.sha256, manifest_sha256=args.manifest_sha256,
                                       if_current_sha256=args.if_current_sha256)
        print(json.dumps({"archive_sha256": args.sha256, "preview_version": version}, sort_keys=True))
    except (OSError, ValueError, EOFError, tarfile.TarError, BadZipFile, CompressionError) as error:
        parser.exit(1, f"desktop preview {args.action} failed: {error}\n")


if __name__ == "__main__":
    main()
