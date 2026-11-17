#!/usr/bin/env python3
"""Qualify the private complete-v8 replay with a closed installed macOS host."""
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import os
import platform
import selectors
import shutil
import sqlite3
import struct
import subprocess
import time

ROOT = Path(__file__).resolve().parents[3]
PROOF = ROOT / '.pi/rn-migration'
FIXTURES = ROOT / 'apps/cli/tests/typescript-host/agent-data/ingest-replay'
HOST = ROOT / 'apps/cli/tests/typescript-host'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def snapshot(database):
    def cell(value):
        if isinstance(value, float):
            return {'float_bits': struct.pack('>d', value).hex()}
        return value

    database_uri = database.as_uri() + '?mode=ro&immutable=1'
    connection = sqlite3.connect(database_uri, uri=True)
    try:
        version = connection.execute('PRAGMA user_version').fetchone()[0]
        schema = connection.execute('SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name').fetchall()
        tables = {}
        for kind, name, _, _ in schema:
            if kind != 'table':
                continue
            quoted = '"' + name.replace('"', '""') + '"'
            columns = connection.execute('PRAGMA table_info(' + quoted + ')').fetchall()
            positions = ','.join(str(index + 1) for index in range(len(columns)))
            rows = connection.execute('SELECT * FROM ' + quoted + ' ORDER BY ' + positions).fetchall()
            tables[name] = [[cell(value) for value in row] for row in rows]
        return version, schema, tables
    finally:
        connection.close()


def readback(command, requests, environment):
    child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=environment)
    deadline = time.monotonic() + 25
    result = bytearray()
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(child.stdout, selectors.EVENT_READ)
            for index, request in enumerate(requests, start=1):
                child.stdin.write(request)
                child.stdin.flush()
                while result.count(b'\n') < index:
                    remaining = deadline - time.monotonic()
                    assert remaining > 0 and selector.select(remaining), 'Bounded cold readback timed out'
                    chunk = os.read(child.stdout.fileno(), 65_536)
                    assert chunk and len(result) + len(chunk) <= 1_048_576
                    result.extend(chunk)
                assert result.count(b'\n') == index and json.loads(result.splitlines()[-1])['id'] == index
        child.stdin.close()
        child.stdin = None
        stdout, stderr = child.communicate(timeout=3)
        assert child.returncode == 0 and not stdout and not stderr
        return bytes(result)
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=3)
        for stream in (child.stdin, child.stdout, child.stderr):
            if stream is not None and not stream.closed:
                stream.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ('node-prefix', 'libuv-prefix', 'simdjson-prefix', 'rust-cli', 'output'):
        parser.add_argument('--' + option, type=Path, required=True)
    args = parser.parse_args()
    assert (platform.system(), platform.machine()) == ('Darwin', 'arm64')
    output = args.output.resolve()
    assert output.is_relative_to(PROOF) and output != PROOF and not output.exists()
    output.mkdir(mode=0o700)
    provenance = json.loads((FIXTURES / 'capture-provenance.json').read_text())
    assert all(sha(FIXTURES / name) == expected for name, expected in provenance['inputs_and_outputs'].items())
    rust = args.rust_cli.resolve()
    assert rust.is_relative_to(PROOF) and sha(rust) == provenance['compiled_rust_cli_sha256']
    expected = (FIXTURES / 'receipt.json').read_bytes()
    requests = (FIXTURES / 'readback-requests.ndjson').read_bytes().splitlines(keepends=True)
    expected_readback = (FIXTURES / 'readback.ndjson').read_bytes()
    first = snapshot(FIXTURES / 'first.sqlite')
    replayed = snapshot(FIXTURES / 'replay.sqlite')
    assert first[0] == replayed[0] == provenance['schema_version'] == 2
    assert first[2]['sqlite_sequence'] == [['ingested_partitions', 1]]
    assert replayed[2]['sqlite_sequence'] == [['ingested_partitions', 2]]

    spec = importlib.util.spec_from_file_location('verify', ROOT / 'scripts/native/verify.py')
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    source = verify.snapshot(ROOT)
    node = args.node_prefix.resolve() / 'bin/node'
    uv = args.libuv_prefix.resolve()
    simd = args.simdjson_prefix.resolve()
    runtime = args.node_prefix.resolve() / 'lib/libnode.147.dylib'
    uv_library = uv / 'lib/libuv.dylib'
    simd_library = simd / 'lib/libsimdjson_static.a'
    environment = os.environ.copy()
    environment.pop('HEALTHMD_CLI_DATA_DIR', None)
    environment['PATH'] = str(node.parent) + ':' + environment['PATH']
    receipt = {'status': 'running', 'source': source, 'checks': [], 'contexts': [],
               'libraries': {str(p): sha(p) for p in (node, runtime, uv_library, simd_library)}}

    def save():
        (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')

    def run(command, directory, label, exit_code=0):
        command = list(map(str, command))
        result = subprocess.run(command, cwd=directory, env=environment, stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=120)
        (directory / f'{label}.stdout').write_bytes(result.stdout)
        (directory / f'{label}.stderr').write_bytes(result.stderr)
        receipt['checks'].append({'command': command, 'cwd': str(directory), 'label': label, 'exit': result.returncode})
        save()
        assert result.returncode == exit_code, label
        return result

    save()
    common = Path(verify.git(ROOT, 'rev-parse', '--git-common-dir'))
    with verify.build_lock(ROOT / common / 'healthmd-native-verification.lock', 600):
        for trial in (1, 2):
            directory = output / f'context-{trial}'
            store = directory / 'store'
            store.mkdir(parents=True, mode=0o700)
            database = store / 'store.sqlite'
            shutil.copyfile(FIXTURES / 'first.sqlite', database)
            database.chmod(0o600)
            assert snapshot(database) == first
            for name in ('manifest.json', 'day.json', 'full-grant.json'):
                shutil.copyfile(FIXTURES / name, directory / name)
            run([node, ROOT / 'apps/cli/scripts/bundle-agent-data-ingest-replay.mjs',
                 directory, database, directory / 'manifest.json', directory / 'day.json'], directory, 'bundle')
            run([node, '--check', directory / 'installed-bootstrap.cjs'], directory, 'bundle-syntax')
            binary = directory / 'ingest-replay'
            includes = directory / 'include'
            flags = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror', '-DHEALTHMD_SYNTHETIC_INGEST_REPLAY=1',
                     '-I' + str(includes), '-I' + str(HOST)]
            names = ('agent-data-catalog-launcher.cc', 'agent-data-sqlite.cc', 'agent-data-value-sha256.cc',
                     'agent-data-cursor-mac.cc', 'agent-data-ingest-replay.cc', 'agent-data-ingest-replay-binding.cc')
            run([*flags, '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                 '-isystem', args.node_prefix.resolve() / 'include/node', '-isystem', uv / 'include',
                 '-isystem', simd / 'include', *(HOST / name for name in names), '-framework', 'Security',
                 runtime, uv_library, simd_library, '-lsqlite3', '-o', binary], directory, 'native-build')
            command = [binary, '--json', 'data', 'ingest']
            actual = run(command, directory, 'installed-replay')
            assert actual.stdout == expected and not actual.stderr and snapshot(database) == replayed
            cold_command = [str(rust), '--json', 'mcp', 'serve-data', '--database', str(database),
                            '--grant', str(directory / 'full-grant.json')]
            cold = readback(cold_command, requests, environment)
            (directory / 'cold-readback.ndjson').write_bytes(cold)
            assert cold == expected_readback and snapshot(database) == replayed
            receipt['checks'].append({'command': cold_command, 'label': 'cold-incumbent-readback', 'exit': 0})
            after = sha(database)
            for label, args_for_check in [('unadmitted-argv', [*command, '--unexpected']), ('consumed-start-state', command)]:
                rejected = run(args_for_check, directory, label, exit_code=1)
                assert not rejected.stdout and rejected.stderr == b'healthmd: synthetic ingest replay unavailable\n'
                assert sha(database) == after
            assert [entry.name for entry in store.iterdir()] == ['store.sqlite']
            receipt['contexts'].append({'candidate_sha256': sha(binary), 'post_database_sha256': after})

        # Each case closed. Restore only the third, privately owned copy to test rollback.
        directory = output / 'rollback'
        store = directory / 'store'
        store.mkdir(parents=True, mode=0o700)
        database = store / 'store.sqlite'
        shutil.copyfile(FIXTURES / 'first.sqlite', database)
        database.chmod(0o600)
        initial_bytes = database.read_bytes()
        hex_path = ''.join('\\x' + format(byte, '02x') for byte in str(database).encode())
        upload = ','.join(map(str, (FIXTURES / 'day.json').read_bytes()))
        (directory / 'agent-data-ingest-replay-config.h').write_text(
            f'#pragma once\ninline constexpr char healthmd_ingest_replay_database_path[]="{hex_path}";\n'
            f'inline constexpr unsigned char healthmd_ingest_replay_upload[]={{{upload}}};\n')
        binary = directory / 'rollback-control'
        run(['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror', '-DHEALTHMD_SYNTHETIC_INGEST_REPLAY=1',
             '-I' + str(directory), '-I' + str(HOST), HOST / 'agent-data-ingest-replay-rollback-test.cc',
             HOST / 'agent-data-ingest-replay.cc', '-lsqlite3', '-o', binary], directory, 'native-rollback-build')
        control = run([binary], directory, 'native-rollback')
        observed = json.loads(control.stdout)
        assert not control.stderr and observed['commit_hook_calls'] == 1 and observed['native_outcome'] == 'commit_unknown'
        assert not observed['success'] and snapshot(database) == first and database.read_bytes() == initial_bytes
        assert [entry.name for entry in store.iterdir()] == ['store.sqlite']
    assert source == verify.snapshot(ROOT)
    assert all(sha(FIXTURES / name) == expected for name, expected in provenance['inputs_and_outputs'].items())
    receipt.update(status='passed', committed_scope='private complete replay on two actual fixed state copies',
                   rollback={'commit_hook_calls': 1, 'exact_cold_state': True, 'unchanged_database_bytes': True},
                   unrun=['fresh ingest, other manifest profiles, production authority', 'real power-loss or concurrent writes',
                          'general path admission, release signing and other operating systems'])
    save()
    print(output / 'receipt.json')


if __name__ == '__main__':
    main()
