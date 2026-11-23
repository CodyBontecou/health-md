import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openAgentDataDirectoryBytes } from '../dist/desktop/internal/agent-data-directory-bytes.mjs';
import { openAgentDataDirectoryCache, openAgentDataDirectoryIndex } from '../dist/desktop/internal/agent-data-directory-cache.mjs';
import { serializeAgentDataDirectoryIndex } from '../dist/desktop/internal/agent-data-directory-index.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const changed = { status: 'failure', reason: 'source_changed' };
const day = steps => JSON.stringify({ schema: 'healthmd.health_data', schema_version: 8,
  date: '2026-03-15', activity: { steps } });

async function fixture(t) {
  const scope = await mkdtemp(join(await realpath(tmpdir()), 'hm-directory-read-'));
  t.after(() => rm(scope, { recursive: true, force: true }));
  const root = join(scope, 'exports');
  await mkdir(root);
  return { root, scope, source: await lstat(root, { bigint: true }) };
}

async function artifact(root, path, bytes) {
  await writeFile(join(root, path), bytes);
  return { relative_path: path, artifact_id: digest(bytes), byte_count: BigInt(bytes.length) };
}

test('directory windows verify every byte and preserve exact out-of-range results', async t => {
  const { root, source } = await fixture(t);
  const bytes = Buffer.alloc(150_000);
  for (let at = 0; at < bytes.length; at++) bytes[at] = at % 251;
  const entry = await artifact(root, 'data.ndjson', bytes);
  const reader = openAgentDataDirectoryBytes(root, source);
  assert.deepEqual(await reader.whole(entry), { status: 'success', bytes });
  assert.deepEqual(await reader.chunk(entry, 65_532n, 20), {
    status: 'success', bytes: bytes.subarray(65_532, 65_552), totalByteCount: '150000',
  });
  assert.deepEqual(await reader.chunk(entry, 150_000n, 20), {
    status: 'success', bytes: Buffer.alloc(0), totalByteCount: '150000',
  });
  assert.deepEqual(await reader.chunk(entry, 150_001n, 20), { status: 'failure', reason: 'cursor_invalid' });
  bytes[149_999] ^= 1;
  await writeFile(join(root, entry.relative_path), bytes);
  assert.deepEqual(await reader.chunk(entry, 0n, 1), changed);
  assert.deepEqual(await reader.whole(entry), changed);
});

test('directory line reads handle split CRLF and reject an oversized unselected line', async t => {
  const { root, source } = await fixture(t);
  const reader = openAgentDataDirectoryBytes(root, source);
  const prefix = Buffer.alloc(65_533, 97);
  const entry = await artifact(root, 'records.ndjson', Buffer.concat([prefix, Buffer.from('\r\nline two\r\nlast')]));
  assert.deepEqual((await reader.line(entry, 2n)).bytes, Buffer.from('line two'));
  assert.deepEqual((await reader.line(entry, 3n)).bytes, Buffer.from('last'));
  assert.deepEqual(await reader.line(entry, 4n), changed);
  const oversized = Buffer.concat([Buffer.from('first\n'), Buffer.alloc(2_097_152, 97), Buffer.from('\n')]);
  assert.deepEqual(await reader.line(await artifact(root, 'oversized.ndjson', oversized), 1n), changed);
});

test('directory reads reject file aliases, out-of-tree paths and replaced roots', async t => {
  const { root, scope, source } = await fixture(t);
  const bytes = Buffer.from(day(21));
  const entry = await artifact(root, 'day.json', bytes);
  const reader = openAgentDataDirectoryBytes(root, source);
  const outside = join(scope, 'outside.json');
  await writeFile(outside, bytes);
  await rm(join(root, entry.relative_path));
  await symlink(outside, join(root, entry.relative_path));
  assert.deepEqual(await reader.whole(entry), changed);
  assert.deepEqual(await reader.whole({ ...entry, relative_path: '../outside.json' }), changed);
  await rename(root, join(scope, 'old'));
  await mkdir(root);
  await writeFile(join(root, entry.relative_path), bytes);
  assert.deepEqual(await reader.whole(entry), changed);
});

test('revision cache publishes atomically before exposing a coalesced refresh', async t => {
  const { root, scope, source } = await fixture(t);
  const file = join(root, 'day.json');
  await writeFile(file, day(21));
  const cacheDir = join(scope, 'private');
  const target = join(cacheDir, 'v1.json');
  const cache = await openAgentDataDirectoryCache(root, target);
  let publishes = 0;
  let rejectPublish = false;
  const index = await openAgentDataDirectoryIndex(root, source, {
    async publish(candidate) {
      publishes++;
      if (rejectPublish) throw Error('synthetic commit failure');
      await cache.publish(candidate);
    },
  });
  const initial = await index.snapshot();
  const initialBytes = await readFile(target, 'utf8');
  assert.equal(initialBytes, serializeAgentDataDirectoryIndex(initial) + '\n');
  rejectPublish = true;
  await writeFile(file, day(220));
  await assert.rejects(index.snapshot(), { message: 'synthetic commit failure' });
  assert.equal(await readFile(target, 'utf8'), initialBytes);
  rejectPublish = false;
  const [one, two] = await Promise.all([index.snapshot(), index.snapshot()]);
  assert.equal(one, two);
  assert.equal(publishes, 3);
  assert.notEqual(one.index_revision, initial.index_revision);
  assert.equal(await readFile(target, 'utf8'), serializeAgentDataDirectoryIndex(one) + '\n');
  assert.deepEqual(await readdir(cacheDir), ['v1.json']);
  if (process.platform !== 'win32') {
    assert.equal((await stat(cacheDir)).mode & 0o777, 0o700);
    assert.equal((await stat(target)).mode & 0o777, 0o600);
  }
});

test('invalid cache targets leave the export tree and an existing cache intact', async t => {
  const { root, scope } = await fixture(t);
  const internal = join(root, 'new', 'v1.json');
  await assert.rejects(openAgentDataDirectoryCache(root, internal),
    { message: 'the Agent Data index must be stored outside the export directory' });
  assert.deepEqual(await readdir(root), []);
  const cache = join(scope, 'v1.json');
  await writeFile(cache, 'incumbent\n');
  const publisher = await openAgentDataDirectoryCache(root, cache);
  const bad = {};
  bad.circular = bad;
  await assert.rejects(publisher.publish(bad), { message: 'the Agent Data index could not be encoded' });
  assert.equal(await readFile(cache, 'utf8'), 'incumbent\n');
  assert.deepEqual((await readdir(scope)).sort(), ['exports', 'v1.json']);
});

test('directory capabilities bind grant, artifact generation and session lifetime', async t => {
  const { root, source } = await fixture(t);
  const { openAgentDataDirectoryRead } = await import('../dist/desktop/internal/agent-data-directory-read.mjs');
  const line = '{"kind":"record","record":{"wireType":"steps","start_date":"2026-03-15T12:00:00Z","value":21}}';
  const raw = [
    '{"kind":"header","header":{"schema":"healthmd.raw-snapshot","version":1,"snapshotId":"synthetic"}}',
    line,
    '{"kind":"manifest","manifest":{"schema":"healthmd.raw-snapshot.manifest","version":1,"status":"COMPLETE","snapshotId":"synthetic","recordCount":1}}',
  ].join('\n');
  await writeFile(join(root, 'raw.ndjson'), raw);
  await writeFile(join(root, 'day.json'), day(10));
  const all = { type: 'all_available' };
  const grant = JSON.stringify({ schema: 'healthmd.agent_data_grant', schema_version: 1,
    metrics: { type: 'explicit', metric_ids: ['healthmd.raw-snapshot#wire:steps'] }, sources: all, dates: all, times: all,
    detail_levels: ['common', 'lossless'], bulk_download: true });
  const cache = { async publish() {} };
  const session = await openAgentDataDirectoryRead(root, source, grant, async () => cache);
  const foreign = await openAgentDataDirectoryRead(root, source, grant, async () => cache);
  const snapshot = await session.loadRecordsSnapshot();
  const row = snapshot.records.find(record => record.locatorType === 'ndjson_line');
  const allowed = snapshot.artifacts.find(entry => entry.artifactId === row.artifactId).capability;
  const denied = snapshot.artifacts.find(entry => entry.artifactId !== row.artifactId).capability;
  const invalid = { status: 'failure', reason: 'index_invalid' };
  assert.deepEqual(await session.readVerifiedArtifact(denied), invalid);
  assert.deepEqual(await session.readVerifiedArtifactChunk(allowed, 0n, 8), invalid);
  assert.deepEqual((await session.readVerifiedNdjsonRecord(allowed, row.lineCapability)).bytes, Buffer.from(line));
  assert.deepEqual(await foreign.readVerifiedNdjsonRecord(allowed, row.lineCapability), invalid);
  const next = await session.loadRecordsSnapshot();
  const nextToken = next.artifacts.find(entry => entry.artifactId === row.artifactId).capability;
  assert.deepEqual(await session.readVerifiedNdjsonRecord(nextToken, row.lineCapability), invalid);
  session.close();
  assert.deepEqual(await session.readVerifiedNdjsonRecord(allowed, row.lineCapability), invalid);
});
