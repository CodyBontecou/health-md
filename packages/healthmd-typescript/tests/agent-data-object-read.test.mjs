import assert from 'node:assert/strict';
import test from 'node:test';
import { openAgentDataObjectRead, scanAgentDataObjects } from '../dist/desktop/internal/agent-data-object-read.mjs';

const all = { type: 'all_available' };
const grant = { schema: 'healthmd.agent_data_grant', schema_version: 1, metrics: all, sources: all,
  dates: all, times: all, detail_levels: ['common', 'lossless'], bulk_download: true };
const daily = Buffer.from('{"schema":"healthmd.health_data","schema_version":18446744073709551615,"date":"2026-03-15","activity":{"steps":21}}');
const invalid = { status: 'failure', reason: 'index_invalid' };
const changed = { status: 'failure', reason: 'source_changed' };

function remote(entries) {
  const items = new Map(entries);
  const counts = { list: 0, head: 0, get: 0, close: 0 };
  const oversized = 67_108_865n;
  return { items, counts, store: {
    prefix: 'scope/',
    async *listPages() {
      counts.list++;
      yield [...items].map(([key, row]) => ({
        key, size: row === undefined ? oversized : BigInt(row.bytes.length), modifiedNanos: row?.revision ?? 0n,
      }));
    },
    async head(key) {
      counts.head++;
      return BigInt(items.get('scope/' + key).bytes.length);
    },
    async get(key) {
      counts.get++;
      return Buffer.from(items.get('scope/' + key).bytes);
    },
    close() { counts.close++; },
  } };
}

function open(store, publish, access = grant) {
  return openAgentDataObjectRead(store, JSON.stringify(access), async () => ({ publish }));
}

test('object index filters prefix, classifies size and duplicates, and retains exact unsigned versions', async () => {
  const file = { bytes: daily, revision: 1n };
  const { store, counts } = remote([['scope/z.JSON', file], ['scope/oversized.json', undefined],
    ['scope/not.txt', file], ['foreign.json', file], ['scope/a.json', file]]);
  let index;
  const reader = await open(store, candidate => { index = candidate; });
  assert.equal(counts.get, 2);
  assert.equal(index.artifacts[0].relative_path, 'a.json');
  assert.equal(index.ignored_file_count, 1);
  assert.equal(index.invalid_artifact_count, 1);
  assert.equal(index.records[0].source_schema_version, (1n << 64n) - 1n);
  const [listed] = (await reader.loadArtifactsSnapshot()).artifacts;
  assert.equal(listed.schemasRaw[0].schemaVersionRaw, '18446744073709551615');
  await assert.rejects(scanAgentDataObjects(remote([['scope/' + 'z'.repeat(4097) + '.json', file]]).store),
    /exceeds the supported bound/u);
  reader.close();
  assert.equal(counts.close, 1);
});

test('object reads coalesce verification and clear cached bytes only after publishing a new revision', async () => {
  const { store, items, counts } = remote([['scope/a.json', { bytes: daily, revision: 1n }]]);
  let fail = false;
  const reader = await open(store, () => { if (fail) throw Error('synthetic publish failure'); });
  const before = await reader.loadArtifactsSnapshot();
  const token = before.artifacts[0].capability;
  const [one, two] = await Promise.all([
    reader.readVerifiedArtifact(token),
    reader.readVerifiedArtifactChunk(token, 0n, 4),
  ]);
  assert.deepEqual(one.bytes, daily);
  assert.deepEqual(two.bytes, daily.subarray(0, 4));
  one.bytes.fill(0);
  assert.equal(counts.head, 1);
  assert.deepEqual((await reader.readVerifiedArtifact(token)).bytes, daily);

  const altered = Buffer.from(daily);
  altered[altered.indexOf(Buffer.from('21'))] = 0x39;
  items.set('scope/a.json', { bytes: altered, revision: 2n });
  fail = true;
  assert.deepEqual(await reader.loadArtifactsSnapshot(), invalid);
  assert.deepEqual((await reader.readVerifiedArtifact(token)).bytes, daily);
  fail = false;
  const after = await reader.loadArtifactsSnapshot();
  assert.notEqual(after.indexRevision, before.indexRevision);
  assert.deepEqual(await reader.readVerifiedArtifact(token), changed);
  assert.deepEqual((await reader.readVerifiedArtifact(after.artifacts[0].capability)).bytes, altered);
  reader.close();
  assert.deepEqual(await reader.readVerifiedArtifact(after.artifacts[0].capability), invalid);
});

test('malformed grant and listing drift refuse admission and close the object transport', async () => {
  const { store, counts } = remote([['scope/a.json', { bytes: daily, revision: 1n }]]);
  await assert.rejects(open(store, () => assert.fail('must not publish'), {}), /grant is invalid/u);
  assert.deepEqual(counts, { list: 0, head: 0, get: 0, close: 1 });

  const moving = remote([['scope/a.json', { bytes: daily, revision: 1n }]]);
  const originalGet = moving.store.get;
  moving.store.get = async key => {
    const bytes = await originalGet(key);
    moving.items.set('scope/a.json', { bytes: daily, revision: 2n });
    return bytes;
  };
  await assert.rejects(open(moving.store, () => assert.fail('must not publish')), /changed during indexing/u);
  assert.equal(moving.counts.close, 1);
});
