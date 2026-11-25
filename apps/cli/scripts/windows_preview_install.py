"""Private Windows preview installation with retained content-addressed slots."""

from __future__ import annotations

from contextlib import contextmanager
import ctypes
from ctypes import wintypes as win
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import stat
import struct
from tempfile import TemporaryDirectory
import time

INSTALLER = runpy.run_path(str(Path(__file__).with_name("install-typescript-preview.py")))
PACKAGER = INSTALLER["PACKAGER"]
TARGET = PACKAGER["WINDOWS_TARGET"]
DISPATCHER = PACKAGER["WINDOWS_DISPATCHER"]
OAUTH_LAUNCHER = PACKAGER["WINDOWS_OAUTH_LAUNCHER"]
EXPORT_LAUNCHER = PACKAGER["WINDOWS_EXPORT_LAUNCHER"]
ROLE_PATHS = PACKAGER["executable_paths"](TARGET, True)
LAYOUT = b"healthmd.desktop_preview_windows/v1\n"
REPARSE_POINT = 0x400
ACL_WRITE = 0x500D0156  # generic write/all, delete, change ACL/owner and file write rights
ACL_REPLACE_CHILD = 0x500D0140  # ancestor replacement, ACL changes, and reparse-related attributes
SYSTEM_OWNERS = {
    "S-1-5-18", "S-1-5-32-544",
    "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",  # TrustedInstaller
}


def function(library, name, result, *parameters):
    method = getattr(library, name)
    method.restype = result
    method.argtypes = parameters
    return method


def safe_entry(path: Path, is_directory: bool) -> os.stat_result:
    info = path.lstat()
    right_type = stat.S_ISDIR(info.st_mode) if is_directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1
    if not right_type or getattr(info, "st_file_attributes", 0) & REPARSE_POINT:
        raise ValueError(f"unexpected preview filesystem entry: {path.name}")
    return info


class WindowsFiles:
    """Check a local NTFS prefix and publish within its verified directory."""

    def __init__(self, parent: Path):
        self.kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        self.security = ctypes.WinDLL("advapi32", use_last_error=True)
        volume = parent.anchor
        drive = function(self.kernel, "GetDriveTypeW", win.UINT, win.LPCWSTR)
        volume_info = function(self.kernel, "GetVolumeInformationW", win.BOOL, win.LPCWSTR, win.LPWSTR, win.DWORD,
                               win.LPDWORD, win.LPDWORD, win.LPDWORD, win.LPWSTR, win.DWORD)
        filesystem = ctypes.create_unicode_buffer(32)
        if (len(volume) != 3 or volume[1:] != ":\\" or drive(volume) != 3
                or not volume_info(volume, None, 0, None, None, None, filesystem, len(filesystem))
                or filesystem.value != "NTFS"):
            raise ValueError("Windows preview installation requires a local fixed NTFS drive")
        self.owner = self.user_sid()
        for ancestor in reversed(parent.parents):
            safe_entry(ancestor, True)
            self.check_acl(ancestor, ACL_REPLACE_CHILD, inherited=False)
        self.directory(parent)

    def sid_string(self, sid: int) -> str:
        output = ctypes.c_void_p()
        convert = function(self.security, "ConvertSidToStringSidW", win.BOOL, ctypes.c_void_p,
                           ctypes.POINTER(ctypes.c_void_p))
        if not convert(sid, ctypes.byref(output)):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            return ctypes.wstring_at(output)
        finally:
            function(self.kernel, "LocalFree", ctypes.c_void_p, ctypes.c_void_p)(output)

    def user_sid(self) -> str:
        process = function(self.kernel, "GetCurrentProcess", win.HANDLE)()
        token = win.HANDLE()
        open_token = function(self.security, "OpenProcessToken", win.BOOL, win.HANDLE, win.DWORD,
                              ctypes.POINTER(win.HANDLE))
        if not open_token(process, 0x0008, ctypes.byref(token)):  # TOKEN_QUERY
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            info = function(self.security, "GetTokenInformation", win.BOOL, win.HANDLE, win.DWORD, ctypes.c_void_p,
                            win.DWORD, win.LPDWORD)
            size = win.DWORD()
            info(token, 1, None, 0, ctypes.byref(size))  # TokenUser
            if not 0 < size.value <= 65536:
                raise ValueError("could not determine Windows preview installer owner")
            buffer = ctypes.create_string_buffer(size.value)
            if not info(token, 1, buffer, len(buffer), ctypes.byref(size)):
                raise ctypes.WinError(ctypes.get_last_error())
            sid = ctypes.cast(buffer, ctypes.POINTER(ctypes.c_void_p))[0]
            return self.sid_string(sid)
        finally:
            function(self.kernel, "CloseHandle", win.BOOL, win.HANDLE)(token)

    def check_acl(self, path: Path, mask: int, inherited: bool) -> None:
        pointer = ctypes.POINTER(ctypes.c_void_p)
        get_security = function(self.security, "GetNamedSecurityInfoW", win.DWORD, win.LPCWSTR, win.DWORD,
                                win.DWORD, pointer, pointer, pointer, pointer, pointer)
        descriptor, owner_sid, dacl = (ctypes.c_void_p() for _ in range(3))
        result = get_security(str(path), 1, 5, ctypes.byref(owner_sid), None, ctypes.byref(dacl), None,
                              ctypes.byref(descriptor))  # SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL
        if result:
            raise ctypes.WinError(result)
        try:
            trusted = SYSTEM_OWNERS | {self.owner}
            if not owner_sid.value or self.sid_string(owner_sid.value) not in trusted or not dacl.value:
                raise ValueError(f"preview files require a trusted owner and a DACL: {path.name}")
            get_ace = function(self.security, "GetAce", win.BOOL, ctypes.c_void_p, win.DWORD, pointer)
            _, _, acl_size, count, _ = struct.unpack("<BBHHH", ctypes.string_at(dacl, 8))
            for index in range(count):
                ace = ctypes.c_void_p()
                if not get_ace(dacl, index, ctypes.byref(ace)):
                    raise ctypes.WinError(ctypes.get_last_error())
                kind, flags, size = struct.unpack("<BBH", ctypes.string_at(ace, 4))
                if kind == 1 or (flags & 0x08 and not inherited):  # deny or inherit-only
                    continue
                if kind != 0 or size < 16 or ace.value + size > dacl.value + acl_size:
                    raise ValueError(f"unsupported preview filesystem ACL: {path.name}")
                rights = struct.unpack("<I", ctypes.string_at(ace.value + 4, 4))[0]
                if rights & mask:
                    sid = self.sid_string(ace.value + 8)
                    if sid not in trusted and not (sid == "S-1-3-0" and flags & 0x08):
                        raise ValueError(f"preview filesystem grants write access to another principal: {path.name}")
        finally:
            function(self.kernel, "LocalFree", ctypes.c_void_p, ctypes.c_void_p)(descriptor)

    def directory(self, path: Path) -> None:
        safe_entry(path, True)
        self.check_acl(path, ACL_WRITE, inherited=True)

    def read(self, path: Path, bound: int) -> bytes:
        info = safe_entry(path, False)
        self.check_acl(path, ACL_WRITE, inherited=True)
        if not 0 <= info.st_size <= bound:
            raise ValueError(f"preview file exceeds its size bound: {path.name}")
        with path.open("rb") as file:
            contents = file.read(bound + 1)
        if len(contents) != info.st_size:
            raise ValueError(f"preview file changed size: {path.name}")
        return contents

    @contextmanager
    def lock(self, prefix: Path):
        import msvcrt
        path = prefix.parent / f".{prefix.name}.healthmd-preview.lock"

        def inspect() -> None:
            if safe_entry(path, False).st_size != 0:
                raise ValueError("unknown Windows preview installer lock")
            self.check_acl(path, ACL_WRITE, inherited=True)

        if os.path.lexists(path):
            inspect()
        with path.open("a+b") as stream:
            inspect()
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
            try:
                yield
            finally:
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)

    def move(self, source: Path, destination: Path, replace: bool = False) -> None:
        move = function(self.kernel, "MoveFileExW", win.BOOL, win.LPCWSTR, win.LPCWSTR, win.DWORD)
        flags = 8 | int(replace)  # write through, and replace only the active selector
        for attempt in range(10):
            if move(str(source), str(destination), flags):
                return
            error = ctypes.get_last_error()
            if error not in (32, 33) or attempt == 9:
                raise ctypes.WinError(error)
            time.sleep(0.05)


def write_file(path: Path, data: bytes) -> None:
    with path.open("xb") as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())


def selector(identity: str) -> bytes:
    if not INSTALLER["DIGEST"].fullmatch(identity):
        raise ValueError("expected an exact lowercase archive SHA-256")
    return identity.encode("ascii") + b"\n"


class InstalledPreview:
    def __init__(self, prefix: Path, filesystem: WindowsFiles, dispatcher_sha256: str):
        self.prefix = prefix
        self.filesystem = filesystem
        self.dispatcher_sha256 = dispatcher_sha256

    def check_layout(self, root: Path) -> str:
        for folder in (root, root / "versions", root / "bin"):
            self.filesystem.directory(folder)
        if self.filesystem.read(root / ".layout", 64) != LAYOUT:
            raise ValueError("unknown Windows preview layout")
        current = self.filesystem.read(root / "current", 65)
        identity = current.rstrip(b"\n").decode("ascii")
        if current != selector(identity):
            raise ValueError("invalid active Windows preview slot")
        names = {Path(path).name for path in ROLE_PATHS.values()}
        if set(os.listdir(root / "bin")) != names:
            raise ValueError("Windows preview command inventory changed")
        for path in ROLE_PATHS.values():
            if sha256(self.filesystem.read(root / path, 2 << 20)).hexdigest() != self.dispatcher_sha256:
                raise ValueError("installed Windows preview dispatcher changed")
        return identity

    def write_slot(self, path: Path, identity: str, raw: bytes, files: dict[str, tuple[int, bytes]]) -> None:
        path.mkdir(parents=True)
        write_file(path / "manifest.json", raw)
        write_file(path / ".archive", selector(identity) + selector(sha256(raw).hexdigest()))
        for name, (_, data) in files.items():
            item = path / name
            item.parent.mkdir(parents=True, exist_ok=True)
            write_file(item, data)

    def verify_slot(self, path: Path, identity: str, *, manifest_sha256: str) -> dict:
        self.filesystem.directory(path)
        raw = self.filesystem.read(path / "manifest.json", INSTALLER["file_limit"]("manifest.json"))
        digest = sha256(raw).hexdigest()
        if digest != manifest_sha256:
            raise ValueError("retained preview manifest differs from the pinned archive")
        binding = selector(identity) + selector(digest)
        if self.filesystem.read(path / ".archive", 130) != binding:
            raise ValueError("Windows preview slot identity changed")
        metadata = json.loads(raw, object_pairs_hook=INSTALLER["unique_fields"])
        if not isinstance(metadata, dict):
            raise ValueError("Windows preview slot manifest is invalid")
        for directory in (path / "bin", path / "install"):
            self.filesystem.directory(directory)
        native_role = self.filesystem.read(path / ROLE_PATHS["healthmd-js-preview"], 2 << 20)
        dispatcher = self.filesystem.read(path / DISPATCHER, 2 << 20)
        native_digest = sha256(native_role).hexdigest()
        if (sha256(dispatcher).hexdigest() != self.dispatcher_sha256 or dispatcher == native_role
                or metadata.get("windows_launcher_sha256") != native_digest):
            raise ValueError("retained slot launcher or dispatcher changed")
        oauth_digest = metadata.get("windows_oauth_launcher_sha256")
        oauth = None
        if oauth_digest is not None:
            if not isinstance(oauth_digest, str) or not INSTALLER["DIGEST"].fullmatch(oauth_digest):
                raise ValueError("invalid Windows OAuth launcher digest in the retained manifest")
            oauth = self.filesystem.read(path / OAUTH_LAUNCHER, 2 << 20)
            if sha256(oauth).hexdigest() != oauth_digest:
                raise ValueError("retained Windows OAuth launcher changed")
        export_digest = metadata.get("windows_export_launcher_sha256")
        export = None
        if export_digest is not None:
            if not isinstance(export_digest, str) or not INSTALLER["DIGEST"].fullmatch(export_digest):
                raise ValueError("invalid Windows export launcher digest in the retained manifest")
            export = self.filesystem.read(path / EXPORT_LAUNCHER, 2 << 20)
            if sha256(export).hexdigest() != export_digest:
                raise ValueError("Windows export launcher differs from its manifest pin")
        manifest = INSTALLER["read_manifest"](raw, TARGET, native_digest, self.dispatcher_sha256,
                                              oauth_digest, export_digest)
        records = manifest["files"]
        directories = {parent.as_posix() for name in records for parent in Path(name).parents}
        seen = set()
        for folder, dirs, files in os.walk(path, followlinks=False):
            for name in dirs:
                directory = Path(folder) / name
                if directory.relative_to(path).as_posix() not in directories:
                    raise ValueError("unexpected Windows preview slot directory")
                self.filesystem.directory(directory)
            for name in files:
                item = Path(folder) / name
                relative = item.relative_to(path).as_posix()
                if relative in (".archive", "manifest.json"):
                    continue
                if relative not in records:
                    raise ValueError("unexpected Windows preview slot member")
                data = self.filesystem.read(item, INSTALLER["file_limit"](relative))
                INSTALLER["verify_member"](relative, data, records[relative], manifest["version"], TARGET,
                                           native_role, dispatcher, oauth, export)
                seen.add(relative)
        if seen != records.keys():
            raise ValueError("Windows preview slot is missing a payload member")
        return manifest

    def activate(self, identity: str, *, manifest_sha256: str, if_current_sha256: str | None = None) -> str:
        selector(identity)
        INSTALLER["require_active_slot"](self.check_layout(self.prefix), if_current_sha256)
        manifest = self.verify_slot(self.prefix / "versions" / identity, identity,
                                    manifest_sha256=manifest_sha256)
        with TemporaryDirectory(dir=self.prefix, prefix=".select-") as directory:
            candidate = Path(directory) / "current"
            write_file(candidate, selector(identity))
            self.filesystem.move(candidate, self.prefix / "current", replace=True)
        return manifest["version"]

    def install(self, archive: Path, identity: str, launcher: bytes, dispatcher: bytes,
                oauth: bytes | None = None, export: bytes | None = None, *, if_current_sha256: str | None = None) -> str:
        selector(identity)
        archive_bytes = PACKAGER["bounded_input"](archive, 128 * INSTALLER["MIB"], identity)
        raw, manifest, files = INSTALLER["checked_archive"](archive_bytes, TARGET, launcher, dispatcher, oauth, export)
        if not os.path.lexists(self.prefix):
            INSTALLER["require_active_slot"](None, if_current_sha256)
            with TemporaryDirectory(dir=self.prefix.parent, prefix=".preview-install-") as directory:
                root = Path(directory) / "root"
                self.write_slot(root / "versions" / identity, identity, raw, files)
                (root / "bin").mkdir()
                for name in ROLE_PATHS.values():
                    write_file(root / name, dispatcher)
                write_file(root / ".layout", LAYOUT)
                write_file(root / "current", selector(identity))
                INSTALLER["require_active_slot"](self.check_layout(root), identity)
                self.verify_slot(root / "versions" / identity, identity, manifest_sha256=sha256(raw).hexdigest())
                self.filesystem.move(root, self.prefix)
            return manifest["version"]
        INSTALLER["require_active_slot"](self.check_layout(self.prefix), if_current_sha256)
        slot = self.prefix / "versions" / identity
        if not os.path.lexists(slot):
            with TemporaryDirectory(dir=slot.parent, prefix=".slot-") as directory:
                staged = Path(directory) / "root"
                self.write_slot(staged, identity, raw, files)
                self.verify_slot(staged, identity, manifest_sha256=sha256(raw).hexdigest())
                self.filesystem.move(staged, slot)
        return self.activate(identity, manifest_sha256=sha256(raw).hexdigest(), if_current_sha256=if_current_sha256)


def run_windows(args) -> str:
    import platform
    if platform.machine().lower() not in ("amd64", "x86_64"):
        raise ValueError("preview installation requires Windows x64")
    name = args.prefix.name
    if args.prefix.is_reserved() or name.endswith((".", " ")) or any(char in '<>:"|?*' or ord(char) < 32 for char in name):
        raise ValueError("invalid Windows preview prefix")
    parent = args.prefix.parent
    filesystem = WindowsFiles(parent)
    dispatcher_digest = args.windows_dispatcher_sha256
    if not dispatcher_digest or not INSTALLER["DIGEST"].fullmatch(dispatcher_digest):
        raise ValueError("Windows installation requires the pinned dispatcher SHA-256")
    installation = InstalledPreview(args.prefix, filesystem, dispatcher_digest)
    with filesystem.lock(args.prefix):
        if args.action == "activate":
            return installation.activate(args.sha256, manifest_sha256=args.manifest_sha256,
                                         if_current_sha256=args.if_current_sha256)
        launcher = PACKAGER["read_windows_executable"](TARGET, args.windows_launcher, args.windows_launcher_sha256)
        dispatcher = PACKAGER["read_windows_executable"](TARGET, args.windows_dispatcher, dispatcher_digest)
        if launcher is None or dispatcher is None:
            raise ValueError("Windows installation requires both pinned executables")
        oauth = PACKAGER["read_windows_executable"](TARGET, args.windows_oauth_launcher, args.windows_oauth_launcher_sha256)
        export = PACKAGER["read_windows_executable"](TARGET, args.windows_export_launcher, args.windows_export_launcher_sha256)
        return installation.install(args.archive, args.sha256, launcher, dispatcher, oauth, export,
                                    if_current_sha256=args.if_current_sha256)
