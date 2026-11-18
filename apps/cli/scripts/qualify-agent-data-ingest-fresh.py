#!/usr/bin/env python3
"""Explicit private fresh Apple-v8 ingest qualification; never activates product ingestion."""
from pathlib import Path
import argparse
import calendar
import base64
from datetime import datetime
import hashlib
import importlib.util
import json
import os
import platform
import re
import signal
import sqlite3
import stat
import subprocess
import time

ROOT = Path(__file__).resolve().parents[3]
PROOF = ROOT / '.pi/rn-migration'
INGEST_FIXTURES = ROOT / 'apps/cli/tests/typescript-host/agent-data'
HOST = ROOT / 'apps/cli/tests/typescript-host'
FAILURE = b'healthmd: synthetic ingest fresh unavailable\n'
PROMOTION_HOOK = b'healthmd: synthetic fresh promotion commit hook\n'
INITIALIZATION_HOOK = b'healthmd: synthetic fresh initialization commit hook\n'


def load_helpers():
    path = ROOT / 'apps/cli/scripts/qualify-agent-data-ingest-replay.py'
    spec = importlib.util.spec_from_file_location('ingest_replay_qualification_helpers', path)
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    return helper


def app_id(database):
    assert database.is_file() and not database.is_symlink()
    connection = sqlite3.connect(database.as_uri() + '?mode=ro&immutable=1', uri=True)
    try:
        return connection.execute('PRAGMA application_id').fetchone()[0]
    finally:
        connection.close()


def native_provider_inputs(database, initialization_only=False):
    """Recover ONLY actual native host inputs, never expected derived index DTOs."""
    assert database.is_file() and not database.is_symlink()
    connection = sqlite3.connect(database.as_uri() + '?mode=ro&immutable=1', uri=True)
    try:
        store_id, = connection.execute("SELECT value FROM store_meta WHERE key='store_id'").fetchone()
        assert re.fullmatch('[0-9a-f]{32}', store_id) and store_id[12] == '4' and store_id[16] in '89ab'
        if initialization_only:
            assert connection.execute('SELECT count(*) FROM artifacts').fetchone()[0] == 0
            assert connection.execute('SELECT count(*) FROM ingested_partitions').fetchone()[0] == 0
            return {'store_id': store_id, 'first_imported_at': '', 'partition_accepted_at': ''}
        imported, = connection.execute('SELECT first_imported_at FROM artifacts').fetchone()
        accepted, = connection.execute('SELECT accepted_at FROM ingested_partitions').fetchone()
        assert connection.execute('SELECT count(*) FROM artifacts').fetchone()[0] == 1
        assert connection.execute('SELECT count(*) FROM ingested_partitions').fetchone()[0] == 1
    finally:
        connection.close()
    for value in (imported, accepted):
        assert re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3}|\.\d{6}|\.\d{9})?\+00:00', value)
    return {'store_id': store_id, 'first_imported_at': imported, 'partition_accepted_at': accepted}


def provider_time_ns(value):
    prefix, separator, fraction = value.removesuffix('+00:00').partition('.')
    seconds = calendar.timegm(datetime.strptime(prefix, '%Y-%m-%dT%H:%M:%S').timetuple())
    if separator:
        assert len(fraction) in (3, 6, 9) and fraction[-3:] != '000'
    return seconds * 1_000_000_000 + int(fraction.ljust(9, '0'))


def provider_header(values, abort_initialization=False, abort_promotion=False):
    # These ASCII strings are actual observed OS-provider return values. They never enter V8.
    fields = ''.join(f'inline constexpr char healthmd_fresh_test_{name}[] = {json.dumps(value)};\n'
                     for name, value in values.items())
    return ('#pragma once\n' + fields +
            f'inline constexpr bool healthmd_fresh_abort_initialization = {str(abort_initialization).lower()};\n' +
            f'inline constexpr bool healthmd_fresh_abort_promotion = {str(abort_promotion).lower()};\n').encode()



def scoped_environment(node, original):
    environment = {key: value for key, value in original.items()
                   if not (key.startswith('NODE_') and key != 'NODE_ENV')
                   and key not in ('OPENSSL_CONF', 'OPENSSL_MODULES', 'OPENSSL_ENGINES', 'HEALTHMD_CLI_DATA_DIR')}
    environment['PATH'] = str(node.parent) + os.pathsep + environment.get('PATH', '')
    return environment


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('node-prefix', 'libuv-prefix', 'simdjson-prefix', 'rust-cli', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    profile = parser.add_mutually_exclusive_group()
    profile.add_argument('--ordinary-providers', action='store_true',
                         help='Capture two fresh stores using real native UUID/time in the fixed test host.')
    profile.add_argument('--malformed', action='store_true',
                         help='Qualify the single verified malformed JSON fixture and zero-record fallback.')
    profile.add_argument('--checksum-rejection', action='store_true',
                         help='Qualify the fixed same-length checksum rejection and initialized-empty database.')
    args = parser.parse_args()
    ordinary = args.ordinary_providers
    malformed = args.malformed
    checksum_rejection = args.checksum_rejection
    fixture_scope = 'ingest-checksum-rejection' if checksum_rejection else 'ingest-malformed' if malformed else 'ingest-replay'
    fixtures = INGEST_FIXTURES / fixture_scope
    assert (platform.system(), platform.machine()) == ('Darwin', 'arm64')
    helper = load_helpers()
    output = args.output.resolve()
    assert output.is_relative_to(PROOF) and output != PROOF and not output.exists()
    output.mkdir(mode=0o700)
    provenance = json.loads((fixtures / 'capture-provenance.json').read_text())
    assert all(helper.sha(fixtures / name) == digest for name, digest in provenance['inputs_and_outputs'].items())
    rust = args.rust_cli.resolve()
    assert rust.is_relative_to(PROOF) and helper.sha(rust) == provenance['compiled_rust_cli_sha256']
    first = helper.snapshot(fixtures / 'first.sqlite')
    assert first[0] == 2 and app_id(fixtures / 'first.sqlite') == 0x484D4441
    if checksum_rejection:
        assert first[2]['sqlite_sequence'] == []
        assert all(not rows for table, rows in first[2].items() if table != 'store_meta')
        encoded = (fixtures / 'day.base64').read_bytes()
        upload = base64.b64decode(encoded.removesuffix(b'\n'), validate=True)
        assert base64.b64encode(upload) + b'\n' == encoded
        assert len(upload) == provenance['raw_upload_bytes'] == 21
        assert hashlib.sha256(upload).hexdigest() == provenance['raw_upload_sha256']
    else:
        assert first[2]['sqlite_sequence'] == [['ingested_partitions', 1]]
        upload = (fixtures / 'day.json').read_bytes()
    expected_receipt = (fixtures / 'receipt.json').read_bytes()
    expected_readback = (fixtures / 'readback.ndjson').read_bytes()
    requests = (fixtures / 'readback-requests.ndjson').read_bytes().splitlines(keepends=True)
    values = None if ordinary else native_provider_inputs(fixtures / 'first.sqlite', checksum_rejection)
    spec = importlib.util.spec_from_file_location('native_verify', ROOT / 'scripts/native/verify.py')
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    source = verify.snapshot(ROOT)
    node_prefix = args.node_prefix.resolve()
    node = node_prefix / 'bin/node'
    uv, simd = args.libuv_prefix.resolve(), args.simdjson_prefix.resolve()
    runtime, uv_library, simd_library = node_prefix / 'lib/libnode.147.dylib', uv / 'lib/libuv.dylib', simd / 'lib/libsimdjson_static.a'
    environment = scoped_environment(node, os.environ)
    cli_data = output / 'isolated-cli-data'
    cli_data.mkdir(mode=0o700)
    environment['HEALTHMD_CLI_DATA_DIR'] = str(cli_data)
    owners = ['agent-data-catalog-launcher.cc', 'agent-data-ingest-fresh-store.cc', 'agent-data-ingest-fresh-binding.cc']
    if ordinary:
        owners += ['agent-data-ingest-fresh-os-providers.cc', 'agent-data-ingest-fresh-os-providers.h']
    if checksum_rejection:
        owners.append('agent-data-ingest-checksum-rejection-test.cc')
    native_sources = {name: helper.sha(HOST / name) for name in owners}
    helper_sha = helper.sha(ROOT / 'apps/cli/scripts/qualify-agent-data-ingest-replay.py')
    bundler_sha = helper.sha(ROOT / 'apps/cli/scripts/bundle-agent-data-ingest-replay.mjs')
    receipt = {'status': 'running', 'scope': 'Private installed complete-v8 fresh ingest only; fixed synthetic roots',
               'source': source, 'native_call_sources': native_sources,
               'helper_sha256': helper_sha, 'bundler_sha256': bundler_sha,
               'qualifier_sha256': helper.sha(Path(__file__)),
               'environment_policy': {'removed_override_names': sorted(set(os.environ) - set(environment)),
                                      'isolated_cli_data': str(cli_data), 'node_path_prefix': str(node.parent), 'HOME_unchanged': environment.get('HOME') == os.environ.get('HOME')},
               'checks': [], 'contexts': [], 'controls': {},
               'fixture_profile': fixture_scope,
               'providers': {'source': 'macOS uuid_generate_random and independent CLOCK_REALTIME callbacks'} if ordinary
                            else {'source': 'immutable tracked actual first.sqlite native fields ONLY',
                                  'source_sha256': helper.sha(fixtures / 'first.sqlite'), 'values': values},
               'libraries': {str(p): helper.sha(p) for p in (node, runtime, uv_library, simd_library)}}

    def save():
        (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')

    def run(command, directory, label, expected_exit=0):
        command = list(map(str, command))
        child = subprocess.Popen(command, cwd=directory, env=environment, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        timed_out = False
        try:
            stdout, stderr = child.communicate(timeout=120)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                child.wait(timeout=3)
            stdout, stderr = child.communicate()
        (directory / (label + '.stdout')).write_bytes(stdout)
        (directory / (label + '.stderr')).write_bytes(stderr)
        receipt['checks'].append({'command': command, 'cwd': str(directory), 'label': label,
                                  'pid': child.pid, 'exit': child.returncode, 'timed_out': timed_out,
                                  'stdout_bytes': len(stdout), 'stderr_bytes': len(stderr)})
        save()
        assert not timed_out and child.returncode == expected_exit, label
        return subprocess.CompletedProcess(command, child.returncode, stdout, stderr)

    def state(database):
        return helper.snapshot(database), app_id(database)

    def saved_state(directory, label, database):
        result = state(database)
        # SQLite BLOBs remain exact; hex encoding here is evidence transport only.
        def encoded(value):
            if isinstance(value, bytes):
                return {'blob_hex': value.hex()}
            raise TypeError('Unexpected state value')
        (directory / (label + '.json')).write_text(json.dumps(result, default=encoded, indent=2) + '\n')
        return result

    def assert_store(directory):
        store = directory / 'store'
        database = store / 'store.sqlite'
        assert not store.is_symlink() and stat.S_IMODE(store.stat().st_mode) == 0o700
        assert not database.is_symlink() and database.is_file() and stat.S_IMODE(database.stat().st_mode) == 0o600
        assert sorted(p.name for p in store.iterdir()) == ['store.sqlite']
        return database

    def prepare(label, abort_initialization=False, abort_promotion=False, malformed_witness=False):
        directory = output / label
        directory.mkdir(mode=0o700)
        store = directory / 'store'
        store.mkdir(mode=0o700)
        database = store / 'store.sqlite'
        assert not database.exists() and not database.is_symlink()
        for name in ('manifest.json', 'day.json', 'full-grant.json'):
            path = directory / name
            path.write_bytes(upload if name == 'day.json' else (fixtures / name).read_bytes())
            path.chmod(0o600)
        bundle_profile = '--fresh-checksum-rejection' if checksum_rejection else '--fresh-malformed' if malformed else '--fresh'
        run([node, ROOT / 'apps/cli/scripts/bundle-agent-data-ingest-replay.mjs', directory, database,
             directory / 'manifest.json', directory / 'day.json', bundle_profile], directory, 'bundle')
        run([node, '--check', directory / 'installed-bootstrap.cjs'], directory, 'bundle-syntax')
        includes = directory / 'include'
        bundle = json.loads((directory / 'bundle-receipt.json').read_text())
        assert bundle['manifestSha256'] == provenance['inputs_and_outputs']['manifest.json']
        expected_upload = provenance['raw_upload_sha256'] if checksum_rejection else provenance['inputs_and_outputs']['day.json']
        assert bundle['uploadSha256'] == expected_upload
        header = includes / 'agent-data-ingest-fresh-providers.h'
        if not ordinary:
            header.write_bytes(provider_header(values, abort_initialization, abort_promotion))
            header.chmod(0o444)
        if malformed_witness:
            config = includes / 'agent-data-ingest-fresh-config.h'
            original = config.read_bytes()
            (directory / 'original-fresh-config.h').write_bytes(original)
            # Derive one separately attested control config. Never modify bundler or fixture inputs.
            pattern = rb'inline constexpr unsigned char healthmd_ingest_fresh_manifest\[\]\s*=\s*\{(?P<bytes>[^}]*)\};'
            matches = list(re.finditer(pattern, original))
            assert len(matches) == 1, 'Exactly one generated manifest declaration required'
            tokens = [token.strip() for token in matches[0].group('bytes').split(b',')]
            assert tokens and all(re.fullmatch(rb'0x[0-9a-f]{2}', token) for token in tokens)
            original_manifest = bytes(int(token, 16) for token in tokens)
            assert original_manifest == (directory / 'manifest.json').read_bytes()
            assert hashlib.sha256(original_manifest).hexdigest() == provenance['inputs_and_outputs']['manifest.json']
            replacement = b'inline constexpr unsigned char healthmd_ingest_fresh_manifest[] = {0x7b,0x7d};'
            match = matches[0]
            derived = original[:match.start()] + replacement + original[match.end():]
            config.write_bytes(derived)
            receipt['controls']['malformed_config_derivation'] = {
                'original_sha256': hashlib.sha256(original).hexdigest(),
                'derived_sha256': hashlib.sha256(derived).hexdigest(),
                'exact_manifest_hex': '7b7d', 'replaced_declarations': 1,
                'scope': 'Private initialized-empty witness only; no public negative receipt claim'}
            save()
        binary = directory / 'ingest-fresh'
        sources = ('agent-data-catalog-launcher.cc', 'agent-data-sqlite.cc', 'agent-data-value-sha256.cc',
                   'agent-data-cursor-mac.cc', 'agent-data-ingest-fresh-store.cc', 'agent-data-ingest-fresh-binding.cc')
        provider_flags = []
        if malformed:
            provider_flags.append('-DHEALTHMD_SYNTHETIC_INGEST_FALLBACK=1')
        if checksum_rejection:
            provider_flags.append('-DHEALTHMD_SYNTHETIC_INGEST_CHECKSUM_REJECTION=1')
        if ordinary:
            assert not abort_initialization and not abort_promotion and not malformed_witness and not header.exists()
            sources += ('agent-data-ingest-fresh-os-providers.cc',)
            provider_flags.append('-DHEALTHMD_SYNTHETIC_INGEST_FRESH_OS_PROVIDERS=1')
        run(['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror',
             '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1', '-DHEALTHMD_SYNTHETIC_INGEST_FRESH=1', *provider_flags,
             '-I' + str(includes), '-I' + str(HOST), '-isystem', node_prefix / 'include/node',
             '-isystem', uv / 'include', '-isystem', simd / 'include', *(HOST / name for name in sources),
             '-framework', 'Security', runtime, uv_library, simd_library, '-lsqlite3', '-o', binary], directory, 'native-build')
        if not ordinary:
            receipt['checks'].append({'label': label + '-immutable-provider-header', 'sha256': helper.sha(header),
                                      'abort_initialization': abort_initialization, 'abort_promotion': abort_promotion})
        assert not database.exists() and not database.is_symlink()
        return directory, database, binary

    def rejected(command, directory, label, stderr=FAILURE):
        result = run(command, directory, label, expected_exit=1)
        assert not result.stdout and result.stderr == stderr
        return result

    def failure_controls():
        directory, database, binary = prepare('symlink')
        sentinel = directory / 'owned-sentinel.bin'
        sentinel.write_bytes(b'healthmd synthetic native admission sentinel\n')
        sentinel.chmod(0o600)
        sentinel_bytes = sentinel.read_bytes()
        database.symlink_to(sentinel)
        rejected([binary, '--json', 'data', 'ingest'], directory, 'symlink-rejected')
        assert database.is_symlink() and database.readlink() == sentinel and sentinel.read_bytes() == sentinel_bytes
        assert sorted(p.name for p in (directory / 'store').iterdir()) == ['store.sqlite']
        receipt['controls']['symlink_owned_sentinel_unchanged'] = True

        directory, database, binary = prepare('initialized-empty-witness', malformed_witness=True)
        rejected([binary, '--json', 'data', 'ingest'], directory, 'malformed-private-witness')
        assert_store(directory)
        initialized = saved_state(directory, 'initialized-empty-state', database)
        assert initialized[0][0] == 2 and initialized[1] == 0x484D4441 and initialized[0][1] == first[1]
        assert initialized[0][2]['store_meta'] == sorted([
            ['store_id', values['store_id']],
            ['content_revision', hashlib.sha256(b'healthmd.agent-data.sqlite.revision.v1\n' + values['store_id'].encode()).hexdigest()]])
        assert all(not rows for name, rows in initialized[0][2].items() if name != 'store_meta')

        directory, database, binary = prepare('promotion-abort', abort_promotion=True)
        rejected([binary, '--json', 'data', 'ingest'], directory, 'promotion-commit-aborted', PROMOTION_HOOK + FAILURE)
        assert_store(directory)
        rolled_back = saved_state(directory, 'promotion-rollback-state', database)
        assert rolled_back == initialized
        receipt['controls']['promotion_abort_exact_independent_initialized_empty_state'] = {
            'actual_native_commit_callback_marker': PROMOTION_HOOK.decode().strip(),
            'exact_marker_once_before_FAILURE': True, 'exact_cold_state': True}

        directory, database, binary = prepare('initialization-abort', abort_initialization=True)
        rejected([binary, '--json', 'data', 'ingest'], directory, 'initialization-commit-aborted', INITIALIZATION_HOOK + FAILURE)
        assert_store(directory)
        uninitialized = saved_state(directory, 'initialization-rollback-state', database)
        assert uninitialized == ((0, [], {}), 0)
        receipt['controls']['initialization_abort_empty_schema_appId_userVersion_zero'] = {
            'actual_native_commit_callback_marker': INITIALIZATION_HOOK.decode().strip(),
            'exact_marker_once_before_FAILURE': True, 'empty_schema_and_tables': True, 'application_id': 0, 'user_version': 0}

    def checksum_native_controls():
        for enabled, marker in [
            (True, b'passed checksum scope: initialized-empty, native facts exact, no token/promotion\n'),
            (False, b'passed disabled checksum scope: no initialization or provider calls\n'),
        ]:
            label = 'checksum-native-enabled' if enabled else 'checksum-native-disabled'
            directory = output / label
            directory.mkdir(mode=0o700)
            binary = directory / 'checksum-control'
            metadata = dict(first[2]['store_meta'])
            assert metadata['store_id'] == values['store_id']
            flags = ['-DHEALTHMD_SYNTHETIC_INGEST_FRESH=1',
                     '-DHEALTHMD_SYNTHETIC_CHECKSUM_TEST_ROOT=' + json.dumps(str(directory)),
                     '-DHEALTHMD_SYNTHETIC_CHECKSUM_TEST_STORE_ID=' + json.dumps(metadata['store_id']),
                     '-DHEALTHMD_SYNTHETIC_CHECKSUM_TEST_INITIAL_REVISION=' + json.dumps(metadata['content_revision'])]
            if enabled:
                flags.append('-DHEALTHMD_SYNTHETIC_INGEST_CHECKSUM_REJECTION=1')
            run(['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror', *flags, '-I' + str(HOST),
                 HOST / 'agent-data-ingest-fresh-store.cc',
                 HOST / 'agent-data-ingest-checksum-rejection-test.cc', '-lsqlite3', '-o', binary],
                directory, label + '-build')
            actual = run([binary], directory, label)
            assert actual.stdout == marker and not actual.stderr
            results = saved_state(directory, 'native-control-state', directory / 'checksum-rejection.sqlite')
            assert results == ((first, 0x484D4441) if enabled else ((0, [], {}), 0))
            receipt['controls'][label] = {'binary_sha256': helper.sha(binary), 'exact_result': marker.decode().strip(),
                                          'database_sha256': helper.sha(directory / 'checksum-rejection.sqlite')}
            save()

    save()
    assert run([node, '--version'], output, 'node-version').stdout == b'v26.13.0\n'
    common = Path(verify.git(ROOT, 'rev-parse', '--git-common-dir'))
    if not common.is_absolute():
        common = ROOT / common
    with verify.build_lock(common / 'healthmd-native-verification.lock', 900):
        for trial in (1, 2):
            directory, database, binary = prepare('context-' + str(trial))
            command = [binary, '--json', 'data', 'ingest']
            rejected([*command, '--unexpected'], directory, 'unadmitted-argv-before-open')
            assert not database.exists() and list((directory / 'store').iterdir()) == []
            started = time.time_ns()
            actual = run(command, directory, 'installed-fresh')
            finished = time.time_ns()
            assert actual.stdout == expected_receipt and not actual.stderr
            assert_store(directory)
            committed = saved_state(directory, 'fresh-state', database)
            if ordinary:
                observed = native_provider_inputs(database)
                imported = provider_time_ns(observed['first_imported_at'])
                accepted = provider_time_ns(observed['partition_accepted_at'])
                assert started <= imported <= accepted <= finished
                # Observed native values are retained verbatim for the independent source-copied Rust replay.
                (directory / 'ordinary-provider-inputs.json').write_text(json.dumps(observed, indent=2) + '\n')
                assert committed[0][:2] == first[:2] and committed[1] == 0x484D4441
                assert committed[0][2]['artifacts'][0][6] == (fixtures / 'day.json').read_bytes()
            else:
                assert committed == (first, 0x484D4441)
            if checksum_rejection:
                assert committed[0][2]['sqlite_sequence'] == []
                assert all(not rows for table, rows in committed[0][2].items() if table != 'store_meta')
            else:
                assert committed[0][2]['sqlite_sequence'] == [['ingested_partitions', 1]]
            if malformed:
                tables = committed[0][2]
                assert tables['records'] == [] and tables['artifact_detail_levels'] == []
                assert tables['artifacts'][0][5] == 0
                assert tables['artifacts'][0][6] == (fixtures / 'day.json').read_bytes()
            cold_command = [str(rust), '--json', 'mcp', 'serve-data', '--database', str(database),
                            '--grant', str(directory / 'full-grant.json')]
            cold = helper.readback(cold_command, requests, environment)
            (directory / 'cold-readback.ndjson').write_bytes(cold)
            assert state(database) == committed
            if not ordinary:
                assert cold == expected_readback
            before = helper.sha(database)
            rejected(command, directory, 'existing-file-second-run')
            assert helper.sha(database) == before and state(database) == committed
            assert_store(directory)
            case_receipt = {'candidate_sha256': helper.sha(binary), 'database_sha256': before,
                            'cold_public_Rust_readback_sha256': helper.sha(directory / 'cold-readback.ndjson')}
            if ordinary:
                case_receipt.update(native_provider_inputs=observed, native_clock_window_nanoseconds=[str(started), str(finished)])
            else:
                case_receipt.update(ALL_typed_SQL_tables_and_schema_and_ids_exact=True, exact_cold_public_Rust_readback=True)
            receipt['contexts'].append(case_receipt)
            save()

        if checksum_rejection:
            checksum_native_controls()
        elif not ordinary:
            failure_controls()
    assert source == verify.snapshot(ROOT)
    assert all(helper.sha(HOST / name) == digest for name, digest in native_sources.items())
    assert helper.sha(ROOT / 'apps/cli/scripts/qualify-agent-data-ingest-replay.py') == helper_sha
    assert helper.sha(ROOT / 'apps/cli/scripts/bundle-agent-data-ingest-replay.mjs') == bundler_sha
    assert all(helper.sha(fixtures / name) == digest for name, digest in provenance['inputs_and_outputs'].items())
    if ordinary:
        captured = [row['native_provider_inputs'] for row in receipt['contexts']]
        assert captured[0]['store_id'] != captured[1]['store_id']
        (output / 'ordinary-provider-inputs.json').write_text(json.dumps(captured, indent=2) + '\n')
        receipt.update(status='passed_installed_awaiting_exact_rust_provider_replay',
                       committed_scope='Two fresh installed synthetic roots using ordinary native UUID and clock.',
                       unrun=['Source-copied Rust full parity with these exact native inputs', 'Production activation, real paths, and release/signing'])
        save()
        print(output / 'receipt.json')
        return
    description = ('Private installed malformed complete Apple-v8 payload through exact zero-record fallback'
                   if malformed else 'Private installed fresh complete Apple-v8 on two synthetic roots')
    if checksum_rejection:
        receipt.update(status='passed', committed_scope='Two installed same-length checksum rejections with exact initialized-empty state',
                       unrun=['Other input rejection shapes and production activation', 'Ordinary, signed and cross-OS credential data',
                              'Actual disk crash/upgrade/rollback window'])
        save()
        print(output / 'receipt.json')
        return
    receipt.update(status='passed', committed_scope=description,
                   rollback_scope='Exact typed initialized-empty promotion rollback + separate empty-schema initialization abort',
                   unrun=['Ordinary OS clock/RNG providers, production activation and real stores',
                          'Crash/power-loss/commit-unknown/concurrent writer and general filesystem qualification',
                          'Other ingestion kinds/formats, schema upgrades, other OS and release/signing'])
    save()
    print(output / 'receipt.json')


if __name__ == '__main__':
    main()
