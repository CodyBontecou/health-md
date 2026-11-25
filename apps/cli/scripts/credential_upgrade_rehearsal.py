"""Shared fixed synthetic device projection and signed executable rehearsal."""

from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess


OWNER = "22222222-2222-4222-8222-222222222222"
PEER = "11111111-1111-4111-8111-111111111111"
STAMP = "2026-05-09T06:13:20Z"


def run(environment, directory, *command, input_data=None):
    input_options = {"stdin": subprocess.DEVNULL} if input_data is None else {"input": input_data}
    try:
        return subprocess.run(command, env=environment, cwd=directory, capture_output=True, timeout=30,
                              **input_options)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ValueError("a native credential rehearsal command could not complete") from error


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


def rehearse_devices(scratch, packages, digest, environment, require_absent, seed, remove, before_observe,
                     suffix=""):
    state = scratch / "state"
    state.mkdir(mode=0o700)
    identity = state / "identity.json"
    with os.fdopen(os.open(identity, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as fixture:
        fixture.write(json.dumps({"version": 1, "installationID": OWNER, "createdAt": STAMP}).encode())
    identity_digest = digest(identity)
    environment = {**environment, "HEALTHMD_CLI_DATA_DIR": str(state)}
    active = scratch / f"healthmd{suffix}"
    staged = scratch / f"healthmd-next{suffix}"

    def activate(package):
        files, pins = package
        shutil.copyfile(files["healthmd"], staged)
        if not suffix:
            staged.chmod(0o500)
        if digest(staged) != pins["healthmd"]["sha256"]:
            raise ValueError("active executable differs from the verified package")
        staged.replace(active)

    def observe(phase, seeded):
        before_observe()
        check_devices(run(environment, scratch, active, "direct", "devices"), seeded, phase)
        if digest(identity) != identity_digest:
            raise ValueError(f"{phase} changed the installation identity")

    old, candidate = packages
    require_absent()
    activate(old)
    observe("initial old", False)
    trust = json.dumps({"ownerInstallationID": OWNER, "trustedClients": [{
        "installationID": PEER, "displayName": "Signing Fixture", "platform": "ios",
        "reconnectSecret": base64.b64encode(bytes(32)).decode("ascii"),
        "pairedAt": 800000000, "lastConnectedAt": 800000000,
    }]}, separators=(",", ":"))
    seed(active, trust)
    try:
        observe("seeded old", True)
        activate(candidate)
        observe("candidate", True)
        activate(old)
        observe("restored old", True)
    finally:
        remove()
    require_absent()
    observe("cleared old", False)
    return {"stable_executable_path": True,
            "stages": ["initial_old", "seeded_old", "candidate", "restored_old", "cleared_old"],
            "synthetic_item_removed": True}
