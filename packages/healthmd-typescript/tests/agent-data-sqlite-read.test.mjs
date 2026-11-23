import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { importAgentDataSqlite } from '../dist/desktop/internal/agent-data-sqlite-import.js';
import { openAgentDataSqliteRead } from '../dist/desktop/internal/agent-data-sqlite-read.js';
import { migrateAgentDataSqlite } from '../dist/desktop/internal/agent-data-sqlite-schema.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = { newStoreId: () => '00112233445546778899aabbccddeeff', sha256 };
const all = { type: 'all_available' };
const grant = { schema: 'healthmd.agent_data_grant', schema_version: 1, metrics: all, sources: all,
  dates: all, times: all, detail_levels: ['common', 'lossless'], bulk_download: true };
const step = '{"kind":"record","record":{"wireType":"steps","start_date":"2026-03-15T12:00:00Z","value":9000}}';
const raw = Buffer.from([
  '{"kind":"header","header":{"schema":"healthmd.raw-snapshot","version":1,"snapshotId":"synthetic"}}',
  step,
  '{"kind":"record","record":{"wireType":"heart_rate_samples","samples":[{"timestamp":"2026-03-15T12:00:00Z","value":70}]}}',
  '{"kind":"manifest","manifest":{"schema":"healthmd.raw-snapshot.manifest","version":1,"status":"COMPLETE","snapshotId":"synthetic","recordCount":2}}',
].join('\r\n'));
const day = Buffer.from('{"schema":"healthmd.health_data","schema_version":8,"date":"2026-03-15","activity":{"steps":21}}');
const rawId = sha256(raw);
const dayId = sha256(day);
const invalid = { status: 'failure', reason: 'index_invalid' };

async function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateAgentDataSqlite(db, identity);
  await importAgentDataSqlite(db, '/synthetic', [
    { relativePath: 'day.json', format: 'json', read: async () => day },
    { relativePath: 'raw.ndjson', format: 'ndjson', read: async () => raw },
  ], identity, () => '2026-03-16T00:00:00+00:00', async () => {});
  return { db, open: (scope = grant) => openAgentDataSqliteRead(db, JSON.stringify(scope), sha256) };
}

function token(snapshot, artifactId) {
  assert.equal(snapshot.status, 'success');
  return snapshot.artifacts.find(row => row.artifactId === artifactId).capability;
}

test('SQLite read owns verified bytes and preserves wide index values', async t => {
  const { db, open } = await fixture(t);
  db.exec('UPDATE artifacts SET record_count = 9007199254740993');
  const reader = await open();
  const metadata = await reader.loadArtifactsSnapshot();
  const artifact = token(metadata, rawId);
  assert.equal(metadata.artifacts.find(row => row.artifactId === rawId).recordCountRaw, '9007199254740993');
  const result = await reader.readVerifiedArtifact(artifact);
  assert.deepEqual(Buffer.from(result.bytes), raw);
  result.bytes.fill(0);
  const page = await reader.readVerifiedArtifactChunk(artifact, 3n, 17);
  assert.equal(page.totalByteCount, String(raw.length));
  assert.deepEqual(Buffer.from(page.bytes), raw.subarray(3, 20));
  assert.equal((await reader.readVerifiedArtifactChunk(artifact, BigInt(raw.length), 1)).bytes.length, 0);
  assert.deepEqual(await reader.readVerifiedArtifactChunk(artifact, BigInt(raw.length + 1), 1),
    { status: 'failure', reason: 'cursor_invalid' });
  assert.deepEqual(await reader.readVerifiedArtifactChunk(artifact, 0n, 0), invalid);
  db.prepare('UPDATE artifacts SET payload = ? WHERE artifact_id = ?').run(Buffer.alloc(raw.length), rawId);
  assert.deepEqual(await reader.readVerifiedArtifact(artifact), { status: 'failure', reason: 'store_corrupt' });
  assert.deepEqual(await reader.readVerifiedArtifactChunk(artifact, 0n, 1), { status: 'failure', reason: 'store_corrupt' });
});

test('SQLite capabilities enforce record scope, connection ownership and snapshot generation', async t => {
  const { open } = await fixture(t);
  const scope = { ...grant, metrics: { type: 'explicit', metric_ids: ['healthmd.raw-snapshot#wire:steps'] } };
  const reader = await open(scope);
  const projection = await reader.loadRecordsSnapshot();
  const rawToken = token(projection, rawId);
  assert.deepEqual(await reader.readVerifiedArtifact(token(projection, dayId)), invalid);
  assert.deepEqual(await reader.readVerifiedArtifactChunk(rawToken, 0n, 1), invalid);
  const steps = projection.records.find(row => row.locatorValue === '2');
  const other = projection.records.find(row => row.locatorValue === '3');
  assert.ok(steps.lineCapability);
  assert.equal(other.lineCapability, null);
  const result = await reader.readVerifiedNdjsonRecord(rawToken, steps.lineCapability);
  assert.equal(Buffer.from(result.bytes).toString(), step);
  const next = await reader.loadRecordsSnapshot();
  assert.deepEqual(await reader.readVerifiedNdjsonRecord(token(next, rawId), steps.lineCapability), invalid);
  const foreign = await open(scope);
  assert.deepEqual(await foreign.readVerifiedNdjsonRecord(rawToken, steps.lineCapability), invalid);
  reader.close();
  assert.deepEqual(await reader.readVerifiedArtifact(rawToken), invalid);
  assert.deepEqual(await reader.loadSnapshot(), invalid);
});

test('malformed UTF-8 index rows fail before grant matching', async t => {
  const { db, open } = await fixture(t);
  const reader = await open();
  const initial = await reader.loadSnapshot();
  db.exec("UPDATE records SET source_id = CAST(x'ff' AS TEXT)");
  assert.deepEqual(await reader.loadSnapshot(), initial);
  db.exec("UPDATE store_meta SET value = 'new-revision' WHERE key = 'content_revision'");
  assert.deepEqual(await reader.loadSnapshot(), invalid);
  assert.deepEqual(await reader.loadRecordsSnapshot(), invalid);
  assert.deepEqual(await reader.loadArtifactsSnapshot(), invalid);
  await assert.rejects(open(), { message: 'the Agent Data index could not be loaded' });
});
