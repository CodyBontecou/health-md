"""Run signed CLI credential continuity against a disposable user's default Keychain."""

from __future__ import annotations

import base64
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import shutil
import stat
import subprocess


LEDGER = Path(__file__).resolve().parent.parent / "release-identities.json"
CODESIGN = "/usr/bin/codesign"
SECURITY = "/usr/bin/security"
OWNER = "22222222-2222-4222-8222-222222222222"
PEER = "11111111-1111-4111-8111-111111111111"
STAMP = "2026-05-09T06:13:20Z"
ITEM = ("-a", "trust-state-v1", "-s", "com.codybontecou.obsidianhealth.direct-cli-trust")


def run(environment, directory, *command):
    try:
        return subprocess.run(command, env=environment, cwd=directory, stdin=subprocess.DEVNULL,
                              capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ValueError("a native credential rehearsal command could not complete") from error


def verified_requirements(executables, identity, invoke):
    requirements = {}
    for role, executable in executables.items():
        identifier = identity[role.replace("-", "_") + "_identifier"]
        requirement = (f'identifier "{identifier}" and anchor apple generic '
                       'and certificate 1[field.1.2.840.113635.100.6.2.6] '
                       'and certificate leaf[field.1.2.840.113635.100.6.1.13] '
                       f'and certificate leaf[subject.OU] = "{identity["team_id"]}"')
        verified = invoke(CODESIGN, "--verify", "--strict", f"-R={requirement}", executable)
        details = invoke(CODESIGN, "-dv", "--verbose=4", executable)
        fields = details.stderr.splitlines()
        if (verified.returncode or details.returncode
                or f"TeamIdentifier={identity['team_id']}".encode() not in fields
                or f"Identifier={identifier}".encode() not in fields):
            raise ValueError(f"invalid Developer ID signature for {role}")
        result = invoke(CODESIGN, "-d", "-r-", executable)
        lines = [line for line in (result.stdout + b"\n" + result.stderr).splitlines()
                 if line.startswith(b"designated => ")]
        if result.returncode or len(lines) != 1 or f'identifier "{identifier}"'.encode() not in lines[0]:
            raise ValueError(f"invalid designated requirement for {role}")
        requirements[role] = sha256(lines[0]).hexdigest()
    return requirements


def disposable_account(username: str, keychain_path: str):
    import pwd

    uid = os.getuid()
    account = pwd.getpwuid(uid)
    if not uid or uid != os.geteuid() or account.pw_name != username:
        raise ValueError("run as the named disposable macOS user")
    home = Path(account.pw_dir).resolve(strict=True)
    keychain = Path(keychain_path)
    if not keychain.is_absolute() or keychain.is_symlink():
        raise ValueError("provide the absolute path to the disposable user's default Keychain")
    keychain = keychain.resolve(strict=True)
    if home not in keychain.parents:
        raise ValueError("the default Keychain must be contained in the disposable user's home")
    info = keychain.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != uid:
        raise ValueError("the default Keychain must be a file owned by the disposable user")
    return home, keychain, (info.st_dev, info.st_ino)


def check_devices(result, seeded: bool, phase: str) -> None:
    expected = {"schema": "healthmd.direct_devices", "schema_version": 1,
                "installation_id": OWNER, "devices": []}
    if seeded:
        expected["devices"].append({"installation_id": PEER, "name": "Signing Fixture", "platform": "ios",
                                    "paired_at": STAMP, "last_connected_at": STAMP})
    if result.returncode or result.stderr or len(result.stdout) > 16 * 1024:
        raise ValueError(f"{phase} device command failed")
    try:
        value = json.loads(result.stdout)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ValueError(f"{phase} device command emitted invalid JSON") from error
    if isinstance(value, dict) and value.get("backend") == "direct":
        # The retained alpha.5 CLI included this field in its device envelope.
        del value["backend"]
    if value != expected or type(value["schema_version"]) is not int:
        raise ValueError(f"{phase} device projection differs from the synthetic expectation")


def rehearse(target, username, keychain_path, scratch, packages, digest):
    if target != {"arm64": "aarch64-apple-darwin", "x86_64": "x86_64-apple-darwin"}.get(platform.machine()):
        raise ValueError("native rehearsal requires a matching macOS architecture")
    home, keychain, keychain_identity = disposable_account(username, keychain_path)
    state = scratch / "state"
    state.mkdir(mode=0o700)
    identity = state / "identity.json"
    with os.fdopen(os.open(identity, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as seed:
        seed.write(json.dumps({"version": 1, "installationID": OWNER, "createdAt": STAMP}).encode())
    identity_digest = digest(identity)
    environment = {"HOME": str(home), "PATH": "/usr/bin:/bin", "LC_ALL": "C", "TERM": "dumb",
                   "HEALTHMD_CLI_DATA_DIR": str(state)}

    def invoke(*command):
        return run(environment, scratch, *command)

    release_identity = json.loads(LEDGER.read_bytes())["apple"]
    old, candidate = packages
    requirements = verified_requirements(old[0], release_identity, invoke)
    if verified_requirements(candidate[0], release_identity, invoke) != requirements:
        raise ValueError("old and candidate designated requirements differ")

    def check_keychain(default: bool) -> None:
        info = keychain.lstat()
        if (info.st_dev, info.st_ino) != keychain_identity:
            raise ValueError("the disposable Keychain file changed")
        if default:
            result = invoke(SECURITY, "default-keychain", "-d", "user")
            value = result.stdout.strip()
            if (result.returncode or not (value.startswith(b'"') and value.endswith(b'"'))
                    or Path(os.fsdecode(value[1:-1])).resolve() != keychain):
                raise ValueError("the specified Keychain is not the current user default")

    def require_absent() -> None:
        check_keychain(default=True)
        result = invoke(SECURITY, "find-generic-password", *ITEM, keychain)
        if not result.returncode or b"The specified item could not be found in the keychain." not in result.stderr:
            raise ValueError("could not confirm the synthetic Keychain slot is empty")

    active = scratch / "healthmd"
    staged = scratch / "healthmd-next"

    def activate(package):
        files, pins = package
        shutil.copyfile(files["healthmd"], staged)
        staged.chmod(0o500)
        if digest(staged) != pins["healthmd"]["sha256"]:
            raise ValueError("active executable differs from the verified package")
        staged.replace(active)

    def observe(phase, seeded):
        check_keychain(default=True)
        check_devices(invoke(active, "direct", "devices"), seeded, phase)
        if digest(identity) != identity_digest:
            raise ValueError(f"{phase} changed the installation identity")

    require_absent()
    activate(old)
    observe("initial old", False)
    trust = json.dumps({"ownerInstallationID": OWNER, "trustedClients": [{
        "installationID": PEER, "displayName": "Signing Fixture", "platform": "ios",
        "reconnectSecret": base64.b64encode(bytes(32)).decode("ascii"),
        "pairedAt": 800000000, "lastConnectedAt": 800000000,
    }]}, separators=(",", ":"))
    check_keychain(default=True)
    # Without -U an existing credential cannot be overwritten.
    if invoke(SECURITY, "add-generic-password", *ITEM, "-w", trust, "-T", active, keychain).returncode:
        raise ValueError("could not create the synthetic Keychain item")
    try:
        observe("seeded old", True)
        activate(candidate)
        observe("candidate", True)
        activate(old)
        observe("restored old", True)
    finally:
        check_keychain(default=False)
        if invoke(SECURITY, "delete-generic-password", *ITEM, keychain).returncode:
            raise ValueError("could not remove the synthetic Keychain item")
    require_absent()
    observe("cleared old", False)
    return {"designated_requirement_sha256": requirements, "stable_executable_path": True,
            "stages": ["initial_old", "seeded_old", "candidate", "restored_old", "cleared_old"],
            "synthetic_item_removed": True}
