#!/usr/bin/env python3
"""Explicit isolated local ABI prototype. Manual explicit qualification; no CI/defaultdispatch/product signing claim."""
from pathlib import Path
import argparse, hashlib, importlib.util, json, os, platform, re, shutil, signal, stat, subprocess, time
ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / 'packages/healthmd-typescript/tests/fixtures'
h = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
ID = '22222222-2222-4222-8222-222222222222'

def save(p, v):
    p.write_text(json.dumps(v, indent=2) + '\n')

def snapshot(base):
    return {str(p.relative_to(base)): h(p) for p in base.rglob('*') if p.is_file()}

def metadata(p):
    s = p.lstat()
    assert stat.S_ISREG(s.st_mode) and (not stat.S_ISLNK(s.st_mode))
    return {'sha256': h(p), 'bytes': s.st_size, 'mode': stat.S_IMODE(s.st_mode), 'mtime_ns': s.st_mtime_ns}

def main(*, resume_refusal: bool = False, expired_job: bool = False, hosted_probe=None):
    assert not (resume_refusal and expired_job)
    router = resume_refusal or expired_job
    description = __doc__
    if resume_refusal:
        description = (
            'Explicit isolated local ABI prototype. Manual explicit failed-resume/router '
            'qualification; no CI/defaultdispatch/product signing claim.'
        )
    if expired_job:
        description = 'Qualify one fixed historical legacy-v1 job expiry and post-cleanup status.'
    parser = argparse.ArgumentParser(description=description)
    for option in ['output', 'node-prefix', 'libuv-prefix', 'simdjson-prefix']:
        parser.add_argument('--' + option, type=Path, required=True)
    if expired_job:
        parser.set_defaults(replay_observed_clock=False)
    else:
        parser.add_argument(
            '--replay-observed-clock',
            action='store_true',
            help='Explicit historical replay of attested original native clock; normal native OS clock is default'
        )
    parser.set_defaults(hosted_resume=False)
    if resume_refusal:
        parser.add_argument('--hosted-resume', action='store_true')
    if router:
        parser.set_defaults(hosted_status=False)
    else:
        parser.add_argument('--hosted-status', action='store_true')
    args = parser.parse_args()
    assert hosted_probe is None or args.hosted_resume
    assert (platform.system(), platform.machine()) == ('Darwin', 'arm64') and int(platform.mac_ver()[0].split('.')[0]) >= 26
    B = args.output.resolve()
    assert B.is_relative_to(ROOT / '.pi/rn-migration') and B != ROOT / '.pi/rn-migration' and (not B.exists())
    B.mkdir(parents=True, mode=0o700)
    P = B / 'proof'
    P.mkdir(mode=0o700)
    # Copy current combined sources; never modify the primary checkout.
    prefixes = [
        'apps/cli/Cargo.toml',
        'apps/cli/Cargo.lock',
        'apps/cli/rust-toolchain.toml',
        'apps/cli/crates',
        'packages/healthmd-core-rust',
        'packages/contracts',
        'packages/healthmd-typescript'
    ]
    names = subprocess.check_output(
        [
            'git',
            'ls-files',
            '--cached',
            '--others',
            '--exclude-standard',
            '-z',
            '--',
            *prefixes
        ],
        cwd=ROOT
    ).split(b'\x00')
    basefiles = sorted(set((os.fsdecode(name) for name in names if name)))
    rust = B / 'rust-source'
    package_root = B / 'package-source'
    rust.mkdir()
    package_root.mkdir()
    for name in basefiles:
        source = ROOT / name
        if not source.is_file():
            continue
        assert not source.is_symlink()
        for destination in [rust, package_root]:
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
    host = ROOT / 'apps/cli/tests/typescript-host'
    native = B / 'native-source'
    native.mkdir()
    native_files = [
        'legacy-failed-job-owner.h',
        'legacy-failed-job-owner.cc',
        'legacy-failed-job-owner-test.cc',
        'legacy-failed-job-binding.h',
        'legacy-failed-job-binding.cc',
        'legacy-failed-job-launcher.cc',
    ]
    if resume_refusal:
        native_files.append('legacy-failed-job-resume-owner-test.cc')
    for name in native_files:
        shutil.copy2(host / name, native / name)
    example = rust / 'apps/cli/crates/healthmd-cli/examples/legacy-failed-job-status-bridge.rs'
    example.parent.mkdir(exist_ok=True)
    shutil.copy2(host / 'legacy-failed-job-rust-owner/bridge.rs', example)
    shutil.copy2(
        host / 'legacy-failed-job-rust-owner/credentials.rs',
        rust / 'apps/cli/crates/healthmd-cli/src/legacy_job_cli_oracle.rs'
    )
    manifest = rust / 'apps/cli/crates/healthmd-cli/Cargo.toml'
    original_manifest = manifest.read_text()
    normal = original_manifest.split('[dev-dependencies]')[0]
    if 'secrecy.workspace = true' not in normal:
        assert original_manifest.count('async-trait.workspace = true') == 1
        manifest.write_text(original_manifest.replace(
                'async-trait.workspace = true',
                'async-trait.workspace = true\n# Isolated native fixture dependency already locked as CLI devdep.\nsecrecy.workspace = true',
                1
            ))
    clock_fixture = FIXTURES / 'legacy-v1-native-clock-v1.json'
    assert h(clock_fixture) == '1dfc005d6ddb1cc39881df03196784891c9ca4196089bc65226eea3118b8a18c'
    clock_input = json.loads(clock_fixture.read_bytes())
    clock_event = clock_input['original_event_utf8'].encode()
    assert hashlib.sha256(clock_event).hexdigest() == clock_input['original_event_sha256']
    assert json.loads(clock_event)['native_now'] == clock_input['observed_clock_utf8']
    job = rust / 'apps/cli/crates/healthmd-client/src/job.rs'
    job_original_sha256 = h(job)
    # Optional replay affects only the isolated native JobStore clock provider.
    if args.replay_observed_clock:
        text = job.read_text()
        needle = 'if record.expires_at <= Utc::now() {'
        assert text.count(needle) == 1
        replacement = '# [cfg(healthmd_legacy_job_status_replay_clock)]\n        let admission_now = legacy_job_status_replay_now();\n        #[cfg(not(healthmd_legacy_job_status_replay_clock))]\n        let admission_now = Utc::now();\n        if record.expires_at <= admission_now {'
        replacement = replacement.replace('# [cfg', '#[cfg')
        text = text.replace(needle, replacement) + (host / 'legacy-failed-job-rust-owner/observed-clock-provider.rs.txt').read_text()
        job.write_text(text)
    package = package_root / 'packages/healthmd-typescript'
    pinned = {'rust-source': snapshot(rust), 'package-source': snapshot(package_root)}
    for (name, values) in pinned.items():
        save(B / (name + '-pins.json'), values)
    native_before = snapshot(native)
    save(P / 'native-source-before.json', native_before)
    inputs = {
        FIXTURES / 'legacy-v1-failed-job-record-v1.json': 'd1349b64fe504cd00b0cc9385a5411f11c31f42f4786fc275532462290e9b8a8',
        FIXTURES / 'legacy-v1-failed-status-rust-v1.json': 'f6c8b01b590b7d9d613ad4a4437bdfbc8c2f05262800d28ad7a079b00cc4801d',
        FIXTURES / 'legacy-v1-native-identity-v1.json': 'e3da72a60ef3ea6b286a1ba1a0d99f88cf08018c45064cef38e306f58e5f13d5'
    }
    record_fixture = FIXTURES / 'legacy-v1-failed-job-record-v1.json'
    if expired_job:
        record_fixture = FIXTURES / 'legacy-v1-expired-job-record-v1.json'
        expiry_fixture = FIXTURES / 'legacy-v1-expiry-rust-v1.json'
        inputs[record_fixture] = '52d97bf58b659f0cc2b969a2184bd53bd49c22db3d8002aa1ec7e8d8d71dbcd5'
        inputs[expiry_fixture] = '3e7a2dc2330aa1848c52284c314d0e973ce6c642cd59ebe3550ac5840a29b018'
    assert all((h(path) == digest for (path, digest) in inputs.items()))
    if expired_job:
        cases = json.loads(expiry_fixture.read_bytes())['cases']
        assert [case['case_id'] for case in cases] == ['expired-resume', 'expired-status']
        for case in cases:
            assert case['source_record_sha256'] == inputs[record_fixture]
            assert case['exit'] == 1 and case['stderr_utf8'] == ''
        expiry_stdout = {
            'resume': cases[0]['stdout_utf8'].encode(),
            'status': cases[1]['stdout_utf8'].encode(),
        }
    expected = json.loads((FIXTURES / 'legacy-v1-failed-status-rust-v1.json').read_bytes())['case']
    expected_stdout = expected['stdout_utf8'].encode()
    if resume_refusal:
        refusal_fixture = FIXTURES / 'legacy-v1-failed-resume-rust-v1.json'
        assert h(refusal_fixture) == '9a23818c4aabf40d8bc73464b980ec33a13e20d29807b0743c1eb5e34562a723'
        refusal_expected = json.loads(refusal_fixture.read_bytes())['case']
        refusal_stdout = refusal_expected['stdout_utf8'].encode()
    (B / 'legacy-failed-job-test-fixture.h').write_text('#pragma once\ninline constexpr char healthmd_legacy_failed_job_record[]=' + json.dumps(record_fixture.read_text()) + ';\n')
    nodeprefix = args.node_prefix.resolve()
    node = nodeprefix / 'bin/node'
    runtime = nodeprefix / 'lib/libnode.147.dylib'
    uv = args.libuv_prefix.resolve()
    simd = args.simdjson_prefix.resolve()
    compiler = ROOT / 'packages/healthmd-typescript/node_modules/typescript/bin/tsc'
    assert h(simd / 'include/simdjson.h') == '822f0ed7cae6612289a5d31529ff02c3c3dc8d866f8d91d199530e1842a1be9d' and h(simd / 'lib/libsimdjson_static.a') == '3e7f433d486a8845d5f77974627ebcc90ce21b85c66874f0eaf400aaa1b4cea0'
    sdk = {str(p): h(p) for p in [
            node,
            runtime,
            uv / 'lib/libuv.dylib',
            simd / 'include/simdjson.h',
            simd / 'lib/libsimdjson_static.a',
            compiler
        ]}
    authority = B / 'authority/desktop-old-job-recovery/public-cli'
    state = authority / 'state/current'
    proof = authority / 'proof'
    proof.mkdir(parents=True, mode=0o700)
    state.parent.mkdir(mode=0o700)
    env = dict(os.environ)
    for name in list(env):
        if name.startswith('NODE_') and name != 'NODE_ENV' or name in {
            'OPENSSL_CONF',
            'OPENSSL_MODULES',
            'OPENSSL_ENGINES',
            'RUSTC_WRAPPER',
            'RUSTC_WORKSPACE_WRAPPER',
            'RUSTC',
            'RUSTDOC',
            'RUSTFLAGS',
            'CARGO_ENCODED_RUSTFLAGS',
            'HEALTHMD_CLI_DATA_DIR'
        }:
            env.pop(name, None)
    env.update(
        PATH=str(node.parent) + ':' + env['PATH'],
        CARGO_TARGET_DIR=str(ROOT / 'apps/cli/target'),
        CARGO_BUILD_JOBS='2',
        CARGO_PROFILE_DEV_DEBUG='0',
        RUSTFLAGS='--cfg healthmd_legacy_job_cli_oracle',
        HEALTHMD_OLD_JOB_CLI_ROOT=str(state),
        HEALTHMD_OLD_JOB_CLI_PROOF=str(proof)
    )
    if resume_refusal:
        env['RUSTFLAGS'] += ' --cfg healthmd_legacy_failed_resume_router'
    if args.hosted_resume:
        env['RUSTFLAGS'] += ' --cfg healthmd_legacy_hosted_failed_resume'
        env['CARGO_BUILD_RUSTC_WRAPPER'] = ''
        env['RUSTC'] = subprocess.check_output(
            ['rustup','which','--toolchain','1.88.0','rustc'], env=env, text=True
        ).strip()
    if expired_job:
        env['RUSTFLAGS'] += ' --cfg healthmd_legacy_expired_job_router'
    if args.replay_observed_clock:
        env['RUSTFLAGS'] += ' --cfg healthmd_legacy_job_status_replay_clock'
        env['HEALTHMD_LEGACY_JOB_OBSERVED_CLOCK'] = clock_input['observed_clock_utf8']
    receipt = {
        'status': 'waiting_queue',
        'scope': 'Local installed Node26.13/macOS26 ABI prototype ONLY; not production signing/sharedquota/sameimage executable safety',
        'source_commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
        'package_source_commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
        'libraries_and_compiler': sdk,
        'input_pins': {str(p): v for (p, v) in inputs.items()},
        'clock_mode': 'replay_original_observed_native' if args.replay_observed_clock else 'normal_OS_native',
        'clock_input_sha256': h(clock_fixture),
        'original_job_source_sha256': job_original_sha256,
        'isolated_job_source_sha256': h(job),
        'checks': [],
        'contexts': [],
        'unrun': [
            'Production executable replacement/signing/principal safety',
            'Real identity/credential upgrades/sharedquota/mobileenginepins',
            'Successful resume/expiry/cleanup exposed through TS',
            'Concurrent admission/cancellation/OSsurfaces'
        ]
    }
    if resume_refusal:
        receipt.update(
            private_router_scope='Fixed legacy-v1 status and actual failed resume refusal ONLY',
            refusal_fixture_sha256=h(refusal_fixture),
        )
    if expired_job:
        receipt.update(
            private_router_scope='Fixed legacy-v1 expiry and following same-root status ONLY',
            expiry_fixture_sha256=h(expiry_fixture),
            expired_record_sha256=h(record_fixture),
        )
        receipt['unrun'][2] = 'Successful resume, populated spools and active-lease expiry cleanup'
    save(P / 'receipt.json', receipt)

    # Every child is owned, bounded, and recorded before its result is admitted.
    def run(command, directory, label, timeout=120, expected_exit=0):
        command = list(map(str, command))
        started = time.monotonic()
        child = subprocess.Popen(
            command,
            cwd=directory,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True
        )
        timed = False
        try:
            (out, err) = child.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed = True
            try:
                os.killpg(child.pid, signal.SIGTERM)
                (out, err) = child.communicate(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                (out, err) = child.communicate(timeout=5)
        (P / (label + '.stdout')).write_bytes(out)
        (P / (label + '.stderr')).write_bytes(err)
        row = {
            'label': label,
            'command': command,
            'cwd': str(directory),
            'pid': child.pid,
            'exit': child.returncode,
            'timed_out': timed,
            'seconds': time.monotonic() - started,
            'stdout_sha256': h(P / (label + '.stdout')),
            'stderr_sha256': h(P / (label + '.stderr'))
        }
        receipt['checks'].append(row)
        save(P / 'receipt.json', receipt)
        assert child.returncode == expected_exit and (not timed), 'Retained failure ' + label
        return (out, err, child.pid)

    def directory_metadata():
        directories = [state, *[path for path in state.rglob('*') if path.is_dir()]]
        return {
            str(path.relative_to(state)): {
                'mode': stat.S_IMODE(path.stat().st_mode),
                'mtime_ns': path.stat().st_mtime_ns,
                'ctime_ns': path.stat().st_ctime_ns,
            }
            for path in directories
        }

    state_folders = ['jobs', 'corpus-sessions', 'response-spools', 'jobs-v2',
                     'artifact-spools-v2', 'response-spools-v2']

    def hosted_inventory():
        result = {}
        for path in [state, *sorted(state.rglob('*'))]:
            assert not path.is_symlink()
            node = path.lstat()
            row = {'device': node.st_dev, 'inode': node.st_ino, 'mode': stat.S_IMODE(node.st_mode)}
            if path.is_file():
                row.update(metadata(path))
            else:
                assert path.is_dir()
            result[str(path.relative_to(state))] = row
        return result

    def fresh(label):
        assert not state.exists()
        state.mkdir(mode=0o700)
        if router or args.hosted_status:
            for name in state_folders:
                (state / name).mkdir(mode=0o700)
        job = state / 'jobs' / ID
        job.mkdir(parents=True, mode=0o700)
        paths = ['identity.json', f'jobs/{ID}/record.json']
        if router:
            (job / '.lock').write_bytes(b'')
            (job / '.lock').chmod(0o600)
            paths.append(f'jobs/{ID}/.lock')
        (state / 'jobs').chmod(0o700)
        shutil.copy2(FIXTURES / 'legacy-v1-native-identity-v1.json', state / 'identity.json')
        (state / 'identity.json').chmod(0o600)
        shutil.copy2(record_fixture, job / 'record.json')
        (job / 'record.json').chmod(0o600)
        if router:
            save(P / (label + '-directories-before.json'), directory_metadata())
        before = {name: metadata(state / name) for name in paths}
        save(P / (label + '-before.json'), before)
        if router:
            save(P / (label + '-tree-before.json'), {
                str(path.relative_to(state)): metadata(path)
                for path in state.rglob('*') if path.is_file()
            })
        return before

    def finish(label, before, pid, operation='status'):
        if resume_refusal:
            save(P / (label + '-directories-after.json'), directory_metadata())
        after = {name: metadata(state / name) for name in before}
        assert after == before, 'Original bytes/mode/mtime changed'
        save(P / (label + '-after.json'), after)
        if resume_refusal:
            after_tree = {
                str(path.relative_to(state)): metadata(path)
                for path in state.rglob('*') if path.is_file()
            }
            save(P / (label + '-tree-after.json'), after_tree)
            assert set(after_tree) == set(before), 'No new cancellation/execution/artifact/job files'
            assert not (state / 'jobs' / ID / 'cancellation-requested').exists()
        credential = [json.loads(x) for x in (proof / (str(pid) + '.jsonl')).read_bytes().splitlines()]
        reads = [json.loads(x) for x in (proof / ('bridge-' + str(pid) + '.jsonl')).read_bytes().splitlines()]
        assert credential == [{'phase': 'open'}, {'phase': 'drop', 'credential_calls': 0}]
        phases = ['job_record_entered', 'job_record_returned'] if operation == 'status' else ['resume_raw_entered', 'resume_raw_returned']
        if args.hosted_resume and operation == 'resume':
            phases = ['v2_job_not_found', 'terminal_v1_admitted', *phases]
        assert reads == [{'phase': phase} for phase in phases]
        if args.replay_observed_clock:
            clock_proof = json.loads((proof / ('clock-' + str(pid) + '.json')).read_bytes())
            assert clock_proof['selected_original_native_now'] == clock_input['observed_clock_utf8']
        context = {
            'label': label,
            'actual_bridge_pid': pid,
            'native_job_record_calls': int(operation == 'status'),
            'native_credential_calls': 0,
            'source_bytes_mode_mtime_preserved': True,
            'credential_proof_sha256': h(proof / (str(pid) + '.jsonl')),
            'read_proof_sha256': h(proof / ('bridge-' + str(pid) + '.jsonl')),
        }
        if resume_refusal:
            context.update(
                native_resume_raw_calls=int(operation == 'resume'),
                semantic_job_identity_artifact_mutations=0,
                directory_permission_admission=(
                    'Incumbent chmod0700 mayupdatectime; loggedseparately, notclaimedabsent'
                ),
            )
        receipt['contexts'].append(context)
        state.rename(P / (label + '-retained-state'))
    def finish_expiry(label, operation, identity, held_root, host_proof, pid):
        paths = sorted(state.rglob('*'))
        assert not any(path.is_symlink() for path in paths)
        assert (state.stat().st_dev, state.stat().st_ino) == held_root
        assert not (state / 'jobs' / ID).exists()
        assert not list((state / 'jobs-v2').iterdir())
        assert {str(path.relative_to(state)) for path in paths} == {'identity.json', *state_folders}
        after = metadata(state / 'identity.json')
        assert after == identity, 'Native identity bytes, mode and mtime must remain exact'
        credential_proof = proof / (str(pid) + '.jsonl')
        read_proof = proof / ('bridge-' + str(pid) + '.jsonl')
        assert [json.loads(line) for line in credential_proof.read_bytes().splitlines()] == [
            {'phase': 'open'}, {'phase': 'drop', 'credential_calls': 0}
        ]
        phases = (['v2_job_record_entered', 'v2_job_not_found', 'job_record_entered', 'job_expired']
                  if operation == 'resume' else
                  ['job_record_entered', 'job_not_found', 'v2_job_record_entered', 'v2_job_not_found'])
        assert [json.loads(line) for line in read_proof.read_bytes().splitlines()] == [
            {'phase': phase} for phase in phases
        ], 'Expired resume must bypass resume_raw and all source operations'
        save(P / (label + '-state-after.json'), {
            'state_root_device_inode': held_root,
            'directories': directory_metadata(),
            'identity': after,
            'job_directory_absent': True,
            'v2_empty': True,
        })
        receipt['contexts'].append({
            'label': label,
            'actual_bridge_pid': pid,
            'phases': phases,
            'native_credential_calls': 0,
            'credential_proof_sha256': h(credential_proof),
            'read_proof_sha256': h(read_proof),
            'host_proof_sha256': h(host_proof),
            'identity_unchanged': True,
            'job_directory_absent': True,
            'v2_empty': True,
            'whole_stdout_exact': True,
            'public_exit': 1,
        })

    spec = importlib.util.spec_from_file_location('verify', ROOT / 'scripts/native/verify.py')
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    common_source = verify.snapshot(ROOT)
    receipt['combined_primary_source'] = common_source
    save(P / 'receipt.json', receipt)
    print('Waiting private status combined native queue', flush=True)
    try:
        with verify.build_lock(ROOT / '.git/healthmd-native-verification.lock', 900):
            assert verify.snapshot(ROOT) == common_source, 'Primary source changed while queued'
            print('Acquired private status combined queue', flush=True)
            receipt['status'] = 'running'
            save(P / 'receipt.json', receipt)
            (out, err, _) = run([node, '--version'], ROOT, 'node-version')
            assert out == b'v26.13.0\n' and (not err)
            run(['rustup', 'run', '1.88.0', 'rustc', '--version', '--verbose'], ROOT, 'rust-version')
            run(['clang++', '--version'], ROOT, 'clang-version')
            for generator in ['generate.mjs', 'generate-device-order.mjs']:
                run([node, package / 'scripts' / generator, '--check'], package, 'check-' + generator)
            run([node, compiler, '-p', package / 'tsconfig.json'], package, 'portable-build')
            env['HEALTHMD_FAILED_STATUS_TEST_DIST'] = str(package / 'dist')
            tests = [package / 'tests/legacy-failed-job-status.test.mjs']
            if args.hosted_status:
                tests.append(package / 'tests/desktop-hosted-failed-v1-status.test.mjs')
            if resume_refusal:
                env['HEALTHMD_FAILED_RESUME_TEST_DIST'] = str(package / 'dist')
                tests.append(package / 'tests/legacy-failed-job-resume.test.mjs')
            if expired_job:
                env['HEALTHMD_FAILED_RESUME_TEST_DIST'] = str(package / 'dist')
                tests.extend([
                    package / 'tests/legacy-failed-job-resume.test.mjs',
                    package / 'tests/legacy-failed-job-expiry.test.mjs',
                ])
            run([node, '--test', *tests], package, 'portable-tests')
            run(
                [
                    'rustup',
                    'run',
                    '1.88.0',
                    'cargo',
                    'build',
                    '--manifest-path',
                    rust / 'apps/cli/Cargo.toml',
                    '--locked',
                    '--offline',
                    '-p',
                    'healthmd-cli',
                    '--example',
                    'legacy-failed-job-status-bridge',
                    '--jobs',
                    '2'
                ],
                rust / 'apps/cli',
                'bridge-build',
                600
            )
            bridge = P / 'legacy-failed-job-status-bridge'
            shutil.copy2(ROOT / 'apps/cli/target/debug/examples/legacy-failed-job-status-bridge', bridge)
            bridge.chmod(0o700)
            receipt['bridge_sha256'] = h(bridge)
            save(P / 'receipt.json', receipt)
            if not expired_job:
                before = fresh('bridge-alone')
                (out, err, pid) = run([bridge], P, 'bridge-alone', 30)
                assert not err
                view = json.loads(out)
                assert set(view) == {
                    'version',
                    'state',
                    'jobId',
                    'sessionId',
                    'createdAt',
                    'updatedAt',
                    'expiresAt',
                    'committedBytes',
                    'committedPartitions',
                    'processedDays',
                    'totalDays'
                }
                assert view['version'] == 1 and view['state'] == 'failed' and all((isinstance(view[k], str) for k in ['committedBytes', 'committedPartitions', 'processedDays']))
                finish('bridge-alone', before, pid)
                if resume_refusal:
                    before = fresh('bridge-refusal')
                    out, err, pid = run([bridge, 'resume'], P, 'bridge-refusal', 30)
                    assert not err
                    refusal_view = json.loads(out)
                    assert refusal_view == {'version': 1, 'outcome': 'job_not_resumable', 'jobId': ID, 'state': 'failed'}
                    finish('bridge-refusal', before, pid, operation='resume')
                    if args.hosted_resume:
                        for label in ('occupied-v2', 'expired-v1'):
                            fresh(label)
                            if label == 'occupied-v2':
                                (state/'jobs-v2'/ID).mkdir(mode=0o700)
                            else:
                                expired = FIXTURES/'legacy-v1-expired-job-record-v1.json'
                                assert h(expired) == '52d97bf58b659f0cc2b969a2184bd53bd49c22db3d8002aa1ec7e8d8d71dbcd5'
                                shutil.copy2(expired, state/'jobs'/ID/'record.json')
                                (state/'jobs'/ID/'record.json').chmod(0o600)
                            held = hosted_inventory()
                            bad_out, bad_err, bad_pid = run([bridge, 'resume'], P, label, 30, expected_exit=1)
                            assert (bad_out, bad_err) == (b'', b'healthmd: private failed job status unavailable\n')
                            assert hosted_inventory() == held
                            trace = proof/('bridge-'+str(bad_pid)+'.jsonl')
                            assert trace.read_bytes() == b''
                            events = [json.loads(x) for x in (proof/(str(bad_pid)+'.jsonl')).read_bytes().splitlines()]
                            assert events == [{'phase':'open'}, {'phase':'drop','credential_calls':0}]
                            state.rename(P/(label+'-retained-state'))

            def config(directory, installed):
                include = directory / 'include'
                include.mkdir(exist_ok=True)
                (installed / 'native').mkdir(mode=0o700)
                shutil.copy2(bridge, installed / 'native/legacy-failed-job-status-bridge')
                (installed / 'native/legacy-failed-job-status-bridge').chmod(0o700)
                installed.chmod(0o700)
                (include / 'legacy-failed-job-config.h').write_text('#pragma once\ninline constexpr char healthmd_legacy_failed_status_package_root[]=' + json.dumps(str(installed)) + ';\ninline constexpr char healthmd_legacy_failed_status_bridge_sha256[]=' + json.dumps(h(bridge)) + ';\n')
                shutil.copy2(
                    B / 'legacy-failed-job-test-fixture.h',
                    include / 'legacy-failed-job-test-fixture.h'
                )
                return include
            common = [
                'clang++',
                '-std=c++20',
                '-Wall',
                '-Wextra',
                '-Werror',
                '-DHEALTHMD_SYNTHETIC_LEGACY_FAILED_STATUS=1',
                *(['-DHEALTHMD_SYNTHETIC_LEGACY_FAILED_RESUME_ROUTER=1'] if resume_refusal else []),
                *(['-DHEALTHMD_SYNTHETIC_LEGACY_EXPIRED_JOB_ROUTER=1'] if expired_job else []),
                '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                '-I' + str(native),
                '-isystem',
                simd / 'include'
            ]
            lib = simd / 'lib/libsimdjson_static.a'
            if not expired_job:
                owner = P / 'native-owner'
                owner.mkdir(mode=0o700)
                installed = owner / 'installed'
                installed.mkdir(mode=0o700)
                include = config(owner, installed)
                binary = owner / 'owner-proof'
                run(
                    [
                        *common,
                        '-I' + str(include),
                        native / 'legacy-failed-job-owner.cc',
                        native / 'legacy-failed-job-owner-test.cc',
                        lib,
                        '-o',
                        binary
                    ],
                    ROOT,
                    'owner-build'
                )
                before = fresh('native-owner')
                (out, err, _) = run([binary], ROOT, 'native-owner', 30)
                assert not err
                match = re.fullmatch(
                    b'legacy failed job owner: 13 checks passed; child_pid=([0-9]+); one actual Rust owner read\\n',
                    out
                )
                assert match
                finish('native-owner', before, int(match[1]))
                if resume_refusal:
                    refusal_binary = owner / 'resume-owner-proof'
                    run([
                        *common, '-I' + str(include), native / 'legacy-failed-job-owner.cc',
                        native / 'legacy-failed-job-resume-owner-test.cc', lib, '-o', refusal_binary,
                    ], ROOT, 'resume-owner-build')
                    before = fresh('native-resume-owner')
                    out, err, _ = run([refusal_binary], ROOT, 'native-resume-owner', 30)
                    assert not err
                    refusal_match = re.fullmatch(
                        rb'legacy failed resume owner: 9 checks passed; child_pid=([0-9]+); actual Rust resume_raw refusal\n', out,
                    )
                    assert refusal_match
                    finish('native-resume-owner', before, int(refusal_match[1]), operation='resume')
            def installed_host_proof(directory, operation):
                name = 'host-proof.json'
                if router:
                    name += '.' + operation
                path = directory / name
                stats = json.loads(path.read_bytes())
                assert stats['node_initialized'] is True
                assert stats['dispatches'] == stats['spawned'] == stats['reaped'] == 1
                assert stats['child_exit'] == 0
                return path, stats['child_pid']

            for trial in [1, 2]:
                directory = P / ('installed-' + str(trial))
                (out, err, _) = run(
                    [
                        node,
                        ROOT / 'apps/cli/scripts/bundle-legacy-failed-job-status.mjs',
                        package,
                        directory,
                        compiler,
                        *(['--hosted-resume' if args.hosted_resume else '--resume-refusal'] if resume_refusal else []),
                        *(['--expiry'] if expired_job else []),
                        *(['--hosted-status'] if args.hosted_status else []),
                    ],
                    ROOT,
                    'bundle-' + str(trial)
                )
                run(
                    [node, '--check', directory / 'installed-bootstrap.cjs'],
                    ROOT,
                    'bundle-syntax-' + str(trial)
                )
                installed = directory / 'installation/installed'
                include = config(directory, installed)
                binary = directory / 'healthmd-private-status'
                run(
                    [
                        *common,
                        '-I' + str(include),
                        '-isystem',
                        nodeprefix / 'include/node',
                        '-isystem',
                        uv / 'include',
                        native / 'legacy-failed-job-launcher.cc',
                        native / 'legacy-failed-job-owner.cc',
                        native / 'legacy-failed-job-binding.cc',
                        runtime,
                        uv / 'lib/libuv.dylib',
                        lib,
                        '-o',
                        binary
                    ],
                    ROOT,
                    'host-build-' + str(trial)
                )
                if expired_job:
                    resume_label = f'installed-expired-resume-{trial}'
                    status_label = f'installed-after-expiry-status-{trial}'
                    before = fresh(resume_label)
                    assert before[f'jobs/{ID}/record.json']['sha256'] == inputs[record_fixture]
                    assert not list((state / 'jobs-v2').iterdir())
                    held_root = (state.stat().st_dev, state.stat().st_ino)
                    out, err, _ = run(
                        [binary, '--json', 'resume', ID], ROOT, resume_label, 30, expected_exit=1,
                    )
                    assert out == expiry_stdout['resume'] and not err
                    host_proof, pid = installed_host_proof(directory, 'resume')
                    finish_expiry(resume_label, 'resume', before['identity.json'], held_root, host_proof, pid)
                    save(P / 'receipt.json', receipt)
                    out, err, _ = run(
                        [binary, '--json', 'status', '--job', ID], ROOT, status_label, 30, expected_exit=1,
                    )
                    assert out == expiry_stdout['status'] and not err
                    host_proof, pid = installed_host_proof(directory, 'status')
                    finish_expiry(status_label, 'status', before['identity.json'], held_root, host_proof, pid)
                    state.rename(P / (resume_label + '-retained-state'))
                    save(P / 'receipt.json', receipt)
                    continue
                if args.hosted_resume:
                    proof_file = directory/'host-proof.json.status'
                    for label, wrong in (
                        ('wrong-uuid', ['--json','resume','11111111-1111-4111-8111-111111111111']),
                        ('status-grammar', ['--json','resume','--job',ID]),
                        ('extra-flag', ['--json','resume',ID,'--no-wake']),
                        ('non-json', ['resume',ID]),
                    ):
                        assert not state.exists()
                        out, err, _ = run([binary, *wrong], ROOT, f'cold-resume-{label}-{trial}', 30, expected_exit=1)
                        assert (out, err) == (b'', b'healthmd: private failed job status unavailable\n')
                        cold_proof = json.loads(proof_file.read_bytes())
                        assert cold_proof['node_initialized'] is False and cold_proof['dispatches'] == cold_proof['spawned'] == cold_proof['reaped'] == 0
                        assert not state.exists()
                        proof_file.rename(directory/f'cold-resume-{label}.json')
                before = fresh('installed-' + str(trial))
                if args.hosted_status:
                    inventory_before = hosted_inventory()
                (out, err, _) = run([binary, '--json', 'status', '--job', ID], ROOT, 'installed-' + str(trial), 30)
                assert out == expected_stdout and (not err), 'Actual installed stdout differs from immutable RustCLI'
                status_proof, child_pid = installed_host_proof(directory, 'status')
                if args.hosted_status:
                    after = hosted_inventory()
                    lock_name = f'jobs/{ID}/.lock'
                    # JobStore::load opens the conventional coordination file with
                    # create(true), even for a read of an otherwise immutable record.
                    assert lock_name not in inventory_before
                    lock = after.pop(lock_name)
                    lock_stat = (state / lock_name).lstat()
                    assert (lock['mode'], lock['bytes'], lock['sha256'], lock_stat.st_nlink) == (
                        0o644, 0, hashlib.sha256(b'').hexdigest(), 1)
                    assert lock['device'] == inventory_before[f'jobs/{ID}']['device']
                    assert after == inventory_before, 'A hosted read changed the job or physical store'
                    save(P / f'hosted-inventory-{trial}.json', {'before': inventory_before,
                        'after': after, 'incumbent_coordination_file': {lock_name: lock}})
                    archived = directory / 'host-accepted-proof.json'
                    status_proof.rename(archived)
                    status_proof = archived
                finish('installed-' + str(trial), before, child_pid)
                receipt['contexts'][-1].update(
                    host_binary_sha256=h(binary),
                    host_proof_sha256=h(status_proof),
                    bundle_receipt_sha256=h(directory / 'bundle-receipt.json'),
                    whole_stdout_exact=True
                )
                save(P / 'receipt.json', receipt)
                if args.hosted_status:
                    proof_file = directory / 'host-proof.json'
                    bundle_proof = json.loads((directory / 'bundle-receipt.json').read_bytes())
                    assert bundle_proof['privateHostedStatus'] is True
                    entry = installed / 'node_modules/@healthmd/typescript-preview/dist/desktop/main.js'
                    assert not state.exists()
                    out, err, _ = run([node, '--permission', '--allow-fs-read=' + str(installed), entry,
                                       '--json', 'status', '--job', ID], ROOT, f'cold-standalone-{trial}', 30,
                                      expected_exit=2)
                    assert (out, err) == (b'', b'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n')
                    assert not state.exists() and not proof_file.exists()
                    for label, words in (
                        ('other-job', ['--json', 'status', '--job', '11111111-1111-4111-8111-111111111111']),
                        ('no-job', ['--json', 'status']),
                        ('nonjson', ['status', '--job', ID]),
                    ):
                        # Deliberately no synthetic state exists at the configured root.
                        # The native argv gate must refuse before V8 or the owner starts.
                        assert not state.exists()
                        out, err, _ = run([binary, *words], ROOT, f'cold-{label}-{trial}', 30, expected_exit=1)
                        assert (out, err) == (b'', b'healthmd: private failed job status unavailable\n')
                        refusal = json.loads(proof_file.read_bytes())
                        assert refusal['node_initialized'] is False
                        assert refusal['dispatches'] == refusal['spawned'] == refusal['reaped'] == 0
                        assert not state.exists()
                        proof_file.rename(directory / f'host-{label}-proof.json')
                if resume_refusal:
                    before = fresh('installed-refusal-' + str(trial))
                    if args.hosted_resume:
                        held = hosted_inventory()
                    out, err, _ = run(
                        [binary, '--json', 'resume', ID], ROOT, 'installed-refusal-' + str(trial), 30, expected_exit=1,
                    )
                    assert out == refusal_stdout and not err, 'Actual installed refusal differs from immutable RustCLI'
                    refusal_proof, child_pid = installed_host_proof(directory, 'resume')
                    if args.hosted_resume:
                        assert hosted_inventory() == held
                    finish('installed-refusal-' + str(trial), before, child_pid, operation='resume')
                    receipt['contexts'][-1].update(host_proof_sha256=h(refusal_proof), whole_stdout_exact=True, public_exit=1)
                    save(P / 'receipt.json', receipt)
            if hosted_probe is not None:
                hosted_probe(B, P, bridge, fresh, run, finish, hosted_inventory)
                save(P/'receipt.json', receipt)
            assert snapshot(rust) == pinned['rust-source']
            current = snapshot(B / 'package-source')
            assert all((current[name] == digest for (name, digest) in pinned['package-source'].items()))
            assert snapshot(native) == native_before
            assert all((h(path) == digest for (path, digest) in inputs.items()))
            assert all((h(Path(path)) == digest for (path, digest) in sdk.items()))
            assert verify.snapshot(ROOT) == common_source, 'Combined primary source changed during gate'
            receipt.update(
                status='passed_local_ABI_prototype_ONLY',
                source_and_input_pins_unchanged=True,
                portable_generated_outputs='Owned dist only; source files unchanged',
                native_credential_calls=0,
            )
            if resume_refusal:
                receipt.update(
                    native_job_record_calls=4,
                    native_resume_raw_calls=4,
                    installed_status_exact_replays=2,
                    installed_refusal_exact_replays=2,
                )
            elif expired_job:
                receipt.update(
                    native_v1_job_reads=4,
                    native_v2_job_reads=4,
                    native_resume_raw_calls=0,
                    observed_idle_cleanup_pairs=2,
                    installed_expiry_exact_replays=2,
                    installed_missing_status_exact_replays=2,
                )
            else:
                receipt.update(native_job_reads=4, installed_exact_replays=2)
                if args.hosted_status:
                    receipt.update(hosted_failed_v1_status=True, hosted_cold_argv_refusals=6, standalone_refusals=2)
            save(P / 'receipt.json', receipt)
    except BaseException as error:
        receipt.update(status='failed_retained', failure=str(error))
        save(P / 'receipt.json', receipt)
        raise
    print('Private status shared queue RELEASED; ' + str(P / 'receipt.json'), flush=True)
if __name__ == '__main__':
    main()
