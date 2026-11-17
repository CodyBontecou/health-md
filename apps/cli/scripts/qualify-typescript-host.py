#!/usr/bin/env python3
"""Explicit local synthetic bootstrap conformance. Never opens credentials or a device."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import selectors
import shutil
import signal
import stat
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[3]
FIXTURE_SHA = '95b432b1941e7ea2f12f079abdf5afc8ac28fce8ac7814976dbaa46c548db895'
CATALOG_SHA = '95916b6ec03600cb34e27db81b6facba33f5e4d67fe63ea81ddfc65abdb301dc'
RAW_CORPUS_SHA = 'ac4d43c30308dc756f54901e48344ab68b8b670e858f8d8f288a2f4927298fe7'
RAW_CLI_SHA = '2ce5202e2072ed5c8ae1e10ecc34379c7066f06112301fa086b0e998b428a02e'
RAW_EXTRA_SHA = 'dbfc3cbe556734921c35e65e89aad2035dcc09f1fbacde05dc9bda66ae52a664'
RAW_MULTI_SHA = '4aaf3710c727889723e08e97cc6c27bf3664c44ecac0f04d52dedd6e437c9046'
IDENTITY_SHA = '5fec21b582fc5d8c7819463784610f9644ad8d7028685ff979f15406e062dd0a'
HELPER_GET_SHA = '942494b1872784e79678bf60e0a53310dd4beacc49ea0408690c133abe59af51'
HELPER_EXTRA_SHA = '2111e7ed4602bcc05d39fd73dea6ce0d91ac296f4b7a5a3128cae7a43a3cc556'
RUST188_SHA = '9030fe5807ec915623cc73654d98150beb99237ad963c58f1cc921c1f1d4f96b'


def sha(path):
    value = hashlib.sha256()
    with Path(path).open('rb') as source:
        for chunk in iter(lambda: source.read(1048576), b''):
            value.update(chunk)
    return value.hexdigest()


def run(command, cwd, environment, timeout=30, hold_stdin=False):
    child = subprocess.Popen(command, cwd=cwd, env=environment, stdin=subprocess.PIPE if hold_stdin else subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    streams = [bytearray(), bytearray()]
    deadline = time.monotonic() + timeout
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(child.stdout, selectors.EVENT_READ, 0)
            selector.register(child.stderr, selectors.EVENT_READ, 1)
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise RuntimeError('owned conformance process timed out')
                for key, _ in selector.select(remaining):
                    chunk = os.read(key.fileobj.fileno(), 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    streams[key.data].extend(chunk)
                    if len(streams[key.data]) > 16 * 1024 * 1024:
                        raise RuntimeError('owned conformance output exceeded 16 MiB per stream')
        child.wait(timeout=max(0.001, deadline - time.monotonic()))
    except BaseException:
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.wait()
        raise
    finally:
        if child.stdin is not None:
            child.stdin.close()
        child.stdout.close()
        child.stderr.close()
    return child.returncode, bytes(streams[0]), bytes(streams[1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node-prefix', type=Path, required=True)
    parser.add_argument('--libuv-prefix', type=Path, required=True)
    parser.add_argument('--output', type=Path, help='New, task-owned output directory; must not already exist')
    parser.add_argument('--fixture-case', default='mixed-platforms',
                        help='Immutable successful corpus case compiled into this synthetic executable')
    parser.add_argument('--raw-fixture-case', help='Compile one frozen raw credential case instead of typed metadata')
    parser.add_argument('--existing-identity-case',
                        help='Compile one frozen existing identity.json file; requires --same-image-get --raw-fixture-case valid')
    parser.add_argument('--helper-pre-canceled', action='store_true',
                        help='Compile a fixed pre-canceled helper request; requires --same-image-get --raw-fixture-case valid')
    parser.add_argument('--helper-timeout', action='store_true',
                        help='Compile a blocking synthetic helper and 500ms parent deadline; requires --same-image-get --raw-fixture-case valid')
    parser.add_argument('--native-get-failure', action='store_true',
                        help='Compile a fixed injected native GET failure; requires --same-image-get --raw-fixture-case valid')
    parser.add_argument('--same-image-get', action='store_true',
                        help='Route the fixed synthetic raw credential GET through an authenticated native child')
    parser.add_argument('--simdjson-prefix', type=Path, help='Existing simdjson 5.0.6 SDK; required for raw fixtures')
    args = parser.parse_args()
    if platform.system() != 'Darwin' or platform.machine() != 'arm64':
        parser.error('This local proof currently qualifies macOS arm64 only; other targets remain unrun.')
    node_prefix, uv_prefix = args.node_prefix.resolve(), args.libuv_prefix.resolve()
    node = node_prefix / 'bin/node'
    runtime, uv_library = node_prefix / 'lib/libnode.147.dylib', uv_prefix / 'lib/libuv.dylib'
    if not all(p.is_file() for p in [node, runtime, uv_library, node_prefix / 'include/node/node.h', uv_prefix / 'include/uv.h']):
        parser.error('The explicitly selected Node SDK and libuv headers/libraries must already exist.')
    environment = {k: v for k, v in os.environ.items()
                   if not (k.startswith('NODE_') and k != 'NODE_ENV')
                   and k not in ['OPENSSL_CONF', 'OPENSSL_MODULES', 'OPENSSL_ENGINES']}
    environment['PATH'] = str(node.parent) + os.pathsep + environment.get('PATH', '')
    code, stdout, _ = run([str(node), '--version'], ROOT, environment)
    if code or stdout != b'v26.13.0\n':
        parser.error('Closed-host conformance pins Node 26.13.0; ordinary Node24 preview qualification is separate.')
    if args.output:
        output = args.output.resolve()
        output.mkdir(parents=True, exist_ok=False)
    else:
        parent = ROOT / '.pi/desktop-host-conformance'
        parent.mkdir(parents=True, exist_ok=True)
        output = Path(tempfile.mkdtemp(prefix='run-', dir=parent))
    spec = importlib.util.spec_from_file_location('native_verify', ROOT / 'scripts/native/verify.py')
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    common = Path(verify.git(ROOT, 'rev-parse', '--git-common-dir'))
    if not common.is_absolute():
        common = ROOT / common
    fixture_path = ROOT / 'packages/healthmd-typescript/tests/fixtures/desktop-direct-devices-rust-v1.json'
    assert sha(fixture_path) == FIXTURE_SHA, 'immutable native fixture changed'
    cases = json.loads(fixture_path.read_text())['cases']
    sample = next((c for c in cases if c['case_id'] == args.fixture_case), None)
    if sample is None or sample.get('native_reply', {}).get('status') != 'success':
        parser.error('--fixture-case must name an immutable successful native metadata case')
    fixed_owner = sample['native_reply']['installationId']
    raw_mode = args.raw_fixture_case is not None
    if args.same_image_get and not raw_mode:
        parser.error('--same-image-get requires one fixed --raw-fixture-case')
    if args.native_get_failure and not (args.same_image_get and args.raw_fixture_case == 'valid'):
        parser.error('--native-get-failure requires --same-image-get --raw-fixture-case valid')
    if args.helper_timeout and not (args.same_image_get and args.raw_fixture_case == 'valid' and not args.native_get_failure):
        parser.error('--helper-timeout requires --same-image-get --raw-fixture-case valid and excludes --native-get-failure')
    if args.helper_pre_canceled and not (args.same_image_get and args.raw_fixture_case == 'valid' and not args.native_get_failure and not args.helper_timeout):
        parser.error('--helper-pre-canceled requires --same-image-get --raw-fixture-case valid and excludes other faults')
    codec = ROOT / 'apps/cli/tests/typescript-host/codec'
    raw_flags = []
    if raw_mode:
        if args.fixture_case != 'mixed-platforms' or args.simdjson_prefix is None:
            parser.error('Raw mode requires --simdjson-prefix and cannot combine a typed fixture selection.')
        simd = args.simdjson_prefix.resolve()
        if not (simd / 'include/simdjson.h').is_file() or not (simd / 'lib/libsimdjson_static.a').is_file():
            parser.error('The selected simdjson SDK headers/static library must already exist.')
        multi = args.raw_fixture_case.startswith('multi-')
        raw_path = codec / ('fixtures/native-raw-multi-source-cli-v1.json' if multi else 'fixtures/native-raw-trust-rust-v2.json')
        expected_path = raw_path if multi else codec / 'fixtures/raw-credential-cli-expected-v1.json'
        raw_sha, expected_sha = (RAW_MULTI_SHA, RAW_MULTI_SHA) if multi else (RAW_CORPUS_SHA, RAW_CLI_SHA)
        assert (sha(raw_path) == raw_sha and sha(expected_path) == expected_sha
                and sha(codec / 'fixtures/native-raw-trust-rust-v2.json') == RAW_CORPUS_SHA
                and sha(codec / 'fixtures/extra-rust-v1.json') == RAW_EXTRA_SHA), 'immutable raw fixture changed'
        assert sha(codec / 'fixtures/rust188-requalification-v1.json') == RUST188_SHA, 'release compiler evidence changed'
        raw_case = next((c for c in json.loads(raw_path.read_text())['cases'] if c['case_id'] == args.raw_fixture_case), None)
        sample = next((c for c in json.loads(expected_path.read_text())['cases'] if c['case_id'] == args.raw_fixture_case), None)
        if raw_case is None or sample is None:
            parser.error('Unknown fixed raw credential case.')
        raw = raw_case['raw_input_utf8']
        assert sample.get('raw_input_missing', raw is None) == (raw is None)
        assert sample['raw_input_sha256'] == (None if raw is None else hashlib.sha256(raw.encode()).hexdigest())
        raw_flags = ['-fobjc-arc', '-fno-fast-math', '-ffp-contract=off', '-I' + str(codec),
                     '-isystem', str(simd / 'include')]
    if args.native_get_failure or args.helper_timeout or args.helper_pre_canceled:
        sample = next(c for c in cases if c['case_id'] == 'store-unavailable')
    identity_case = None
    identity_invalid = False
    if args.existing_identity_case is not None:
        if not (args.same_image_get and args.raw_fixture_case == 'valid') or args.helper_pre_canceled or args.helper_timeout or args.native_get_failure:
            parser.error('Existing identity mode requires --same-image-get --raw-fixture-case valid and excludes other faults')
        identity_path = codec / 'fixtures/native-identity-rust-v1.json'
        assert sha(identity_path) == IDENTITY_SHA, 'immutable identity fixture changed'
        identity_case = next((c for c in json.loads(identity_path.read_text())['cases'] if c['case_id'] == args.existing_identity_case), None)
        if identity_case is None:
            parser.error('Unknown frozen existing identity case')
        identity_invalid = not identity_case['result']['ok']
        if identity_invalid:
            sample = next(c for c in cases if c['case_id'] == 'store-unavailable')
        elif identity_case['result']['installation_uuid'].lower() != fixed_owner.lower():
            sample = next(c for c in cases if c['case_id'] == 'invalid-owner')
    rejected = next(c for c in cases if c['case_id'] == 'extra-argument')
    catalog_path = ROOT / 'packages/healthmd-typescript/tests/fixtures/desktop-direct-catalog-rust-v1.json'
    assert sha(catalog_path) == CATALOG_SHA, 'immutable native catalog changed'
    catalog = json.loads(catalog_path.read_text())
    receipt = {'scope': 'Synthetic native-to-TS bootstrap/closed-code conformance only', 'status': 'running',
               'source_before': verify.snapshot(ROOT), 'node_version': '26.13.0',
               'node_binary_sha256': sha(node), 'runtime_sha256': sha(runtime),
               'fixture_sha256': FIXTURE_SHA, 'fixture_case': args.raw_fixture_case if raw_mode else args.fixture_case,
               'native_get_failure': args.native_get_failure,
               'helper_timeout_ms': 500 if args.helper_timeout else None,
               'helper_pre_canceled': args.helper_pre_canceled,
               'existing_identity_case': args.existing_identity_case,
               'fixture_mode': 'same-image-get' if args.same_image_get else 'raw' if raw_mode else 'typed',
               'catalog_sha256': CATALOG_SHA, 'output': str(output), 'checks': [],
               'limitations': ['No real credential/store/principal/signing/upgrade qualification',
                               ('Raw cases test read-only decoding, not full trust mutation/persistence compatibility'
                                if raw_mode else 'Typed context does not qualify raw JSON/base64/date parsing or trust persistence'),
                               ('Same-image mode qualifies only its recorded synthetic GET cases; mutation and broader supervision faults remain pending'
                                if args.same_image_get else 'Raw fixtures qualify only the recorded read-only cases; mutation, helper framing and supervision remain pending'),
                               'The 10s helper operation deadline triggers owned-child kill/reap; kernel spawn/reap may overrun return wallclock',
                               'Dynamic local SDK dependency is not a redistributable release layout',
                               'Two names test bootstrap/data arguments only, not MCP serve compatibility',
                               'Other four release targets, full CLI/help, signal/lifecycle and GA rollback unrun']}

    def save():
        (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')

    save()
    with verify.build_lock(common / 'healthmd-native-verification.lock', 600):
        try:
            unit_binary = output / 'retained-context-test'
            command = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror',
                       '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                       str(ROOT / 'apps/cli/tests/typescript-host/retained-context.cc'),
                       str(ROOT / 'apps/cli/tests/typescript-host/retained-context-test.cc'), '-o', str(unit_binary)]
            code, stdout, stderr = run(command, ROOT, environment, 120)
            (output / 'retained-context-compile.log').write_bytes(stdout + stderr)
            receipt['checks'].append({'command': command, 'exit': code, 'kind': 'native context regression compile'})
            assert code == 0, 'native context regression compilation failed'
            code, stdout, stderr = run([str(unit_binary)], output, environment)
            (output / 'retained-context-test.log').write_bytes(stdout + stderr)
            receipt['checks'].append({'command': [str(unit_binary)], 'exit': code, 'kind': 'native context regressions'})
            assert code == 0 and not stderr, 'native context regression failed'
            identity_binary = output / 'existing-identity-file-test'
            command = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror',
                       '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                       str(ROOT / 'apps/cli/tests/typescript-host/existing-identity-file.cc'),
                       str(ROOT / 'apps/cli/tests/typescript-host/existing-identity-file-test.cc'),
                       '-o', str(identity_binary)]
            code, stdout, stderr = run(command, ROOT, environment, 120)
            (output / 'existing-identity-file-compile.log').write_bytes(stdout + stderr)
            receipt['checks'].append({'command': command, 'exit': code, 'kind': 'existing identity capability prerequisite compile'})
            assert code == 0, 'existing identity capability compilation failed'
            command = [str(identity_binary)]
            code, stdout, stderr = run(command, output, environment, 30)
            (output / 'existing-identity-file-test.log').write_bytes(stdout + stderr)
            receipt['checks'].append({'command': command, 'exit': code, 'kind': 'existing identity capability prerequisite checks'})
            assert code == 0 and not stderr, 'existing identity capability prerequisite failed'
            receipt['identity_capability_prerequisite'] = {
                'scope': 'File-capability unit checks only; composed identity mode has separate codec and packaged-host checks',
                'unrun': ['Positive existing non-UTF8 root: filesystem rejected fixture creation'] if b'UNRUN positive existing nonUTF8 root' in stdout else [],
                'security_difference': 'Final identity symlink/nonregular rejection tightens incumbent following/blocking; product compatibility review remains pending',
            }
            reader_binary = output / 'macos-trust-reader-test'
            command = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror',
                       '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                       str(ROOT / 'apps/cli/tests/typescript-host/macos-trust-reader.mm'),
                       str(ROOT / 'apps/cli/tests/typescript-host/macos-trust-reader-test.mm'),
                       '-framework', 'Security', '-framework', 'CoreFoundation', '-o', str(reader_binary)]
            code, stdout, stderr = run(command, ROOT, environment, 120)
            (output / 'macos-trust-reader-compile.log').write_bytes(stdout + stderr)
            receipt['checks'].append({'command': command, 'exit': code, 'kind': 'injected credential reader compile'})
            assert code == 0, 'injected credential reader compilation failed'
            code, stdout, stderr = run([str(reader_binary)], output, environment)
            (output / 'macos-trust-reader-test.log').write_bytes(stdout + stderr)
            receipt['checks'].append({'command': [str(reader_binary)], 'exit': code, 'kind': 'injected credential reader regressions'})
            assert code == 0 and not stderr, 'injected credential reader regression failed'
            if raw_mode:
                receipt['raw_fixture_sha256'] = raw_sha
                receipt['raw_cli_fixture_sha256'] = expected_sha
                receipt['rust188_requalification_sha256'] = RUST188_SHA
                receipt['simdjson_sdk_sha256'] = {str(p): sha(p) for p in [simd / 'include/simdjson.h', simd / 'lib/libsimdjson_static.a']}
                codec_sources = [str(codec / f) for f in ['trust-visitor.mm', 'ignored-json.cc', 'rust-number.cc', 'apple-date.cc']]
                codec_binary = output / 'native-codec-test'
                command = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror',
                           '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1', '-I' + str(ROOT / 'apps/cli/tests/typescript-host'),
                           *raw_flags, *codec_sources, str(codec / 'trust-visitor-test.mm'),
                           str(ROOT / 'apps/cli/tests/typescript-host/retained-context.cc'),
                           str(simd / 'lib/libsimdjson_static.a'), '-framework', 'Foundation', '-o', str(codec_binary)]
                code, stdout, stderr = run(command, ROOT, environment, 120)
                (output / 'native-codec-compile.log').write_bytes(stdout + stderr)
                receipt['checks'].append({'command': command, 'exit': code, 'kind': 'native codec compile'})
                assert code == 0, 'native codec compilation failed'
                command = [str(codec_binary), str(codec / 'fixtures/native-raw-trust-rust-v2.json'), str(codec / 'fixtures/extra-rust-v1.json')]
                code, stdout, stderr = run(command, ROOT, environment, 60)
                (output / 'native-codec-test.log').write_bytes(stdout + stderr)
                receipt['checks'].append({'command': command, 'exit': code, 'kind': '124 actual Rust native codec cases'})
                assert code == 0 and not stderr, 'native codec regression failed'
            if args.same_image_get:
                host_sources = ROOT / 'apps/cli/tests/typescript-host'
                helper_fixtures = [codec / 'fixtures/helper-get-rust-v1.json', codec / 'fixtures/helper-get-supplemental-rust-v1.json']
                assert [sha(p) for p in helper_fixtures] == [HELPER_GET_SHA, HELPER_EXTRA_SHA], 'immutable helper GET fixtures changed'
                helper_sources = [str(host_sources / 'helper-get-codec.cc'), str(codec / 'ignored-json.cc'), str(codec / 'rust-number.cc')]
                targets = [
                    ('helper-get-codec-test', 'helper-get-codec-test.cc', [str(p) for p in helper_fixtures]),
                    ('same-image-get-test', 'same-image-get-test.mm', []),
                    ('helper-get-child-test', 'helper-get-child-test.mm', []),
                ]
                if args.helper_timeout or args.helper_pre_canceled:
                    targets.append(('same-image-get-fault-test', 'same-image-get-fault-test.mm', []))
                for test, source, arguments in targets:
                    unit = output / test
                    command = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror',
                               '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1', '-I' + str(host_sources),
                               *raw_flags, *helper_sources, str(host_sources / source)]
                    if test != 'helper-get-codec-test':
                        command.append(str(host_sources / 'same-image-get.mm'))
                    if test == 'same-image-get-fault-test':
                        private = output / 'timeout-private'
                        private.mkdir(mode=0o700)
                        command += ['-DHEALTHMD_GET_TIMEOUT_STATE_PATH=' + json.dumps(str(private / 'entered'))]
                    command += [str(simd / 'lib/libsimdjson_static.a'), '-o', str(unit)]
                    code, stdout, stderr = run(command, ROOT, environment, 120)
                    (output / (test + '-compile.log')).write_bytes(stdout + stderr)
                    receipt['checks'].append({'command': command, 'exit': code, 'kind': test + ' compile'})
                    assert code == 0, test + ' compilation failed'
                    command = [str(unit), *arguments]
                    code, stdout, stderr = run(command, output, environment, 30)
                    (output / (test + '.log')).write_bytes(stdout + stderr)
                    receipt['checks'].append({'command': command, 'exit': code, 'kind': test + ' regressions'})
                    assert code == 0 and not stderr, test + ' regression failed'
                receipt['helper_get_fixture_sha256'] = [HELPER_GET_SHA, HELPER_EXTRA_SHA]
            if identity_case is not None:
                for test, sources, arguments in [
                    ('identity-clock-test', ['identity-clock.cc', 'identity-clock-test.cc'],
                     [str(codec / 'fixtures/native-identity-rust-v1.json'), 'strings']),
                    ('identity-visitor-test', ['identity-visitor.cc', 'identity-clock.cc', 'ignored-json.cc', 'identity-visitor-test.cc'], []),
                ]:
                    unit = output / test
                    command = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror',
                               '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                               '-I' + str(ROOT / 'apps/cli/tests/typescript-host'), *raw_flags,
                               *[str(codec / name) for name in sources],
                               str(simd / 'lib/libsimdjson_static.a'), '-o', str(unit)]
                    code, stdout, stderr = run(command, ROOT, environment, 120)
                    (output / (test + '-compile.log')).write_bytes(stdout + stderr)
                    receipt['checks'].append({'command': command, 'exit': code, 'kind': test + ' compile'})
                    assert code == 0, test + ' compilation failed'
                    command = [str(unit), *arguments]
                    code, stdout, stderr = run(command, output, environment, 30)
                    (output / (test + '.log')).write_bytes(stdout + stderr)
                    receipt['checks'].append({'command': command, 'exit': code, 'kind': test + ' exact Rust oracle checks'})
                    assert code == 0 and not stderr, test + ' failed'
            command = [str(node), str(ROOT / 'apps/cli/scripts/bundle-typescript-host-conformance.mjs'), str(output),
                       args.raw_fixture_case if raw_mode else args.fixture_case, 'raw-failure' if args.native_get_failure else 'raw' if raw_mode else 'typed']
            if identity_case is not None:
                command.append(args.existing_identity_case)
            code, stdout, stderr = run(command, ROOT, environment, 120)
            (output / 'bundle.log').write_bytes(stdout + stderr)
            receipt['checks'].append({'command': command, 'exit': code, 'kind': 'fixed TypeScript closure'})
            assert code == 0, 'fixed closure compilation failed'
            binary = output / 'healthmd'
            command = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                       '-isystem', str(node_prefix / 'include/node'), '-isystem', str(uv_prefix / 'include'),
                       '-I' + str(output / 'include'), '-I' + str(ROOT / 'apps/cli/tests/typescript-host'),
                       str(ROOT / 'apps/cli/tests/typescript-host/launcher.cc'),
                       str(ROOT / 'apps/cli/tests/typescript-host/retained-context.cc'),
                       str(runtime), str(uv_library), '-o', str(binary)]
            if raw_mode:
                command += ['-DHEALTHMD_RAW_FIXTURE=1', *raw_flags,
                            str(ROOT / 'apps/cli/tests/typescript-host/raw-fixture-port.cc'),
                            str(ROOT / 'apps/cli/tests/typescript-host/macos-trust-reader.mm'), *codec_sources,
                            str(simd / 'lib/libsimdjson_static.a'), '-framework', 'Security',
                            '-framework', 'CoreFoundation', '-framework', 'Foundation']
            if args.same_image_get:
                command += ['-DHEALTHMD_SAME_IMAGE_GET=1',
                            str(ROOT / 'apps/cli/tests/typescript-host/helper-get-codec.cc'),
                            str(ROOT / 'apps/cli/tests/typescript-host/same-image-get.mm')]
            if identity_case is not None:
                command += ['-DHEALTHMD_EXISTING_IDENTITY_FIXTURE=1',
                            str(ROOT / 'apps/cli/tests/typescript-host/existing-identity-file.cc'),
                            str(codec / 'identity-visitor.cc'), str(codec / 'identity-clock.cc')]
            if args.helper_timeout:
                command += ['-DHEALTHMD_SYNTHETIC_GET_TIMEOUT=1']
            if args.helper_pre_canceled:
                command += ['-DHEALTHMD_SYNTHETIC_GET_PRE_CANCELED=1']
            code, stdout, stderr = run(command, ROOT, environment, 120)
            (output / 'compile.log').write_bytes(stdout + stderr)
            receipt['checks'].append({'command': command, 'exit': code, 'kind': 'synthetic native launcher'})
            assert code == 0, 'native launcher compilation failed'
            receipt['binary_sha256'] = sha(binary)
            receipt['linked_libraries'] = subprocess.check_output(['otool', '-L', str(binary)], text=True)
            proof = output / 'native-proof.json'
            helper_proof = output / 'native-helper-proof.json'
            identity_file = output / 'identity-fixture/identity.json'
            def identity_evidence():
                if identity_case is None:
                    return None
                metadata = identity_file.stat(follow_symlinks=False)
                assert stat.S_ISREG(metadata.st_mode), 'owned identity fixture is no longer regular'
                return {'sha256': sha(identity_file), 'device': metadata.st_dev, 'inode': metadata.st_ino,
                        'size': metadata.st_size, 'mode': metadata.st_mode, 'uid': metadata.st_uid,
                        'gid': metadata.st_gid, 'mtime_ns': metadata.st_mtime_ns}
            identity_before = identity_evidence()
            if identity_case is not None:
                assert identity_before['sha256'] == hashlib.sha256(bytes.fromhex(identity_case['raw_input_hex'])).hexdigest()
                receipt['identity_fixture_sha256'] = IDENTITY_SHA
                receipt['identity_before'] = identity_before
            canaries = output / 'canaries'
            canaries.mkdir()
            marker = canaries / 'executed'
            payload = 'require("node:fs").writeFileSync(' + json.dumps(str(marker)) + ',"synthetic sentinel");'
            cjs, esm = canaries / 'sentinel.cjs', canaries / 'sentinel.mjs'
            cjs.write_text(payload + '\n')
            esm.write_text('import {writeFileSync} from "node:fs";writeFileSync(' + json.dumps(str(marker)) + ',"synthetic sentinel");\n')
            code, _, _ = run([str(node), '--require', str(cjs), '--eval', ''], output, environment)
            assert code == 0 and marker.exists(), 'positive preload canary did not execute'
            marker.unlink()
            receipt['positive_control'] = {'ordinary_node_preload_executed': True}
            poison = [('NODE_OPTIONS', '--require ' + str(cjs)), ('NODE_OPTIONS', '--import ' + esm.as_uri()),
                      ('NODE_OPTIONS', '--unknown-runtime-option'), ('NODE_OPTIONS', '--inspect=127.0.0.1:0'),
                      ('NODE_OPTIONS', '--inspect-brk=127.0.0.1:0'), ('NODE_PATH', str(canaries)),
                      ('NODE_DEBUG', '*'), ('NODE_V8_COVERAGE', str(canaries / 'forbidden-coverage')),
                      ('NODE_REDIRECT_WARNINGS', str(canaries / 'forbidden-warnings')),
                      ('OPENSSL_CONF', str(canaries / 'forbidden-openssl.cnf')), ('NODE_ENV', '--require ' + str(cjs))]
            injected = [['-e', payload], ['--eval=' + payload], ['-p', payload], ['--print=' + payload],
                        ['-r', str(cjs)], ['--require=' + str(cjs)], ['--import=' + esm.as_uri()],
                        ['--loader=' + esm.as_uri()], ['--experimental-loader=' + esm.as_uri()],
                        ['--inspect=127.0.0.1:0'], ['--inspect-brk=127.0.0.1:0'],
                        ['--node-options=--require ' + str(cjs)], ['--env-file=' + str(cjs)], [str(cjs)], ['--', str(cjs)]]
            base = dict(environment, HEALTHMD_CLI_DATA_DIR=str(output / 'forbidden-state'))

            def check(name, executable, argv, env, exit_code, calls, expected, expected_stderr=b''):
                proof.unlink(missing_ok=True)
                helper_proof.unlink(missing_ok=True)
                marker.unlink(missing_ok=True)
                started = time.monotonic()
                code, stdout, stderr = run([str(executable), *argv], canaries, env, 15 if args.same_image_get else 10)
                elapsed = time.monotonic() - started
                evidence = json.loads(proof.read_text()) if proof.exists() else None
                expected_proof = {'node_initialized': True, 'native_context_calls': calls,
                                  'identity_reads': min(calls, 1), 'trust_reads': 0 if identity_invalid else calls,
                                  'native_credential_reads': calls if raw_mode and not args.same_image_get else 0}
                child_evidence = json.loads(helper_proof.read_text()) if helper_proof.exists() else None
                helper_okay = child_evidence is None
                if args.same_image_get:
                    helper_calls = 0 if args.helper_pre_canceled or identity_invalid else calls
                    expected_proof.update(helper_spawned=helper_calls, helper_reaped=helper_calls,
                                          helper_dispatched=bool(helper_calls), helper_exit=(137 if args.helper_timeout else 0) if helper_calls else -1)
                    expected_child = {'node_initialized': False, 'native_credential_reads': 0 if args.helper_timeout else calls}
                    if args.helper_timeout:
                        expected_child['blocking_fixture'] = True
                    helper_okay = child_evidence == (expected_child if helper_calls else None)
                if identity_case is not None:
                    expected_proof.update(identity_root_opens=min(calls, 1),
                                          identity_file_admissions=min(calls, 1), identity_decodes=min(calls, 1))
                current_identity = identity_evidence()
                assert current_identity == identity_before, 'existing identity bytes/metadata changed during read-only host invocation'
                # Reject an immediate unrelated kill/error masquerading as the 500ms timeout.
                timing_okay = not (args.helper_timeout and calls) or elapsed >= 0.45
                passed = (code == exit_code and evidence == expected_proof and helper_okay and timing_okay
                          and not marker.exists() and not (output / 'forbidden-state').exists()
                          and stdout == expected and stderr == expected_stderr)
                receipt['checks'].append({'kind': name, 'argv': argv, 'exit': code, 'native_proof': evidence, 'native_helper_proof': child_evidence, 'elapsed_seconds': elapsed, 'identity_unchanged': current_identity == identity_before,
                                          'stdout_sha256': hashlib.sha256(stdout).hexdigest(),
                                          'stderr_sha256': hashlib.sha256(stderr).hexdigest(), 'passed': passed})
                save()
                assert passed, 'closed host boundary check failed: ' + name

            alias = output / 'healthmd-mcp'
            shutil.copy2(binary, alias)
            for executable in [binary, alias]:
                if args.same_image_get:
                    for extra in [[], ['--account=wrong']]:
                        proof.unlink(missing_ok=True)
                        helper_proof.unlink(missing_ok=True)
                        command = [str(executable), '__credential-helper-v1', *extra]
                        # Stdin remains open: a foreign invocation must fail before reading it.
                        code, stdout, stderr = run(command, canaries, base, 2, hold_stdin=True)
                        passed = code == 1 and not stdout and not stderr and not proof.exists() and not helper_proof.exists()
                        receipt['checks'].append({'kind': 'foreign helper rejected before stdin/context/Node',
                                                  'command': command, 'exit': code, 'passed': passed})
                        save()
                        assert passed, 'foreign helper invocation entered a private boundary'
                check('metadata baseline', executable, ['--json', 'direct', 'devices'], base, sample['exit'], 1, sample['stdout_utf8'].encode(), sample['stderr_utf8'].encode())
                check('native offline catalog regression', executable, ['--json', 'mcp', 'schema'], base, 0, 0, catalog['stdout_utf8'].encode())
                for key, value in poison:
                    check('ignored interpreter environment', executable, ['--json', 'direct', 'devices'], dict(base, **{key: value}), sample['exit'], 1, sample['stdout_utf8'].encode(), sample['stderr_utf8'].encode())
                for injection in injected:
                    check('interpreter prefix remains application data', executable,
                          injection + ['--json', 'direct', 'devices'], base, 2, 0, b'',
                          b'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n')
                    check('interpreter suffix remains application data', executable,
                          ['--json', 'direct', 'devices'] + injection, base, 2, 0,
                          rejected['stdout_utf8'].encode(), rejected['stderr_utf8'].encode())
            assert not (canaries / 'forbidden-coverage').exists() and not (canaries / 'forbidden-warnings').exists()
            receipt['identity_after'] = identity_evidence()
            assert receipt['identity_after'] == identity_before, 'existing identity changed at end of host checks'
            receipt['source_after'] = verify.snapshot(ROOT)
            assert receipt['source_before'] == receipt['source_after'], 'source changed during conformance'
            receipt['status'] = 'passed_synthetic_boundary_only'
        except BaseException:
            receipt['status'] = 'failed'
            raise
        finally:
            save()
    print(str(output / 'receipt.json'))


if __name__ == '__main__':
    main()
