"""Explicit private installed snapshot-catalog qualification; no product activation."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import selectors
import signal
import stat
import subprocess
import time

ROOT = Path(__file__).resolve().parents[3]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save(path, value):
    with path.open('x') as output:
        json.dump(value, output, indent=2)
        output.write('\n')


def inventory(root):
    rows = {}
    for path in sorted(root.rglob('*')):
        info = path.lstat()
        assert stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode), path
        item = {'mode': stat.S_IMODE(info.st_mode), 'uid': info.st_uid, 'inode': info.st_ino,
                'device': info.st_dev, 'links': info.st_nlink, 'mtime_ns': info.st_mtime_ns}
        if path.is_file():
            item.update(bytes=info.st_size, sha256=sha(path))
        rows[str(path.relative_to(root))] = item
    return rows


def file_tree(root):
    return {str(p.relative_to(root)): sha(p) for p in sorted(root.rglob('*')) if p.is_file()}


def run_bounded(command, cwd, env, raw_input, timeout, folder):
    out = bytearray()
    err = bytearray()
    child = subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, start_new_session=True)
    broken_input = False
    try:
        # Only the immutable <=266B private input is accepted; its EOF precedes Node startup.
        try:
            child.stdin.write(raw_input)
            child.stdin.close()
        except BrokenPipeError:
            broken_input = True
            try:
                child.stdin.close()
            except BrokenPipeError:
                pass
        deadline = time.monotonic() + timeout
        with selectors.DefaultSelector() as select:
            for stream, target in [(child.stdout, out), (child.stderr, err)]:
                os.set_blocking(stream.fileno(), False)
                select.register(stream, selectors.EVENT_READ, target)
            while select.get_map():
                left = deadline - time.monotonic()
                assert left > 0, 'owned host deadline'
                ready = select.select(left)
                assert ready, 'owned host deadline'
                for key, _ in ready:
                    data = os.read(key.fd, 65536)
                    if not data:
                        select.unregister(key.fileobj)
                    else:
                        key.data.extend(data)
                        assert len(out) <= 2_097_152 and len(err) <= 65_536, 'diagnostic output fuse'
        child.wait(timeout=max(0.01, deadline - time.monotonic()))
        return child.returncode
    finally:
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=3)
        (folder / 'stdout').write_bytes(out)
        (folder / 'stderr').write_bytes(err)
        save(folder / 'process.json', {'command': command, 'pid': child.pid, 'exit': child.returncode, 'stdin_closed_early': broken_input})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--node-prefix', type=Path, required=True)
    parser.add_argument('--libuv-prefix', type=Path, required=True)
    parser.add_argument('--simdjson-prefix', type=Path, required=True)
    parser.add_argument('--npm-cli', type=Path, required=True)
    parser.add_argument('--expected-npm-cli-sha256', required=True)
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--expected-archive-sha256', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--case', choices=['catalog-eight', 'ingest-one'], required=True)
    parser.add_argument('--variant', choices=['positive', 'binding-probe', 'malformed-grant', 'narrow-grant', 'denied'], default='positive')
    parser.add_argument('--extra-input', action='store_true')
    parser.add_argument('--extra-argv', action='store_true')
    args = parser.parse_args()
    npm_cli = args.npm_cli.resolve()
    assert sha(npm_cli) == args.expected_npm_cli_sha256
    archive = args.archive.resolve()
    assert sha(archive) == args.expected_archive_sha256
    node_prefix, uv_prefix, simd_prefix = [p.resolve() for p in [args.node_prefix, args.libuv_prefix, args.simdjson_prefix]]
    node = node_prefix / 'bin/node'
    runtime = node_prefix / 'lib/libnode.147.dylib'
    uv = uv_prefix / 'lib/libuv.dylib'
    simd = simd_prefix / 'lib/libsimdjson_static.a'
    for path in [node, runtime, uv, simd]:
        assert path.is_file(), path
    output = args.output.resolve()
    allowed = (ROOT / '.pi/rn-migration').resolve()
    assert output.is_relative_to(allowed) and output != allowed and not output.exists()
    output.mkdir(mode=0o700)
    source_paths = [ROOT / p for p in [
        'apps/cli/tests/typescript-host/native-readonly-catalog-launcher.cc',
        'apps/cli/tests/typescript-host/native-readonly-catalog-consumer.mjs',
        'apps/cli/tests/typescript-host/agent-data-sqlite.cc',
        'apps/cli/tests/typescript-host/agent-data-sqlite.h',
        'apps/cli/scripts/bundle-native-readonly-catalog-conformance.mjs',
        'apps/cli/scripts/qualify-native-readonly-catalog-conformance.py',
        'apps/cli/Cargo.toml', 'packages/healthmd-typescript/package.json',
        'packages/healthmd-typescript/package-lock.json', 'scripts/native/verify.py']]
    sources = {str(p.relative_to(ROOT)): sha(p) for p in source_paths}
    package_sources = file_tree(ROOT / 'packages/healthmd-typescript/src')
    built_dist = file_tree(ROOT / 'packages/healthmd-typescript/dist')
    assert built_dist, 'coordinator must build and seal the package before packing'
    env = dict(os.environ)
    for name in list(env):
        if (name.startswith('NODE_') and name != 'NODE_ENV') or name in ['OPENSSL_CONF', 'OPENSSL_MODULES', 'OPENSSL_ENGINES']:
            env.pop(name)
    env['PATH'] = str(node_prefix / 'bin') + os.pathsep + env.get('PATH', '/usr/bin:/bin')
    env['npm_config_offline'] = 'true'
    bundle = output / 'bundle'
    report = {'scope': 'Private two-store immutable native snapshot + actual installed catalog; no production admission',
              'case': args.case, 'variant': args.variant, 'archive_sha256': args.expected_archive_sha256,
              'sources': sources, 'package_sources': package_sources, 'built_dist': built_dist,
              'tools': {str(p): sha(p) for p in [node, runtime, uv, simd, npm_cli]}, 'status': 'incomplete'}
    started = time.monotonic()
    native = runpy.run_path(str(ROOT / 'scripts/native/verify.py'))
    before = None
    try:
        with native['build_lock'](ROOT / '.git/healthmd-native-verification.lock', 900):
            command = [str(node), str(ROOT / 'apps/cli/scripts/bundle-native-readonly-catalog-conformance.mjs'),
                       str(bundle), str(archive), args.case, args.variant, str(npm_cli), args.expected_npm_cli_sha256]
            report['bundle_command'] = command
            with (output / 'bundle.stdout').open('xb') as stdout, (output / 'bundle.stderr').open('xb') as stderr:
                prepared = subprocess.run(command, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, timeout=300)
            assert prepared.returncode == 0
            receipt = json.loads((bundle / 'bundle-receipt.json').read_bytes())
            assert receipt['archive_sha256'] == args.expected_archive_sha256
            installed_dist = Path(receipt['installed_entry']).parent.parent
            assert file_tree(installed_dist) == built_dist, 'archive must contain the exact coordinator-built dist'
            before = inventory(bundle / 'store')
            save(output / 'store-before.json', before)
            sdk = subprocess.check_output(['xcrun', '--show-sdk-path'], text=True).strip()
            clang = subprocess.check_output(['xcrun', '--find', 'clang++'], text=True).strip()
            binary = output / 'native-readonly-catalog'
            compile_command = [clang, '-std=c++20', '-O2', '-Wall', '-Wextra', '-Wpedantic', '-Werror',
                '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1', '-DHEALTHMD_SYNTHETIC_READONLY_CATALOG=1', '-isysroot', sdk,
                '-isystem', str(node_prefix / 'include/node'), '-isystem', str(uv_prefix / 'include'), '-isystem', str(simd_prefix / 'include'),
                '-I', str(bundle / 'include'), str(source_paths[0]), str(runtime), str(uv), str(simd), '-lsqlite3', '-framework', 'Security',
                '-Wl,-rpath,' + str(node_prefix / 'lib'), '-Wl,-rpath,' + str(uv_prefix / 'lib'), '-o', str(binary)]
            report.update(compile_command=compile_command, sdk=sdk, sqlite_sdk_header_sha256=sha(Path(sdk) / 'usr/include/sqlite3.h'))
            with (output / 'build.stdout').open('xb') as stdout, (output / 'build.stderr').open('xb') as stderr:
                compiled = subprocess.run(compile_command, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, timeout=180)
            assert compiled.returncode == 0
            report['binary_sha256'] = sha(binary)
            request = (bundle / 'request.stdin').read_bytes()
            if args.extra_input:
                request += b'{}\n'
            (output / 'stdin').write_bytes(request)
            command = [str(binary)] + (['--unqualified'] if args.extra_argv else [])
            code = run_bounded(command, output, env, request, 30, output)
            audit = json.loads((bundle / 'native-audit.json').read_bytes())
            report['native_audit'] = audit
            report['exit'] = code
            positive = args.variant in ['positive', 'binding-probe'] and not args.extra_input and not args.extra_argv
            if positive:
                assert code == 0 and (output / 'stderr').read_bytes() == b''
                assert (output / 'stdout').read_bytes() == (bundle / 'expected.stdout').read_bytes()
                for key in ['grantCalls', 'grantReads', 'sourceAdmissions', 'sourceCloses', 'backups', 'serializations', 'deserializations', 'snapshotCloses']:
                    assert audit[key] == 1, key
                for key in ['snapshotCalls', 'metadataLoads', 'projectionReturns']:
                    assert audit[key] == 2, key
                assert audit['fullGrant'] is True
                assert audit['rejected'] == (6 if args.variant == 'binding-probe' else 0)
            else:
                assert code == 1 and (output / 'stdout').read_bytes() == b''
                assert (output / 'stderr').read_bytes() == b'healthmd closed readonly catalog unavailable\n'
                for key in ['snapshotCalls', 'sourceAdmissions', 'sourceCloses', 'backups', 'serializations', 'deserializations', 'metadataLoads', 'projectionReturns', 'snapshotCloses']:
                    assert audit[key] == 0, key
                grants = 0 if args.variant == 'denied' or args.extra_input or args.extra_argv else 1
                assert audit['grantCalls'] == grants and audit['grantReads'] == grants
                assert audit['fullGrant'] is False
            assert audit['snapshotLive'] == 0 and audit['grantDatabaseOpens'] == 0
            assert inventory(bundle / 'store') == before
            report['status'] = 'passed private installed native snapshot catalog only'
    finally:
        report['duration_seconds'] = time.monotonic() - started
        report['source_unchanged'] = sources == {str(p.relative_to(ROOT)): sha(p) for p in source_paths}
        report['package_source_unchanged'] = package_sources == file_tree(ROOT / 'packages/healthmd-typescript/src')
        report['dist_unchanged'] = built_dist == file_tree(ROOT / 'packages/healthmd-typescript/dist')
        if before is not None:
            after = inventory(bundle / 'store')
            save(output / 'store-after.json', after)
            report['store_exact_unchanged'] = before == after
        if report['status'].startswith('passed') and not all(report.get(key) is True for key in
                ['source_unchanged', 'package_source_unchanged', 'dist_unchanged', 'store_exact_unchanged']):
            report['status'] = 'failed source or store preservation'
        report['logs'] = {p.name: sha(p) for p in sorted(output.iterdir()) if p.is_file()}
        save(output / 'receipt.json', report)
    assert report['source_unchanged'] and report['package_source_unchanged'] and report['dist_unchanged'] and report['store_exact_unchanged']


if __name__ == '__main__':
    main()
