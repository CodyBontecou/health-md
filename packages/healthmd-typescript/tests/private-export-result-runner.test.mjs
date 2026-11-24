import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const entry = dist + 'desktop/internal/private-export-result-runner.mjs';
const { cases } = JSON.parse(readFileSync(new URL('./fixtures/mcp-export-result-native-v1.json', import.meta.url)));
const fixture = cases.find(row => row.name === 'wide-and-duplicate-numeric-receipt');
const replay = {
  version: 1, role: 'mcp_export_result_replay', operation: fixture.operation, apps: fixture.apps,
  isError: fixture.is_error, receipt: Buffer.from(fixture.input_json_utf8).toString('base64'),
};
function run(frames, permissions = true) {
  return spawnSync(process.execPath, [
    ...(permissions ? ['--permission', '--allow-fs-read=' + dist + '*'] : []), entry,
  ], { input: frames.map(frame => JSON.stringify(frame) + '\n').join(''), encoding: 'utf8', timeout: 10_000 });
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
