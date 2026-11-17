import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_RECORD_READ_CURSOR_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataRecordReadCursor } = await import(moduleURL('operations/agent-data-record-read-cursor.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const root = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
function fixture(name, sha) { const b = readFileSync(new URL(name, root)); assert.equal(createHash('sha256').update(b).digest('hex'), sha); return JSON.parse(b); }
const corpus = fixture('record-read-cursor-rust-v1.json', '9c68e9c91572b4627ce59e2a9039926668bca50c3241728a9300a57f2c2e2c86');
const raw = fixture('record-read-raw-v1.json', 'ca815a9efad230141e2527cd900e70666d4390d04541ee1bf4f4c1862c36b362');
const reference = fixture('record-read-rust-v1.json', '3ba3e414dc8726ec7e2cbd9bdb45082eda318a1cbec440704c3bd1485e758cd8').cases.find(c => c.case_id === 'steps-only');
const grant = reference.grant_json_utf8;
const original = readFileSync(new URL('record-read-selected-artifact-v1.json', root));
const originalId = createHash('sha256').update(original).digest('hex');
assert.equal(originalId, '308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9');
const recordId = JSON.parse(reference.requests_ndjson_utf8.trim().split('\n').at(-1)).params.arguments.record_id;
const originalChunk = JSON.parse(JSON.parse(reference.stdout_utf8.trim().split('\n').at(-1)).result.content[0].text).items[0];
const rows = raw.tables.records.rows.map(row => Object.fromEntries(raw.tables.records.columns.map((key, at) => [key, row[at]])));
const revision = raw.tables.store_meta.rows.find(row => row[0] === 'content_revision')[1];
const artifacts = raw.tables.artifacts.rows.map(row => Object.fromEntries(raw.tables.artifacts.columns.map((key, at) => [key, row[at]])));
const page = { maxItems: 1, maxBytes: 2052, cursor: null };
const actualCursor = JSON.parse(corpus.actual.pages[0].response.result.content[0].text).next_cursor;
function ports() {
  const calls = { grant: 0, snapshot: 0, payload: 0, bytes: 0, shaCreate: 0, shaUpdate: 0, shaFinish: 0, shaDiscard: 0, shaBytes: 0, macCreate: 0, macSign: 0, macVerify: 0, macClose: 0, macSignedBytes: 0, macVerifiedBytes: 0 };
  const trace = [], identities = new Map(), liveHashes = new Map(), liveMacs = new Set(), reads = [], fingerprintBytes = [];
  const key = Buffer.alloc(32, 7), macBytes = b => createHmac('sha256', key).update(b).digest();
  let currentRevision = revision;
  const source = {
    async loadGrant() { calls.grant++; trace.push('grant'); return { status: 'success', grantJson: grant }; },
    async loadRecordsSnapshot() {
      calls.snapshot++; trace.push('snapshot'); const generation = calls.snapshot; identities.clear();
      return { status: 'success', schema: 'healthmd.native_agent_data_records_snapshot', schemaVersion: 1, backing: 'database', indexRevision: currentRevision,
        records: rows.map(r => ({ metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level, ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time,
          recordId: r.record_id, artifactId: r.artifact_id, locatorType: r.locator_type, locatorValue: r.locator_value, sourceSchema: r.source_schema, sourceSchemaVersion: r.source_schema_version === null ? null : String(r.source_schema_version), captureStatus: r.capture_status })),
        artifacts: artifacts.map(a => { const capability = Object.freeze(Object.create(null)); identities.set(capability, { generation, id: a.artifact_id }); return { artifactId: a.artifact_id, byteCount: String(a.byte_count), capability }; }),
      };
    },
    async readVerifiedArtifact(capability) {
      const held = identities.get(capability); assert.ok(held, 'only SAME snapshot generation capabilities can read'); assert.equal(held.generation, calls.snapshot);
      assert.equal(held.id, originalId); const bytes = original; calls.payload++; calls.bytes += bytes.length; reads.push({ id: held.id, bytes: bytes.length, generation: held.generation }); trace.push('payload');
      return { status: 'success', bytes: new Uint8Array(bytes) };
    },
  };
  const sha = {
    async create() { calls.shaCreate++; trace.push('sha'); const h = {}; liveHashes.set(h, { hash: createHash('sha256'), chunks: [] }); return h; },
    async update(h, b) { calls.shaUpdate++; assert.ok(b instanceof Uint8Array && b.length <= 65536); const state = liveHashes.get(h); assert.ok(state); state.hash.update(b); state.chunks.push(Buffer.from(b)); calls.shaBytes += b.length; },
    async finish(h) { calls.shaFinish++; const state = liveHashes.get(h); assert.ok(state); liveHashes.delete(h); fingerprintBytes.push(Buffer.concat(state.chunks)); return state.hash.digest('hex'); },
    async discard(h) { calls.shaDiscard++; liveHashes.delete(h); },
  };
  const mac = {
    async create() { calls.macCreate++; trace.push('mac.create'); const h = {}; liveMacs.add(h); return h; },
    async sign(h, b) { assert.ok(liveMacs.has(h)); calls.macSign++; calls.macSignedBytes += b.length; trace.push('mac.sign'); return new Uint8Array(macBytes(b)); },
    async verify(h, b, sig) { assert.ok(liveMacs.has(h)); calls.macVerify++; calls.macVerifiedBytes += b.length; trace.push('mac.verify'); return sig.length === 32 && timingSafeEqual(macBytes(b), sig); },
    async close(h) { calls.macClose++; liveMacs.delete(h); },
  };
  return { source, sha, mac, calls, trace, reads, liveHashes, liveMacs, fingerprintBytes, setRevision(value) { currentRevision = value; }, signOffset(offset) { const payload = JSON.parse(Buffer.from(actualCursor.split('.')[0], 'base64url')); const b = Buffer.from(JSON.stringify({ ...payload, offset })); return b.toString('base64url') + '.' + macBytes(b).toString('base64url'); } };
}
async function ast(value) { const b = Buffer.from(JSON.stringify(value)); const parsed = await losslessJson.parse(b, { maximumBytes: b.length, yieldToHost: async () => {} }); assert.ok(parsed.ok); return parsed.value; }
async function response(result) {
  const values = { schema: await ast('healthmd.agent_query_response'), schema_version: await ast(1), operation: await ast('record_read'), items: { kind: 'array', items: result.items }, next_cursor: await ast(result.nextCursor), receipt: await ast({ index_revision: result.indexRevision, returned_items: result.items.length, source_kind: 'database', policy_enforced: true }) };
  const chunks = []; await losslessJson.writeCanonical({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) }, { async write(b) { chunks.push(Buffer.from(b)); } }, async () => {}); return Buffer.concat(chunks).toString();
}
const queryError = code => e => e.phase === 'query' && e.code === code;

test('actual Rust partial record_read3+2 twice: exact original grant/pages/full-value SHA and native frontiers', async () => {
  for (let replay = 0; replay < 2; replay++) {
    const p = ports(), context = await openAgentDataRecordReadCursor(p.source, p.sha, p.mac);
    assert.deepEqual(p.trace, ['grant', 'snapshot', 'mac.create']);
    const owned = { ...page }, pending = context.recordRead(owned, recordId); owned.maxItems = 2; owned.maxBytes = 1;
    const first = await pending;
    assert.equal(first.nextOffset, 3n); assert.equal(first.nextCursor, actualCursor);
    const firstText = await response(first); assert.equal(firstText, corpus.actual.pages[0].response.result.content[0].text);
    assert.equal(p.calls.snapshot, 2); assert.equal(p.calls.payload, 1); assert.equal(p.calls.bytes, 163);
    const second = await context.recordRead({ ...page, cursor: first.nextCursor }, recordId);
    assert.equal(second.nextOffset, null); assert.equal(second.nextCursor, null);
    const secondText = await response(second); assert.equal(secondText, corpus.actual.pages[1].response.result.content[0].text);
    const chunks = [firstText, secondText].map(text => JSON.parse(text).items[0]);
    assert.deepEqual(chunks.map(c => [c.offset, c.byte_count, c.complete]), [[0, 3, false], [3, 2, true]]);
    assert.deepEqual(Buffer.concat(chunks.map(c => Buffer.from(c.data, 'base64url'))), Buffer.from(originalChunk.data, 'base64url'));
    assert.equal(originalChunk.sha256, '5994471abb01112afcc18159f6cc74b4f511b99806da59b3caf5a9c173cacfc5');
    assert.deepEqual(chunks.map(c => c.sha256), [originalChunk.sha256, originalChunk.sha256]);
    assert.deepEqual(p.reads.map(r => [r.bytes, r.generation]), [[163, 2], [163, 3]]);
    assert.deepEqual(p.fingerprintBytes.map(b => b.length), [225, 5, 225, 5]);
    for (const index of [0, 2]) { const b = p.fingerprintBytes[index]; assert.equal(b.toString(), corpus.actual.inspection.source_derived_fingerprint_input_utf8); assert.equal(createHash('sha256').update(b).digest('hex'), corpus.actual.inspection.observed_fingerprint); }
    for (const index of [1, 3]) assert.equal(p.fingerprintBytes[index].toString(), '12345');
    await context.close(); await context.close();
    assert.deepEqual(p.calls, { grant: 1, snapshot: 3, payload: 2, bytes: 326, shaCreate: 4, shaUpdate: 4, shaFinish: 4, shaDiscard: 0, shaBytes: 460, macCreate: 1, macSign: 1, macVerify: 1, macClose: 1, macSignedBytes: 195, macVerifiedBytes: 195 });
    assert.equal(p.liveHashes.size, 0); assert.equal(p.liveMacs.size, 0);
  }
});

test('authenticated offset past value reads body then page_too_small BEFORE full-value SHA; equality is empty complete', async () => {
  const p = ports(), ctx = await openAgentDataRecordReadCursor(p.source, p.sha, p.mac);
  await assert.rejects(ctx.recordRead({ ...page, cursor: p.signOffset(6) }, recordId), queryError('healthmd_agent_page_too_small'));
  assert.equal(p.calls.payload, 1); assert.equal(p.calls.bytes, 163);
  assert.equal(p.calls.shaCreate, 1); assert.equal(p.calls.shaBytes, 225); assert.equal(p.calls.macSign, 0);
  const end = await ctx.recordRead({ ...page, cursor: p.signOffset(5) }, recordId), item = JSON.parse(await response(end)).items[0];
  assert.equal(end.nextCursor, null); assert.equal(end.nextOffset, null);
  assert.deepEqual([item.offset, item.byte_count, item.total_byte_count, item.complete, item.data, item.sha256], [5, 0, 5, true, '', originalChunk.sha256]);
  assert.equal(p.calls.payload, 2); assert.equal(p.calls.shaCreate, 3); assert.equal(p.calls.shaBytes, 455);
  await ctx.close();
});

test('public page/id validation and cursor/index failures precede body; failed admission creates no MAC key', async () => {
  const p = ports(), ctx = await openAgentDataRecordReadCursor(p.source, p.sha, p.mac), before = p.calls.snapshot;
  for (const [bounds, id] of [[{ ...page, maxItems: 0 }, recordId], [page, recordId.toUpperCase()], [page, 'bad']]) await assert.rejects(ctx.recordRead(bounds, id), e => e.code === 'query_arguments' && e.message === 'invalid agent data record read query');
  assert.equal(p.calls.snapshot, before);
  await assert.rejects(ctx.recordRead({ ...page, cursor: 'bad' }, recordId), queryError('healthmd_agent_cursor_invalid')); assert.equal(p.calls.payload, 0);
  await assert.rejects(ctx.recordRead({ ...page, maxBytes: 2056, cursor: actualCursor }, recordId), queryError('healthmd_agent_cursor_stale')); assert.equal(p.calls.payload, 0);
  p.setRevision('new-revision'); await assert.rejects(ctx.recordRead({ ...page, cursor: actualCursor }, recordId), queryError('healthmd_agent_cursor_stale')); assert.equal(p.calls.payload, 0);
  const verifies = p.calls.macVerify; p.source.loadRecordsSnapshot = async () => { throw Error('private'); };
  await assert.rejects(ctx.recordRead({ ...page, cursor: actualCursor }, recordId), queryError('healthmd_agent_index_failed')); assert.equal(p.calls.macVerify, verifies);
  await ctx.close(); await assert.rejects(ctx.recordRead(page, recordId), queryError('healthmd_agent_query_failed'));
  const early = ports(); early.source.loadRecordsSnapshot = async () => { throw Error('private'); };
  await assert.rejects(openAgentDataRecordReadCursor(early.source, early.sha, early.mac), e => e.phase === 'open'); assert.equal(early.calls.macCreate, 0);
});
