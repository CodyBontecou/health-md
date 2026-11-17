#!/usr/bin/env python3
"""Explicit synthetic installed-host proof of normal cursor keys and cold reopen."""
import argparse
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import selectors
import signal
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / 'apps/cli/tests/typescript-host/agent-data/fixtures'
PINS = {
    'catalog-cursor-normal-rust-v1.json': 'c2cad607260c0d29b7ee6171bddb0005b04431fd4a8b8fa25ddd41a12c1c860c',
    'catalog-cursor-normal-inputs-v1.json': '34633471007c147f20d72a8473f01f79f03dbab2dc3d766dac3f69478f5d09e3',
    'catalog-cursor-rust-v1.json': '4af163f264d609beb703c9b432e08e61a7d93cf57f6d537be456ae57ff66996c',
}


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def inventory(root):
    """Include directories and every recorded non-atime identity/metadata field."""
    result = {}
    for path in [root, *sorted(root.rglob('*'))]:
        st = path.lstat()
        result[str(path.relative_to(root))] = {
            'mode': st.st_mode, 'dev': st.st_dev, 'inode': st.st_ino,
            'uid': st.st_uid, 'gid': st.st_gid, 'mtime_ns': st.st_mtime_ns,
            'ctime_ns': st.st_ctime_ns, 'size': st.st_size,
            'sha256': sha(path) if path.is_file() else None,
        }
    return result


def encoded(value):
    return json.dumps(value, separators=(',', ':')).encode() + b'\n'


def decode_url(text):
    assert re.fullmatch(r'[A-Za-z0-9_-]*', text) and len(text) % 4 != 1, 'invalid URL no-pad framing'
    result = base64.b64decode(text + '=' * (-len(text) % 4), altchars=b'-_', validate=True)
    assert base64.urlsafe_b64encode(result).rstrip(b'=').decode() == text, 'noncanonical trailing bits'
    return result


class Transcript:
    def __init__(self, binary, output, environment, name):
        self.output, self.name = output, name
        self.command = [str(binary), '--json', 'mcp', 'serve-data']
        self.child = subprocess.Popen(self.command, cwd=output, env=environment,
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, start_new_session=True)
        self.selector = selectors.DefaultSelector()
        self.streams = {'stdout': bytearray(), 'stderr': bytearray()}
        self.lines, self.pending, self.requests = [], bytearray(), []
        self.deadline = time.monotonic() + 30
        for name, stream in [('stdout', self.child.stdout), ('stderr', self.child.stderr)]:
            os.set_blocking(stream.fileno(), False)
            self.selector.register(stream, selectors.EVENT_READ, name)

    def send(self, raw):
        self.requests.append(raw)
        # Persist the complete transcript prefix before the corresponding send.
        (self.output / (self.name + '.requests.ndjson')).write_bytes(b''.join(self.requests))
        self.child.stdin.write(raw)
        self.child.stdin.flush()

    def wait(self, wanted):
        while not any(json.loads(line).get('id') == wanted for line in self.lines):
            remaining = self.deadline - time.monotonic()
            if remaining <= 0:
                raise RuntimeError('normal cursor response timed out')
            ready = self.selector.select(min(remaining, .25))
            if self.child.poll() is not None and not ready:
                raise RuntimeError('normal cursor host exited before response')
            for key, _ in ready:
                chunk = os.read(key.fd, 65536)
                if not chunk:
                    self.selector.unregister(key.fileobj)
                    continue
                self.streams[key.data].extend(chunk)
                if len(self.streams[key.data]) > 16 * 1024 * 1024:
                    raise RuntimeError('normal cursor output exceeded bound')
                if key.data == 'stdout':
                    self.pending.extend(chunk)
                    while b'\n' in self.pending:
                        line, _, tail = self.pending.partition(b'\n')
                        self.pending[:] = tail
                        self.lines.append(bytes(line) + b'\n')
        return next(line for line in self.lines if json.loads(line).get('id') == wanted)

    def finish(self):
        self.child.stdin.close()
        self.child.stdin = None
        for stream in [self.child.stdout, self.child.stderr]:
            os.set_blocking(stream.fileno(), True)
        tail, error = self.child.communicate(timeout=max(.001, self.deadline - time.monotonic()))
        self.streams['stdout'].extend(tail)
        self.streams['stderr'].extend(error)
        self.preserve()
        assert self.child.returncode == 0 and not self.streams['stderr'], 'native bootstrap/frontier failure'
        assert not self.pending and not tail, 'unexpected extra or incomplete NDJSON output'
        return {'command': self.command, 'exit': self.child.returncode,
                'stdout_sha256': hashlib.sha256(self.streams['stdout']).hexdigest(),
                'stderr_sha256': hashlib.sha256(self.streams['stderr']).hexdigest(),
                'requests_sha256': sha(self.output / (self.name + '.requests.ndjson'))}

    def preserve(self):
        for name, data in self.streams.items():
            (self.output / (self.name + '.' + name)).write_bytes(data)

    def cleanup(self):
        if self.child.poll() is None:
            try:
                os.killpg(self.child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            self.child.wait()
        self.preserve()
        self.selector.close()
        for stream in [self.child.stdin, self.child.stdout, self.child.stderr]:
            if stream is not None:
                stream.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--metadata-session', action='store_true', help='Explicit shared catalog/artifacts normal-key profile')
    parser.add_argument('--node-prefix', type=Path, required=True)
    parser.add_argument('--libuv-prefix', type=Path, required=True)
    parser.add_argument('--simdjson-prefix', type=Path, required=True)
    parser.add_argument('--output', type=Path, help='New task-owned output directory; must not exist')
    args = parser.parse_args()
    if (platform.system(), platform.machine()) != ('Darwin', 'arm64'):
        parser.error('This synthetic installed SDK proof currently supports macOS arm64 only.')
    node_prefix, uv_prefix, simd_prefix = [p.resolve() for p in [args.node_prefix, args.libuv_prefix, args.simdjson_prefix]]
    node = node_prefix / 'bin/node'
    runtime, uv, simd = node_prefix / 'lib/libnode.147.dylib', uv_prefix / 'lib/libuv.dylib', simd_prefix / 'lib/libsimdjson_static.a'
    includes = [node_prefix / 'include/node', uv_prefix / 'include', simd_prefix / 'include']
    if not all(p.is_file() for p in [node, runtime, uv, simd, includes[0] / 'node.h', includes[1] / 'uv.h', includes[2] / 'simdjson.h']):
        parser.error('Explicit existing Node26.13.0/libuv/simdjson SDK headers and libraries are required.')
    environment = {k: v for k, v in os.environ.items() if not k.startswith('NODE_') and k not in ['OPENSSL_CONF', 'OPENSSL_MODULES', 'OPENSSL_ENGINES']}
    environment['PATH'] = str(node.parent) + os.pathsep + environment.get('PATH', '')
    assert subprocess.check_output([str(node), '--version'], env=environment) == b'v26.13.0\n'
    parent = ROOT / ('.pi/rn-migration/agent-data-session-normal/host-gates' if args.metadata_session else '.pi/rn-migration/agent-data-cursor-normal/host-gates')
    parent.mkdir(parents=True, exist_ok=True)
    output = args.output.resolve() if args.output else Path(tempfile.mkdtemp(prefix='gate-', dir=parent))
    if args.output:
        output.mkdir(parents=True, exist_ok=False)
    spec = importlib.util.spec_from_file_location('native_verify', ROOT / 'scripts/native/verify.py')
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    common = Path(verify.git(ROOT, 'rev-parse', '--git-common-dir'))
    if not common.is_absolute():
        common = ROOT / common
    for name, expected in PINS.items():
        assert sha(FIXTURES / name) == expected, 'immutable fixture pin mismatch'
    normal = json.loads((FIXTURES / 'catalog-cursor-normal-rust-v1.json').read_text())
    inputs = json.loads((FIXTURES / 'catalog-cursor-normal-inputs-v1.json').read_text())
    fixed = json.loads((FIXTURES / 'catalog-cursor-rust-v1.json').read_text())['actual']
    fixed_lines = fixed['stdout_utf8'].encode().splitlines(keepends=True)
    initialization = fixed_lines[0]
    first_inner = json.loads(fixed['pages'][0]['response']['result']['content'][0]['text'])
    fixed_cursor = first_inner['next_cursor'].encode()
    first_prefix, first_suffix = fixed_lines[1].split(fixed_cursor)
    expected_payload = fixed['inspection']['payload_utf8_from_actual_base64'].encode()
    assert len(expected_payload) == 195
    page2_line = normal['runs'][0]['warm']['stdout_utf8'].encode().splitlines(keepends=True)[-1]
    cold_line = normal['runs'][0]['cold']['stdout_utf8'].encode().splitlines(keepends=True)[-1]
    assert hashlib.sha256(page2_line).hexdigest() == 'f17487c8addbb75fc8cf3543f7a5d7c1968502094da8f0891086621cbe12acaa'
    assert hashlib.sha256(cold_line).hexdigest() == '137f81324ea6d7f1cc1819c154a1e2b147d3e2bfcff58f2bcf0494d07b559eda'
    assert page2_line == fixed_lines[2]
    if args.metadata_session:
        name = 'metadata-session-normal-rust-v1.json'
        assert sha(FIXTURES / name) == 'f7744654929625772d8bfee098dca9cc350a1fdf3d2024c5d9295fe266d86f65'
        metadata_normal = json.loads((FIXTURES / name).read_text())
        observed = metadata_normal['runs'][0]
        observed_lines = observed['warm']['stdout_utf8'].encode().splitlines(keepends=True)
        observed_requests = observed['warm']['requests_ndjson_utf8'].splitlines(keepends=True)
        assert len(observed_lines) == 5 and len(observed_requests) == 6
        assert observed_lines[0] == initialization
        inputs = {'initialize_ndjson_utf8': observed_requests[0], 'ack_ndjson_utf8': observed_requests[1],
                  'first_request_ndjson_utf8': observed_requests[2],
                  'second_request_template': json.loads(observed_requests[5]),
                  'cold_request_template': json.loads(observed['cold']['requests_ndjson_utf8'].splitlines()[-1])}
        artifacts_request = observed_requests[3].encode()
        cross_template = json.loads(observed_requests[4])
        original_artifacts_cursor = json.loads(json.loads(observed_lines[2])['result']['content'][0]['text'])['next_cursor'].encode()
        artifacts_prefix, artifacts_suffix = observed_lines[2].split(original_artifacts_cursor)
        expected_artifacts_payload = decode_url(original_artifacts_cursor.decode().split('.')[0])
        assert len(expected_artifacts_payload) == 195
        cross_line, page2_line = observed_lines[3], observed_lines[4]
        cold_line = observed['cold']['stdout_utf8'].encode().splitlines(keepends=True)[-1]
        for replay in metadata_normal['runs']:
            lines = replay['warm']['stdout_utf8'].encode().splitlines(keepends=True)
            assert lines[0] == initialization and lines[3] == cross_line and lines[4] == page2_line
            token = json.loads(json.loads(lines[2])['result']['content'][0]['text'])['next_cursor'].encode()
            assert lines[2] == artifacts_prefix + token + artifacts_suffix
            assert decode_url(token.decode().split('.')[0]) == expected_artifacts_payload
            assert replay['cold']['stdout_utf8'].encode() == initialization + cold_line
    receipt = {'status': 'running', 'scope': 'Synthetic installed package + actual native SQLite/SHA/HMAC/OS random only; no product activation',
               'operation': 'metadata-session-normal' if args.metadata_session else 'catalog-cursor-normal',
               'source_before': verify.snapshot(ROOT), 'checks': [], 'fixture_sha256': {**PINS, **({'metadata-session-normal-rust-v1.json': 'f7744654929625772d8bfee098dca9cc350a1fdf3d2024c5d9295fe266d86f65'} if args.metadata_session else {})},
               'sdk': {'libraries': {str(p): sha(p) for p in [node, runtime, uv, simd]},
                       'headers': {str(p): sha(p) for include in includes for p in sorted(include.rglob('*')) if p.is_file()},
                       'compiler': subprocess.check_output(['clang++', '--version'], env=environment).decode()},
               'unrun': ['Forced RNG failure and key entropy/security qualification', 'all_pages/other operation normalization/full MCP',
                         'Live WAL/concurrency/other OS/release packaging/signing/real credentials/mobile runtime/GA rollback']}

    def save():
        (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')

    def run(command, name):
        result = subprocess.run(command, cwd=ROOT, env=environment, capture_output=True, timeout=120)
        (output / (name + '.log')).write_bytes(result.stdout + result.stderr)
        receipt['checks'].append({'command': list(map(str, command)), 'exit': result.returncode, 'log': name + '.log'})
        save()
        assert result.returncode == 0, name + ' failed'

    save()
    try:
        with verify.build_lock(common / 'healthmd-native-verification.lock', 600):
            bundle = output / 'bundle'
            run([str(node), 'apps/cli/scripts/bundle-agent-data-catalog-conformance.mjs', str(bundle), 'catalog-artifacts-shared-session-crossoperation-cursor' if args.metadata_session else 'full-catalog-two-pages-4', 'metadata-session-normal' if args.metadata_session else 'catalog-cursor-normal'], 'bundle')
            store_before, fixtures_before = inventory(bundle / 'store'), inventory(FIXTURES)
            receipt['store_inventory_before'] = store_before
            receipt['fixture_inventory_before'] = fixtures_before
            host = ROOT / 'apps/cli/tests/typescript-host'
            binary = output / 'healthmd-catalog-cursor-normal-conformance'
            command = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror', '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                       '-isystem', str(includes[0]), '-isystem', str(includes[1]), '-I' + str(bundle / 'include'), '-I' + str(host),
                       str(host / 'agent-data-catalog-launcher.cc'), str(host / 'agent-data-sqlite.cc'), str(host / 'agent-data-value-sha256.cc'),
                       str(host / 'agent-data-cursor-mac.cc'), '-framework', 'Security', '-isystem', str(includes[2]), str(runtime), str(uv), str(simd), '-lsqlite3', '-o', str(binary)]
            assert not any('HEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY' in arg for arg in command), 'normal RNG must never compile fixed-key mode'
            run(command, 'compile')
            receipt['binary_sha256'] = sha(binary)
            receipt['bundle'] = json.loads((bundle / 'bundle-receipt.json').read_text())
            tokens, artifact_tokens, observations = [], [], []
            for number in [1, 2]:
                warm = Transcript(binary, output, environment, f'run-{number}-warm')
                try:
                    warm.send(inputs['initialize_ndjson_utf8'].encode())
                    assert warm.wait(1) == initialization
                    warm.send(inputs['ack_ndjson_utf8'].encode())
                    warm.send(inputs['first_request_ndjson_utf8'].encode())
                    first_line = warm.wait(2)
                    first = json.loads(json.loads(first_line)['result']['content'][0]['text'])
                    cursor = first['next_cursor']
                    assert isinstance(cursor, str) and cursor.count('.') == 1
                    payload_text, signature_text = cursor.split('.')
                    assert decode_url(payload_text) == expected_payload and len(decode_url(signature_text)) == 32
                    assert first_line == first_prefix + cursor.encode('ascii') + first_suffix, 'literal first-page NDJSON prefix/suffix changed'
                    assert len(first['items']) == 4
                    # Persist nonce and complete dependent requests BEFORE send/spawn.
                    (output / f'run-{number}-first-cursor.txt').write_text(cursor)
                    warm_extra = b''
                    if args.metadata_session:
                        warm.send(artifacts_request)
                        artifacts_line = warm.wait(3)
                        artifact_cursor = json.loads(json.loads(artifacts_line)['result']['content'][0]['text'])['next_cursor']
                        assert isinstance(artifact_cursor, str) and artifact_cursor.count('.') == 1
                        payload, signature = artifact_cursor.split('.')
                        assert decode_url(payload) == expected_artifacts_payload and len(decode_url(signature)) == 32
                        assert artifacts_line == artifacts_prefix + artifact_cursor.encode('ascii') + artifacts_suffix
                        (output / f'run-{number}-artifacts-cursor.txt').write_text(artifact_cursor)
                        artifact_tokens.append(artifact_cursor)
                        cross_request = json.loads(json.dumps(cross_template))
                        cross_request['params']['arguments']['page']['cursor'] = cursor
                        cross_raw = encoded(cross_request)
                        (output / f'run-{number}-cross-request.ndjson').write_bytes(cross_raw)
                        warm.send(cross_raw)
                        assert warm.wait(4) == cross_line
                        warm_extra = artifacts_line + cross_line
                    request = json.loads(json.dumps(inputs['second_request_template']))
                    request['params']['arguments']['page']['cursor'] = cursor
                    dependent = encoded(request)
                    (output / f'run-{number}-second-request.ndjson').write_bytes(dependent)
                    warm.send(dependent)
                    assert warm.wait(5 if args.metadata_session else 3) == page2_line, 'page2 differs from exact actual Rust NDJSON'
                    warm_result = warm.finish()
                    assert bytes(warm.streams['stdout']) == initialization + first_line + warm_extra + page2_line, 'unexpected, missing or reordered warm output'
                finally:
                    warm.cleanup()
                request = json.loads(json.dumps(inputs['cold_request_template']))
                request['params']['arguments']['page']['cursor'] = cursor
                dependent = encoded(request)
                (output / f'run-{number}-cold-request.ndjson').write_bytes(dependent)
                cold = Transcript(binary, output, environment, f'run-{number}-cold')
                try:
                    cold.send(inputs['initialize_ndjson_utf8'].encode())
                    assert cold.wait(1) == initialization
                    cold.send(inputs['ack_ndjson_utf8'].encode())
                    cold.send(dependent)
                    assert cold.wait(2) == cold_line, 'cold old-token failure differs from exact actual Rust NDJSON'
                    cold_result = cold.finish()
                    assert bytes(cold.streams['stdout']) == initialization + cold_line, 'unexpected, missing or reordered cold output'
                finally:
                    cold.cleanup()
                tokens.append(cursor)
                observations.append({'run': number, 'warm': warm_result, 'cold': cold_result, 'actual_cursor': cursor})
                assert inventory(bundle / 'store') == store_before, 'owned synthetic store changed'
                assert inventory(FIXTURES) == fixtures_before, 'canonical fixtures changed'
                save()
            assert tokens[0] != tokens[1], 'independent normal native MAC tokens unexpectedly identical'
            if args.metadata_session:
                assert len(artifact_tokens) == 2 and artifact_tokens[0] != artifact_tokens[1], 'independent normal artifact MAC tokens unexpectedly identical'
                receipt['observed_artifacts_tokens_differ_not_entropy_qualification'] = True
            receipt['observations'] = observations
            receipt['same_binary_reused_all_four_processes'] = True
            receipt['observed_tokens_differ_not_entropy_qualification'] = True
            receipt['dependent_requests_persisted_before_send'] = True
            receipt['raw_outputs_preserved_without_random_normalization'] = True
            receipt['store_inventory_after'] = inventory(bundle / 'store')
            receipt['fixture_inventory_after'] = inventory(FIXTURES)
            receipt['sdk_after'] = {'libraries': {str(p): sha(p) for p in [node, runtime, uv, simd]},
                                    'headers': {str(p): sha(p) for include in includes for p in sorted(include.rglob('*')) if p.is_file()}}
            assert receipt['sdk_after']['libraries'] == receipt['sdk']['libraries'], 'SDK libraries changed during gate'
            assert receipt['sdk_after']['headers'] == receipt['sdk']['headers'], 'SDK headers changed during gate'
            receipt['source_after'] = verify.snapshot(ROOT)
            assert receipt['source_before'] == receipt['source_after'], 'source changed during qualification'
            receipt['status'] = 'passed'
    except BaseException:
        receipt['status'] = 'failed'
        raise
    finally:
        save()
        print(output / 'receipt.json')


if __name__ == '__main__':
    main()
