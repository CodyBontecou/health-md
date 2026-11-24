#!/usr/bin/env python3
"""Assemble the private desktop preview with the pinned Node runtime, offline."""

from __future__ import annotations

import argparse
import gzip
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import struct
import tarfile
from tempfile import NamedTemporaryFile
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo

NODE_VERSION = "26.13.0"
# Node.js release SHASUMS256 signed by C82FA3AE1CBEDC6BE46B9360C43CEC45C17AB93C.
RUNTIMES = {
    "aarch64-apple-darwin": ("darwin-arm64", "tar.gz", "d38bd5e5a2ddce6bbb5ce45e46e208337da4d51fffe611e567fd32073d6439f6"),
    "x86_64-apple-darwin": ("darwin-x64", "tar.gz", "525c9b29bb0263d687de60a4cec0e2a6db876a8eb032369e5795eca71e7c358e"),
    "aarch64-unknown-linux-gnu": ("linux-arm64", "tar.xz", "406fe3fbde1c054adff8b297c16fdb5af6659db327c1ac8acd46b56ef1af9a92"),
    "x86_64-unknown-linux-gnu": ("linux-x64", "tar.xz", "d28a96af6c38596f6d9d97c0ee531c13d238d757742387d1928de822d959e997"),
    "x86_64-pc-windows-msvc": ("win-x64", "zip", "dcc60d59a0746999f99064a01c020445d54d84228c691cdbf25b49ac3b59150a"),
}
ROLES = {"healthmd-js-preview": "dist/desktop/main.js", "healthmd-mcp-js-preview": "dist/desktop/mcp-launcher-main.js"}
WINDOWS_TARGET = "x86_64-pc-windows-msvc"
WINDOWS_DISPATCHER = "install/dispatcher.exe"
WINDOWS_OAUTH_LAUNCHER = "install/oauth-launcher.exe"
WINDOWS_EXPORT_LAUNCHER = "install/export-launcher.exe"
WINDOWS_EXPORT_ENTRY = "dist/desktop/internal/private-export-result-runner.mjs"
WINDOWS_OAUTH_ENTRY = "dist/desktop/internal/private-oauth-http-main.mjs"
MIB = 1024 * 1024
PREVIEW_FILE_TYPES = frozenset((".js", ".mjs", ".ts", ".json", ".md"))
PORTABLE_COMPONENT = re.compile(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*")
RESERVED = re.compile(r"(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)", re.IGNORECASE)


def bounded_input(path: Path, size: int, expected: str) -> bytes:
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    if len(data) > size or sha256(data).hexdigest() != expected:
        raise ValueError(f"input does not match its pinned SHA-256: {path.name}")
    return data


def read_windows_executable(target: str, path: Path | None, digest: str | None) -> bytes | None:
    if path is None and digest is None:
        return None
    if target != WINDOWS_TARGET or path is None or digest is None:
        raise ValueError("native Windows executable requires a Windows target, file, and SHA-256")
    data = bounded_input(path, 2 * MIB, digest)
    check_image(data, "win-x64")
    return data


def executable_paths(target: str, native_windows: bool = False) -> dict[str, str]:
    extension = (".exe" if native_windows else ".cmd") if target == WINDOWS_TARGET else ""
    return {role: f"bin/{role}{extension}" for role in ROLES}


def check_image(data: bytes, platform: str) -> None:
    arm = platform.endswith("arm64")
    if platform.startswith("darwin-"):
        expected_cpu = 0x0100000C if arm else 0x01000007
        valid = len(data) >= 32 and struct.unpack_from("<II", data) == (0xFEEDFACF, expected_cpu)
        valid = valid and struct.unpack_from("<I", data, 12)[0] == 2
    elif platform.startswith("linux-"):
        expected_machine = 183 if arm else 62
        valid = len(data) >= 64 and data[:7] == b"\x7fELF\x02\x01\x01"
        valid = valid and struct.unpack_from("<H", data, 16)[0] in (2, 3)
        valid = valid and struct.unpack_from("<H", data, 18)[0] == expected_machine
    else:
        offset = struct.unpack_from("<I", data, 60)[0] if len(data) >= 64 else 0
        valid = data.startswith(b"MZ") and 64 <= offset <= len(data) - 26
        valid = valid and data[offset:offset + 6] == b"PE\0\0\x64\x86"
        valid = valid and data[offset + 24:offset + 26] == b"\x0b\x02"
    if not valid:
        raise ValueError(f"Node runtime image does not match {platform}")


def unpack_runtime(data: bytes, platform: str, extension: str) -> tuple[bytes, bytes]:
    base = f"node-v{NODE_VERSION}-{platform}"
    if extension == "zip":
        with ZipFile(BytesIO(data)) as archive:
            name = f"{base}/node.exe"
            license_name = f"{base}/LICENSE"
            selected = [entry for entry in archive.infolist() if entry.filename in (name, license_name)]
            if {entry.filename for entry in selected} != {name, license_name} or len(selected) != 2:
                raise ValueError("ambiguous ZIP runtime members")
            for entry in selected:
                maximum = 2 * MIB if entry.filename == license_name else 256 * MIB
                kind = stat.S_IFMT(entry.external_attr >> 16)
                if entry.is_dir() or kind not in (0, stat.S_IFREG) or not 0 < entry.file_size <= maximum:
                    raise ValueError("invalid ZIP runtime member")
            image, license_bytes = archive.read(name), archive.read(license_name)
    else:
        wanted = {f"{base}/bin/node": 256 * MIB, f"{base}/LICENSE": 2 * MIB}
        found = {}
        compression = "gz" if extension == "tar.gz" else "xz"
        with tarfile.open(fileobj=BytesIO(data), mode=f"r:{compression}") as archive:
            for member in archive:
                if member.name not in wanted:
                    continue
                if member.name in found or not member.isfile() or not 0 < member.size <= wanted[member.name]:
                    raise ValueError("invalid tar runtime member")
                with archive.extractfile(member) as stream:
                    found[member.name] = stream.read()
        if found.keys() != wanted.keys():
            raise ValueError("missing tar runtime member")
        image, license_bytes = found[f"{base}/bin/node"], found[f"{base}/LICENSE"]
    check_image(image, platform)
    return image, license_bytes


def unpack_preview(data: bytes) -> tuple[str, dict[str, bytes]]:
    files: dict[str, bytes] = {}
    spellings: dict[str, str] = {}
    total = 0
    with tarfile.open(fileobj=BytesIO(data), mode="r:gz") as archive:
        for member in archive:
            parts = member.name.split("/")
            if not member.isfile() or parts[0] != "package" or len(parts) < 2 or len(files) >= 1024:
                raise ValueError("invalid preview archive entry")
            relative = parts[1:]
            name = "/".join(relative)
            if len(name) > 240 or not 0 <= member.size <= 16 * MIB or any(
                not PORTABLE_COMPONENT.fullmatch(part) or part.endswith(".") or RESERVED.match(part)
                for part in relative
            ):
                raise ValueError("invalid preview archive path or size")
            if name not in ("package.json", "README.md") and (
                relative[0] != "dist" or PurePosixPath(name).suffix not in PREVIEW_FILE_TYPES
            ):
                raise ValueError("unexpected preview file")
            for end in range(1, len(relative) + 1):
                prefix = "/".join(relative[:end])
                if spellings.setdefault(prefix.lower(), prefix) != prefix:
                    raise ValueError("ambiguous preview archive path")
            if name in files:
                raise ValueError("duplicate preview archive member")
            total += member.size
            if total > 64 * MIB:
                raise ValueError("preview expands beyond its bound")
            with archive.extractfile(member) as stream:
                files[name] = stream.read()
    if any(
        str(parent) in files for name in files for parent in PurePosixPath(name).parents
    ):
        raise ValueError("preview archive uses a file as a directory")
    package = json.loads(files.get("package.json", b"null"))
    if (not isinstance(package, dict) or package.get("name") != "@healthmd/typescript-preview"
            or package.get("private") is not True or package.get("type") != "module"
            or package.get("bin") != ROLES
            or any(package.get(field) for field in ("dependencies", "optionalDependencies", "peerDependencies"))):
        raise ValueError("unexpected preview package contract")
    version = package.get("version")
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("invalid preview version")
    if any(not files.get(entry, b"").startswith(b"#!/usr/bin/env node\n") for entry in ROLES.values()):
        raise ValueError("missing preview executable")
    return version, files


def launcher(entry: str, windows: bool) -> bytes:
    if windows:
        path = entry.replace("/", "\\")
        return (
            "@echo off\r\nsetlocal\r\n"
            "set \"NODE_OPTIONS=\"\r\nset \"NODE_PATH=\"\r\nset \"NODE_V8_COVERAGE=\"\r\n"
            "set \"NODE_COMPILE_CACHE=\"\r\n"
            f'\"%~dp0..\\runtime\\node.exe\" \"%~dp0..\\preview\\{path}\" %*\r\nexit /b %ERRORLEVEL%\r\n'
        ).encode()
    return f"""#!/bin/sh
set -eu
unset NODE_OPTIONS NODE_PATH NODE_V8_COVERAGE NODE_COMPILE_CACHE
launcher=$0
case "$launcher" in /*) ;; *) launcher=$PWD/$launcher ;; esac
links=0
while [ -L "$launcher" ]; do
    [ "$links" -lt 16 ] || exit 1
    links=$((links + 1))
    target=$(/usr/bin/readlink "$launcher")
    case "$target" in /*) launcher=$target ;; *) launcher=${{launcher%/*}}/$target ;; esac
done
root=$(CDPATH= cd -P "${{launcher%/*}}/.." && pwd -P)
exec "$root/runtime/node" "$root/preview/{entry}" "$@"
""".encode()


def write_distribution(output: Path, files: dict[str, tuple[int, bytes]], windows: bool) -> None:
    temporary = NamedTemporaryFile(dir=output.parent, prefix=".healthmd-preview-", delete=False)
    try:
        with temporary:
            if windows:
                with ZipFile(temporary, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
                    for name, (mode, data) in sorted(files.items()):
                        item = ZipInfo(name)
                        item.create_system = 3
                        item.external_attr = (stat.S_IFREG | mode) << 16
                        archive.writestr(item, data, ZIP_DEFLATED, compresslevel=6)
            else:
                with gzip.GzipFile(filename="", fileobj=temporary, mode="wb", mtime=0) as compressed:
                    with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as archive:
                        for name, (mode, data) in sorted(files.items()):
                            item = tarfile.TarInfo(name)
                            item.size, item.mode = len(data), mode
                            archive.addfile(item, BytesIO(data))
        os.link(temporary.name, output)
    finally:
        Path(temporary.name).unlink()


def package(target: str, upstream: Path, preview: Path, preview_sha: str, output: Path,
            windows_launcher: bytes | None = None, windows_dispatcher: bytes | None = None,
            windows_oauth_launcher: bytes | None = None, windows_export_launcher: bytes | None = None) -> None:
    platform, extension, runtime_sha = RUNTIMES[target]
    windows = extension == "zip"
    if windows_launcher is not None and not windows:
        raise ValueError("native Windows launcher requires a Windows target")
    if windows_dispatcher is not None and windows_launcher is None:
        raise ValueError("Windows dispatcher requires native launcher inputs")
    if windows_dispatcher is not None and windows_dispatcher == windows_launcher:
        raise ValueError("Windows dispatcher requires the installed build variant")
    if windows_oauth_launcher is not None and (
            windows_dispatcher is None or windows_oauth_launcher in (windows_launcher, windows_dispatcher)):
        raise ValueError("Windows OAuth launcher requires a distinct installed-slot executable")
    if windows_export_launcher is not None and (
            not windows or windows_dispatcher is None
            or windows_export_launcher in (windows_launcher, windows_dispatcher, windows_oauth_launcher)):
        raise ValueError("Windows export launcher requires a distinct installed-slot executable")
    if not output.name.endswith(".zip" if windows else ".tar.gz"):
        raise ValueError("output extension does not match the selected target")
    if os.path.lexists(output):
        raise FileExistsError(output)
    node, license_bytes = unpack_runtime(bounded_input(upstream, 128 * MIB, runtime_sha), platform, extension)
    version, workspace = unpack_preview(bounded_input(preview, 8 * MIB, preview_sha))
    if windows_oauth_launcher is not None and WINDOWS_OAUTH_ENTRY not in workspace:
        raise ValueError("missing protected OAuth preview entry")
    if windows_export_launcher is not None and WINDOWS_EXPORT_ENTRY not in workspace:
        raise ValueError("missing protected export result entry")
    files = {f"preview/{path}": (0o644, data) for path, data in workspace.items()}
    for role, path in executable_paths(target, windows_launcher is not None).items():
        files[path] = (0o755, windows_launcher if windows_launcher is not None else launcher(ROLES[role], windows))
    files["runtime/node.exe" if windows else "runtime/node"] = (0o755, node)
    files["licenses/node.LICENSE"] = (0o644, license_bytes)
    files["licenses/healthmd.LICENSE"] = (0o644, (Path(__file__).resolve().parents[1] / "LICENSE").read_bytes())
    if windows_dispatcher is not None:
        files[WINDOWS_DISPATCHER] = (0o755, windows_dispatcher)
    if windows_oauth_launcher is not None:
        files[WINDOWS_OAUTH_LAUNCHER] = (0o755, windows_oauth_launcher)
    if windows_export_launcher is not None:
        files[WINDOWS_EXPORT_LAUNCHER] = (0o755, windows_export_launcher)
    manifest = {
        "schema": "healthmd.desktop_preview/v1", "target": target, "version": version,
        "runtime": {"version": NODE_VERSION, "archive_sha256": runtime_sha},
        "preview_archive_sha256": preview_sha,
        "roles": ROLES,
        "files": {path: {"bytes": len(raw), "sha256": sha256(raw).hexdigest(), "mode": mode}
                  for path, (mode, raw) in sorted(files.items())},
    }
    if windows_launcher is not None:
        manifest["windows_launcher_sha256"] = sha256(windows_launcher).hexdigest()
    if windows_dispatcher is not None:
        manifest["windows_dispatcher_sha256"] = manifest["files"][WINDOWS_DISPATCHER]["sha256"]
    if windows_oauth_launcher is not None:
        manifest["windows_oauth_launcher_sha256"] = manifest["files"][WINDOWS_OAUTH_LAUNCHER]["sha256"]
    if windows_export_launcher is not None:
        manifest["windows_export_launcher_sha256"] = manifest["files"][WINDOWS_EXPORT_LAUNCHER]["sha256"]
    files["manifest.json"] = (0o644, (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode())
    write_distribution(output, files, windows)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=RUNTIMES, required=True)
    parser.add_argument("--node-archive", type=Path, required=True)
    parser.add_argument("--preview-archive", type=Path, required=True)
    parser.add_argument("--preview-sha256", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--windows-launcher", type=Path)
    parser.add_argument("--windows-launcher-sha256")
    parser.add_argument("--windows-dispatcher", type=Path)
    parser.add_argument("--windows-dispatcher-sha256")
    parser.add_argument("--windows-oauth-launcher", type=Path)
    parser.add_argument("--windows-oauth-launcher-sha256")
    parser.add_argument("--windows-export-launcher", type=Path)
    parser.add_argument("--windows-export-launcher-sha256")
    args = parser.parse_args()
    try:
        native = read_windows_executable(args.target, args.windows_launcher, args.windows_launcher_sha256)
        dispatcher = read_windows_executable(args.target, args.windows_dispatcher, args.windows_dispatcher_sha256)
        oauth = read_windows_executable(args.target, args.windows_oauth_launcher, args.windows_oauth_launcher_sha256)
        export = read_windows_executable(args.target, args.windows_export_launcher, args.windows_export_launcher_sha256)
        package(args.target, args.node_archive, args.preview_archive, args.preview_sha256, args.output,
                native, dispatcher, oauth, export)
    except (OSError, ValueError, tarfile.TarError, BadZipFile) as error:
        parser.exit(1, f"desktop preview packaging failed: {error}\n")


if __name__ == "__main__":
    main()
