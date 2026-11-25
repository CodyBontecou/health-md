"""Run signed CLI credential continuity against a disposable user's default Keychain."""

from __future__ import annotations

from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import stat

from credential_upgrade_rehearsal import rehearse_devices, run


LEDGER = Path(__file__).resolve().parent.parent / "release-identities.json"
CODESIGN = "/usr/bin/codesign"
SECURITY = "/usr/bin/security"
ITEM = ("-a", "trust-state-v1", "-s", "com.codybontecou.obsidianhealth.direct-cli-trust")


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


def rehearse(target, username, keychain_path, scratch, packages, digest):
    if target != {"arm64": "aarch64-apple-darwin", "x86_64": "x86_64-apple-darwin"}.get(platform.machine()):
        raise ValueError("native rehearsal requires a matching macOS architecture")
    home, keychain, keychain_identity = disposable_account(username, keychain_path)
    environment = {"HOME": str(home), "PATH": "/usr/bin:/bin", "LC_ALL": "C", "TERM": "dumb"}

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

    def seed(active, trust):
        check_keychain(default=True)
        # Without -U an existing credential cannot be overwritten.
        if invoke(SECURITY, "add-generic-password", *ITEM, "-w", trust, "-T", active, keychain).returncode:
            raise ValueError("could not create the synthetic Keychain item")

    def remove():
        check_keychain(default=False)
        if invoke(SECURITY, "delete-generic-password", *ITEM, keychain).returncode:
            raise ValueError("could not remove the synthetic Keychain item")

    result = rehearse_devices(scratch, packages, digest, environment, require_absent, seed, remove,
                              lambda: check_keychain(default=True))
    return {"designated_requirement_sha256": requirements, **result}
