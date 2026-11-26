import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const fixturePath = process.env.HEALTHMD_TEST_DIRECT_V3_SWIFT_FIXTURE ??
  new URL('../../../packages/contracts/direct-protocol/v3/fixtures/swift-reference.json', import.meta.url);
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const runtime = new URL('../dist/', import.meta.url);
const entry = new URL('desktop/internal/private-export-result-runner.mjs', runtime);
const { requestID, createdAt, detailLevel, query } = fixture.query_request.queryRequest._0;
const { platform, protocolVersions, query: capabilities } = fixture.hello.hello._0;
const frame = {
  version: 1, role: 'direct_v3_query_request_compare', requestId: requestID, createdAt, detailLevel,
  query: Buffer.from(JSON.stringify(query)).toString('base64'),
  peer: { platform, protocolVersions, query: capabilities },
};

function replay(value, ...end) {
  const stdin = [{ probe: 1 }, value, ...end].map(row => JSON.stringify(row) + '\n').join('');
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=' + fileURLToPath(runtime),
    fileURLToPath(entry)], { input: stdin, encoding: 'utf8', timeout: 5_000 });
  assert.ifError(result.error);
  assert.equal(result.stderr, '');
  const [probe, ...verdicts] = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(probe.version, 1);
  assert.ok(Array.isArray(probe.loadedLibraries));
  return { code: result.status, verdicts };
}

test('protected request replay returns only the canonical digest and limits after close', () => {
  const wire = Buffer.from(JSON.stringify(fixture.query_request));
  assert.deepEqual(replay(frame, { close: true }), { code: 0, verdicts: [{
    admitted: true, maximumItems: 250, maximumBytes: 262_144,
    wireBytes: wire.length, wireSha256: createHash('sha256').update(wire).digest('hex'),
  }] });
  const refused = { ...frame, peer: { ...frame.peer, protocolVersions: [1] } };
  assert.deepEqual(replay(refused, { close: true }), { code: 0, verdicts: [{ admitted: false }] });
});

test('protected request replay fails closed on crossed envelopes, base64 and trailing frames', () => {
  for (const [value, ...end] of [
    [frame], [frame, { close: true }, {}], [frame, { close: false }],
    [{ ...frame, peer: { ...frame.peer, unknown: 1 } }, { close: true }],
    [{ ...frame, query: 'A===' }, { close: true }],
  ]) {
    assert.deepEqual(replay(value, ...end), { code: 1, verdicts: [] });
  }
});
