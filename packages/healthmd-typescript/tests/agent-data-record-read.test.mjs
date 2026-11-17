import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_RECORD_READ_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataRecordRead } = await import(moduleURL('operations/agent-data-record-read.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const root = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
function fixture(name, hash) { const b = readFileSync(new URL(name, root)); assert.equal(createHash('sha256').update(b).digest('hex'), hash); return b; }
const corpus = JSON.parse(fixture('record-read-rust-v1.json', '3ba3e414dc8726ec7e2cbd9bdb45082eda318a1cbec440704c3bd1485e758cd8'));
const boundaries = JSON.parse(fixture('record-read-boundaries-rust-v1.json', '906d44e996c30ea0fb5a8201382f314eca43d83fa99589bf38e6e8608d52c788'));
const raw = JSON.parse(fixture('record-read-raw-v1.json', 'ca815a9efad230141e2527cd900e70666d4390d04541ee1bf4f4c1862c36b362'));
const original = fixture('record-read-selected-artifact-v1.json', '308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9');
const originalId = createHash('sha256').update(original).digest('hex');
const recordId = '63d6b1d389f69b49af427ffe48b3a593419048dce08358706afd0a98505e5e6a';
const page = { maxItems: 250, maxBytes: 262144, offset: 0n };
const encoder = new TextEncoder();
function source(grant = corpus.cases.find(c => c.case_id === 'steps-only').grant_json_utf8) {
  const handles = new Map(), calls = { grant: 0, snapshot: 0, payload: 0 };
  const rows = raw.tables.records.rows.map(v => Object.fromEntries(raw.tables.records.columns.map((k, i) => [k, v[i]])));
  const snapshot = { status: 'success', schema: 'healthmd.native_agent_data_records_snapshot', schemaVersion: 1, backing: 'database', indexRevision: raw.tables.store_meta.rows.find(r => r[0] === 'content_revision')[1],
    records: rows.map(r => ({ metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level, ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time, recordId: r.record_id, artifactId: r.artifact_id, locatorType: r.locator_type, locatorValue: r.locator_value, sourceSchema: r.source_schema, sourceSchemaVersion: r.source_schema_version === null ? null : String(r.source_schema_version), captureStatus: r.capture_status })),
    artifacts: raw.tables.artifacts.rows.map(v => { const a = Object.fromEntries(raw.tables.artifacts.columns.map((k, i) => [k, v[i]])), capability = Object.freeze({}); handles.set(capability, a.artifact_id); return { artifactId: a.artifact_id, byteCount: String(a.byte_count), capability }; }) };
  return { calls, snapshot, handles, async loadGrant() { calls.grant++; return { status: 'success', grantJson: grant }; }, async loadRecordsSnapshot() { calls.snapshot++; return snapshot; },
    async readVerifiedArtifact(handle) { calls.payload++; assert.equal(handles.get(handle), originalId); return { status: 'success', bytes: new Uint8Array(original) }; } };
}
function hash(fault) {
  const slots = new Map(), calls = { create: 0, update: 0, finish: 0, discard: 0, bytes: 0, lengths: [] };
  return { calls, slots, async create() { calls.create++; if (fault === 'create') throw Error('private secret'); const h = Object.freeze({}); slots.set(h, createHash('sha256')); return h; },
    async update(h, bytes) { calls.update++; calls.lengths.push(bytes.length); assert.ok(bytes.length <= 65536); assert.ok(slots.has(h)); if (fault === 'update') throw Error('private secret'); calls.bytes += bytes.length; slots.get(h).update(bytes); bytes.fill(0); },
    async finish(h) { calls.finish++; assert.ok(slots.has(h)); if (fault === 'finish') throw Error('private secret'); if (fault === 'malformed') return 'NOT-A-DIGEST'; const digest = slots.get(h).digest('hex'); slots.delete(h); return digest; },
    async discard(h) { calls.discard++; slots.delete(h); if (fault === 'discard') throw Error('discard secret'); },
  };
}
async function canonical(value) { const parts = []; await losslessJson.writeCanonical(value, { async write(bytes) { parts.push(Buffer.from(bytes)); } }, async () => {}); return Buffer.concat(parts).toString(); }
async function ast(value) { const bytes = encoder.encode(JSON.stringify(value)); const r = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} }); assert.ok(r.ok); return r.value; }
const object = values => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
async function response(r) { assert.equal(r.nextOffset, null); return canonical(object({ schema: await ast('healthmd.agent_query_response'), schema_version: await ast(1), operation: await ast('record_read'), items: { kind: 'array', items: r.items }, next_cursor: { kind: 'null' }, receipt: await ast({ index_revision: r.indexRevision, returned_items: r.items.length, source_kind: 'database', policy_enforced: true }) })); }
for (const row of [...corpus.cases, ...boundaries.cases]) test(`actual Rust record_read ${row.case_id}: exact chunk/error and native hash frontier`, async () => {
  const p = source(row.grant_json_utf8), sha = hash(), context = await openAgentDataRecordRead(p, sha);
  const args = JSON.parse(row.requests_ndjson_utf8.trim().split('\n').at(-1)).params.arguments;
  const expected = JSON.parse(row.stdout_utf8.trim().split('\n').at(-1)).result;
  let actual;
  try { actual = await response(await context.recordRead({ ...page, ...(args.page ? { maxItems: args.page.max_items, maxBytes: args.page.max_bytes } : {}) }, args.record_id)); }
  catch (e) { assert.equal(expected.isError, true); actual = JSON.stringify({ error: e.code, message: e.message }); }
  assert.equal(actual, expected.content[0].text);
  const denied = row.case_id === 'empty' || row.case_id.endsWith('absent-id'), badPage = row.case_id.endsWith('2048');
  assert.deepEqual(p.calls, { grant: 1, snapshot: 2, payload: denied ? 0 : 1 });
  assert.equal(sha.calls.create, denied || badPage ? 0 : 1);
  assert.equal(sha.calls.bytes, denied || badPage ? 0 : 5);
  assert.equal(sha.calls.finish, denied || badPage ? 0 : 1); assert.equal(sha.slots.size, 0);
});

test('partial offset and offset==total retain full-value SHA, accurate continuation and unpadded URL-safe bytes', async () => {
  const p = source(), sha = hash(), context = await openAgentDataRecordRead(p, sha);
  for (const [offset, budget, data, next] of [[1n, 2052, 'MjM0', 4n], [4n, 2049, 'NQ', null], [5n, 2056, '', null]]) {
    const r = await context.recordRead({ ...page, offset, maxBytes: budget }, recordId), item = JSON.parse(await canonical(r.items[0]));
    assert.equal(item.data, data); assert.equal(r.nextOffset, next); assert.equal(item.complete, next === null);
    assert.equal(item.sha256, createHash('sha256').update('12345').digest('hex'));
    assert.equal(item.total_byte_count, 5); assert.notEqual(item.sha256, originalId);
  }
  assert.equal(sha.calls.bytes, 15); assert.equal(sha.calls.finish, 3);
  const before = sha.calls.create;
  await assert.rejects(context.recordRead({ ...page, offset: 6n }, recordId), e => e.code === 'healthmd_agent_page_too_small');
  assert.equal(sha.calls.create, before);
});

test('first matching duplicate ID is authorized once, with no payload/hash on denial', async () => {
  const p = source(), selected = p.snapshot.records.find(r => r.recordId === recordId);
  const denied = { ...selected, metricIdsJson: '["denied"]' };
  p.snapshot.records = [denied, selected]; const sha = hash(), c = await openAgentDataRecordRead(p, sha);
  await assert.rejects(c.recordRead(page, recordId), e => e.code === 'healthmd_agent_record_unavailable');
  assert.equal(p.calls.payload, 0); assert.equal(sha.calls.create, 0);
});

test('native SHA faults are fixed errors and discard unfinished slots without masking the primary failure', async () => {
  for (const fault of ['create', 'update', 'finish', 'malformed']) {
    const p = source(), sha = hash(fault), context = await openAgentDataRecordRead(p, sha);
    await assert.rejects(context.recordRead(page, recordId), e => e.code === 'healthmd_agent_query_failed' && e.message === 'The Agent Data store could not complete the bounded read.');
    assert.equal(sha.slots.size, 0); assert.equal(sha.calls.discard, ['update', 'finish', 'malformed'].includes(fault) ? 1 : 0);
  }
  const p = source(), sha = hash('update'); sha.discard = async h => { sha.slots.delete(h); throw Error('secondary private'); };
  const c = await openAgentDataRecordRead(p, sha);
  await assert.rejects(c.recordRead(page, recordId), e => e.code === 'healthmd_agent_query_failed' && !e.message.includes('private')); assert.equal(sha.slots.size, 0);
  const malformed = hash('malformed');
  malformed.discard = async h => { malformed.calls.discard++; malformed.slots.delete(h); throw Error('secondary private'); };
  const malformedContext = await openAgentDataRecordRead(source(), malformed);
  await assert.rejects(malformedContext.recordRead(page, recordId), e => e.code === 'healthmd_agent_query_failed' && e.message === 'The Agent Data store could not complete the bounded read.');
  assert.equal(malformed.calls.discard, 1); assert.equal(malformed.slots.size, 0);
});

test('whole canonical value hashing stays chunked and cannot mutate the captured output window', async () => {
  const value = 'synthetic-' + '😀\n'.repeat(20000), encoded = Buffer.from(JSON.stringify(value));
  const p = source(), sha = hash(), id = createHash('sha256').update(encoded).digest('hex');
  const selected = p.snapshot.records.find(r => r.recordId === recordId); selected.artifactId = id; selected.locatorValue = '';
  const capability = Object.freeze({}); p.snapshot.artifacts = [{ artifactId: id, byteCount: String(encoded.length), capability }];
  p.readVerifiedArtifact = async h => { assert.equal(h, capability); p.calls.payload++; return { status: 'success', bytes: new Uint8Array(encoded) }; };
  const c = await openAgentDataRecordRead(p, sha), result = await c.recordRead({ ...page, maxBytes: 2056 }, recordId);
  const item = JSON.parse(await canonical(result.items[0]));
  assert.equal(item.data, encoded.subarray(0, 6).toString('base64url'));
  assert.equal(item.sha256, createHash('sha256').update(encoded).digest('hex'));
  assert.equal(sha.calls.bytes, encoded.length); assert.ok(sha.calls.update > 1); assert.ok(sha.calls.lengths.every(n => n <= 65536));
  assert.equal(result.nextOffset, 6n); assert.equal(sha.slots.size, 0);
});

test('page/id validation uses closed data before native snapshot and payload work', async () => {
  const p = source(), sha = hash(), c = await openAgentDataRecordRead(p, sha); let getters = 0;
  const bad = { ...page }; Object.defineProperty(bad, 'maxBytes', { enumerable: true, get() { getters++; return 1; } });
  await assert.rejects(c.recordRead(bad, recordId), e => e.code === 'query_arguments');
  await assert.rejects(c.recordRead(page, 'INVALID'), e => e.code === 'query_arguments');
  assert.equal(getters, 0); assert.deepEqual(p.calls, { grant: 1, snapshot: 1, payload: 0 }); assert.equal(sha.calls.create, 0);
});
