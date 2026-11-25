"""Verify the signed release digests and rehearse GNU/Linux Secret Service continuity."""

from __future__ import annotations

import ctypes
import errno
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat

from credential_upgrade_rehearsal import rehearse_devices, run


LEDGER = Path(__file__).resolve().parent.parent / "release-identities.json"
PATH = "/usr/local/bin:/usr/bin:/bin"
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?")
SERVICE = "com.codybontecou.obsidianhealth.direct-cli-trust"
ACCOUNT = "trust-state-v1"
KEY_DESCRIPTION = f"keyring-rs:{ACCOUNT}@{SERVICE}".encode("ascii")
SESSION_KEYRING = -3
NAMESPACE = {"service": SERVICE, "username": ACCOUNT}
ITEM = {**NAMESPACE, "target": "default", "application": "rust-keyring"}
DESTINATION = ("--dest", "org.freedesktop.secrets")
ITEM_PATH = rb"/org/freedesktop/secrets/[A-Za-z0-9_/]+"
SEARCH_RESULT = re.compile(rb"\(\s*(?:@ao )?\[(.*?)\],\s*(?:@ao )?\[(.*?)\]\s*\)", re.DOTALL)


def verify_release(evidence, archive_pin, target, label, tool, environment, scratch, digest):
    version, sums, bundle = evidence
    if not VERSION.fullmatch(version):
        raise ValueError(f"invalid {label} CLI release version")
    verified = scratch / label / "release-evidence"
    verified.mkdir(mode=0o700)
    saved = []
    for source, name, limit in ((sums, "sha256.sum", 64 * 1024), (bundle, "bundle.json", 2 * 1024 * 1024)):
        with Path(source).open("rb") as stream:
            data = stream.read(limit + 1)
        if not 0 < len(data) <= limit:
            raise ValueError(f"invalid {label} release evidence size")
        local = verified / name
        local.write_bytes(data)
        saved.append(local)
    local_sums, local_bundle = saved
    basename = f"healthmd-cli-{target}.tar.xz".encode("ascii")
    entries = [line for line in local_sums.read_bytes().splitlines()
               if line.partition(b"  ")[2] == basename]
    if entries != [archive_pin.encode("ascii") + b"  " + basename]:
        raise ValueError(f"{label} signed checksums do not uniquely bind its archive pin")
    identity = json.loads(LEDGER.read_bytes())["sigstore"]
    expected = identity["certificate_identity_template"].replace("<VERSION>", version)
    result = run(environment, scratch, tool, "verify-blob", "--bundle", local_bundle,
                 "--certificate-identity", expected, "--certificate-oidc-issuer", identity["oidc_issuer"], local_sums)
    if result.returncode:
        raise ValueError(f"{label} release checksum signature failed verification")
    return {"version": version, "checksums_sha256": digest(local_sums), "bundle_sha256": digest(local_bundle)}


class KernelCache:
    def __init__(self):
        library = ctypes.CDLL("libkeyutils.so.1", use_errno=True)
        self.search = library.keyctl_search
        self.search.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int)
        self.search.restype = ctypes.c_long
        self.invalidate = library.keyctl_invalidate
        self.invalidate.argtypes = (ctypes.c_int,)
        self.invalidate.restype = ctypes.c_long
        persistent = library.keyctl_get_persistent
        persistent.argtypes = (ctypes.c_uint, ctypes.c_int)
        persistent.restype = ctypes.c_long
        if persistent(os.getuid(), SESSION_KEYRING) < 0 and ctypes.get_errno() not in (errno.EOPNOTSUPP, errno.ENOSYS):
            raise ValueError("could not inspect the disposable user's persistent kernel keyring")

    def find(self):
        # The retained linux-native-sync-persistent backend links its persistent ring into this session ring.
        key = self.search(SESSION_KEYRING, b"user", KEY_DESCRIPTION, 0)
        if key >= 0:
            return key
        if ctypes.get_errno() not in (errno.ENOKEY, errno.EKEYREVOKED, errno.EKEYEXPIRED):
            raise ValueError("could not check the synthetic kernel credential cache")
        return None

    def require_absent(self):
        if self.find() is not None:
            raise ValueError("the synthetic kernel credential slot is already occupied")

    def clear(self):
        key = self.find()
        if key is not None and (self.invalidate(key) or self.find() is not None):
            raise ValueError("could not invalidate the synthetic kernel credential cache")


class SecretService:
    def __init__(self, environment, scratch, gdbus, secret_tool, cache):
        self.environment = environment
        self.scratch = scratch
        self.gdbus = gdbus
        self.secret_tool = secret_tool
        self.cache = cache
        self.item = None

    def call(self, path, method, *args):
        result = run(self.environment, self.scratch, self.gdbus, "call", "--session", *DESTINATION,
                     "--object-path", path, "--method", method, *args)
        if result.returncode or result.stderr or len(result.stdout) > 4096:
            raise ValueError("the disposable Secret Service call failed")
        return result.stdout.strip()

    def search(self):
        result = self.call("/org/freedesktop/secrets", "org.freedesktop.Secret.Service.SearchItems",
                           json.dumps(NAMESPACE))
        match = SEARCH_RESULT.fullmatch(result)
        if not match:
            raise ValueError("unexpected Secret Service search response")
        paths = []
        for listing in match.groups():
            if not listing.strip():
                paths.append([])
                continue
            entries = [re.fullmatch(rb"(?:objectpath )?'(" + ITEM_PATH + rb")'", part.strip())
                       for part in listing.split(b",")]
            if not all(entries):
                raise ValueError("unexpected Secret Service item path")
            paths.append([entry[1].decode("ascii") for entry in entries])
        return paths

    def require_absent(self):
        self.cache.require_absent()
        if any(self.search()):
            raise ValueError("the disposable Secret Service slot is already occupied")

    def seed(self, _active, trust):
        self.require_absent()
        args = [item for pair in ITEM.items() for item in pair]
        result = run(self.environment, self.scratch, self.secret_tool, "store", "--label=Health.md synthetic QA",
                     *args, input_data=trust.encode("ascii"))
        if result.returncode or result.stderr:
            raise ValueError("could not create the synthetic Secret Service item")
        unlocked, locked = self.search()
        if len(unlocked) != 1 or locked:
            raise ValueError("the synthetic Secret Service item is missing, locked or ambiguous")
        self.item = unlocked[0]

    def before_observe(self):
        if self.item is not None:
            self.cache.clear()

    def remove(self):
        try:
            self.cache.clear()
        finally:
            if self.call(self.item, "org.freedesktop.Secret.Item.Delete") != b"(objectpath '/',)":
                raise ValueError("the disposable Secret Service did not delete the synthetic item without a prompt")
            self.item = None


def session_environment(uid_text, socket_path):
    import pwd

    uid = os.getuid()
    if not uid or uid != os.geteuid() or uid_text != str(uid):
        raise ValueError("run as the specified disposable GNU/Linux user")
    home = Path(pwd.getpwuid(uid).pw_dir).resolve(strict=True)
    socket = Path(socket_path)
    if not socket.is_absolute() or socket.is_symlink():
        raise ValueError("provide an absolute private Unix D-Bus socket path")
    socket = socket.resolve(strict=True)
    if re.search(r"[^A-Za-z0-9_./-]", str(socket)):
        raise ValueError("provide an absolute private Unix D-Bus socket path")
    metadata = socket.stat()
    directory = socket.parent.stat()
    if not stat.S_ISSOCK(metadata.st_mode) or metadata.st_uid != uid or directory.st_uid != uid or directory.st_mode & 0o077:
        raise ValueError("the D-Bus socket must be in a private directory owned by the disposable user")
    return {"HOME": str(home), "PATH": PATH, "LC_ALL": "C", "TERM": "dumb",
            "XDG_RUNTIME_DIR": str(socket.parent), "DBUS_SESSION_BUS_ADDRESS": f"unix:path={socket}"}


def rehearse(target, session, releases, archive_pins, scratch, packages, digest):
    if target != {"aarch64": "aarch64-unknown-linux-gnu", "x86_64": "x86_64-unknown-linux-gnu"}.get(platform.machine()):
        raise ValueError("native rehearsal requires a matching GNU/Linux architecture")
    if releases[0][0] == releases[1][0]:
        raise ValueError("old and candidate Linux releases require distinct versions")
    environment = session_environment(*session)
    tools = {}
    for name in ("cosign", "gdbus", "secret-tool"):
        tools[name] = shutil.which(name, path=PATH)
        if tools[name] is None:
            raise ValueError(f"the disposable GNU/Linux guest requires {name}")
    verified = {label: verify_release(release, pin, target, label, tools["cosign"], environment, scratch, digest)
                for label, release, pin in zip(("old", "candidate"), releases, archive_pins)}
    store = SecretService(environment, scratch, tools["gdbus"], tools["secret-tool"], KernelCache())
    result = rehearse_devices(scratch, packages, digest, environment, store.require_absent, store.seed,
                              store.remove, store.before_observe)
    return {"sigstore": verified, "credential_scope": "private_secret_service", **result}
