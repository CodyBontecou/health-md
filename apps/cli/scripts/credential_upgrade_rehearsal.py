"""Shared fixed synthetic device projection and signed executable rehearsal."""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess


OWNER = "22222222-2222-4222-8222-222222222222"
PEER = "11111111-1111-4111-8111-111111111111"
STAMP = "2026-05-09T06:13:20Z"
MCP_PROTOCOL = "2025-11-25"
SMOKE = runpy.run_path(str(Path(__file__).with_name("smoke-cli.py")))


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


def check_companion(environment, directory, executable, phase):
    requests = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": MCP_PROTOCOL, "capabilities": {},
            "clientInfo": {"name": "healthmd-credential-upgrade-qualification", "version": "1"},
        }},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
    ]
    try:
        answers = SMOKE["run_stdio_server"]([str(executable)], requests, environment, cwd=directory)
        if any(answer["jsonrpc"] != "2.0" or "error" in answer for answer in answers.values()):
            raise ValueError("invalid MCP response")
        initialized = answers[1]["result"]
        tools = answers[2]["result"]["tools"]
        if (initialized["protocolVersion"] != MCP_PROTOCOL or initialized["serverInfo"]["name"] != "healthmd-mcp"
                or not isinstance(tools, list)):
            raise ValueError("invalid MCP discovery")
        names = SMOKE["tool_index"](tools)
        if not {"healthmd_capabilities", "healthmd_sleep_sessions", "healthmd_metric_chart"} <= names.keys():
            raise ValueError("required MCP tools missing")
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError, SMOKE["SmokeError"]) as error:
        raise ValueError(f"{phase} MCP companion discovery failed") from error


def rehearse_devices(scratch, packages, digest, environment, require_absent, seed, remove, before_observe,
                     suffix=""):
    state = scratch / "state"
    state.mkdir(mode=0o700)
    identity = state / "identity.json"
    with os.fdopen(os.open(identity, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as fixture:
        fixture.write(json.dumps({"version": 1, "installationID": OWNER, "createdAt": STAMP}).encode())
    identity_digest = digest(identity)
    environment = {**environment, "HEALTHMD_CLI_DATA_DIR": str(state)}
    roles = ("healthmd", "healthmd-mcp")
    active = {role: scratch / f"{role}{suffix}" for role in roles}

    def activate(package):
        files, pins = package
        staged = {role: scratch / f"{role}-next{suffix}" for role in roles}
        for role, executable in staged.items():
            shutil.copyfile(files[role], executable)
            if not suffix:
                executable.chmod(0o500)
            if digest(executable) != pins[role]["sha256"]:
                raise ValueError(f"{role} differs from the verified package")
        for role, executable in staged.items():
            executable.replace(active[role])

    def observe(phase, seeded):
        before_observe()
        check_devices(run(environment, scratch, active["healthmd"], "direct", "devices"), seeded, phase)
        check_companion(environment, scratch, active["healthmd-mcp"], phase)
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
    seed(active["healthmd"], trust)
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
    stages = ["initial_old", "seeded_old", "candidate", "restored_old", "cleared_old"]
    return {"stable_executable_path": True,
            "stages": stages, "mcp_companion_discovery_stages": stages,
            "synthetic_item_removed": True}
