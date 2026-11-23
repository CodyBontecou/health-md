import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deriveAgentDataSourceIndex } from '../dist/operations/agent-data-source-index.js';

const fixtures = new URL('./fixtures/', import.meta.url);
const dist = fileURLToPath(new URL('../dist', import.meta.url));
const runner = dist + '/desktop/internal/private-agent-data-runner.mjs';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const hash = async value => sha256(value);
const yieldToHost = async () => {};
const frozen = readFileSync(new URL('agent-data-source-index-native-v1.json', fixtures));
assert.equal(sha256(frozen), 'e2cbb300f6ed5c087fc40aa271ffe2c7c33c2133a96c667a03c24c7b0ff54d5b');
const { cases, inputs } = JSON.parse(frozen);
const digests = new Map(Object.entries(inputs).map(([name, digest]) => {
  const bytes = readFileSync(new URL(name, fixtures));
  assert.equal(sha256(bytes), digest);
  return [name, new Map(JSON.parse(bytes).cases.map(row => [row.name, row.artifact]))];
}));

function bytesFor(artifact) {
  const recipe = artifact.bytes ?? digests.get(artifact.fixture).get(artifact.case);
  return Buffer.concat(recipe.map(([encoded, count]) => {
    const bytes = Buffer.from(encoded, 'base64');
    return count === 1 ? bytes : Buffer.alloc(count * bytes.length, bytes);
  }));
}

function closed(frame) {
  const input = [
    { probe: 1 }, { version: 1, role: 'source_index_compare' }, frame, { close: true },
  ].map(value => JSON.stringify(value)).join('\n') + '\n';
  return spawnSync(process.execPath, ['--permission', `--allow-fs-read=${dist}`, runner], {
    input, encoding: 'utf8', env: { PATH: '' }, timeout: 12_000,
  });
}

function normalize(result) {
  if (result.status !== 'indexed') return result;
  return { ...result, records: result.records.toSorted((a, b) => a.record_id.localeCompare(b.record_id, 'en')) };
}

for (const row of cases) {
  test(`Source index matches the ordinary Rust directory import for ${row.name}`, async () => {
    const bytes = bytesFor(row.artifact);
    const result = await deriveAgentDataSourceIndex(row.path, row.format, bytes, hash, yieldToHost);
    assert.deepEqual(normalize(result), row.expected);

    const child = closed({ relativePath: row.path, sourceFormat: row.format, artifact: bytes.toString('base64') });
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    assert.equal(child.stderr, '');
    const [probe, reply, extra] = child.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(probe.version, 1);
    assert.equal(extra, undefined);
    assert.deepEqual(reply, row.expected);
  });
}

test('source indexing hashes and parses the same owned snapshot', async () => {
  const row = cases[0];
  const bytes = bytesFor(row.artifact);
  const result = await deriveAgentDataSourceIndex(row.path, row.format, bytes, async owned => {
    bytes.fill(0);
    return sha256(owned);
  }, yieldToHost);
  assert.deepEqual(normalize(result), row.expected);
});

test('the source role refuses unknown formats and extra manifest fields before indexing', () => {
  for (const frame of [
    { relativePath: 'input.json', sourceFormat: 'unknown', artifact: '' },
    { relativePath: 'input.json', sourceFormat: 'json', artifact: '', manifest: '' },
    { relativePath: '測'.repeat(1366), sourceFormat: 'json', artifact: '' },
  ]) {
    const child = closed(frame);
    assert.equal(child.status, 2, child.error?.message);
    assert.equal(child.stderr, 'Private Agent Data runner unavailable.\n');
    const [probe, extra] = child.stdout.trimEnd().split('\n');
    assert.equal(JSON.parse(probe).version, 1);
    assert.equal(extra, undefined);
  }
});
