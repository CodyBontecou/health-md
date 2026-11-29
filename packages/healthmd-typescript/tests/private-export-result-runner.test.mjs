import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const entry = dist + 'desktop/internal/private-export-result-runner.mjs';
const unixEntry = dist + 'desktop/internal/private-agent-data-runner.mjs';
const { cases } = JSON.parse(readFileSync(new URL('./fixtures/mcp-export-result-native-v1.json', import.meta.url)));
const fixture = cases.find(row => row.name === 'wide-and-duplicate-numeric-receipt');
const replay = {
  version: 1, role: 'mcp_export_result_replay', operation: fixture.operation, apps: fixture.apps,
  isError: fixture.is_error, receipt: Buffer.from(fixture.input_json_utf8).toString('base64'),
};
function run(frames, permissions = true, executableEntry = entry) {
  return spawnSync(process.execPath, [
    ...(permissions ? ['--permission', '--allow-fs-read=' + dist + '*'] : []), executableEntry,
  ], { input: frames.map(frame => JSON.stringify(frame) + '\n').join(''), encoding: 'utf8', timeout: 10_000 });
}

function sourceRecordsContinuationProofs(cursors = [null, 'opaque/é\n']) {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/private-bound-source-records-native-v2.json', import.meta.url)));
  const base64 = value => Buffer.from(value).toString('base64');
  const continuedQuery = (value, cursor) => cursor === null ? value : JSON.stringify(JSON.parse(value), (key, item) =>
    key === 'page' ? { cursor, ...item } : item);
  const page = next_cursor => {
    const payload = { ...JSON.parse(fixture.response_json_utf8), next_cursor };
    return JSON.stringify(Object.fromEntries(Object.keys(payload).sort().map(key => [key, payload[key]])));
  };
  return cursors.map((cursor, index) => ({
    requested: base64(continuedQuery(fixture.requested_query_json_utf8, cursor)),
    admitted: base64(continuedQuery(fixture.admitted_query_json_utf8, cursor)),
    response: base64(page(cursors[index + 1] ?? null)),
  }));
}

for (const [name, runner, refused, diagnostic] of [
  ['Unix', unixEntry, 2, 'Private Agent Data runner unavailable.\n'],
  ['Windows', entry, 1, ''],
]) {
  test(`protected ${name} metadata replay accepts only exact synthetic input and returns only its reply digest`, () => {
    const input = readFileSync(new URL('./fixtures/mcp-local-read-only-metadata-lifecycle-v1.ndjson', import.meta.url));
    const request = { version: 1, role: 'mcp_local_read_only_metadata_replay', transcript: input.toString('base64') };
    const close = { close: true };
    const unprotected = run([{ probe: 1 }, request, close], false, runner);
    assert.ifError(unprotected.error);
    assert.equal(unprotected.status, refused);
    assert.equal(unprotected.stdout, '');
    assert.equal(unprotected.stderr, diagnostic);
    const result = run([{ probe: 1 }, request, close], true, runner);
    assert.ifError(result.error);
    assert.equal(result.stderr, '');
    assert.equal(result.status, 0);
    assert.deepEqual(result.stdout.trim().split('\n').slice(1).map(JSON.parse), [{ bytes: 52_076,
      sha256: '00f9db26715f44dd845ea2de2b0b7fca219f62f95dffad7bc7080fac74693e87' }]);

    const crossed = Buffer.from(input);
    crossed[crossed.length - 1] = 0x20;
    for (const rejected of [
      { ...request, transcript: crossed.toString('base64') },
      { ...request, transcript: ' ' + request.transcript },
      { ...request, transcript: Buffer.alloc(4097).toString('base64') },
      { ...request, version: 2 },
      { ...request, expected: 'foreign' },
    ]) {
      const refusal = run([{ probe: 1 }, rejected, close], true, runner);
      assert.ifError(refusal.error);
      assert.equal(refusal.status, refused);
      assert.equal(refusal.stderr, diagnostic);
      assert.equal(refusal.stdout.trim().split('\n').length, 1);
    }
    for (const suffix of [[], [{ close: false }], [close, close]]) {
      const refusal = run([{ probe: 1 }, request, ...suffix], true, runner);
      assert.ifError(refusal.error);
      assert.equal(refusal.status, refused);
      assert.equal(refusal.stderr, diagnostic);
    }
  });

  test(`protected ${name} metadata doctor replay requires both bound observations`, () => {
    const doctor = readFileSync(new URL('./fixtures/mcp-local-read-only-metadata-doctor-v1.ndjson', import.meta.url));
    const plain = readFileSync(new URL('./fixtures/mcp-local-read-only-metadata-lifecycle-v1.ndjson', import.meta.url));
    const request = { version: 1, role: 'mcp_local_read_only_metadata_replay', transcript: doctor.toString('base64') };
    const proof = { source: 'unpaired', wake: 'disabled_wait_only' };
    const admitted = { ...request, doctorProofs: [proof, proof] };
    const exchange = frame => [{ probe: 1 }, frame, { close: true }];
    const result = run(exchange(admitted), true, runner);
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.stdout.trim().split('\n').slice(1).map(JSON.parse), [{ bytes: 92_631,
      sha256: '9a531ae4181f97559e6f3947203ceaacb3cb8bfc5ab59ead4db89bcf2fab2721' }]);

    for (const rejected of [request,
      { ...admitted, doctorProofs: [proof] },
      { ...admitted, doctorProofs: [proof, proof, proof] },
      { ...admitted, doctorProofs: [proof, { ...proof, wake: 'enabled' }] },
      { ...admitted, doctorProofs: [proof, { ...proof, extra: null }] },
      { ...admitted, transcript: plain.toString('base64') },
    ]) {
      const refusal = run(exchange(rejected), true, runner);
      assert.ifError(refusal.error);
      assert.equal(refusal.status, refused);
      assert.equal(refusal.stderr, diagnostic);
      assert.equal(refusal.stdout.trim().split('\n').length, 1);
    }
    const unprotected = run(exchange(admitted), false, runner);
    assert.ifError(unprotected.error);
    assert.equal(unprotected.status, refused);
    assert.equal(unprotected.stdout, '');

    const source = readFileSync(new URL('./fixtures/mcp-local-read-only-metadata-unpaired-source-v1.ndjson', import.meta.url));
    const unpaired = { source: 'unpaired', deviceSelection: 'unspecified' };
    const sourceRequest = { ...request, transcript: source.toString('base64'), doctorProofs: [proof],
      statusProofs: [unpaired, unpaired] };
    const combined = run(exchange(sourceRequest), true, runner);
    assert.ifError(combined.error);
    assert.equal(combined.status, 0);
    assert.equal(combined.stderr, '');
    assert.deepEqual(combined.stdout.trim().split('\n').slice(1).map(JSON.parse), [{ bytes: 3701,
      sha256: '08d4de7be44f01b1713643f7b91be4e63fad2c3da6eae7b96898179e01d4209b' }]);
    for (const invalid of [{ ...sourceRequest, statusProofs: [unpaired] },
      { ...sourceRequest, statusProofs: [unpaired, proof] },
      { ...sourceRequest, statusProofs: [unpaired, { ...unpaired, deviceSelection: 'explicit' }] },
      { ...admitted, statusProofs: [unpaired, unpaired] }]) {
      const refusal = run(exchange(invalid), true, runner);
      assert.ifError(refusal.error);
      assert.equal(refusal.status, refused);
      assert.equal(refusal.stderr, diagnostic);
      assert.equal(refusal.stdout.trim().split('\n').length, 1);
    }
  });
  test(`protected ${name} source records replay binds requested, admitted, and response bytes`, () => {
    const wire = readFileSync(new URL('./fixtures/mcp-local-read-only-source-records-v1.ndjson', import.meta.url));
    const records = JSON.parse(readFileSync(new URL('./fixtures/private-bound-source-records-native-v2.json', import.meta.url)));
    const base64 = value => Buffer.from(value).toString('base64');
    const request = { version: 1, role: 'mcp_local_read_only_metadata_replay', transcript: base64(wire) };
    const sourceRecords = {
      requested: base64(records.requested_query_json_utf8),
      admitted: base64(records.admitted_query_json_utf8),
      response: base64(records.response_json_utf8),
    };
    const exchange = frame => [{ probe: 1 }, frame, { close: true }];
    const result = run(exchange({ ...request, sourceRecords }), true, runner);
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.stdout.trim().split('\n').slice(1).map(JSON.parse), [{ bytes: 4352,
      sha256: 'b07d9c03ad7636d1a2d3c84b1f26fb4553c2aa2cd4b5189b2c3e0953b6644ad2' }]);
    const publication = { ...request, role: 'mcp_local_read_only_source_records_publish' };
    const selected = run(exchange({ ...publication, sourceRecords }), true, runner);
    assert.ifError(selected.error);
    assert.equal(selected.status, 0);
    assert.equal(selected.stderr, '');
    const [probe, reply] = selected.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(probe.version, 1);
    assert.deepEqual(Object.keys(reply), ['terminal']);
    const terminal = Buffer.from(reply.terminal, 'base64').toString('utf8');
    assert.equal(terminal.split('\n').length, 2);
    const parsed = JSON.parse(terminal);
    assert.equal(parsed.id, 5);
    assert.equal(parsed.result.isError, false);
    assert.equal(parsed.result.content[0].text, records.response_json_utf8);

    const changedResponse = records.response_json_utf8.replace('complete_empty', 'complete_other');
    assert.notEqual(changedResponse, records.response_json_utf8);
    for (const rejected of [
      request,
      publication,
      { ...publication, sourceRecords: { ...sourceRecords, admitted: sourceRecords.requested } },
      { ...request, sourceRecords: { ...sourceRecords, admitted: sourceRecords.requested } },
      { ...request, sourceRecords: { ...sourceRecords, response: base64(changedResponse) } },
      { ...request, sourceRecords: { ...sourceRecords, extra: null } },
    ]) {
      const result = run(exchange(rejected), true, runner);
      assert.ifError(result.error);
      assert.equal(result.status, refused);
      assert.equal(result.stderr, diagnostic);
      assert.equal(result.stdout.trim().split('\n').length, 1);
    }
  });

  for (const [mode, bytes, sha256] of [
    ['continuation', 7861, 'e8d511b7ea62ca3aa1f7da2ed0934cfac4566262a769bbe6cc09effbfc2dd884'],
    ['all-pages', 7703, '78a96190f30508c6d8e91f1ca3ca60273754114c9e0cabcc43324a2f4273eafe'],
    ['all-pages-apps', 13700, 'b40d850bf98cf7698c7ed7d09f2af33c640b9733961f10863cb1b1ee816325fa'],
  ]) test(`protected ${name} requires both ordered native ${mode} proofs`, () => {
    const input = readFileSync(new URL(`./fixtures/mcp-local-read-only-source-records-${mode}-v1.ndjson`, import.meta.url));
    const base64 = value => Buffer.from(value).toString('base64');
    const proofs = sourceRecordsContinuationProofs();
    const request = { version: 1, role: 'mcp_local_read_only_metadata_replay', transcript: base64(input) };
    const exchange = frame => [{ probe: 1 }, frame, { close: true }];
    const result = run(exchange({ ...request, sourceRecords: proofs }), true, runner);
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.stdout.trim().split('\n').slice(1).map(JSON.parse), [{ bytes, sha256 }]);
    for (const sourceRecords of [[proofs[0]], [...proofs].reverse(),
      [proofs[0], { ...proofs[1], admitted: proofs[0].admitted }],
      [proofs[0], { ...proofs[1], response: proofs[0].response }]]) {
      const outcome = run(exchange({ ...request, sourceRecords }), true, runner);
      assert.ifError(outcome.error);
      assert.equal(outcome.status, refused);
      assert.equal(outcome.stderr, diagnostic);
      assert.equal(outcome.stdout.trim().split('\n').length, 1);
    }
  });

  test(`protected ${name} requests live source-record pages in native cursor order`, { timeout: 10_000 }, async t => {
    const transcript = readFileSync(new URL('./fixtures/mcp-local-read-only-source-records-all-pages-apps-v1.ndjson', import.meta.url));
    const proofs = sourceRecordsContinuationProofs();
    const child = spawn(process.execPath, ['--permission', '--allow-fs-read=' + dist + '*', runner]);
    t.after(() => child.kill());
    const exited = once(child, 'close');
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const send = value => child.stdin.write(JSON.stringify(value) + '\n');
    const next = async () => JSON.parse((await replies.next()).value);
    send({ probe: 1 });
    assert.equal((await next()).version, 1);
    send({ role: 'mcp_local_read_only_source_records_traverse', version: 1,
      transcript: transcript.toString('base64'), initialRequested: proofs[0].requested });
    for (const proof of proofs) {
      assert.deepEqual(await next(), { requested: proof.requested });
      send(proof);
    }
    const result = await next();
    assert.deepEqual(Object.keys(result), ['terminal']);
    const terminal = Buffer.from(result.terminal, 'base64');
    assert.equal(terminal.length, 12663);
    assert.equal(createHash('sha256').update(terminal).digest('hex'),
      '0313a161fce0020c108f03323be1ba3c3a0b64db76daea74ab29175acb940791');
    child.stdin.end('{"close":true}\n');
    assert.equal((await replies.next()).done, true);
    assert.deepEqual(await exited, [0, null]);
  });

  test(`protected ${name} traverses native-bound requests without replaying MCP input`, { timeout: 10_000 }, async t => {
    for (const apps of [true, false]) {
      const proofs = apps ? sourceRecordsContinuationProofs() :
        sourceRecordsContinuationProofs(['starting cursor', 'opaque/é\n', 'third/💚']);
      const child = spawn(process.execPath, ['--permission', '--allow-fs-read=' + dist + '*', runner]);
      t.after(() => child.kill());
      const exited = once(child, 'close');
      const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const send = value => child.stdin.write(JSON.stringify(value) + '\n');
      const next = async () => JSON.parse((await replies.next()).value);
      send({ probe: 1 });
      assert.equal((await next()).version, 1);
      send({ role: 'mcp_local_read_only_source_records_traverse', version: 2,
        apps, initialRequested: proofs[0].requested });
      for (const proof of proofs) {
        assert.deepEqual(await next(), { requested: proof.requested });
        send(proof);
      }
      const reply = await next();
      assert.deepEqual(Object.keys(reply), ['result']);
      const result = Buffer.from(reply.result, 'base64').toString('utf8');
      if (apps) {
        const terminal = `{"id":5,"jsonrpc":"2.0","result":${result}}\n`;
        assert.equal(Buffer.byteLength(terminal), 12663);
        assert.equal(createHash('sha256').update(terminal).digest('hex'),
          '0313a161fce0020c108f03323be1ba3c3a0b64db76daea74ab29175acb940791');
      } else {
        const tool = JSON.parse(result);
        assert.equal(tool.isError, false);
        assert.equal(tool.structuredContent, undefined);
        const aggregate = JSON.parse(tool.content[0].text);
        assert.equal(aggregate.receipt.page_count, 3);
        assert.equal(aggregate.receipt.traversal_complete, true);
        assert.deepEqual(aggregate.pages.map(page => page.next_cursor), ['opaque/é\n', 'third/💚', null]);
      }
      child.stdin.end('{"close":true}\n');
      assert.equal((await replies.next()).done, true);
      assert.deepEqual(await exited, [0, null]);
    }
  });

  test(`protected ${name} refuses a live traversal proof for a different request`, () => {
    const [first, second] = sourceRecordsContinuationProofs();
    const frame = { version: 2, role: 'mcp_local_read_only_source_records_traverse',
      apps: true, initialRequested: first.requested };
    for (const proof of [second, { ...first, admitted: second.admitted }]) {
      const result = run([{ probe: 1 }, frame, proof, { close: true }], true, runner);
      assert.ifError(result.error);
      assert.equal(result.status, refused);
      assert.equal(result.stderr, diagnostic);
      const emitted = result.stdout.trim().split('\n').map(JSON.parse);
      assert.equal(emitted.length, 2);
      assert.deepEqual(emitted[1], { requested: first.requested });
    }
  });

  test(`protected ${name} returns exact native continuation cursors at both live traversal limits`, () => {
    const proofs = sourceRecordsContinuationProofs(['starting cursor', 'opaque/é\n', 'third/💚']);
    const frame = { version: 3, role: 'mcp_local_read_only_source_records_traverse',
      apps: false, initialRequested: proofs[0].requested };
    for (const [maximumPages, maximumBytes, reason, requested] of [
      [2, 2_097_152, 'maximum_pages', 2],
      [3, 16_384 + 2_824 + 2_823, 'maximum_aggregate_bytes', 3],
    ]) {
      const attempts = proofs.slice(0, requested);
      const input = { ...frame, limits: { maximumPages, maximumBytes } };
      const reply = run([{ probe: 1 }, input, ...attempts, { close: true }], true, runner);
      assert.ifError(reply.error);
      assert.equal(reply.status, 0);
      assert.equal(reply.stderr, '');
      const output = reply.stdout.trim().split('\n').map(JSON.parse);
      assert.equal(output.length, requested + 2);
      assert.deepEqual(output.slice(1, -1), attempts.map(page => ({ requested: page.requested })));
      const tool = JSON.parse(Buffer.from(output.at(-1).result, 'base64'));
      assert.equal(tool.isError, false);
      const aggregate = JSON.parse(tool.content[0].text);
      assert.equal(aggregate.pages.length, 2);
      assert.equal(aggregate.receipt.page_count, 2);
      assert.equal(aggregate.receipt.traversal_complete, false);
      assert.equal(aggregate.receipt.limit_reason, reason);
      assert.equal(aggregate.receipt.next_cursor, 'third/💚');
    }
    const invalid = run([{ probe: 1 }, { ...frame, limits: { maximumPages: 0, maximumBytes: 2_097_152 } },
      { close: true }], true, runner);
    assert.ifError(invalid.error);
    assert.equal(invalid.status, refused);
    assert.equal(invalid.stderr, diagnostic);
    assert.equal(invalid.stdout.trim().split('\n').length, 1);
  });
}

test('Windows metadata replay replies before the native caller closes stdin', { timeout: 10_000 }, async t => {
  const transcript = readFileSync(new URL('./fixtures/mcp-local-read-only-metadata-lifecycle-v1.ndjson', import.meta.url));
  const child = spawn(process.execPath, ['--permission', '--allow-fs-read=' + dist + '*', entry]);
  t.after(() => child.kill());
  const exited = once(child, 'close');
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.stdin.write('{"probe":1}\n');
  assert.equal(JSON.parse((await output.next()).value).version, 1);
  child.stdin.write(JSON.stringify({ version: 1, role: 'mcp_local_read_only_metadata_replay',
    transcript: transcript.toString('base64') }) + '\n');
  assert.deepEqual(JSON.parse((await output.next()).value), { bytes: 52_076,
    sha256: '00f9db26715f44dd845ea2de2b0b7fca219f62f95dffad7bc7080fac74693e87' });
  child.stdin.end('{"close":true}\n');
  assert.equal((await output.next()).done, true);
  assert.deepEqual(await exited, [0, null]);
});

test('protected path admission sees late retained aliases and refuses malformed pages', () => {
  const id = value => '00000000-0000-0000-0000-' + value.toString(16).padStart(12, '0');
  const first = { paths: Array.from({ length: 32 }, (_, at) => [id(at + 1), 'folder/' + at + '.md']) };
  const late = { paths: [[id(33), 'Straße.md']] };
  const request = candidate => ({ version: 1, role: 'direct_generated_path_admission', input: { candidate, retainedCount: 33 } });
  const close = { close: true };
  for (const [candidate, admitted] of [
    [[id(34), 'STRASSE.MD'], false],
    [[id(33), 'Straße.md'], true],
    [[id(33), 'other.md'], false],
    [[id(34), 'other.md'], true],
  ]) {
    const result = run([{ probe: 1 }, request(candidate), first, late, close]);
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.stdout.trim().split('\n').slice(1).map(JSON.parse), [{ admitted }]);
  }
  const header = request([id(34), 'fresh.md']);
  for (const afterHeader of [
    [first, close],
    [first, { paths: [[id(1), 'other.md']] }, close],
    [first, { paths: [[id(33), 'CON.md']] }, close],
    [first, late, first, close],
    [first, late, close, close],
  ]) {
    const refused = run([{ probe: 1 }, header, ...afterHeader]);
    assert.ifError(refused.error);
    assert.equal(refused.status, 1);
    assert.equal(refused.stderr, '');
    assert.equal(refused.stdout.trim().split('\n').length, 1);
  }
  const full = Array.from({ length: 128 }, (_, page) => ({
    paths: Array.from({ length: 32 }, (_, row) => {
      const number = page * 32 + row + 1;
      return [id(number), 'folder/' + number + '.md'];
    }),
  }));
  for (const [candidate, admitted] of [
    [[id(4096), 'folder/4096.md'], true],
    [[id(4097), 'fresh.md'], false],
  ]) {
    const start = { ...header, input: { candidate, retainedCount: 4096 } };
    const result = run([{ probe: 1 }, start, ...full, close]);
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.deepEqual(result.stdout.trim().split('\n').slice(1).map(JSON.parse), [{ admitted }]);
  }
});

test('protected generated stage handles empty existing append and requires exact stream closure', () => {
  const request = { version: 1, role: 'direct_generated_file_stage', input: {
    mode: 'append', existingBytes: 0, sourceBytes: 2,
  } };
  const chunk = { chunk: Buffer.from([0xff, 0]).toString('base64') };
  const end = { end: true };
  const close = { close: true };
  const result = run([{ probe: 1 }, request, end, chunk, end, close]);
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(result.stdout.trim().split('\n').slice(1).map(JSON.parse), [{
    stageBytes: 3, stageSha256: createHash('sha256').update(Buffer.from([10, 0xff, 0])).digest('hex'),
  }]);
  for (const frames of [
    [request, chunk, end, close],
    [request, end, end, close],
    [request, end, chunk, end],
    [request, end, chunk, end, close, close],
    [{ ...request, input: { ...request.input, mode: 'merge_markdown_preserving_preamble' } }, end, chunk, end, close],
  ]) {
    const refused = run([{ probe: 1 }, ...frames]);
    assert.ifError(refused.error);
    assert.equal(refused.status, 1);
    assert.equal(refused.stderr, '');
    assert.equal(refused.stdout.trim().split('\n').length, 1);
  }
});

test('protected offline scoped stage requires a valid close and EOF before returning a digest', () => {
  const generated = '---\r\n---\r\n';
  const existing = 'Personal 🌊 note.';
  const bytes = Buffer.from(JSON.stringify({ kind: 'plain', existing, generated }));
  const input = { kind: 'frontmatter', byteCount: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const request = { version: 1, role: 'direct_scoped_note_stage', input };
  const chunk = { chunk: bytes.toString('base64') };
  const end = { end: true };
  const close = { close: true };
  const result = run([{ probe: 1 }, request, chunk, end, close]);
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  const [probe, reply, extra] = result.stdout.trim().split('\n').map(JSON.parse);
  const expected = generated + '\n' + existing;
  assert.equal(probe.version, 1);
  assert.deepEqual(reply, {
    stageBytes: Buffer.byteLength(expected), stageSha256: createHash('sha256').update(expected).digest('hex'),
  });
  assert.equal(extra, undefined);
  for (const frames of [
    [request, chunk, end],
    [request, chunk, end, { close: false }],
    [request, chunk, end, close, { close: true }],
    [{ ...request, input: { ...input, sha256: '0'.repeat(64) } }, chunk, end, close],
  ]) {
    const refused = run([{ probe: 1 }, ...frames]);
    assert.ifError(refused.error);
    assert.equal(refused.status, 1);
    assert.equal(refused.stderr, '');
    assert.equal(refused.stdout.trim().split('\n').length, 1);
  }
});

for (const [protocol, pin] of [
  [1, 'c0eacdc4ec286cc61e7841f550216633b301a552fb6629f8aba96bc408889dbd'],
  [2, '8a7d4a13770363e516cf3144ac6475a239adbdde44d4b58939ac4d65dede494e'],
]) {
  test(`both sealed runners match the frozen Direct v${protocol} status outputs`, () => {
    const bytes = readFileSync(new URL(`./fixtures/desktop-direct-v${protocol}-job-status-native-v1.json`, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), pin);
    const { cases } = JSON.parse(bytes);
    const frameFor = (view, argv, columns) => ({
      version: 1, role: `direct_v${protocol}_job_status_replay`, argv, view,
      presentation: { terminal: false, color: false, columns },
    });
    for (const { name, nativeView, outputs } of cases) {
      for (const { argv, columns, stdoutSha, stdoutBytes } of outputs) {
        for (const executable of [entry, unixEntry]) {
          const result = run([{ probe: 1 }, frameFor(nativeView, argv, columns), { close: true }], true, executable);
          assert.ifError(result.error);
          assert.equal(result.status, 0, name);
          assert.equal(result.stderr, '', name);
          const [probe, reply, extra] = result.stdout.trim().split('\n').map(JSON.parse);
          assert.equal(probe.version, 1);
          assert.deepEqual(reply, { exit: 0, stdoutSha256: stdoutSha, stdoutBytes, stderrBytes: 0, consumed: 1 }, name);
          assert.equal(extra, undefined);
        }
      }
    }

    const { nativeView, outputs: [{ argv, columns }] } = cases[0];
    const frame = frameFor(nativeView, argv, columns);
    for (const denied of [
      { ...frame, view: { ...nativeView, jobId: cases[1].nativeView.jobId } },
      { ...frame, role: `direct_v${3 - protocol}_job_status_replay` },
      { ...frame, extra: true },
    ]) {
      const result = run([{ probe: 1 }, denied, { close: true }]);
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout.trim().split('\n').length, 1);
    }
  });
}

test('the offline entry attests and returns only the digest and size of the exact native export result', () => {
  const result = run([{ probe: 1 }, replay, { close: true }]);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const [probe, reply] = result.stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(Object.keys(probe).sort(), ['loadedLibraries', 'version']);
  assert.equal(probe.version, 1);
  assert.deepEqual(reply, {
    resultBytes: Buffer.byteLength(fixture.result_json_utf8),
    resultSha256: createHash('sha256').update(fixture.result_json_utf8).digest('hex'),
  });
  assert.equal(result.stdout.trim().split('\n').length, 2);
});

for (const [name, executableEntry] of [['offline Windows launcher', entry], ['Unix runner', unixEntry]]) {
  test(`${name} derives the export error verdict without a native isError field`, () => {
    const { isError, ...input } = replay;
    const independent = { ...input, version: 2 };
    const result = run([{ probe: 1 }, independent, { close: true }], true, executableEntry);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const [probe, reply, extra] = result.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(probe.version, 1);
    assert.deepEqual(reply, {
      resultBytes: Buffer.byteLength(fixture.result_json_utf8),
      resultSha256: createHash('sha256').update(fixture.result_json_utf8).digest('hex'),
    });
    assert.equal(extra, undefined);
    const refusal = run([{ probe: 1 }, { ...independent, isError }, { close: true }], true, executableEntry);
    assert.notEqual(refusal.status, 0);
    assert.equal(refusal.stdout.trim().split('\n').length, 1);
  });
}

const queryFixture = readFileSync(new URL('./fixtures/mcp-query-result-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(queryFixture).digest('hex'),
  '36b2a0953d9d0be5743b63f490b3bf772b6f8a1bc05df67071b94ebe6956e692');
const { cases: queryCases } = JSON.parse(queryFixture);

test('the offline Windows launcher compares query results and admits only a closed single exchange', () => {
  for (const name of ['ordinary-legacy', 'apps-grouped-order-and-dedup', 'apps-untyped-error', 'invalid-root-version']) {
    const row = queryCases.find(candidate => candidate.name === name);
    const versioned = name !== 'invalid-root-version';
    const frame = {
      role: 'mcp_query_result_replay', version: 2, operation: 'healthmd_query', apps: row.apps,
      receipt: Buffer.from(row.input_json_utf8).toString('base64'),
    };
    const legacy = { ...frame, version: 1, isError: row.is_error };
    const digest = {
      resultBytes: Buffer.byteLength(row.result_json_utf8),
      resultSha256: createHash('sha256').update(row.result_json_utf8).digest('hex'),
    };
    for (const [input, expected] of [[frame, versioned ? digest : { requiresLegacyQueryVerdict: true }], [legacy, digest]]) {
      const result = run([{ probe: 1 }, input, { close: true }]);
      assert.ifError(result.error);
      assert.equal(result.status, 0, name);
      assert.equal(result.stderr, '');
      const [probe, reply, extra] = result.stdout.trim().split('\n').map(JSON.parse);
      assert.equal(probe.version, 1);
      assert.deepEqual(reply, expected, name);
      assert.equal(extra, undefined);
    }
    for (const invalid of [{ ...frame, isError: row.is_error }, { ...frame, operation: 'healthmd_data_records' },
      { ...frame, role: 'mcp_query_plan_replay' }]) {
      const result = run([{ probe: 1 }, invalid, { close: true }]);
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout.trim().split('\n').length, 1);
    }
    const second = run([{ probe: 1 }, frame, legacy, { close: true }]);
    assert.ifError(second.error);
    assert.equal(second.status, 1);
    assert.equal(second.stdout.trim().split('\n').length, 2);
  }
});

const trustFixture = readFileSync(new URL('./fixtures/desktop-direct-trust-result-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(trustFixture).digest('hex'),
  '518dbf2a742accbad09c63c53b581b62eed790074a340321ad76012cca208a0c');
const { cases: trustCases } = JSON.parse(trustFixture);
function trustFrame(row, format) {
  return {
    version: 1, role: 'direct_trust_result_compare',
    argv: [format === 'json' ? '--json' : '--human', 'direct', row.view.command, row.view.deviceId ?? '--confirm'],
    view: row.view,
    presentation: { terminal: format === 'color', color: format === 'color', columns: format === 'human' ? '40' : '80' },
  };
}

for (const [name, executableEntry] of [['offline Windows launcher', entry], ['Unix runner', unixEntry]]) {
  test(`${name} compares settled native trust using only the bounded digest reply`, () => {
    for (const row of trustCases) {
      for (const format of ['json', 'human', 'color']) {
        const result = run([{ probe: 1 }, trustFrame(row, format), { close: true }], true, executableEntry);
        assert.ifError(result.error);
        assert.equal(result.status, 0, row.name);
        assert.equal(result.stderr, '');
        const [probe, reply, extra] = result.stdout.trim().split('\n').map(JSON.parse);
        assert.equal(probe.version, 1);
        assert.deepEqual(reply, {
          exit: row.exit, stdoutBytes: row[format].bytes, stdoutSha256: row[format].sha256,
          stderrBytes: 0, consumed: 1,
        }, row.name);
        assert.equal(extra, undefined);
      }
    }
  });

  test(`${name} refuses crossed trust results and requires a single exchange`, () => {
    const frame = trustFrame(trustCases[0], 'json');
    const refusal = executableEntry === unixEntry
      ? { status: 2, stderr: 'Private Agent Data runner unavailable.\n' }
      : { status: 1, stderr: '' };
    for (const invalid of [
      { ...frame, argv: ['--json', 'mcp', 'schema'] },
      { ...frame, argv: ['--json', 'direct', 'reset-trust', '--confirm'] },
      { ...frame, argv: ['--json', 'direct', 'reset-trust'] },
      { ...frame, view: { ...frame.view, outcome: 'fabricated' } },
      { ...frame, view: { ...frame.view, credential: 'synthetic' } },
      { ...frame, presentation: { ...frame.presentation, columns: 'x'.repeat(8192) } },
    ]) {
      const result = run([{ probe: 1 }, invalid, { close: true }], true, executableEntry);
      assert.ifError(result.error);
      assert.equal(result.status, refusal.status);
      assert.equal(result.stdout.trim().split('\n').length, 1);
      assert.equal(result.stderr, refusal.stderr);
    }
    const second = run([{ probe: 1 }, frame, frame, { close: true }], true, executableEntry);
    assert.ifError(second.error);
    assert.equal(second.status, refusal.status);
    assert.equal(second.stderr, refusal.stderr);
    assert.equal(second.stdout.trim().split('\n').length, 2);
  });
}

test('the installed query entries replay a frozen native coverage result', () => {
  const bytes = readFileSync(new URL('./fixtures/private-ios-v3-coverage-native-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '67d0c6588aa6327ea1c16c5a83e9e19c37f61bb6934beb5c2a1717440d26bf79');
  const native = JSON.parse(bytes).cases[0];
  const argv = ['--json', '--port', '0', '--device', '00000000-0000-4000-8000-000000000002',
    'query', 'healthmd_coverage', '--arguments', native.arguments_utf8, '--timeout', '5',
    '--wake-timeout', '0', '--no-wake'];
  const page = {
    query: Buffer.from(native.query_json_utf8).toString('base64'),
    response: Buffer.from(native.response_json_utf8).toString('base64'),
    detail: 'summary',
  };
  const frame = { version: 1, role: 'direct_query_replay', argv, pages: [page] };
  for (const executableEntry of [entry, unixEntry]) {
    const result = run([{ probe: 1 }, frame, { close: true }], true, executableEntry);
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    const [probe, reply, extra] = result.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(probe.version, 1);
    assert.equal(extra, undefined);
    assert.deepEqual(reply, {
      exit: native.exit, stdoutBytes: native.stdout_length, stdoutSha256: native.stdout_sha256,
      stderrBytes: 0, consumed: 1,
    });
  }
  for (const frames of [[{ ...frame, pages: Array(65).fill(page) }, { close: true }],
    [frame], [frame, { close: true }, frame]]) {
    const result = run([{ probe: 1 }, ...frames]);
    assert.ifError(result.error);
    assert.equal(result.status, 1);
  }
});

test('the offline entry refuses unpermissioned launch, crossed role, crossed operation and extra fields', () => {
  const unpermissioned = run([], false);
  assert.ifError(unpermissioned.error);
  assert.equal(unpermissioned.status, 1);
  assert.equal(unpermissioned.stdout, '');
  for (const frame of [
    { ...replay, role: 'direct_query_replay' },
    { ...replay, operation: 'healthmd_raw_artifact_read' },
    { ...replay, path: 'synthetic' },
  ]) {
    const result = run([{ probe: 1 }, frame, { close: true }]);
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout.trim().split('\n').length, 1);
  }
});

test('the protected offline entry compares only the two exact Kotlin Direct snapshots', () => {
  for (const [format, extension, artifactSha256] of [
    ['JSON', 'json', 'c31e5c89c607a572310cde42e0a302a858da513e217306c225353a5b1192a830'],
    ['NDJSON', 'ndjson', 'c1a620646617af4bd2138064c257ebf07bc7cfc2a1f1eeb0f4e1b50bbd311a66'],
  ]) {
    const bytes = readFileSync(new URL(`./fixtures/android-direct-raw-snapshot-v1/partial.${extension}`, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), artifactSha256);
    const request = { version: 1, role: 'direct_kotlin_raw_snapshot_compare', format };
    const chunks = [{ chunk: bytes.subarray(0, 31).toString('base64') }, { chunk: bytes.subarray(31).toString('base64') }];
    const compare = payload => run([{ probe: 1 }, ...payload, { close: true }]);
    const result = compare([request, ...chunks, { end: true }]);
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    const [probe, reply, extra] = result.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(probe.version, 1);
    assert.deepEqual(reply, { rawSnapshot: {
      artifactSha256,
      logicalSha256: '3179e6a82aaed32a543e10c08e4f16144499a3bcdd3dc9e8276396a8a269ac47',
    } });
    assert.equal(extra, undefined);

    const changed = Buffer.from(bytes);
    changed[100] ^= 1;
    for (const payload of [
      [{ ...request, sha256: artifactSha256 }, ...chunks, { end: true }],
      [{ ...request, format: format === 'JSON' ? 'NDJSON' : 'JSON' }, ...chunks, { end: true }],
      [request, { chunk: changed.toString('base64') }, { end: true }],
      [request, chunks[0], { end: true }],
      [request, ...chunks, { chunk: 'AA==' }, { end: true }],
    ]) {
      const denial = compare(payload);
      assert.ifError(denial.error);
      assert.equal(denial.status, 1);
      assert.equal(denial.stderr, '');
      assert.equal(denial.stdout.trim().split('\n').length, 1);
    }
  }
});

test('the protected offline entry returns generated-file decisions and exact receipt evidence', () => {
  const before = '1'.repeat(64);
  const after = '2'.repeat(64);
  const commit = { version: 1, role: 'direct_generated_file_commit' };
  const jobId = '01234567-89ab-4cde-8012-3456789abced';
  const destinationPath = 'C:\\synthetic\\Ω';
  const receipt = { version: 1, role: 'direct_generated_file_receipt', input: {
    jobId, destinationPath, writtenPaths: ['𐀀.md', '\uE000.md'], skippedPaths: ['old.md'],
  } };
  const exactReceipt = '{"destination_path":"C:\\\\synthetic\\\\Ω","files_written":2,"job_id":"' + jobId +
    '","message":"Android export completed with skipped notes.","platform":"android",' +
    '"relative_paths":["\uE000.md","𐀀.md"],"schema":"healthmd.android_direct_file_receipt",' +
    '"schema_version":1,"skipped_relative_paths":["old.md"],"status":"success"}';

  const cases = [
    [{ ...commit, input: { beforeSha256: before, afterSha256: after, currentSha256: after } }, { action: 'already_installed' }],
    [{ ...commit, input: { beforeSha256: null, afterSha256: after, currentSha256: null } }, { action: 'install_stage' }],
    [{ ...commit, input: { beforeSha256: before, afterSha256: after, currentSha256: null } }, { action: 'destination_changed' }],
    [receipt, { receiptBytes: Buffer.byteLength(exactReceipt), receiptSha256: createHash('sha256').update(exactReceipt).digest('hex') }],
  ];
  for (const [frame, expected] of cases) {
    const result = run([{ probe: 1 }, frame, { close: true }]);
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    const [probe, reply, extra] = result.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(probe.version, 1);
    assert.deepEqual(reply, expected);
    assert.equal(extra, undefined);
  }

  for (const frame of [
    { ...cases[0][0], version: 2 },
    { ...cases[0][0], input: { beforeSha256: before, afterSha256: after, currentSha256: 'invalid' } },
    { ...receipt, extra: true },
    { ...receipt, input: { ...receipt.input, skippedPaths: [null] } },
  ]) {
    const refusal = run([{ probe: 1 }, frame, { close: true }]);
    assert.ifError(refusal.error);
    assert.equal(refusal.status, 1);
    assert.equal(refusal.stderr, '');
    assert.equal(refusal.stdout.trim().split('\n').length, 1);
  }
  assert.equal(run([{ probe: 1 }, receipt, { close: false }]).status, 1);
});
