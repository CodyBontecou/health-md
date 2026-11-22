#!/usr/bin/env python3
"""Explicit health-free macOS installed-package/SQLite scoped MCP proof."""
import argparse
import hashlib
import gzip
import importlib.util
import json
import os
from pathlib import Path
import platform
import selectors
import signal
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[3]


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def inventory(root):
    result = {}
    for path in sorted(root.rglob('*')):
        stat = path.lstat()
        result[str(path.relative_to(root))] = {
            'mode': stat.st_mode, 'dev': stat.st_dev, 'inode': stat.st_ino,
            'uid': stat.st_uid, 'gid': stat.st_gid, 'mtime_ns': stat.st_mtime_ns,
            'size': stat.st_size, 'sha256': sha(path) if path.is_file() else None}
    return result


def transcript(binary, requests, environment, cwd, *, close_after_last_frame=False, write_steps=None, arguments=None):
    if arguments is None:
        arguments = ['--json', 'mcp', 'serve-data']
    child = subprocess.Popen([str(binary), *arguments], cwd=cwd, env=environment,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             start_new_session=True)
    output = bytearray()
    deadline = time.monotonic() + 30
    try:
        # The incumbent cancels outstanding work on EOF. Wait for each reply first.
        with selectors.DefaultSelector() as select:
            select.register(child.stdout, selectors.EVENT_READ)
            if write_steps is None:
                frames = requests.splitlines(keepends=True)
                write_steps = [(frame, not (close_after_last_frame and index == len(frames) - 1)
                                and 'id' in json.loads(frame)) for index, frame in enumerate(frames)]
            for frame, expects_response in write_steps:
                child.stdin.write(frame)
                child.stdin.flush()
                if not expects_response:
                    continue
                start = len(output)
                while b'\n' not in output[start:]:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0 or not select.select(max(0, remaining)):
                        raise RuntimeError('catalog response timed out')
                    chunk = os.read(child.stdout.fileno(), 65536)
                    if not chunk:
                        raise RuntimeError('catalog host exited before response')
                    output.extend(chunk)
                    if len(output) > 16 * 1024 * 1024:
                        raise RuntimeError('catalog output exceeded bound')
        child.stdin.close()
        child.stdin = None
        tail, error = child.communicate(timeout=max(.001, deadline - time.monotonic()))
        return child.returncode, bytes(output) + tail, error
    except BaseException:
        os.killpg(child.pid, signal.SIGKILL)
        child.wait()
        raise
    finally:
        for stream in [child.stdin, child.stdout, child.stderr]:
            if stream is not None:
                stream.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--active-cancel', action='store_true')
    parser.add_argument('--eof-active', action='store_true')
    parser.add_argument('--ui-resources', action='store_true')
    parser.add_argument('--stdio-boundaries', action='store_true')
    parser.add_argument('--stdio-eof', action='store_true')
    parser.add_argument('--five-tool', action='store_true')
    parser.add_argument('--configured-stdio-entry', action='store_true')
    parser.add_argument('--configured-stdio-overflow', action='store_true')
    parser.add_argument('--shared-reads', action='store_true')
    parser.add_argument('--shared-records', action='store_true')
    parser.add_argument('--metadata-session-rpc-ids', action='store_true')
    parser.add_argument('--metadata-session', action='store_true')
    parser.add_argument('--artifacts-all-pages', action='store_true')
    parser.add_argument('--record-read-all-pages', action='store_true')
    parser.add_argument('--records-all-pages', action='store_true')
    parser.add_argument('--catalog-all-pages', action='store_true')
    parser.add_argument('--artifact-read-cursor', action='store_true')
    parser.add_argument('--artifacts-cursor', action='store_true')
    parser.add_argument('--artifacts-cursor-admission-probe', action='store_true')
    parser.add_argument('--record-read-cursor', action='store_true')
    parser.add_argument('--records-cursor', action='store_true')
    parser.add_argument('--records-cursor-admission-probe', action='store_true')
    parser.add_argument('--cursor-admission-probe', action='store_true')
    parser.add_argument('--catalog-cursor-boundaries', action='store_true')
    parser.add_argument('--catalog-cursor-controls', action='store_true')
    parser.add_argument('--catalog-cursor', action='store_true')
    parser.add_argument('--case', choices=['steps-only', 'empty', 'full'], default='steps-only')
    parser.add_argument('--records-failure-case', choices=['payload-byte-flip', 'indexed-byte-count-plus-one', 'missing-json-pointer'])
    parser.add_argument('--artifact-metadata-case', choices=['negative-counts-schema', 'wide-i64-counts-schema', 'unknown-format-detail', 'schema-position-reversed'])
    parser.add_argument('--artifact-boundary-case', choices=['known-page-2268', 'known-page-2048', 'unknown-page-2048', 'bulk-false-known-page-2048', 'corrupt-default', 'corrupt-page-2048'])
    parser.add_argument('--artifacts-case', choices=['full', 'steps-only', 'empty'])
    parser.add_argument('--artifacts-bulk-case', choices=['list-full-bulk-false', 'read-full-known', 'read-full-absent', 'read-bulk-false-known', 'read-bulk-false-absent'])
    parser.add_argument('--hash-binding-probe', action='store_true')
    parser.add_argument('--archive-record-read-case', choices=['archive-record-full', 'archive-record-denied', 'record-absent-full'])
    parser.add_argument('--record-read-case', choices=['full', 'steps-only', 'empty'])
    parser.add_argument('--record-read-boundary-case', choices=['steps-only-page-2056', 'steps-only-page-2048', 'steps-only-absent-id'])
    parser.add_argument('--records-edge-case', choices=['duplicate-wrapper-last-wins', 'record-null', 'missing-record', 'invalid-unselected-utf8', 'invalid-selected-utf8', 'invalid-selected-json', 'locator-zero', 'locator-after-terminal-lf', 'empty-artifact', 'later-line-inclusive-2MiB', 'later-line-plus-one', 'invalid-selected-before-later-oversize'])
    parser.add_argument('--records-expansion-case', choices=['all-common-full', 'all-common-empty', 'snapshot-steps-full', 'snapshot-steps-empty', 'all-lossless-full', 'all-lossless-empty'])
    parser.add_argument('--records-case', choices=['steps-only', 'empty', 'full', 'steps-only-page-532', 'steps-only-page-531', 'steps-only-page-1'])
    parser.add_argument('--failure-case', choices=['grant-invalid-json', 'grant-invalid-typed', 'database-missing',
                                                  'database-not-healthmd', 'database-newer', 'content-revision-missing'])
    parser.add_argument('--node-prefix', type=Path, required=True)
    parser.add_argument('--libuv-prefix', type=Path, required=True)
    parser.add_argument('--simdjson-prefix', type=Path, required=True)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if sum(bool(x) for x in [args.eof_active, args.active_cancel, args.ui_resources, args.stdio_boundaries, args.stdio_eof, args.five_tool, args.configured_stdio_entry, args.configured_stdio_overflow, args.shared_reads, args.shared_records, args.metadata_session_rpc_ids, args.metadata_session, args.artifacts_all_pages, args.record_read_all_pages, args.records_all_pages, args.catalog_all_pages, args.artifact_read_cursor, args.artifacts_cursor, args.record_read_cursor, args.records_cursor, args.catalog_cursor_boundaries, args.catalog_cursor_controls, args.catalog_cursor, args.artifact_metadata_case, args.artifact_boundary_case, args.artifacts_case, args.artifacts_bulk_case, args.record_read_case, args.archive_record_read_case, args.record_read_boundary_case, args.records_edge_case, args.records_expansion_case, args.records_case, args.records_failure_case, args.failure_case]) > 1:
        parser.error('Choose one records or startup-failure profile.')
    if args.artifacts_cursor_admission_probe and args.failure_case != 'content-revision-missing':
        parser.error('--artifacts-cursor-admission-probe requires --failure-case content-revision-missing')
    if args.artifacts_cursor_admission_probe and (args.records_cursor_admission_probe or args.cursor_admission_probe):
        parser.error('Choose one admission probe.')
    if args.records_cursor_admission_probe and args.failure_case != 'content-revision-missing':
        parser.error('--records-cursor-admission-probe requires --failure-case content-revision-missing')
    if args.records_cursor_admission_probe and args.cursor_admission_probe:
        parser.error('Choose one admission probe.')
    if args.cursor_admission_probe and args.failure_case != 'content-revision-missing':
        parser.error('--cursor-admission-probe requires --failure-case content-revision-missing')
    if args.hash_binding_probe and args.record_read_case != 'steps-only':
        parser.error('--hash-binding-probe requires --record-read-case steps-only')
    artifacts_cursor_profile = args.artifacts_cursor or args.artifacts_cursor_admission_probe
    records_cursor_profile = args.records_cursor or args.records_cursor_admission_probe
    stdio_controls = args.stdio_eof or args.stdio_boundaries
    pure_control_profile = stdio_controls or args.ui_resources
    args.configured_stdio_entry |= args.configured_stdio_overflow
    args.five_tool |= args.configured_stdio_entry
    cursor_profile = args.catalog_cursor or args.catalog_cursor_controls or args.catalog_cursor_boundaries or records_cursor_profile or args.record_read_cursor or artifacts_cursor_profile or args.artifact_read_cursor or args.catalog_all_pages or args.records_all_pages or args.record_read_all_pages or args.artifacts_all_pages or args.metadata_session or args.metadata_session_rpc_ids or args.shared_records or args.shared_reads or args.five_tool or pure_control_profile or args.active_cancel or args.eof_active
    operation = 'record-read-archive' if args.archive_record_read_case else 'eof-active' if args.eof_active else 'active-cancel' if args.active_cancel else 'ui-resources' if args.ui_resources else 'stdio-boundaries' if args.stdio_boundaries else 'stdio-eof' if args.stdio_eof else 'configured-stdio-overflow' if args.configured_stdio_overflow else 'configured-stdio-entry' if args.configured_stdio_entry else 'five-tool' if args.five_tool else 'shared-reads' if args.shared_reads else 'shared-records' if args.shared_records else 'metadata-session-rpc-ids' if args.metadata_session_rpc_ids else 'metadata-session' if args.metadata_session else 'artifacts-all-pages' if args.artifacts_all_pages else 'record-read-all-pages' if args.record_read_all_pages else 'records-all-pages' if args.records_all_pages else 'catalog-all-pages' if args.catalog_all_pages else 'artifact-read-cursor' if args.artifact_read_cursor else 'artifacts-cursor' if artifacts_cursor_profile else 'record-read-cursor' if args.record_read_cursor else 'records-cursor' if records_cursor_profile else 'catalog-cursor-boundaries' if args.catalog_cursor_boundaries else 'catalog-cursor-controls' if args.catalog_cursor_controls else 'catalog-cursor' if args.catalog_cursor else 'artifacts-metadata' if args.artifact_metadata_case else 'artifacts-boundaries' if args.artifact_boundary_case else 'artifacts' if args.artifacts_case else 'artifacts-bulk' if args.artifacts_bulk_case else 'record-read-probe' if args.hash_binding_probe else 'record-read' if args.record_read_case else 'record-read-boundaries' if args.record_read_boundary_case else 'records-edges' if args.records_edge_case else 'records-expansion' if args.records_expansion_case else 'records' if args.records_case or args.records_failure_case else 'catalog'
    if (platform.system(), platform.machine()) != ('Darwin', 'arm64'):
        parser.error('Only synthetic macOS arm64 closed rollback-journal scope is qualified here.')
    node = args.node_prefix.resolve() / 'bin/node'
    runtime = args.node_prefix.resolve() / 'lib/libnode.147.dylib'
    uv = args.libuv_prefix.resolve() / 'lib/libuv.dylib'
    simd = args.simdjson_prefix.resolve() / 'lib/libsimdjson_static.a'
    environment = {k: v for k, v in os.environ.items() if not k.startswith('NODE_') and k not in ['OPENSSL_CONF', 'OPENSSL_MODULES', 'OPENSSL_ENGINES']}
    environment['PATH'] = str(node.parent) + os.pathsep + environment.get('PATH', '')
    assert subprocess.check_output([str(node), '--version'], env=environment) == b'v26.13.0\n'
    parent = ROOT / '.pi/rn-migration/agent-data-catalog/host-gates'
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
    fixtures = ROOT / 'apps/cli/tests/typescript-host/agent-data/fixtures'
    assert sha(fixtures / 'catalog-rust-v1.json') == '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac'
    base_case = 'eof-after-store-entry' if args.eof_active else 'cancel-before-store-release' if args.active_cancel else 'agent-data-ui-resources-lifecycle' if args.ui_resources else 'inclusive-limit' if args.stdio_boundaries else 'initialize-eof' if args.stdio_eof else 'all-five-with-discovery' if args.five_tool else 'record-and-artifact-reads' if args.shared_reads else 'catalog-explicit-records' if args.shared_records else 'metadata-session-rpc-id-controls-after-ACA4' if args.metadata_session_rpc_ids else 'catalog-artifacts-shared-session-crossoperation-cursor' if args.metadata_session else 'full-artifacts-all-pages-3' if args.artifacts_all_pages else 'steps-only-record-read-all-pages-3-2' if args.record_read_all_pages else 'all-common-full-records-all-pages-2' if args.records_all_pages else 'full-catalog-all-pages-4' if args.catalog_all_pages else 'full-artifact-read-two-chunks-84-79' if args.artifact_read_cursor else 'full-artifacts-two-pages-3' if artifacts_cursor_profile else 'steps-only-record-read-two-chunks-3-2' if args.record_read_cursor else 'all-common-full-two-pages-2' if records_cursor_profile else 'catalog-cursor-boundaries-6' if args.catalog_cursor_boundaries else 'catalog-cursor-controls-44' if args.catalog_cursor_controls else 'full-catalog-two-pages-4' if args.catalog_cursor else args.artifact_metadata_case or args.artifact_boundary_case or args.artifacts_case or args.artifacts_bulk_case or args.archive_record_read_case or args.record_read_case or args.record_read_boundary_case or args.records_edge_case or args.records_expansion_case or args.records_case or ('steps-only' if args.records_failure_case else 'full' if args.failure_case else args.case)
    row = next(c for c in json.loads((fixtures / 'catalog-rust-v1.json').read_text())['cases'] if c['case_id'] == ('full' if cursor_profile or args.artifact_metadata_case or args.artifact_boundary_case or args.artifacts_case or args.artifacts_bulk_case or args.archive_record_read_case or args.record_read_case or args.record_read_boundary_case or args.records_case or args.records_expansion_case or args.records_edge_case else base_case))
    if args.records_case:
        assert sha(fixtures / 'records-rust-v1.json') == '12ad67d6b81df5dc4273058fd6a799bf8f87c92ca087d077fefefe21085f02c8'
        row = next(c for c in json.loads((fixtures / 'records-rust-v1.json').read_text())['cases'] if c['case_id'] == args.records_case)
    if args.failure_case:
        assert sha(fixtures / 'open-failures-rust-v1.json') == '5c3513678f850398af28bc3c09b96280dbaaf62cbcae3c3443af46243e6c1015'
        row = next(c for c in json.loads((fixtures / 'open-failures-rust-v1.json').read_text())['cases'] if c['case_id'] == args.failure_case)
    if args.records_failure_case:
        assert sha(fixtures / 'records-failures-rust-v1.json') == 'f0231d83e5577f7db967dc81bcc9bf3ac7fb42f2755a3f6cd6358a975f48f3f8'
        row = next(c for c in json.loads((fixtures / 'records-failures-rust-v1.json').read_text())['cases'] if c['case_id'] == args.records_failure_case)
    if args.records_expansion_case:
        assert sha(fixtures / 'records-expansion-rust-v1.json') == 'ec30587537376dbe4d31c06170c704796feeaf6b287193659acf7b3d1b36ef85'
        row = next(c for c in json.loads((fixtures / 'records-expansion-rust-v1.json').read_text())['cases'] if c['case_id'] == args.records_expansion_case)
    if args.records_edge_case:
        assert sha(fixtures / 'records-ndjson-edges-rust-v1.json') == '8a552b7743e3a4e3f1b6d5b09496360a2eec717687023bb42a9c7512d8a9527d'
        row = next(c for c in json.loads((fixtures / 'records-ndjson-edges-rust-v1.json').read_text())['cases'] if c['case_id'] == args.records_edge_case)
    if args.archive_record_read_case:
        assert sha(fixtures / 'record-read-archive-rust-v1.json') == 'cb40e46113e01a2f298b86da55acabedd9900f192eada1e2f764dbb8d4b64a6e'
        row = next(c for c in json.loads((fixtures / 'record-read-archive-rust-v1.json').read_text())['cases'] if c['case_id'] == args.archive_record_read_case)
    if args.record_read_case:
        assert sha(fixtures / 'record-read-rust-v1.json') == '3ba3e414dc8726ec7e2cbd9bdb45082eda318a1cbec440704c3bd1485e758cd8'
        row = next(c for c in json.loads((fixtures / 'record-read-rust-v1.json').read_text())['cases'] if c['case_id'] == args.record_read_case)
    if args.record_read_boundary_case:
        assert sha(fixtures / 'record-read-boundaries-rust-v1.json') == '906d44e996c30ea0fb5a8201382f314eca43d83fa99589bf38e6e8608d52c788'
        row = next(c for c in json.loads((fixtures / 'record-read-boundaries-rust-v1.json').read_text())['cases'] if c['case_id'] == args.record_read_boundary_case)
    if args.artifacts_case:
        assert sha(fixtures / 'artifacts-rust-v1.json') == 'ce0d55b08a9a9ba37fb9269519164e79386d994380dc981e1e8524c0f5e95ef9'
        row = next(c for c in json.loads((fixtures / 'artifacts-rust-v1.json').read_text())['cases'] if c['case_id'] == args.artifacts_case)
    if args.artifacts_bulk_case:
        assert sha(fixtures / 'artifacts-bulk-read-rust-v1.json') == '701768a79a24ec7c064d256c1c0f7f8f8759ff3478836b4fa674771ac4a6d328'
        row = next(c for c in json.loads((fixtures / 'artifacts-bulk-read-rust-v1.json').read_text())['cases'] if c['case_id'] == args.artifacts_bulk_case)
    if args.artifact_boundary_case:
        assert sha(fixtures / 'artifact-boundaries-rust-v1.json') == '40bb26e3d463238918c52445584ab378d035877b836729984d056a5686bd926c'
        row = next(c for c in json.loads((fixtures / 'artifact-boundaries-rust-v1.json').read_text())['cases'] if c['case_id'] == args.artifact_boundary_case)
    if args.artifact_metadata_case:
        assert sha(fixtures / 'artifact-metadata-rust-v1.json') == '353842108e1acb39ef4519a62364e3c95e16e9ad19ba8c56fcbab20efe2da87f'
        row = next(c for c in json.loads((fixtures / 'artifact-metadata-rust-v1.json').read_text())['cases'] if c['case_id'] == args.artifact_metadata_case)
    if args.catalog_cursor:
        assert sha(fixtures / 'catalog-cursor-rust-v1.json') == '4af163f264d609beb703c9b432e08e61a7d93cf57f6d537be456ae57ff66996c'
        row = dict(json.loads((fixtures / 'catalog-cursor-rust-v1.json').read_text())['actual'])
        row['requests_ndjson_utf8'] = row['initial_requests_ndjson_utf8'] + row['second_request_ndjson_utf8']
    if args.catalog_cursor_controls:
        assert sha(fixtures / 'catalog-cursor-controls-rust-v1.json') == 'c443571f9aff6a14d43347da13fd7009f3792e45eca930bd5fc673e70aa62f3a'
        assert sha(fixtures / 'catalog-cursor-controls-inputs-v1.json') == '2890e4c0fa0942b16deaa968b9e1816afd2f37645a1b0bc01493840f54e78aaf'
        row = dict(json.loads((fixtures / 'catalog-cursor-controls-rust-v1.json').read_text())['actual'])
        inputs = json.loads((fixtures / 'catalog-cursor-controls-inputs-v1.json').read_text())
        row['requests_ndjson_utf8'] = inputs['initialize_ndjson_utf8'] + ''.join(c['request_ndjson_utf8'] for c in inputs['cases'])
    if args.catalog_cursor_boundaries:
        assert sha(fixtures / 'catalog-cursor-boundaries-rust-v1.json') == 'd8a3fa9fde5f711577bc285de195f702197b1bea2488dcf0f1d580574dd4b376'
        assert sha(fixtures / 'catalog-cursor-boundaries-inputs-v1.json') == 'ea2ac24e9efba15d01d22ee7a43480fa65a3160076f01a1b9b1b0128f2d61c93'
        row = dict(json.loads((fixtures / 'catalog-cursor-boundaries-rust-v1.json').read_text())['actual'])
        inputs = json.loads((fixtures / 'catalog-cursor-boundaries-inputs-v1.json').read_text())
        row['requests_ndjson_utf8'] = inputs['initialize_ndjson_utf8'] + ''.join(c['request_ndjson_utf8'] for c in inputs['cases'])
    if args.records_cursor:
        assert sha(fixtures / 'records-cursor-rust-v1.json') == 'f076dd1a9aef3815525a43e74a2c25196fcafc537d6ca7b4e82c283d3a1d593f'
        row = dict(json.loads((fixtures / 'records-cursor-rust-v1.json').read_text())['actual'])
        row['requests_ndjson_utf8'] = row['initial_requests_ndjson_utf8'] + row['second_request_ndjson_utf8']
    if args.record_read_cursor:
        assert sha(fixtures / 'record-read-cursor-rust-v1.json') == '9c68e9c91572b4627ce59e2a9039926668bca50c3241728a9300a57f2c2e2c86'
        row = dict(json.loads((fixtures / 'record-read-cursor-rust-v1.json').read_text())['actual'])
        row['requests_ndjson_utf8'] = row['initial_requests_ndjson_utf8'] + row['second_request_ndjson_utf8']
    stdio_cases = []
    if args.stdio_eof:
        corpus = fixtures / 'stdio-eof-rust-v1.json'
        assert sha(corpus) == 'a088dff392ca741b0b529f5c2cd5c707396cab37a270825cadf39772b5e4e0d9'
        stdio_cases = json.loads(corpus.read_text())['cases']
        assert [case['case_id'] for case in stdio_cases] == ['initialize-eof', 'initialize-lf', 'ping-eof', 'ping-lf']
        for case in stdio_cases:
            assert case['stdin_hex'] == case['prefix_hex'] + case['tail_hex']
    if args.stdio_boundaries:
        corpus = fixtures / 'stdio-boundaries-rust-v1.json'
        assert sha(corpus) == 'e8fc6922b18a4f532ab53466d3ceecf51f81eb95b5a483d5a8446b934317017d'
        framing = json.loads(corpus.read_text())
        stdio_cases = framing['cases']
        assert len(stdio_cases) == 12 and framing['incumbent_fresh_processes'] == 24
        initialize = bytes.fromhex(framing['prefix_hex'])
        continuation = bytes.fromhex(framing['continuation_hex'])
        for case in stdio_cases:
            frame = case['wire_frame']
            raw = bytes.fromhex(frame['prefix_hex']) + bytes([frame['repeat_byte']]) * frame['repeat_count'] + bytes.fromhex(frame['suffix_hex'])
            assert len(raw) == case['frame_bytes'] and hashlib.sha256(raw).hexdigest() == case['frame_sha256']
            case['case_id'] = case['id']
            case['write_steps'] = [(initialize, True), (raw, case['recover_after_frame'])]
            if case['recover_after_frame']:
                case['write_steps'].append((continuation, True))
            assert hashlib.sha256(b''.join(chunk for chunk, _ in case['write_steps'])).hexdigest() == case['stdin_sha256']
    if args.eof_active:
        corpus = fixtures / 'agent-data-eof-active-rust-v1.json'
        assert sha(corpus) == '9ec78d7e595219007773fc642a127c5abcb2c063bf04a2df3a95675599269f97'
        row = dict(json.loads(corpus.read_text())['actual'])
    if args.active_cancel:
        corpus = fixtures / 'agent-data-active-cancellation-rust-v1.json'
        assert sha(corpus) == '6dea4ee3312951ce2df150390d9966687be41ae04d02913162a4aec8521209af'
        row = dict(json.loads(corpus.read_text())['actual'])
    if args.ui_resources:
        corpus = fixtures / 'ui-negotiation-rust-v1.json'
        assert sha(corpus) == 'dbc7e0f7dd9ef6cb4b843f2da14cde1fdf1b4d4e4e1e5759fd39834eb8fb4aba'
        fixture = json.loads(corpus.read_text())
        row = dict(fixture['actual'])
        row['requests_ndjson_utf8'] = fixture['requests_ndjson_utf8']
    if args.five_tool:
        corpus = fixtures / 'five-tool-session-rust-v1.json'
        assert sha(corpus) == '44bf96155ad35c1b3c18c0493f62c8251e34e79e8c46ccc97a125834012be619'
        fixture = json.loads(corpus.read_text())
        row = dict(fixture['actual'])
        row['requests_ndjson_utf8'] = fixture['inputs_ndjson_utf8']
    if args.configured_stdio_entry:
        if args.configured_stdio_overflow:
            corpus = fixtures / 'configured-stdio-overflow-rust-v1.json'
            assert sha(corpus) == 'adbc3cf6f5b32dc50c41196eea1d6d1d0091105048e6db6c9800c18081ac646e'
            configured_fixture = json.loads(corpus.read_text())
            assert configured_fixture['schema'] == 'healthmd.migration_configured_sqlite_overflow_actual_rust/v1'
            row = configured_fixture['actual']
            assert row['stdout_bytes'] == 16082
            frame_pins = configured_fixture['frame']
            frame_corpus = fixtures / 'stdio-boundaries-rust-v1.json'
            assert sha(frame_corpus) == configured_fixture['provenance']['frame_corpus_sha256']
            case, = [item for item in json.loads(frame_corpus.read_text())['cases']
                     if item['id'] == frame_pins['case_id']]
            frame = case['wire_frame']
            wire = (bytes.fromhex(frame['prefix_hex']) + bytes([frame['repeat_byte']]) * frame['repeat_count']
                    + bytes.fromhex(frame['suffix_hex']))
            assert len(wire) == frame_pins['bytes'] == case['frame_bytes']
            assert hashlib.sha256(wire).hexdigest() == frame_pins['sha256'] == case['frame_sha256']
            requests = row['requests_ndjson_utf8'].encode().splitlines(keepends=True)
            split = frame_pins['after_request_count']
            assert split == 2 and [json.loads(item).get('id') for item in requests] == [1, None, 2, 3, 4, 5, 6, 7, 8]
            row['write_steps'] = ([(part, 'id' in json.loads(part)) for part in requests[:split]] +
                                  [(wire, True)] + [(part, True) for part in requests[split:]])
            complete = b''.join(part for part, _ in row['write_steps'])
            assert len(complete) == row['wire_bytes'] == 2098288
            assert hashlib.sha256(complete).hexdigest() == row['wire_sha256']
        else:
            corpus = fixtures / 'configured-stdio-five-tool-rust-v1.json'
            assert sha(corpus) == '128be869429bc0fe4ad340902fe68acc52698ee50bf6ff0af7f9674736ecaf71'
            configured_fixture = json.loads(corpus.read_text())
            assert configured_fixture['schema'] == 'healthmd.migration_configured_sqlite_five_tool_actual_rust/v1'
            row = configured_fixture['actual']
            assert row['stdout_bytes'] == 16006
        assert row['requests_bytes'] == 1134
        for prefix, raw in (('requests', row['requests_ndjson_utf8'].encode()), ('stdout', row['stdout_utf8'].encode())):
            assert len(raw) == row[prefix + '_bytes'] and hashlib.sha256(raw).hexdigest() == row[prefix + '_sha256']
        assert row['stderr_utf8'] == '' and row['exit'] == 0
    if args.shared_reads:
        corpus = fixtures / 'shared-reads-rust-v1.json'
        requests = fixtures / 'shared-reads-requests-v1.ndjson'
        assert sha(corpus) == '29431d479fb45cdab5df3622ed7b0f16a9da7e2150970893718e864ae6ef4387'
        assert sha(requests) == 'e4c4c923f7f099fb9889961b1c1393d24e0964d33d1a9d02b1ffa829983680ba'
        row = dict(json.loads(corpus.read_text())['actual'])
        row['requests_ndjson_utf8'] = requests.read_text()
    if args.shared_records:
        corpus = fixtures / 'shared-records-rust-v1.json'
        requests = fixtures / 'shared-records-requests-v1.ndjson'
        assert sha(corpus) == 'e719e441dcc133a7aa8ae2cb3920cb60f6cb088b851c76a352f2a5402bf58a9f'
        assert sha(requests) == 'fac9b2e8c7e8e74b9b454c22d77fa1ef9ae8a885d28d660c185d40c935647ac1'
        row = dict(json.loads(corpus.read_text())['actual'])
        row['requests_ndjson_utf8'] = requests.read_text()
    if args.metadata_session_rpc_ids:
        assert sha(fixtures / 'metadata-session-rpc-ids-rust-v1.json') == '29e92c9308cc7eca0f113ca7e6063c82e6c1bc1731d095725687e9032ae97c04'
        row = dict(json.loads((fixtures / 'metadata-session-rpc-ids-rust-v1.json').read_text())['actual'])
    if args.metadata_session:
        assert sha(fixtures / 'metadata-session-rust-v1.json') == 'aca91a7ae495bc00eab0ab5a9a93436e16063f8affa588a4a6153c91c7d68b52'
        row = dict(json.loads((fixtures / 'metadata-session-rust-v1.json').read_text())['actual'])
    if args.artifacts_all_pages:
        assert sha(fixtures / 'artifacts-all-pages-rust-v1.json') == '335587c554ab2ffd9b8bf09c944853f48a551da8a660d9a3e8f70c74dfd642a8'
        row = dict(json.loads((fixtures / 'artifacts-all-pages-rust-v1.json').read_text())['actual'])
    if args.record_read_all_pages:
        assert sha(fixtures / 'record-read-all-pages-rust-v1.json') == '4f3b47792358279e1099a132c6cf817f7859ef70807c5024293f7da4c32b357a'
        row = dict(json.loads((fixtures / 'record-read-all-pages-rust-v1.json').read_text())['actual'])
    if args.records_all_pages:
        assert sha(fixtures / 'records-all-pages-rust-v1.json') == '2ead6a6a0a63d0ebf46ba4022fc6b53c1d33a2a344e83825bb23a6502918d2e2'
        row = dict(json.loads((fixtures / 'records-all-pages-rust-v1.json').read_text())['actual'])
    if args.catalog_all_pages:
        assert sha(fixtures / 'catalog-all-pages-rust-v1.json') == '03715f5990789df3eafbaef1f4766ab624e0c028009e2f8511d5da94c43352a0'
        row = dict(json.loads((fixtures / 'catalog-all-pages-rust-v1.json').read_text())['actual'])
    if args.artifact_read_cursor:
        assert sha(fixtures / 'artifact-read-cursor-rust-v1.json') == 'c662ccc70c067ba74a9e0384591305ba915cd820e225e06d596cdf8f73def21d'
        row = dict(json.loads((fixtures / 'artifact-read-cursor-rust-v1.json').read_text())['actual'])
        row['requests_ndjson_utf8'] = row['initial_requests_ndjson_utf8'] + row['second_request_ndjson_utf8']
    if args.artifacts_cursor:
        assert sha(fixtures / 'artifacts-cursor-rust-v1.json') == '7b544a33757d5f0b21a07f7820ca235cbbf2c6debd57bfed516f91698310ffda'
        row = dict(json.loads((fixtures / 'artifacts-cursor-rust-v1.json').read_text())['actual'])
        row['requests_ndjson_utf8'] = row['initial_requests_ndjson_utf8'] + row['second_request_ndjson_utf8']
    receipt = {'status': 'running', 'scope': 'Installed package + actual native SQLite + scoped MCP stdio; fixed synthetic database only',
               'operation': operation, 'case': base_case, 'selected_case': args.artifact_metadata_case or args.artifact_boundary_case or args.artifacts_case or args.artifacts_bulk_case or args.archive_record_read_case or args.record_read_case or args.record_read_boundary_case or args.records_edge_case or args.records_expansion_case or args.records_failure_case or args.records_case or args.failure_case or args.case, 'source_before': verify.snapshot(ROOT), 'checks': [],
               'libraries': {str(p): sha(p) for p in [node, runtime, uv, simd]},
               'unqualified': ['Other OS/release packaging/signing', 'Full MCP toolset, UI, concurrency/cancellation, cursor crypto and all_pages',
                               'Directory/object backings, WAL/sidecars/concurrent writes, arbitrary path admission',
                               'No real health data, credentials, network or product activation']}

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
            run([str(node), 'apps/cli/scripts/bundle-agent-data-catalog-conformance.mjs', str(bundle), base_case, operation, *([args.records_failure_case] if args.records_failure_case else [])], 'bundle')
            if args.failure_case:
                setup = row['setup']
                database, grant = bundle / 'store/store.sqlite', bundle / 'store/grant.json'
                assert sha(database) == setup['base_database_sha256']
                assert sha(grant) == setup['base_grant_sha256']
                if 'grant_replace_hex' in setup:
                    grant.write_bytes(bytes.fromhex(setup['grant_replace_hex']))
                if args.failure_case == 'grant-invalid-typed':
                    value = json.loads(grant.read_text())
                    value['bulk_download'] = 'false'
                    grant.write_text(json.dumps(value, sort_keys=True, separators=(',', ':')))
                if args.failure_case == 'database-missing':
                    database.unlink()
                if 'setup_sql' in setup:
                    # Preserve the actual oracle input byte-for-byte. Replaying SQL
                    # with another SQLite build can stamp different header bytes.
                    database.write_bytes((fixtures / ('open-' + args.failure_case + '.sqlite')).read_bytes())
                for name, evidence in setup['frozen_read_inventory'].items():
                    assert sha(bundle / 'store' / name) == evidence['sha256'], 'setup differs from frozen Rust input'
                receipt['frozen_setup'] = setup
            if args.records_failure_case:
                setup = row['setup']
                database, grant = bundle / 'store/store.sqlite', bundle / 'store/grant.json'
                assert sha(database) == setup['base_database_sha256'] and sha(grant) == setup['base_grant_sha256']
                database.write_bytes((fixtures / ('records-' + args.records_failure_case + '.sqlite')).read_bytes())
                for name in ['store.sqlite', 'grant.json']:
                    assert sha(bundle / 'store' / name) == setup['frozen_read_inventory'][name]['sha256']
                receipt['frozen_setup'] = setup
            if args.records_edge_case:
                setup = row['setup']
                database, grant = bundle / 'store/store.sqlite', bundle / 'store/grant.json'
                assert sha(database) == setup['base_database_sha256'] and sha(grant) == setup['base_grant_sha256']
                info = setup['compressed_database']
                compressed = (fixtures / 'records-ndjson-edges' / args.records_edge_case / info['file']).read_bytes()
                assert hashlib.sha256(compressed).hexdigest() == info['gzip_sha256']
                expanded = gzip.decompress(compressed)
                assert len(expanded) == info['decompressed_bytes'] and hashlib.sha256(expanded).hexdigest() == info['decompressed_sha256']
                database.write_bytes(expanded)
                assert sha(database) == setup['frozen_read_inventory']['store.sqlite']['sha256']
                receipt['frozen_setup'] = setup
            if args.artifact_boundary_case:
                database = bundle / 'store/store.sqlite'
                if row['database_variant'] == 'corrupt':
                    database.write_bytes((fixtures / 'records-payload-byte-flip.sqlite').read_bytes())
                assert sha(database) == row['database_sha256']
            if args.artifact_metadata_case:
                setup = row['setup']; info = setup['compressed_database']
                database, grant = bundle / 'store/store.sqlite', bundle / 'store/grant.json'
                assert sha(database) == setup['base_database_sha256'] and sha(grant) == setup['base_grant_sha256']
                compressed = (fixtures / 'artifact-metadata-inputs' / args.artifact_metadata_case / info['file']).read_bytes()
                assert hashlib.sha256(compressed).hexdigest() == info['gzip_sha256']
                expanded = gzip.decompress(compressed)
                assert len(expanded) == info['decompressed_bytes'] and hashlib.sha256(expanded).hexdigest() == info['decompressed_sha256']
                database.write_bytes(expanded); receipt['frozen_setup'] = setup
            store_before, fixtures_before = inventory(bundle / 'store'), inventory(fixtures)
            receipt['runtime_input_inventory'] = store_before
            host = ROOT / 'apps/cli/tests/typescript-host'
            binary = output / 'healthmd-catalog-conformance'
            command = ['clang++', '-std=c++20', '-Wall', '-Wextra', '-Werror', '-DHEALTHMD_SYNTHETIC_HOST_CONFORMANCE=1',
                       '-isystem', str(args.node_prefix.resolve() / 'include/node'), '-isystem', str(args.libuv_prefix.resolve() / 'include'),
                       '-I' + str(bundle / 'include'), '-I' + str(host), str(host / 'agent-data-catalog-launcher.cc'),
                       str(host / 'agent-data-sqlite.cc'), str(host / 'agent-data-value-sha256.cc'), str(host / 'agent-data-cursor-mac.cc'), '-framework', 'Security', '-isystem', str(args.simdjson_prefix.resolve() / 'include'), str(runtime), str(uv), str(simd), '-lsqlite3', '-o', str(binary)]
            if args.artifacts_cursor_admission_probe:
                command += ['-DHEALTHMD_SYNTHETIC_ARTIFACTS_CURSOR_ADMISSION_PROBE=1']
            if args.records_cursor_admission_probe:
                command += ['-DHEALTHMD_SYNTHETIC_RECORDS_CURSOR_ADMISSION_PROBE=1']
            if args.cursor_admission_probe:
                command += ['-DHEALTHMD_SYNTHETIC_CURSOR_ADMISSION_PROBE=1']
            if args.active_cancel or args.eof_active:
                command += ['-DHEALTHMD_SYNTHETIC_AGENT_DATA_CANCEL_BARRIER=1', str(host / 'agent-data-cancel-barrier.cc')]
            if args.configured_stdio_entry:
                command += ['-DHEALTHMD_SYNTHETIC_AGENT_DATA_STDIO_ENTRY=1']
            if cursor_profile and not pure_control_profile and not args.active_cancel and not args.eof_active and not args.configured_stdio_entry:
                command += ['-DHEALTHMD_SYNTHETIC_CURSOR_FIXED_KEY=1']
            if args.hash_binding_probe:
                command += ['-DHEALTHMD_SYNTHETIC_HASH_BINDING_PROBE=1']
            run(command, 'compile')
            receipt['binary_sha256'] = sha(binary)
            receipt['bundle'] = json.loads((bundle / 'bundle-receipt.json').read_text())
            if args.active_cancel:
                probe = output / 'cancel-probe'
                run([sys.executable, 'apps/cli/scripts/replay-agent-data-cancel-probe.py',
                     '--binary', str(binary), '--store-root', str(bundle / 'store'),
                     '--output', str(probe)], 'active-cancel-replay')
                observed = json.loads((probe / 'receipt.json').read_text())
                assert observed['status'] == 'passed_synthetic_barrier_only'
                assert observed['stdout_sha256'] == hashlib.sha256(row['stdout_utf8'].encode()).hexdigest()
                assert observed['binary_sha256'] == receipt['binary_sha256']
                assert inventory(bundle / 'store') == store_before and inventory(fixtures) == fixtures_before
                receipt['active_cancel_replay'] = observed
            if args.eof_active:
                probe = output / 'eof-active-probe'
                run([sys.executable, 'apps/cli/scripts/replay-agent-data-cancel-probe.py', '--stdin-eof',
                     '--binary', str(binary), '--store-root', str(bundle / 'store'),
                     '--output', str(probe)], 'eof-active-replay')
                observed = json.loads((probe / 'receipt.json').read_text())
                assert observed['status'] == 'passed_synthetic_EOF_barrier_only'
                assert observed['stdout_sha256'] == hashlib.sha256(row['stdout_utf8'].encode()).hexdigest()
                assert observed['binary_sha256'] == receipt['binary_sha256']
                assert inventory(bundle / 'store') == store_before and inventory(fixtures) == fixtures_before
                receipt['eof_active_replay'] = observed
            configured_arguments = None
            if args.configured_stdio_entry:
                database, grant = bundle / 'store/store.sqlite', bundle / 'store/grant.json'
                provenance = configured_fixture['provenance']
                assert sha(database) == provenance['database_sha256'] and sha(grant) == provenance['grant_sha256']
                assert receipt['bundle']['database_sha256'] == provenance['database_sha256']
                assert receipt['bundle']['grant_sha256'] == provenance['grant_sha256']
                configured_arguments = ['mcp', 'serve-data', '--database', str(database), '--grant', str(grant)]
                refusal = b'healthmd: private native Agent Data stdio unavailable\n'
                for label, changed in (
                    ('missing-owner-arguments', ['mcp', 'serve-data']),
                    ('cross-database', [*configured_arguments[:3], str(output / 'unknown.sqlite'), *configured_arguments[4:]]),
                    ('cross-grant', [*configured_arguments[:5], str(output / 'unknown.json')]),
                    ('cross-index', [*configured_arguments, '--index', str(output / 'unknown.index')]),
                    ('cross-transport', [*configured_arguments, '--serve-transport', 'streamable-http']),
                ):
                    with subprocess.Popen([str(binary), *changed], cwd=output, env=environment,
                                          stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                          stderr=subprocess.PIPE) as trial:
                        try:
                            status = trial.wait(timeout=10)  # Keep stdin open: no frames and no EOF before exit.
                            stdout, stderr = trial.communicate()
                        finally:
                            if trial.poll() is None:
                                trial.kill()
                                trial.wait(timeout=5)
                    assert (status, stdout, stderr) == (2, b'', refusal)
                    assert inventory(bundle / 'store') == store_before
                    receipt['checks'].append({'kind': 'configured argv refusal', 'case': label, 'argv': changed,
                                              'exit': status, 'stdout_bytes': len(stdout),
                                              'stderr_bytes': len(stderr), 'stdin_held_open_until_exit': True})
            for case in [] if args.active_cancel or args.eof_active else stdio_cases or [row]:
                for repeat in range(2):
                    if args.failure_case:
                        child = subprocess.Popen([str(binary), '--json', 'mcp', 'serve-data'], cwd=output,
                                                 env=environment, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                        try:
                            child.wait(timeout=30)  # Startup must fail without input or EOF.
                            stdout, stderr = child.communicate()
                            code = child.returncode
                        finally:
                            if child.poll() is None:
                                child.kill()
                                child.wait()
                            for stream in [child.stdin, child.stdout, child.stderr]:
                                if stream is not None:
                                    stream.close()
                    else:
                        if args.stdio_boundaries or args.configured_stdio_overflow:
                            requests = b''.join(chunk for chunk, _ in case['write_steps'])
                        else:
                            requests = bytes.fromhex(case['stdin_hex']) if args.stdio_eof else case['requests_ndjson_utf8'].encode()
                        stream_environment = environment
                        if configured_arguments is not None and repeat == 1:
                            blocked = output / 'nonexistent-configured-preload.cjs'
                            assert not blocked.exists()
                            stream_environment = {**environment, 'NODE_OPTIONS': f'--require={blocked}',
                                                  'NODE_PATH': str(output / 'nonexistent-module-root'),
                                                  'OPENSSL_CONF': str(output / 'nonexistent-openssl.cnf')}
                        code, stdout, stderr = transcript(binary, requests, stream_environment, output,
                                                          close_after_last_frame=args.stdio_eof,
                                                          write_steps=case.get('write_steps'),
                                                          arguments=None if configured_arguments is None else
                                                          (['--json'] if repeat == 0 else []) + configured_arguments)
                    name = f"{case['case_id']}-{repeat}" if stdio_controls else f'run-{repeat}'
                    (output / f'{name}.stdout').write_bytes(stdout)
                    (output / f'{name}.stderr').write_bytes(stderr)
                    check = {'kind': 'actual native SQLite MCP transcript', 'repeat': repeat, 'exit': code,
                             'stdout_sha256': hashlib.sha256(stdout).hexdigest(), 'stderr_bytes': len(stderr)}
                    if stdio_controls:
                        check.update(case=case['case_id'], stdin_sha256=hashlib.sha256(requests).hexdigest())
                    if args.configured_stdio_entry:
                        check.update(environment_preload_probe=bool(repeat), stdout_bytes=len(stdout),
                                     stdin_sha256=hashlib.sha256(requests).hexdigest())
                    receipt['checks'].append(check)
                    save()
                    assert (code, stdout, stderr) == (case['exit'], case['stdout_utf8'].encode(), case['stderr_utf8'].encode()), 'Rust transcript mismatch'
                    assert inventory(bundle / 'store') == store_before, 'owned synthetic store changed'
                    assert inventory(fixtures) == fixtures_before, 'canonical fixtures changed'
            receipt['store_inventory_before_after'] = store_before
            receipt['source_after'] = verify.snapshot(ROOT)
            assert receipt['source_before'] == receipt['source_after'], 'source changed during gate'
            receipt['status'] = 'passed'
    except BaseException:
        receipt['status'] = 'failed'
        raise
    finally:
        save()
        print(output / 'receipt.json')


if __name__ == '__main__':
    main()
