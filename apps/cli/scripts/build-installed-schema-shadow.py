#!/usr/bin/env python3
"""Build the explicit offline macOS arm64 catalog shadow into a scratch directory."""

import argparse
import fcntl
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import tarfile
import time
from contextlib import contextmanager

ROOT = Path(__file__).resolve().parents[3]
CLI = Path("apps/cli")
CRATE = CLI / "crates/healthmd-cli"
NATIVE = CLI / "native/installed-schema-shadow"
MANIFEST = CRATE / "Cargo.toml"
ASSET = Path("packages/healthmd-typescript/build/desktop-host/offline-data-catalog-shadow.cjs")
QUERY_ASSET = ASSET.with_name("offline-query-catalog-shadow.cjs")
INITIALIZE_ASSET = ASSET.with_name("agent-data-initialize-shadow.cjs")
MCP_CATALOG_ASSET = ASSET.with_name("agent-data-catalog-shadow.cjs")
MCP_RECORDS_ASSET = ASSET.with_name("agent-data-records-shadow.cjs")
MCP_ARTIFACTS_ASSET = ASSET.with_name("agent-data-artifacts-shadow.cjs")
MCP_READ_CHUNKS_ASSET = ASSET.with_name("agent-data-read-chunks-shadow.cjs")
# Seal only after isolated generation and exact native-oracle comparison.
QUERY_ASSET_SEAL = (198561, "354782377e5fe4900b87923da286950976d5ff19ca7939410a868bf299786d52")
INITIALIZE_ASSET_SEAL = (209223, "27a82210e79ae4644809f56f06d4eb5300fcefd6fde79210193f68776bfa4488")
MCP_CATALOG_ASSET_SEAL = (209381, "7a45f53c774abcfe5139ffec52ecbaf7d0687899c0137a8cfc290fc31527e4bb")
MCP_RECORDS_ASSET_SEAL = (209381, "c0218ca4f092428416eea5ae56242ca4ce5cbbdf755c250e086a41eda560d1e1")
MCP_ARTIFACTS_ASSET_SEAL = (209385, "47ce2aa706d7befdd2fbeabf96eab7ac5a2407400a09ad2abf742077b877db93")
MCP_READ_CHUNKS_ASSET_SEAL = (209486, "21155eef56d8a4a11e831a0ee89299180d4edbf16b91c8d925a2b272df7492fb")
SCOPES = (CLI / "Cargo.toml", CLI / "Cargo.lock", CLI / "rust-toolchain.toml",
          CLI / "crates", Path("packages/healthmd-core-rust"), Path("packages/contracts"))
TOOLCHAIN = "1.88.0"
PINNED = {
    ASSET: "652b30004727cffdad5824c35405e397e869c3c72c7c1b5cb19a3a36f256bcfd",
    CRATE / "src/mcp/mod.rs": "2eef54848075a03b879591c456dd4dd00d890c92ba7ec176ad99f70082b5aaea",
    CRATE / "src/main.rs": "a9d0be754bf69e1336c4cc085cf8b690943d963f2821f7c7d2f27ece3688ab0c",
    CRATE / "src/offline_schema_shadow.rs": "e4380872609c346f8061340fe0aba849c7a3e8aa750825ebe4a7f6e44283ee2a",
    CRATE / "src/installed_offline_schema_shadow.rs": "4ba49546d88d2157edfae99072e95d07b1d46fa2e8c1a52eb175bbdb37edd556",
    NATIVE / "provider.cc": "f2d1fee9999fdab4b8f62395b1fc5990a256967f538fe1bc8020192862926381",
    NATIVE / "bridge.rs": "3dc3f848e8b6c8e5db0b702275f882dc4b0e758d12ec390ef047c31b4ca3e130",
}


def digest(body):
    return hashlib.sha256(body).hexdigest()


def require(condition, explanation):
    if not condition:
        raise SystemExit(explanation)


def checked_file(path, sha):
    require(path.resolve(strict=True) == path and path.is_file(),
            "The local schema shadow input must be a canonical regular file.")
    data = path.read_bytes()
    require(digest(data) == sha, f"The reviewed schema shadow input changed: {path.name}.")
    return data


def git(*arguments):
    return subprocess.check_output(["/usr/bin/git", *map(str, arguments)], cwd=ROOT)


def save(path, data):
    with path.open("xb") as file:
        file.write(data)


@contextmanager
def queue():
    directory = Path(git("rev-parse", "--path-format=absolute", "--git-common-dir").decode().strip())
    lock = directory / "healthmd-native-verification.lock"
    with os.fdopen(os.open(lock, os.O_RDONLY | os.O_NOFOLLOW), "rb") as descriptor:
        opened = os.fstat(descriptor.fileno())
        live = lock.lstat()
        same = (opened.st_dev, opened.st_ino) == (live.st_dev, live.st_ino)
        require(same and stat.S_ISREG(live.st_mode) and live.st_nlink == 1
                and live.st_uid == os.geteuid() and live.st_mode & 0o022 == 0,
                "The existing shared native queue identity failed validation.")
        deadline = time.monotonic() + 900
        while True:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                require(time.monotonic() < deadline, "The existing shared native queue is still occupied.")
                time.sleep(0.2)
        try:
            live = lock.lstat()
            require((opened.st_dev, opened.st_ino) == (live.st_dev, live.st_ino),
                    "The shared native queue changed while acquiring it.")
            yield
        finally:
            fcntl.flock(descriptor, fcntl.LOCK_UN)


def approved_graph(inputs, output, alias):
    revision = git("rev-parse", "HEAD").decode().strip()
    allowed = {str(path) for path in inputs if path.is_relative_to(CRATE)}
    dirty = set(git("diff", "--name-only", "--no-renames", "HEAD", "--", *SCOPES).decode().splitlines())
    new = set(git("ls-files", "--others", "--exclude-standard", "--", *SCOPES).decode().splitlines())
    require(dirty | new <= allowed, "The local CLI or dependent native source differs outside the reviewed overlay.")
    data = git("archive", "--format=tar", revision, *SCOPES)
    with tarfile.open(fileobj=BytesIO(data), mode="r:") as archive:
        for member in archive:
            if member.isdir():
                continue
            name = Path(member.name)
            require(member.isfile() and not name.is_absolute() and ".." not in name.parts,
                    "A checkout archive member cannot enter this exact copied Cargo graph.")
            target = output / name
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            stream = archive.extractfile(member)
            require(stream is not None, "A copied Cargo source member could not be read.")
            content = inputs.get(name, stream.read())
            if name == MANIFEST:
                default = b'default-run = "healthmd"'
                bin_name = b'name = "healthmd"\npath = "src/main.rs"'
                require(content.count(default) == content.count(bin_name) == 1,
                        "The incumbent binary manifest no longer has the reviewed alias preimage.")
                name_bytes = alias.encode()
                content = content.replace(default, b'default-run = "' + name_bytes + b'"')
                content = content.replace(bin_name, b'name = "' + name_bytes + b'"\npath = "src/main.rs"')
            save(target, content)
    for path in allowed:
        path = Path(path)
        if not (output / path).exists():
            save(output / path, inputs[path])
    return revision, digest(data)


def step(run, name, command, cwd, env, trace, timeout):
    argv = list(map(str, command))
    with (run / (name + ".stdout")).open("xb") as out, (run / (name + ".stderr")).open("xb") as err:
        result = subprocess.run(argv, cwd=cwd, env=env, stdout=out, stderr=err, timeout=timeout)
    trace.append({"command": argv, "exit": result.returncode})
    require(result.returncode == 0, f"The local compilation step failed: {name}.")


def file_identity(path):
    info = path.lstat()
    return [info.st_dev, info.st_ino, info.st_size, info.st_mode, info.st_mtime_ns,
            digest(path.read_bytes())]


def alias_outputs(debug, alias):
    prefix = alias.replace("-", "_")
    binaries = set(debug.glob(alias + "*")) | set((debug / "deps").glob(prefix + "-*"))
    fingerprints = {debug / ".fingerprint" / ("healthmd-cli-" + p.stem.rsplit("-", 1)[1])
                    for p in binaries if p.parent == debug / "deps" and p.suffix == ".d"}
    cache = set((debug / "incremental").glob(prefix + "-*"))
    return binaries, fingerprints, cache


def remove_owned_alias(debug, alias, source, published):
    files, fingerprints, cache = alias_outputs(debug, alias)
    top = debug / alias
    depfile = top.with_suffix(".d")
    require(top in files and depfile in files and os.fsencode(source) in depfile.read_bytes(),
            "The local compilation alias cannot be retired without its exact source custody.")
    mode = (top.stat().st_mode & 0o777)
    require(mode & 0o100 and top.read_bytes() == published, "The local alias image changed.")
    units = {p for p in files if p.parent == debug / "deps" and p.suffix == ".d"}
    require(len(units) == 1, "Expected a single compiler unit for the isolated alias.")
    unit = next(iter(units))
    require(re.fullmatch(re.escape(alias.replace("-", "_")) + r"-[a-f0-9]{16}", unit.stem)
            and unit.with_suffix("") in files and unit.with_suffix("").read_bytes() == published
            and all(p in {top, depfile} or p.parent == unit.parent
                    and p.name.partition(".")[0] == unit.stem for p in files),
            "The compiler did not leave one exact local alias custody set.")
    folders = fingerprints | cache
    paths = files | folders | {p for folder in folders for p in folder.rglob("*")}
    for path in paths:
        physical = path.lstat()
        require(path.resolve(strict=True) == path and physical.st_uid == os.geteuid()
                and physical.st_mode & 0o022 == 0
                and (stat.S_ISDIR(physical.st_mode) or stat.S_ISREG(physical.st_mode)),
                "Refused to retire an output outside the exact local compilation alias.")
    for path in sorted(paths, key=lambda p: len(p.parts), reverse=True):
        if path.is_dir():
            path.rmdir()
        else:
            path.unlink()
    return len(paths)


def main():
    options = argparse.ArgumentParser(description=__doc__)
    mode = options.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="Validate fixed inputs without building.")
    mode.add_argument("--run-id", help="Create one local output under .pi/cli-installed-schema-shadow.")
    operation = options.add_mutually_exclusive_group()
    operation.add_argument("--query-catalog", action="store_true", help="Select only the fixed piped query catalog observer.")
    operation.add_argument("--mcp-initialize", action="store_true", help="Select only the SQLite Agent Data stdio initialize observer.")
    operation.add_argument("--mcp-catalog", action="store_true", help="Select only the SQLite Agent Data stdio catalog observer.")
    operation.add_argument("--mcp-records", action="store_true", help="Select only the SQLite Agent Data stdio terminal records observer.")
    operation.add_argument("--mcp-artifacts", action="store_true", help="Select only the SQLite Agent Data stdio terminal artifacts observer.")
    operation.add_argument("--mcp-read-chunks", action="store_true", help="Select the frozen SQLite record and artifact read-chunk observer.")
    args = options.parse_args()
    require(platform.system() == "Darwin" and platform.machine() == "arm64",
            "This explicit local schema shadow build requires macOS arm64.")
    pins = dict(PINNED)
    closure_path, closure_length = ASSET, 100_111
    cfg = "healthmd_installed_schema_shadow"
    symbol = b"healthmd_c1_observe_installed_schema"
    provider_flags, bridge_flags = [], []
    alias_prefix = "healthmd-catalog-shadow-local-"
    if args.query_catalog:
        require(QUERY_ASSET_SEAL is not None, "The fixed query catalog bootstrap has not been sealed.")
        closure_length, pins[QUERY_ASSET] = QUERY_ASSET_SEAL
        closure_path = QUERY_ASSET
        cfg = "healthmd_installed_query_catalog_shadow"
        symbol = b"healthmd_c1_observe_installed_query_catalog"
        provider_flags = ["-DHEALTHMD_C1_QUERY_CATALOG_SHADOW=1"]
        bridge_flags = ["--cfg", "healthmd_c1_query_catalog_shadow_bridge"]
        alias_prefix = "healthmd-query-catalog-shadow-local-"
    if args.mcp_initialize:
        closure_length, pins[INITIALIZE_ASSET] = INITIALIZE_ASSET_SEAL
        closure_path = INITIALIZE_ASSET
        cfg = "healthmd_installed_mcp_initialize_shadow"
        symbol = b"healthmd_c1_observe_installed_mcp_initialize"
        provider_flags = ["-DHEALTHMD_C1_MCP_INITIALIZE_SHADOW=1"]
        bridge_flags = ["--cfg", "healthmd_c1_mcp_initialize_shadow_bridge"]
        alias_prefix = "healthmd-mcp-initialize-shadow-local-"
    if args.mcp_catalog:
        require(MCP_CATALOG_ASSET_SEAL is not None, "The fixed MCP catalog bootstrap has not been sealed.")
        closure_length, pins[MCP_CATALOG_ASSET] = MCP_CATALOG_ASSET_SEAL
        closure_path = MCP_CATALOG_ASSET
        cfg = "healthmd_installed_mcp_catalog_shadow"
        symbol = b"healthmd_c1_observe_installed_mcp_catalog"
        provider_flags = ["-DHEALTHMD_C1_MCP_CATALOG_SHADOW=1"]
        bridge_flags = ["--cfg", "healthmd_c1_mcp_catalog_shadow_bridge"]
        alias_prefix = "healthmd-mcp-catalog-shadow-local-"
    if args.mcp_records:
        require(MCP_RECORDS_ASSET_SEAL is not None, "The fixed MCP records bootstrap has not been sealed.")
        closure_length, pins[MCP_RECORDS_ASSET] = MCP_RECORDS_ASSET_SEAL
        closure_path = MCP_RECORDS_ASSET
        cfg = "healthmd_installed_mcp_records_shadow"
        symbol = b"healthmd_c1_observe_installed_mcp_records"
        provider_flags = ["-DHEALTHMD_C1_MCP_RECORDS_SHADOW=1"]
        bridge_flags = ["--cfg", "healthmd_c1_mcp_records_shadow_bridge"]
        alias_prefix = "healthmd-mcp-records-shadow-local-"
    if args.mcp_artifacts:
        require(MCP_ARTIFACTS_ASSET_SEAL is not None, "The fixed MCP artifacts bootstrap has not been sealed.")
        closure_length, pins[MCP_ARTIFACTS_ASSET] = MCP_ARTIFACTS_ASSET_SEAL
        closure_path = MCP_ARTIFACTS_ASSET
        cfg = "healthmd_installed_mcp_artifacts_shadow"
        symbol = b"healthmd_c1_observe_installed_mcp_artifacts"
        provider_flags = ["-DHEALTHMD_C1_MCP_ARTIFACTS_SHADOW=1"]
        bridge_flags = ["--cfg", "healthmd_c1_mcp_artifacts_shadow_bridge"]
        alias_prefix = "healthmd-mcp-artifacts-shadow-local-"
    if args.mcp_read_chunks:
        require(MCP_READ_CHUNKS_ASSET_SEAL is not None, "The fixed MCP read-chunks bootstrap has not been sealed.")
        closure_length, pins[MCP_READ_CHUNKS_ASSET] = MCP_READ_CHUNKS_ASSET_SEAL
        closure_path = MCP_READ_CHUNKS_ASSET
        cfg = "healthmd_installed_mcp_read_chunks_shadow"
        symbol = b"healthmd_c1_observe_installed_mcp_read_chunks"
        provider_flags = ["-DHEALTHMD_C1_MCP_READ_CHUNKS_SHADOW=1"]
        bridge_flags = ["--cfg", "healthmd_c1_mcp_read_chunks_shadow_bridge"]
        alias_prefix = "healthmd-mcp-read-chunks-shadow-local-"
    inputs = {name: checked_file(ROOT / name, sha) for name, sha in pins.items()}
    closure = inputs[closure_path]
    require(len(closure) == closure_length, "The selected fixed desktop bootstrap length changed.")
    if args.check:
        print("Verified exact local macOS arm64 schema shadow inputs.")
        return
    require(re.fullmatch(r"[a-z][a-z0-9-]{0,20}", args.run_id) is not None,
            "Use a short, lowercase local run ID.")
    os.umask(0o077)
    alias = alias_prefix + args.run_id
    run = ROOT / ".pi/cli-installed-schema-shadow" / args.run_id
    run.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(run.parent.resolve(strict=True) == run.parent, "The local output root cannot be a symlink.")
    run.mkdir(mode=0o700)
    source = run / "source"
    revision, source_hash = approved_graph(inputs, source, alias)
    header = b"inline constexpr unsigned char installedClosure[]={\n" + b"\n".join(
        b",".join(str(byte).encode() for byte in closure[off:off+30]) + b","
        for off in range(0, len(closure), 30)) + b"\n};\n"
    save(run / "installed-closure.inc", header)
    temp = run / "tmp"
    temp.mkdir(mode=0o700)
    clean = {"PATH": "/usr/bin:/bin", "HOME": str(run), "TMPDIR": str(temp), "LC_ALL": "C"}
    tool = Path.home() / ".cargo/bin/rustup"
    rustc = subprocess.check_output([tool, "which", "--toolchain", TOOLCHAIN, "rustc"],
                                    env={"PATH": clean["PATH"], "HOME": str(Path.home())}, cwd=run)
    compiler = Path(os.fsdecode(rustc).strip())
    target = ROOT / CLI / "target"
    require(target.resolve(strict=True) == target, "Use the existing canonical shared CLI target.")
    cargo = dict(clean, HOME=str(Path.home()), CARGO_TARGET_DIR=str(target), CARGO_NET_OFFLINE="true",
                 RUSTC=str(compiler), RUSTC_WRAPPER="", RUSTC_WORKSPACE_WRAPPER="",
                 CARGO_BUILD_RUSTC_WRAPPER="", MACOSX_DEPLOYMENT_TARGET="13.5")
    trace = []
    result = {"status": "incomplete", "source": revision, "source_archive_sha256": source_hash,
              "fixed_inputs": {str(path): sha for path, sha in pins.items()}, "steps": trace}
    obj = run / "provider.o"
    static = run / "libhealthmd_c1_provider.a"
    wrapper = run / "libhealthmd_darwin_provider.rlib"
    provider_source = run / "provider.cc"
    bridge_source = run / "bridge.rs"
    save(provider_source, inputs[NATIVE / "provider.cc"])
    save(bridge_source, inputs[NATIVE / "bridge.rs"])
    try:
        step(run, "compile-provider", ["/usr/bin/clang++", "-c", "-std=c++20", "-Wall", "-Wextra",
             "-Werror", "-O2", "-mmacosx-version-min=13.5", "-I", run,
             *provider_flags, provider_source, "-o", obj], run, clean, trace, 30)
        step(run, "archive-provider", ["/usr/bin/ar", "rcs", static, obj], run, clean, trace, 30)
        step(run, "compile-safe-bridge", [compiler, "--edition=2024", "--crate-name",
             "healthmd_darwin_provider", "--crate-type", "rlib", "-C", "opt-level=2",
             "-L", f"native={run}", *bridge_flags, bridge_source, "-o", wrapper], run, clean, trace, 30)
        debug = target / "debug"
        with queue():
            normal = debug / "healthmd"
            early = file_identity(normal) if normal.exists() else None
            require(not any(alias_outputs(debug, alias)), "The explicit local build alias is already occupied.")
            try:
                step(run, "link", [tool, "run", TOOLCHAIN, "cargo", "rustc", "--locked", "--offline",
                     "--package", "healthmd-cli", "--bin", alias, "-j", "2", "--message-format=json",
                     "--", "--cfg", cfg, f"--check-cfg=cfg({cfg})", "--extern",
                     f"healthmd_darwin_provider={wrapper}", "-L", f"native={run}",
                     "-l", "framework=Security", "-l", "framework=CoreFoundation",
                     "-l", "dylib=c++", "-l", "dylib=bsm"], source / CLI, cargo, trace, 900)
                rows = map(json.loads, (run / "link.stdout").read_bytes().splitlines())
                chosen, = [row for row in rows if row.get("reason") == "compiler-artifact"
                           and row["target"]["name"] == alias and row.get("executable")]
                require(chosen["target"]["src_path"] == str(source / CRATE / "src/main.rs")
                        and chosen["executable"] == str(debug / alias) and not chosen["fresh"],
                        "The linker did not report the exact local synthetic alias.")
                binary = (debug / alias).read_bytes()
                require(symbol in binary and
                        b"/libexec/healthmd-node" in binary and
                        b"HEALTHMD_DEV_SCHEMA_SHADOW_CONFIG" not in binary and
                        b"validation_timed_out" not in binary,
                        "The compiled binary has an unexpected local provider closure.")
                save(run / "healthmd", binary)
                (run / "healthmd").chmod(0o700)
                result["binary_sha256"] = digest(binary)
                result["retired_alias_paths"] = remove_owned_alias(debug, alias, source, binary)
                result["status"] = "compiled offline local catalog shadow only"
            finally:
                after = file_identity(normal) if normal.exists() else None
                require(early == after, "The incumbent ordinary build alias changed.")
                result["incumbent_unchanged"] = True
    finally:
        save(run / "receipt.json", (json.dumps(result, indent=2) + "\n").encode())
    print(run / "healthmd")


if __name__ == "__main__":
    main()
