"""Check signed CLI credential continuity in a disposable Windows logon session."""

from __future__ import annotations

import base64
import ctypes
import json
from pathlib import Path
import platform
import re

from credential_upgrade_rehearsal import rehearse_devices, run


LEDGER = Path(__file__).resolve().parent.parent / "release-identities.json"
SID = re.compile(r"S-1-5-21-(?:[0-9]+-){3}[0-9]+")
THUMBPRINT = re.compile(r"[0-9A-F]{40}")
ACCOUNT = "trust-state-v1"
TARGET = ACCOUNT + ".com.codybontecou.obsidianhealth.direct-cli-trust"
CRED_TYPE_GENERIC = 1
CRED_PERSIST_SESSION = 1
ERROR_NOT_FOUND = 1168
LOAD_LIBRARY_SEARCH_SYSTEM32 = 0x800


class Credential(ctypes.Structure):
    _fields_ = [
        ("flags", ctypes.c_uint32), ("type", ctypes.c_uint32), ("target", ctypes.c_wchar_p),
        ("comment", ctypes.c_wchar_p), ("last_written", ctypes.c_uint32 * 2),
        ("blob_size", ctypes.c_uint32), ("blob", ctypes.c_void_p), ("persist", ctypes.c_uint32),
        ("attribute_count", ctypes.c_uint32), ("attributes", ctypes.c_void_p),
        ("target_alias", ctypes.c_wchar_p), ("username", ctypes.c_wchar_p),
    ]


class CredentialManager:
    def __init__(self):
        library = ctypes.WinDLL("advapi32.dll", use_last_error=True, winmode=LOAD_LIBRARY_SEARCH_SYSTEM32)
        self.read = library.CredReadW
        self.read.argtypes = (ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p))
        self.read.restype = ctypes.c_int
        self.free = library.CredFree
        self.free.argtypes = (ctypes.c_void_p,)
        self.free.restype = None
        self.write = library.CredWriteW
        self.write.argtypes = (ctypes.POINTER(Credential), ctypes.c_uint32)
        self.write.restype = ctypes.c_int
        self.delete = library.CredDeleteW
        self.delete.argtypes = (ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32)
        self.delete.restype = ctypes.c_int

    def require_absent(self):
        found = ctypes.c_void_p()
        if self.read(TARGET, CRED_TYPE_GENERIC, 0, ctypes.byref(found)):
            self.free(found)
            raise ValueError("the disposable Credential Manager slot is already occupied")
        if ctypes.get_last_error() != ERROR_NOT_FOUND:
            raise ValueError("could not confirm the synthetic Credential Manager slot is empty")

    def seed(self, _active, trust):
        self.require_absent()
        # keyring 3.6 uses UTF-16LE without a terminator in CredentialBlob.
        payload = trust.encode("utf-16-le")
        blob = ctypes.create_string_buffer(payload, len(payload))
        value = Credential(type=CRED_TYPE_GENERIC, target=TARGET, blob_size=len(payload),
                           blob=ctypes.addressof(blob), persist=CRED_PERSIST_SESSION, username=ACCOUNT)
        if not self.write(ctypes.byref(value), 0):
            raise ValueError("could not create the synthetic Credential Manager item")

    def remove(self):
        if not self.delete(TARGET, CRED_TYPE_GENERIC, 0):
            raise ValueError("could not remove the synthetic Credential Manager item")


SIGNATURE_PROBE = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if ($identity.User.Value -cne $env:HEALTHMD_PROBE_SID -or
    $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 2 }
$files = ConvertFrom-Json -InputObject $env:HEALTHMD_PROBE_EXECUTABLES
$signatures = @{}
foreach ($file in $files.PSObject.Properties) {
    $record = Get-AuthenticodeSignature -LiteralPath $file.Value
    $signatures[$file.Name] = @{
        status = [string]$record.Status
        kind = [string]$record.SignatureType
        publisher = $record.SignerCertificate.Subject
        signer = $record.SignerCertificate.Thumbprint
        timestamp = $record.TimeStamperCertificate.Thumbprint
    }
}
ConvertTo-Json -InputObject $signatures -Compress
"""


def system_directory():
    kernel = ctypes.WinDLL("kernel32.dll", winmode=LOAD_LIBRARY_SEARCH_SYSTEM32)
    locate = kernel.GetSystemDirectoryW
    locate.argtypes = (ctypes.c_wchar_p, ctypes.c_uint32)
    locate.restype = ctypes.c_uint32
    buffer = ctypes.create_unicode_buffer(32768)
    if not 0 < locate(buffer, len(buffer)) < len(buffer):
        raise ValueError("the Windows system directory could not be resolved")
    return Path(buffer.value)


def verify_signatures(scratch, directory, environment, sid, publisher, packages):
    executables = {f"{label}/{role}": str(path) for label, (files, _) in zip(("old", "candidate"), packages)
                   for role, path in files.items()}
    probe_environment = {**environment, "HEALTHMD_PROBE_SID": sid,
                         "HEALTHMD_PROBE_EXECUTABLES": json.dumps(executables)}
    powershell = directory / "WindowsPowerShell" / "v1.0" / "powershell.exe"
    encoded = base64.b64encode(SIGNATURE_PROBE.encode("utf-16-le")).decode("ascii")
    result = run(probe_environment, scratch, powershell, "-NoLogo", "-NoProfile", "-NonInteractive",
                 "-EncodedCommand", encoded)
    if result.returncode == 2:
        raise ValueError("run as the specified non-elevated disposable Windows user SID")
    if result.returncode or result.stderr:
        raise ValueError("Windows could not verify the signed executable roles")
    signatures = json.loads(result.stdout)
    if not isinstance(signatures, dict) or signatures.keys() != executables.keys():
        raise ValueError("Authenticode result did not cover all four executable roles")
    for role, identity in signatures.items():
        if (not isinstance(identity, dict) or identity.get("status") != "Valid"
                or identity.get("kind") != "Authenticode" or identity.get("publisher") != publisher
                or not all(isinstance(identity.get(key), str) and THUMBPRINT.fullmatch(identity[key])
                           for key in ("signer", "timestamp"))):
            raise ValueError(f"invalid timestamped Authenticode signature for {role}")
    return {role: {"signer_thumbprint": value["signer"], "timestamp_thumbprint": value["timestamp"]}
            for role, value in signatures.items()}


def rehearse(sid, scratch, packages, digest):
    if not SID.fullmatch(sid):
        raise ValueError("provide the disposable Windows user SID")
    if platform.machine().upper() not in ("AMD64", "X86_64") or ctypes.sizeof(ctypes.c_void_p) != 8:
        raise ValueError("native rehearsal requires Windows x64 and 64-bit Python")
    ledger = json.loads(LEDGER.read_bytes())["windows"]
    publisher = ledger["publisher_subject"]
    if ledger["status"] != "qualified" or not isinstance(publisher, str) or not publisher.strip():
        raise ValueError("committed Windows publisher identity is pending")
    directory = system_directory()
    environment = {"SystemRoot": str(directory.parent), "PATH": str(directory),
                   "PSModulePath": str(directory / "WindowsPowerShell" / "v1.0" / "Modules"),
                   "TEMP": str(scratch), "TMP": str(scratch), "TERM": "dumb"}
    signatures = verify_signatures(scratch, directory, environment, sid, publisher, packages)
    store = CredentialManager()
    result = rehearse_devices(scratch, packages, digest, environment, store.require_absent, store.seed,
                              store.remove, lambda: None, suffix=".exe")
    return {"authenticode": signatures, "credential_scope": "logon_session", **result}
