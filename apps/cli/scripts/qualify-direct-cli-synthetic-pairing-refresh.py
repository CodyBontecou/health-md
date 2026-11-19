#!/usr/bin/env python3
"""Qualify one private CLI selector-3 pairing refresh and its uncommitted denial."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile

if not __debug__:
    raise SystemExit("Run the qualifier with Python assertions enabled")

HERE = Path(__file__).resolve().parent
ROOT = Path(subprocess.check_output(
    ["git", "rev-parse", "--show-toplevel"], cwd=HERE, text=True,
).strip())
LANE = ROOT / ".pi/rn-migration/C2-direct-pairing-native-next"
BASE = "464e3e5b2b1e478c793397f36fcf83b97336a54f"
CLI = Path("apps/cli/crates/healthmd-cli")
CLIENT = Path("apps/cli/crates/healthmd-client/src")
BIN = "healthmd-private-cli-pairing-refresh"
TEMPLATE = ROOT / "apps/cli/tests/typescript-host/direct-pairing/cli-refresh-owner.rs.txt"
LEGACY = "123456"
SHARED = "12345678901234567890"
ARGV = ["--json", "--port", "0", "direct", "pair", "--timeout", "10",
        "--pairing-code", LEGACY, "--shared-pairing-code", SHARED]
DENIAL = b'{"pairingRejected":{"_0":{"reason":"direct authentication failed"}}}'
PEER = "01234567-89ab-4cde-8012-3456789ac301"
FAILURE = b"healthmd: private synthetic pairing unavailable\n"


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def between(text, first, last):
    assert text.count(first) == 1, first
    offset = text.index(first)
    return text[offset:text.index(last, offset + len(first))]


def replace_exact(text, before, after):
    assert text.count(before) == 1, before
    return text.replace(before, after, 1)


def owner_source(source):
    custody_path = ROOT / "apps/cli/tests/typescript-host/generated-resume/native-custody.rs.txt"
    assert sha(custody_path.read_bytes()) == "c4edc28c2ac8f8018d311c680a6c8ce34136bab37874bfbf5c21b1026382cad0"
    custody = custody_path.read_text()
    peers = (source / CLIENT / "direct_fake_peer_tests.rs").read_text()
    memory = between(peers, "#[derive(Clone, Default)]\nstruct MemoryCredentials", "fn test_client(")
    memory = replace_exact(memory, "struct MemoryCredentials(", "pub struct MemoryCredentials(")
    hello = between(peers, "async fn receive_cli_hello(", "fn android_source_hello(")
    listener = between(peers, "async fn bind_synthetic_android_listener(",
                       "async fn reconcile_retained_android_acknowledgement(")
    listener = replace_exact(listener, "bind_synthetic_android_listener", "bind_synthetic_pair_listener")
    code = TEMPLATE.read_text()
    for key, value in (
        ("generated-custody", custody[custody.index("fn held_private_directory("):]),
        ("memory-credentials", memory),
        ("existing-peer-helpers", hello + listener),
    ):
        code = replace_exact(code, f"// @{key}@", value.rstrip())
    return replace_exact(code, "@shared@", SHARED)


def stage(out, archive_paths):
    source = out / "source"
    source.mkdir()
    archive = subprocess.check_output(["git", "archive", BASE, *archive_paths], cwd=ROOT)
    with tarfile.open(fileobj=io.BytesIO(archive)) as bundle:
        for item in bundle:
            path = Path(item.name)
            assert not path.is_absolute() and ".." not in path.parts
            if item.isdir():
                continue
            assert item.isfile(), item.name
            target = source / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.extractfile(item) as content, target.open("xb") as copy:
                shutil.copyfileobj(content, copy)
    direct = source / CLIENT / "direct.rs"
    code = direct.read_text()
    code = replace_exact(
        code, "#[cfg(test)]\ntokio::task_local! {\n    static SYNTHETIC_RESUME_LISTENER",
        "tokio::task_local! {\n    static SYNTHETIC_RESUME_LISTENER",
    )
    listener = between(code, "async fn bind_listener(", "#[derive(Clone, Copy, Default)]")
    held = replace_exact(
        listener, "    #[cfg(test)]\n    if let Ok(listener) = SYNTHETIC_RESUME_LISTENER.try_with",
        "    SYNTHETIC_RESUME_LISTENER.try_with",
    )
    held = replace_exact(held, """    }) {
        return listener;
    }

    TcpListener::bind(("0.0.0.0", port))
        .await
        .map_err(connection_error)
""", """    }).map_err(|_| ClientError::Connection("private synthetic pairing listener required".into()))?
""")
    direct.write_text(replace_exact(code, listener, held)
                      + '\n#[path = "synthetic_cli_pairing.rs"]\npub mod synthetic_cli_pairing;\n')
    owner = source / CLIENT / "synthetic_cli_pairing.rs"
    owner.write_text(owner_source(source))
    main = source / CLI / "src/main.rs"
    code = main.read_text()
    args = ", ".join(json.dumps(value) for value in ARGV)
    code = replace_exact(code, "fn main() -> ExitCode {\n", f'''fn main() -> ExitCode {{
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    if args != [{args}].map(std::ffi::OsString::from) {{
        eprintln!("healthmd: private synthetic pairing unavailable");
        return ExitCode::from(1);
    }}
''')
    start = "async fn direct_pair(options: PairArgs, port: u16)"
    pair = between(code, start, "struct SetupPairing")
    overlay = replace_exact(pair, "    let addresses = local_ipv4_addresses();",
                            "    let addresses = Vec::<LocalAddress>::new();")
    overlay = replace_exact(overlay, "    let client = DirectClient::open().map_err(client_error)?;\n"
                            "    let result = client\n",
                            "    let announcement_addresses = &addresses;\n"
                            "    let result = healthmd_client::direct::synthetic_cli_pairing::run(port, |client, port| async move { client\n")
    overlay = replace_exact(overlay, "print_pairing_qr(&addresses,", "print_pairing_qr(announcement_addresses,")
    overlay = replace_exact(overlay, "        .await\n        .map_err(map_direct_pair_error)?;",
                            "        .await }).await\n        .map_err(map_direct_pair_error)?;")
    main.write_text(replace_exact(code, pair, overlay))
    cargo = source / CLI / "Cargo.toml"
    manifest = replace_exact(cargo.read_text(), '\nname = "healthmd"\npath = "src/main.rs"',
                             f'\nname = "{BIN}"\npath = "src/main.rs"')
    cargo.write_text(replace_exact(manifest, 'default-run = "healthmd"', f'default-run = "{BIN}"'))
    subprocess.run([
        "rustup", "run", "1.88.0", "rustfmt", "--edition", "2024",
        "--config", "skip_children=true", direct, owner, main,
    ], check=True)
    return source


def qualify(output):
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "installed_fixture", HERE / "qualify-android-v2-generated-resume-typescript.py",
    )
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    native = bridge.load_tool("native_fixture", "qualify-android-v2-generated-resume-native.py")
    out = output.resolve()
    assert out.parent == LANE and not out.exists()
    assert shutil.disk_usage("/").free >= 100 * 1024**3
    out.mkdir(mode=0o700)
    fixtures = out / "fixtures"
    fixtures.mkdir(mode=0o700)
    report = {"status": "pending", "baseline": BASE, "checks": []}

    def save():
        bridge.save(out / "receipt.json", report)

    def run(label, cmd, cwd, env, timeout, expected_exit):
        argv = [str(x) for x in cmd]
        pid, code, stdout, stderr, timed_out = bridge.owned(argv, cwd, env, timeout=timeout)
        if label == "build":
            (out / "build.stdout.log").write_bytes(stdout)
            (out / "build.stderr.log").write_bytes(stderr)
        row = {
            "label": label, "pid": pid, "exit": code, "timed_out": timed_out,
            "stdout_sha256": sha(stdout), "stdout_bytes": len(stdout),
            "stderr_sha256": sha(stderr), "stderr_bytes": len(stderr),
            "argv": argv, "cwd": str(cwd),
        }
        report["checks"].append(row)
        save()
        assert code == expected_exit and not timed_out, label
        return pid, stdout, stderr, row

    try:
        source = stage(out, native.ARCHIVE)
        bridge.save(out / "source-pins.json", {
            str(path.relative_to(source)): bridge.sha(path)
            for path in sorted(source.rglob("*")) if path.is_file()
        })
        report["source_pins_sha256"] = bridge.sha(out / "source-pins.json")
        target = ROOT / "apps/cli/target"
        build_env = os.environ.copy()
        for name in ("RUSTC", "RUSTDOC"):
            build_env.pop(name, None)
        build_env.update(
            CARGO_TARGET_DIR=str(target), CARGO_NET_OFFLINE="true",
            RUSTC_WRAPPER="", RUSTC_WORKSPACE_WRAPPER="",
            HEALTHMD_PRIVATE_CLI_PAIR_PARENT=str(fixtures),
            HEALTHMD_SYNTHETIC_GENERATED_ATOMIC_UID=str(os.geteuid()),
        )
        runtime_env = {"NO_COLOR": "1", "TERM": "dumb"}
        with bridge.queue():
            run("build", ["rustup", "run", "1.88.0", "cargo", "build", "--locked",
                          "--offline", "-p", "healthmd-cli", "--bin", BIN],
                source / "apps/cli", build_env, 900, 0)
            binary = out / "healthmd"
            shutil.copyfile(target / "debug" / BIN, binary)
            binary.chmod(0o700)
            report["binary_sha256"] = bridge.sha(binary)
            _, stdout, stderr, _ = run("wrong-argv", [binary, *ARGV[:-1]], out, runtime_env, 20, 1)
            assert stdout == b"" and stderr == FAILURE
            assert not any(fixtures.iterdir())
            for label in ("refresh-one", "refresh-two"):
                before = set(fixtures.iterdir())
                pid, stdout, stderr, row = run(label, [binary, *ARGV], out, runtime_env, 25, 0)
                proof_path = fixtures / f"proof-{pid}.json"
                proof = json.loads(proof_path.read_bytes())
                fixture = Path(proof["fixture"])
                assert fixture.resolve(strict=True) == fixture and fixture.parent == fixtures
                assert set(fixtures.iterdir()) - before == {fixture, proof_path}
                assert proof["pid"] == pid and proof["selector"] == 3
                assert proof["peer_connection_count"] == 2
                assert proof["credentials_before"] == [0, 1, 0]
                assert proof["credentials_after_rejection"] == [1, 1, 0]
                assert proof["credentials_after_refresh"] == [3, 2, 0]
                assert proof["rejected_frame_bytes"] == len(DENIAL) + 8
                assert proof["rejected_frame_sha256"] == sha(len(DENIAL).to_bytes(8, "big") + DENIAL)
                assert bridge.sha(fixture / "state/identity.json") == proof["identity_sha256"]
                port = proof["port"]
                assert 0 < port < 65536
                expected = {
                    "schema": "healthmd.direct_pairing_result", "schema_version": 1, "status": "success",
                    "device": {"installation_id": PEER, "name": "Synthetic iPhone refreshed", "platform": "ios"},
                    "listener": {"transport": "manual-ip", "port": port, "service_type": None, "addresses": []},
                }
                assert stdout == (json.dumps(expected, sort_keys=True, indent=2) + "\n").encode()
                progress = ("Open Health.md → Direct CLI Access and scan the universal QR, or enter "
                            f"computer address <this computer's IP>, port {port}, and shared 20-digit "
                            f"code {SHARED}. Legacy iOS code: {LEGACY}.\n")
                assert stderr == progress.encode("utf-8")
                (out / f"{label}.stdout.json").write_bytes(stdout)
                row["proof_sha256"] = bridge.sha(proof_path)
                save()
                assert bridge.sha(binary) == report["binary_sha256"]
        report["status"] = "passed"
    except BaseException:
        report["status"] = "failed"
        raise
    finally:
        save()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    qualify(parser.parse_args().output)
