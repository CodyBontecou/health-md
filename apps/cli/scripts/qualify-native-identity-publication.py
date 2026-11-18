#!/usr/bin/env python3
"""Explicit macOS synthetic publication-kernel qualification; no product activation."""
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import os
import platform
import shutil
import signal
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[3]
HOST = ROOT / 'apps/cli/tests/typescript-host'
PROOF = ROOT / '.pi/rn-migration/native-identity-publication-qualification'
# Frozen source of the first isolated passing kernel and the affected regressions.
SOURCE_SHA256 = {
    "apps/cli/tests/typescript-host/existing-identity-file.cc": "1616c952e229380059873f295d9d490fffda0c33cc67f4897b8c9c2ee02d3343",
    "apps/cli/tests/typescript-host/existing-identity-file.h": "a50899d5359f1c891056e5189a7faca97cd726bb28d38c9a0a963387a79421ff",
    "apps/cli/tests/typescript-host/identity-publication-test.cc": "7db1028f5441fdf0f46d16558c3e0b9e2ebba11a5517dcf9616b71faafef5283",
    "apps/cli/tests/typescript-host/identity-publication.cc": "fb8abb64ac6130ae74e957ee7e00e06b712843b70d7034fce6c6dc6941640e8b",
    "apps/cli/tests/typescript-host/identity-publication.h": "1b51011d49eb84b5f2af21c0def82f4529476fb1f7621b0e20a2208975c03e72",
    "apps/cli/tests/typescript-host/identity-publication-fixtures.h": "eef1fbdb125de4df780b291714efdefd2924f944620b99409d9fd8332f0e71da",
    "apps/cli/tests/typescript-host/identity-publication-fixtures.provenance.json": "de41a1a8419aea765780857fac5a97d276358f72fec79a40572375e56b7c76e8",
    "apps/cli/tests/typescript-host/retained-context.h": "8229fd2956b20e07eab0eeeefae37dc97a17b9e8d318317a5c49f32e70173ce9",
    "apps/cli/tests/typescript-host/existing-identity-file-test.cc": "202cbd267bbdaf88b0ac4ee582046be876ba7c8fdb56e7a2cc725eebbfecd964",
    "apps/cli/tests/typescript-host/codec/native-identity.h": "e6ac935f1a655431bb2d89a7c1d3758e6360173910d5d8f5f69a083aa4120fcf",
    "apps/cli/tests/typescript-host/codec/native-identity-clock.h": "d5d7c2771f2ca15efaf6ce8244cc3271731b669aa570cc81aee31275ff460996",
    "apps/cli/tests/typescript-host/codec/native-codec.h": "903d68785d701eab41a1ab564c2c974367675dab04aa8c77016b64f0b3162702",
    "apps/cli/tests/typescript-host/codec/identity-visitor.cc": "cb7ed1ba34dd3b12b6929b7ba675ad1f79155d8e3c6d833ecefaf2b19f1f4edd",
    "apps/cli/tests/typescript-host/codec/identity-clock.cc": "c90f925c2114cade6c5c31d24e76ddaa7bae585076ed61ac9de046bf6e1bc72e",
    "apps/cli/tests/typescript-host/codec/ignored-json.cc": "811d288e439a8d417d3dcb5adf3e0c7cdbc44c657dbc4a8cb0acfa25f1eea7a7",
    "apps/cli/tests/typescript-host/codec/identity-visitor-test.cc": "f637d86d404a77a9c33b0452b6e924deaa3071f970b10a41a7dfe0b3aefc6aee",
    "apps/cli/tests/typescript-host/codec/identity-clock-test.cc": "fb9ac45238ea575497d57784ddd168766ebcd5f73f4b45d36a72b64f07e9662f",
    "apps/cli/tests/typescript-host/codec/fixtures/native-identity-rust-v1.json": "5fec21b582fc5d8c7819463784610f9644ad8d7028685ff979f15406e062dd0a",
    "scripts/native/verify.py": "fb32620923f3f195c8ab9e012cc0746507970bd58b2baf5d390a4de435a7303d"
}
SDK_SHA256 = {
    'include/simdjson.h': '822f0ed7cae6612289a5d31529ff02c3c3dc8d866f8d91d199530e1842a1be9d',
    'lib/libsimdjson_static.a': '3e7f433d486a8845d5f77974627ebcc90ce21b85c66874f0eaf400aaa1b4cea0',
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n')


def sources():
    return {name: sha(ROOT / name) for name in SOURCE_SHA256}


def environment():
    result = dict(os.environ)
    removed = []
    # Avoid ambient compiler injection; leave HOME and PATH untouched.
    for key in list(result):
        if key.startswith('DYLD_') or key in {
            'CPATH', 'CPLUS_INCLUDE_PATH', 'C_INCLUDE_PATH', 'OBJC_INCLUDE_PATH',
            'LIBRARY_PATH', 'SDKROOT', 'DEVELOPER_DIR',
        }:
            removed.append(key)
            del result[key]
    return result, sorted(removed)


def run(command, label, output, receipt, env, timeout):
    started = time.monotonic()
    child = subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, start_new_session=True)
    timed_out = False
    try:
        stdout, stderr = child.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(child.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            stdout, stderr = child.communicate(timeout=3)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            stdout, stderr = child.communicate(timeout=5)
    out = output / (label + '.stdout')
    err = output / (label + '.stderr')
    out.write_bytes(stdout)
    err.write_bytes(stderr)
    receipt['commands'].append({
        'label': label, 'command': command, 'pid': child.pid,
        'exit': child.returncode, 'timeout': timed_out,
        'seconds': time.monotonic() - started,
        'stdout_sha256': sha(out), 'stderr_sha256': sha(err),
    })
    save(output / 'receipt.json', receipt)
    assert child.returncode == 0 and not timed_out, 'Retained failure: ' + label
    return stdout, stderr


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--simdjson-prefix', type=Path, required=True,
                        help='Existing pinned simdjson 5.0.6 macOS arm64 SDK')
    args = parser.parse_args()
    assert platform.system() == 'Darwin' and platform.machine() == 'arm64', \
        'This first kernel gate is macOS arm64 only'
    sdk = args.simdjson_prefix.resolve(strict=True)
    assert sources() == SOURCE_SHA256, 'Frozen source or fixture drift'
    assert all(sha(sdk / name) == digest for name, digest in SDK_SHA256.items()), \
        'Pinned simdjson SDK mismatch'
    provenance = json.loads((HOST / 'identity-publication-fixtures.provenance.json').read_bytes())
    assert provenance['header_sha256'] == sha(HOST / 'identity-publication-fixtures.h')
    compiler = Path(shutil.which('clang++') or '').resolve(strict=True)
    assert compiler.is_file(), 'Existing C++ compiler required'
    env, removed = environment()
    PROOF.mkdir(parents=True, exist_ok=True)
    assert not PROOF.is_symlink(), 'Evidence root must be a native directory'
    output = Path(tempfile.mkdtemp(prefix='run-', dir=PROOF))
    output.chmod(0o700)
    before = sources()
    save(output / 'source-before.json', before)
    own_hash = sha(Path(__file__).resolve())
    receipt = {
        'status': 'waiting_queue',
        'scope': 'macOS synthetic held-root publication kernel only; exact-size SAME-capability in-process test lease',
        'source_commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
        'source_before_sha256': sha(output / 'source-before.json'),
        'qualifier_sha256': own_hash,
        'fixture_header_sha256': sha(HOST / 'identity-publication-fixtures.h'),
        'fixture_provenance_sha256': sha(HOST / 'identity-publication-fixtures.provenance.json'),
        'sdk': {str(sdk / name): digest for name, digest in SDK_SHA256.items()},
        'compiler_path': str(compiler), 'compiler_sha256': sha(compiler),
        'removed_environment_names_only': removed,
        'commands': [], 'actual_unrun': [],
        'unrun': [
            'Incumbent shared cross-process quota/reservation/accounting adapter',
            'Installed/public identity publication startup and default-user discovery',
            'Real credentials/signing/principal upgrades/GA rollback',
            'Crash/powerloss/actual syscall faults/arbitrary same-UID temp mutation',
            'Linux/Windows',
        ],
    }
    save(output / 'receipt.json', receipt)
    spec = importlib.util.spec_from_file_location('native_verify', ROOT / 'scripts/native/verify.py')
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    print('Waiting shared native queue: ' + str(output), flush=True)
    try:
        with verify.build_lock(ROOT / '.git/healthmd-native-verification.lock', 900):
            assert sources() == before, 'Source changed while queued'
            receipt['status'] = 'running'
            save(output / 'receipt.json', receipt)
            stdout, stderr = run([str(compiler), '--version'], 'compiler-version', output, receipt, env, 10)
            assert stdout and not stderr
            flags = [str(compiler), '-std=c++20', '-Wall', '-Wextra', '-Werror',
                     '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                     '-I' + str(HOST), '-I' + str(sdk / 'include')]
            enabled = ['-DHEALTHMD_SYNTHETIC_IDENTITY_PUBLICATION=1']
            codec = HOST / 'codec'
            jobs = [('publication', enabled, [HOST / 'existing-identity-file.cc',
                     HOST / 'identity-publication.cc', HOST / 'identity-publication-test.cc',
                     codec / 'identity-visitor.cc', codec / 'identity-clock.cc', codec / 'ignored-json.cc'], [],
                     b'native identity publication kernel: 173 checks PASS; synthetic lease only\n')]
            for mode, macro in [('off', []), ('on', enabled)]:
                jobs.extend([
                    ('capability-' + mode, macro,
                     [HOST / 'existing-identity-file.cc', HOST / 'existing-identity-file-test.cc'], [],
                     b'existing-identity-file: 180 checks passed; native path/type, deterministic race, move and descriptor gates\n'),
                    ('clock-' + mode, macro,
                     [codec / 'identity-clock.cc', codec / 'identity-clock-test.cc'],
                     [str(codec / 'fixtures/native-identity-rust-v1.json'), 'strings'],
                     b'identity-clock: 26 actual Rust cases passed\n'),
                    ('codec-' + mode, macro,
                     [codec / 'identity-visitor.cc', codec / 'identity-clock.cc',
                      codec / 'ignored-json.cc', codec / 'identity-visitor-test.cc'], [],
                     b'identity-visitor: 72 actual Rust cases passed; original files remain caller-owned\n'),
                ])
            for name, macro, source_files, arguments, marker in jobs:
                binary = output / name
                command = [*flags, *macro, *map(str, source_files)]
                if not name.startswith('capability'):
                    command.append(str(sdk / 'lib/libsimdjson_static.a'))
                run([*command, '-o', str(binary)], name + '-compile', output, receipt, env, 120)
                stdout, stderr = run([str(binary), *arguments], name + '-test', output, receipt, env, 30)
                assert not stderr and stdout.endswith(marker) and stdout.count(marker) == 1, \
                    'Exact owning success count/empty stderr required: ' + name
                if name == 'publication':
                    assert stdout == marker, 'Unexpected publication output'
                for line in stdout.decode('utf8').splitlines():
                    if 'UNRUN' in line:
                        receipt['actual_unrun'].append({'test': name, 'line': line})
                receipt.setdefault('binaries', {})[name] = sha(binary)
                save(output / 'receipt.json', receipt)
                print(marker.decode().strip(), flush=True)
            after = sources()
            save(output / 'source-after.json', after)
            receipt['source_unchanged'] = after == before
            receipt['qualifier_unchanged'] = own_hash == sha(Path(__file__).resolve())
            receipt['compiler_unchanged'] = receipt['compiler_sha256'] == sha(compiler)
            receipt['sdk_unchanged'] = all(sha(sdk / name) == digest for name, digest in SDK_SHA256.items())
            assert all(receipt[key] for key in ['source_unchanged', 'qualifier_unchanged',
                                               'compiler_unchanged', 'sdk_unchanged'])
            receipt['status'] = 'passed_synthetic_kernel_only'
            save(output / 'receipt.json', receipt)
    except BaseException as error:
        receipt['status'] = 'failed_retained'
        receipt['failure'] = str(error)
        try:
            failed_after = sources()
            save(output / 'source-after-failure.json', failed_after)
            receipt['source_unchanged_after_failure'] = failed_after == before
        except Exception as snapshot_error:
            receipt['failure_snapshot_error'] = type(snapshot_error).__name__
        save(output / 'receipt.json', receipt)
        raise
    print('Shared queue released; receipt: ' + str(output / 'receipt.json'), flush=True)


if __name__ == '__main__':
    main()
