#!/usr/bin/env python3
"""Explicit macOS synthetic native/Rust ordinary-reservation interop qualification.

Templates live outside Cargo targets; only a fresh private workspace receives the
Rust diagnostic cfg/example. No default CLI state, credential provider or network.
"""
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
import sys
import time

ROOT = Path(__file__).resolve().parents[3]
TEMPLATES = ROOT / 'apps/cli/tests/typescript-host/quota-oracle'
SDK_PINS = {
    'include/simdjson.h': '822f0ed7cae6612289a5d31529ff02c3c3dc8d866f8d91d199530e1842a1be9d',
    'lib/libsimdjson_static.a': '3e7f433d486a8845d5f77974627ebcc90ce21b85c66874f0eaf400aaa1b4cea0',
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n')


def validate(root, pins):
    for name, digest in pins.items():
        if sha(root / name) != digest:
            raise RuntimeError('Qualification input source changed: ' + name)


def environment():
    env = dict(os.environ)
    for name in list(env):
        if name.startswith('DYLD_') or name in {
            'CPATH', 'CPLUS_INCLUDE_PATH', 'C_INCLUDE_PATH', 'OBJC_INCLUDE_PATH',
            'LIBRARY_PATH', 'SDKROOT', 'DEVELOPER_DIR', 'RUSTC_WRAPPER',
            'RUSTC_WORKSPACE_WRAPPER', 'RUSTC', 'RUSTDOC', 'RUSTFLAGS',
            'CARGO_ENCODED_RUSTFLAGS',
        }:
            del env[name]
    return env


def run(command, label, output, receipt, env, timeout, cwd):
    started = time.monotonic()
    stdout = output / (label + '.stdout')
    stderr = output / (label + '.stderr')
    timed_out = False
    with stdout.open('wb') as out, stderr.open('wb') as err:
        child = subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                 stdout=out, stderr=err, start_new_session=True)
        try:
            child.wait(timeout=timeout)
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
                child.wait(timeout=5)
    row = {'command': command, 'pid': child.pid, 'exit': child.returncode,
           'timed_out': timed_out, 'seconds': time.monotonic() - started,
           'stdout_sha256': sha(stdout), 'stderr_sha256': sha(stderr)}
    receipt['commands'].append(row)
    save(output / 'receipt.json', receipt)
    if timed_out or child.returncode != 0:
        raise RuntimeError('Qualification command failed; preserved: ' + label)
    return stdout, stderr


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True,
                        help='Fresh nonexistent task-owned output directory')
    parser.add_argument('--simdjson-prefix', type=Path,
                        default=Path('/opt/homebrew/Cellar/simdjson/5.0.6'))
    parser.add_argument('--cargo-target', type=Path,
                        help='Existing task-owned Cargo build lane to reuse')
    parser.add_argument('--prepare-only', action='store_true')
    args = parser.parse_args()
    if platform.system() != 'Darwin':
        raise RuntimeError('This qualification is macOS-only')
    output = args.output.absolute()
    if output.exists() or not output.parent.is_dir() or output.parent.is_symlink():
        raise RuntimeError('Require a fresh output under an existing owned directory')
    sdk = args.simdjson_prefix.resolve(strict=True)
    cargo_target = args.cargo_target.resolve(strict=True) if args.cargo_target else output / 'target'
    if args.cargo_target and not cargo_target.is_dir():
        raise RuntimeError('The reusable Cargo lane must be a directory')
    pins = json.loads((TEMPLATES / 'source-pins.json').read_text())
    templates = json.loads((TEMPLATES / 'template-pins.json').read_text())
    validate(TEMPLATES, templates)
    for family in ['rust', 'native', 'queue']:
        validate(ROOT, pins[family])
    validate(sdk, SDK_PINS)
    if shutil.disk_usage(output.parent).free < 6 * 1024 ** 3:
        raise RuntimeError('Require at least 6 GiB free before private Cargo compilation')
    output.mkdir(mode=0o700)
    source = output / 'source'
    source.mkdir()
    all_pins = {**pins['rust'], **pins['native']}
    for name in all_pins:
        target = source / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / name, target)
    validate(source, all_pins)
    env = environment()
    receipt = {'status': 'preparing', 'commands': [],
               'source_pins_sha256': sha(TEMPLATES / 'source-pins.json'),
               'template_pins_sha256': sha(TEMPLATES / 'template-pins.json'),
               'qualifier_sha256': sha(Path(__file__)), 'source_before': all_pins,
               'sdk': {name: sha(sdk / name) for name in SDK_PINS},
               'scope': 'synthetic ordinary cross-process reservation interop only'}
    save(output / 'receipt.json', receipt)
    # git apply operates only on the mechanically copied storage.rs.
    run(['git', 'apply', '--no-index', str(TEMPLATES / 'storage.patch')],
        'diagnostic-overlay', output, receipt, env, 15, source)
    example = source / 'apps/cli/crates/healthmd-client/examples/identity-quota-oracle.rs'
    example.parent.mkdir(parents=True, exist_ok=True)
    if example.exists():
        raise RuntimeError('Diagnostic example already exists in owning source')
    shutil.copy2(TEMPLATES / 'identity-quota-oracle.rs', example)
    after = {str(p.relative_to(source)): sha(p) for p in source.rglob('*') if p.is_file()}
    save(output / 'source-manifest.json', after)
    state_owner = output / 'native-identity-quota-oracle'
    state_owner.mkdir(mode=0o700)
    state = state_owner / 'state'
    state.mkdir(mode=0o700)
    for case in ['stale-prune', 'active-holder']:
        (state / case).mkdir(mode=0o700)
    binary = output / 'bin'
    binary.mkdir()
    execution = output / 'native'
    execution.mkdir()
    receipt.update(status='prepared_unrun', compiled_root=str(state),
                   diagnostic_source_manifest_sha256=sha(output / 'source-manifest.json'))
    save(output / 'receipt.json', receipt)
    if args.prepare_only:
        print(json.dumps({'status': 'prepared_unrun', 'receipt': str(output / 'receipt.json')}))
        return
    common = Path(subprocess.check_output(
        ['git', '-C', str(ROOT), 'rev-parse', '--git-common-dir'], text=True).strip())
    if not common.is_absolute():
        common = ROOT / common
    spec = importlib.util.spec_from_file_location('native_verify', ROOT / 'scripts/native/verify.py')
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    try:
        with verify.build_lock(common / 'healthmd-native-verification.lock', 900):
            receipt['status'] = 'running'
            run(['rustup', 'run', '1.88.0', 'rustc', '--version', '--verbose'],
                'rust-toolchain', output, receipt, env, 15, source)
            run(['clang++', '--version'], 'native-toolchain', output, receipt, env, 15, source)
            rust_env = dict(env, CARGO_TARGET_DIR=str(cargo_target), CARGO_BUILD_JOBS='2',
                            CARGO_PROFILE_DEV_DEBUG='0', CARGO_NET_OFFLINE='true',
                            RUSTFLAGS='--cfg healthmd_migration_identity_quota_oracle',
                            HEALTHMD_IDENTITY_QUOTA_ROOT=str(state))
            run(['rustup', 'run', '1.88.0', 'cargo', 'build', '--manifest-path',
                 str(source / 'apps/cli/Cargo.toml'), '--locked', '--offline', '-p',
                 'healthmd-client', '--example', 'identity-quota-oracle', '--jobs', '2'],
                'rust-build', output, receipt, rust_env, 600, source / 'apps/cli')
            rust = binary / 'identity-quota-oracle'
            shutil.copy2(cargo_target / 'debug/examples/identity-quota-oracle', rust)
            replacements = {'@SOURCE@': str(source), '@EXECUTION@': str(execution),
                            '@BIN@': str(binary), '@STATE@': str(state), '@SIMDJSON@': str(sdk)}
            for job in json.loads((TEMPLATES / 'commands.json').read_text()):
                def expand(value):
                    for old, new in replacements.items():
                        value = value.replace(old, new)
                    return value
                command = [expand(value) for value in job['compile']]
                run(command, job['name'] + '-compile', output, receipt, env, 120, source)
                if job['run']:
                    out, err = run([expand(value) for value in job['run']],
                                   job['name'] + '-run', output, receipt, env, 30, source)
                    if err.stat().st_size or job['marker'] not in out.read_text():
                        raise RuntimeError('Affected native regression marker missing')
            native = binary / 'synthetic-ordinary-quota-interop'
            save(output / 'interop-context.json', {'root': str(state_owner),
                 'repository': str(ROOT), 'queue_lock': str(common / 'healthmd-native-verification.lock'),
                 'native': str(native), 'native_sha256': sha(native),
                 'rust': str(rust), 'rust_sha256': sha(rust)})
            receipt.update(native_binary_sha256=sha(native), rust_binary_sha256=sha(rust))
        # The pipe driver acquires the queue itself; never nest locks.
        # Bound 900s queue admission separately from 180s actual supervised work.
        run([sys.executable, str(TEMPLATES / 'interop.py'), '--context',
             str(output / 'interop-context.json'), '--output', str(output / 'captured')],
            'actual-interop', output, receipt, env, 1080, source)
        captured = json.loads((output / 'captured/receipt.json').read_text())
        processes = [json.loads(p.read_text()) for p in (output / 'captured').rglob('process.json')]
        probes = [p for p in processes if any(f.get('phase') == 'native_fd_failures_closed'
                                             for f in p['frames'])]
        if (len(captured['cases']) != 4 or len(processes) != 12
                or any(p['exit'] or p['stderr_sha256'] != hashlib.sha256(b'').hexdigest()
                       for p in processes)):
            raise RuntimeError('Interop coverage incomplete')
        if len(probes) != 2 or any(p['frames'][0]['injected_failures'] != 32 for p in probes):
            raise RuntimeError('Conversion-failure FD coverage incomplete')
        validate(source, after)
        for family in ['rust', 'native', 'queue']:
            validate(ROOT, pins[family])
        validate(TEMPLATES, templates)
        validate(sdk, SDK_PINS)
        receipt.update(status='passed', interop_cases=4, owned_children=12,
                       injected_conversion_failures=64, source_unchanged=True,
                       capture_receipt_sha256=sha(output / 'captured/receipt.json'),
                       unrun=['actual allocator OOM', 'positive nonUTF8 filesystem errno92',
                              'full quota accounting/free-space limits/stale classes',
                              'production adapter/other OS/signing/GA rollback'])
    except BaseException:
        receipt['status'] = 'failed_retained'
        raise
    finally:
        save(output / 'receipt.json', receipt)
    print(json.dumps({'status': receipt['status'], 'receipt': str(output / 'receipt.json')}))


if __name__ == '__main__':
    main()
