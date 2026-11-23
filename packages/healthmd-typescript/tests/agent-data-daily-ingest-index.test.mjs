import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodeAgentDataIngestManifest } from '../dist/operations/agent-data-ingest-manifest.js';
import { deriveDailyAgentDataIngestIndex } from '../dist/operations/agent-data-daily-ingest-index.js';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const runner = dist + '/desktop/internal/private-agent-data-runner.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');
const digest = async value => hash(value);
const fixture = readFileSync(new URL('./fixtures/agent-data-daily-ingest-index-native-v1.json', import.meta.url));
assert.equal(hash(fixture), 'f734c53f14ba2466a5517c93fd36210e3d0c5d14df96833ed923f7ef78e33ab5');
const { cases } = JSON.parse(fixture);

function bytesFor(row) {
  return Buffer.concat(row.artifact.map(([piece, count]) => {
    const bytes = Buffer.from(piece, 'base64');
    return count === 1 ? bytes : Buffer.alloc(bytes.byteLength * count, bytes);
  }));
}

function closed(row, bytes) {
  const input = [
    { probe: 1 }, { version: 1, role: 'daily_ingest_index_compare' },
    { manifest: row.manifest_base64, artifact: bytes.toString('base64'), sourceFormat: row.sourceFormat },
    { close: true },
  ].map(value => JSON.stringify(value)).join('\n') + '\n';
  return spawnSync(process.execPath, ['--permission', `--allow-fs-read=${dist}`, runner], {
    input, encoding: 'utf8', env: { PATH: '' }, timeout: 12_000,
  });
}

function assertIndex(actual, row) {
  if (row.outside_scope) {
    assert.deepEqual(actual, { status: 'outside_scope' });
  } else {
    const records = actual.records.toSorted((left, right) => left.record_id < right.record_id ? -1 :
      left.record_id > right.record_id ? 1 : 0);
    assert.deepEqual({ ...actual, records }, row.expected);
  }
}

for (const row of cases) {
  test(`Daily ingest index matches Rust SQLite for ${row.name}`, async () => {
    const artifact = bytesFor(row);
    const manifest = await decodeAgentDataIngestManifest(Buffer.from(row.manifest_base64, 'base64'), 'local', async () => {});
    assert.equal(manifest.status, 'valid');
    assertIndex(await deriveDailyAgentDataIngestIndex(
      manifest.manifest, artifact, row.sourceFormat, digest, async () => {},
    ), row);

    const child = closed(row, artifact);
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    assert.equal(child.stderr, '');
    const [probe, result, extra] = child.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(probe.version, 1);
    assert.equal(extra, undefined);
    assertIndex(result, row);
  });
}

test('changed daily bytes cannot be indexed even when native length is unchanged', async () => {
  const row = cases[0];
  const artifact = bytesFor(row);
  artifact[0] ^= 1;
  const manifest = await decodeAgentDataIngestManifest(Buffer.from(row.manifest_base64, 'base64'), 'local', async () => {});
  assert.equal(manifest.status, 'valid');
  await assert.rejects(
    deriveDailyAgentDataIngestIndex(manifest.manifest, artifact, row.sourceFormat, digest, async () => {}),
    /^Error: unverified daily artifact bytes$/,
  );
  const child = closed(row, artifact);
  assert.equal(child.status, 2);
  assert.equal(child.stderr, 'Private Agent Data runner unavailable.\n');
  const [probe, extra] = child.stdout.trimEnd().split('\n');
  assert.equal(JSON.parse(probe).version, 1);
  assert.equal(extra, undefined);
});

test('daily indexing owns the checked bytes and manifest fields across awaits', async () => {
  const row = cases[0];
  const artifact = bytesFor(row);
  const parsed = await decodeAgentDataIngestManifest(Buffer.from(row.manifest_base64, 'base64'), 'local', async () => {});
  assert.equal(parsed.status, 'valid');
  let firstHash = true;
  const result = await deriveDailyAgentDataIngestIndex(parsed.manifest, artifact, row.sourceFormat, async bytes => {
    if (firstHash) {
      firstHash = false;
      artifact.fill(0);
      parsed.manifest.physicalFormat = 'ndjson';
    }
    return hash(bytes);
  }, async () => {});
  assertIndex(result, row);
});
