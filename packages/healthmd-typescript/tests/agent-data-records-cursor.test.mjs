import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_RECORDS_CURSOR_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataAllCommonRecordsCursor } = await import(moduleURL('operations/agent-data-records-cursor.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const root = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
function fixture(name, sha) { const b = readFileSync(new URL(name, root)); assert.equal(createHash('sha256').update(b).digest('hex'), sha); return JSON.parse(b); }
const corpus = fixture('records-cursor-rust-v1.json', 'f076dd1a9aef3815525a43e74a2c25196fcafc537d6ca7b4e82c283d3a1d593f');
const raw = fixture('records-expansion-raw-v1.json', '60a34ff57a8e59e45100253bc5f82107f67112b3c18c3145998d8fb0d403fdd0');
const grant = fixture('records-expansion-rust-v1.json', 'ec30587537376dbe4d31c06170c704796feeaf6b287193659acf7b3d1b36ef85').cases.find(c => c.case_id === 'all-common-full').grant_json_utf8;
const rows = raw.tables.records.rows.map(row => Object.fromEntries(raw.tables.records.columns.map((key, at) => [key, row[at]])));
const revision = raw.tables.store_meta.rows.find(row => row[0] === 'content_revision')[1];
const payloads = new Map(raw.artifact_payloads.map(a => { const b = readFileSync(new URL('records-expansion-payloads/' + a.artifact_id, root)); assert.equal(b.length, a.byte_count); assert.equal(createHash('sha256').update(b).digest('hex'), a.payload_sha256); return [a.artifact_id, b]; }));
const page = { maxItems: 2, maxBytes: 262144, cursor: null };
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
        artifacts: raw.artifact_payloads.map(a => { const capability = Object.freeze(Object.create(null)); identities.set(capability, { generation, id: a.artifact_id }); return { artifactId: a.artifact_id, byteCount: String(a.byte_count), capability }; }),
      };
    },
    async readVerifiedArtifact(capability) {
      const held = identities.get(capability); assert.ok(held, 'only SAME snapshot generation capabilities can read'); assert.equal(held.generation, calls.snapshot);
      const bytes = payloads.get(held.id); assert.ok(bytes); calls.payload++; calls.bytes += bytes.length; reads.push({ id: held.id, bytes: bytes.length, generation: held.generation }); trace.push('payload');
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
  return { source, sha, mac, calls, trace, reads, liveHashes, liveMacs, fingerprintBytes, setRevision(value) { currentRevision = value; } };
}
async function ast(value) { const b = Buffer.from(JSON.stringify(value)); const parsed = await losslessJson.parse(b, { maximumBytes: b.length, yieldToHost: async () => {} }); assert.ok(parsed.ok); return parsed.value; }
async function response(result) {
  const values = { schema: await ast('healthmd.agent_query_response'), schema_version: await ast(1), operation: await ast('records'), items: { kind: 'array', items: result.items }, next_cursor: await ast(result.nextCursor), receipt: await ast({ index_revision: result.indexRevision, returned_items: result.items.length, source_kind: 'database', policy_enforced: true }) };
  const chunks = []; await losslessJson.writeCanonical({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) }, { async write(b) { chunks.push(Buffer.from(b)); } }, async () => {}); return Buffer.concat(chunks).toString();
}
const queryError = code => e => e.phase === 'query' && e.code === code;

test('actual Rust records2+1 exact pages/cursor twice, SAME snapshot capability and native byte frontiers', async () => {
  for (let replay = 0; replay < 2; replay++) {
    const p = ports(), context = await openAgentDataAllCommonRecordsCursor(p.source, p.sha, p.mac);
    assert.deepEqual(p.trace, ['grant', 'snapshot', 'mac.create']);
    const owned = { ...page }, pending = context.records(owned); owned.maxItems = 1; owned.maxBytes = 1;
    const first = await pending;
    assert.equal(first.nextOffset, 2n); assert.equal(first.nextCursor, actualCursor); assert.equal(first.items.length, 2);
    assert.equal(await response(first), corpus.actual.pages[0].response.result.content[0].text);
    assert.equal(p.calls.snapshot, 2); assert.equal(p.calls.payload, 2); assert.equal(p.calls.bytes, 6867);
    assert.deepEqual(p.reads.map(r => [r.bytes, r.generation]), [[163, 2], [6704, 2]]);
    const second = await context.records({ ...page, cursor: first.nextCursor });
    assert.equal(second.nextOffset, null); assert.equal(second.nextCursor, null); assert.equal(second.items.length, 1);
    assert.equal(await response(second), corpus.actual.pages[1].response.result.content[0].text);
    assert.deepEqual(p.reads.map(r => [r.bytes, r.generation]), [[163, 2], [6704, 2], [246, 3]]);
    for (const b of p.fingerprintBytes) { assert.equal(b.length, 304); assert.equal(b.toString(), corpus.actual.inspection.source_derived_fingerprint_input_utf8); assert.equal(createHash('sha256').update(b).digest('hex'), corpus.actual.inspection.observed_fingerprint); }
    await context.close(); await context.close();
    assert.deepEqual(p.calls, { grant: 1, snapshot: 3, payload: 3, bytes: 7113, shaCreate: 2, shaUpdate: 2, shaFinish: 2, shaDiscard: 0, shaBytes: 608, macCreate: 1, macSign: 1, macVerify: 1, macClose: 1, macSignedBytes: 195, macVerifiedBytes: 195 });
    assert.equal(p.liveHashes.size, 0); assert.equal(p.liveMacs.size, 0);
  }
});

test('cursor/index/fingerprint failures precede payloads; validation and close preserve admission boundaries', async () => {
  const p = ports(), ctx = await openAgentDataAllCommonRecordsCursor(p.source, p.sha, p.mac);
  const before = p.calls.snapshot;
  await assert.rejects(ctx.records({ ...page, maxItems: 0 }), queryError('query_arguments')); assert.equal(p.calls.snapshot, before);
  await assert.rejects(ctx.records({ ...page, cursor: 'bad' }), queryError('healthmd_agent_cursor_invalid')); assert.equal(p.calls.payload, 0);
  await assert.rejects(ctx.records({ ...page, maxItems: 3, cursor: actualCursor }), queryError('healthmd_agent_cursor_stale')); assert.equal(p.calls.payload, 0);
  p.setRevision('new-revision'); await assert.rejects(ctx.records({ ...page, cursor: actualCursor }), queryError('healthmd_agent_cursor_stale')); assert.equal(p.calls.payload, 0);
  const verifyCalls = p.calls.macVerify; p.source.loadRecordsSnapshot = async () => { throw Error('private'); };
  await assert.rejects(ctx.records({ ...page, cursor: actualCursor }), queryError('healthmd_agent_index_failed')); assert.equal(p.calls.macVerify, verifyCalls);
  await ctx.close(); await assert.rejects(ctx.records(page), queryError('healthmd_agent_query_failed'));
  const early = ports(); early.source.loadRecordsSnapshot = async () => { throw Error('private'); };
  await assert.rejects(openAgentDataAllCommonRecordsCursor(early.source, early.sha, early.mac), e => e.phase === 'open'); assert.equal(early.calls.macCreate, 0);
  const hashFail = ports(), other = await openAgentDataAllCommonRecordsCursor(hashFail.source, hashFail.sha, hashFail.mac);
  hashFail.sha.create = async () => { throw Error('private'); };
  await assert.rejects(other.records({ ...page, cursor: actualCursor }), queryError('healthmd_agent_query_failed')); assert.equal(hashFail.calls.payload, 0); assert.equal(hashFail.calls.macVerify, 0); await other.close();
});
