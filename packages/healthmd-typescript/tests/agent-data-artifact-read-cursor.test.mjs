import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_ARTIFACT_READ_CURSOR_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataArtifactReadCursor } = await import(moduleURL('operations/agent-data-artifact-read-cursor.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const root = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
function fixture(name, sha) { const b = readFileSync(new URL(name, root)); assert.equal(createHash('sha256').update(b).digest('hex'), sha); return JSON.parse(b); }
const corpus = fixture('artifact-read-cursor-rust-v1.json', 'c662ccc70c067ba74a9e0384591305ba915cd820e225e06d596cdf8f73def21d');
const raw = fixture('artifacts-raw-v1.json', 'c5de78b86bdd90446f48158c286e46493f4d26c4d3b9d2721462baad0f43517a');
const original = fixture('artifacts-rust-v1.json', 'ce0d55b08a9a9ba37fb9269519164e79386d994380dc981e1e8524c0f5e95ef9');
const bulk = fixture('artifacts-bulk-read-rust-v1.json', '701768a79a24ec7c064d256c1c0f7f8f8759ff3478836b4fa674771ac4a6d328');
const grant = original.cases.find(c => c.case_id === 'full').grant_json_utf8;
assert.equal(JSON.parse(grant).bulk_download, true);
const rows = name => raw.tables[name].rows.map(row => Object.fromEntries(raw.tables[name].columns.map((key, at) => [key, row[at]])));
const revision = rows('store_meta').find(row => row.key === 'content_revision').value;
const metadata = rows('artifacts').sort((a, b) => a.artifact_id < b.artifact_id ? -1 : a.artifact_id > b.artifact_id ? 1 : 0);
const schemas = rows('artifact_schemas').sort((a, b) => a.position - b.position), levels = rows('artifact_detail_levels');
const bytes = readFileSync(new URL('artifacts-selected-payload-v1.json', root));
const artifactId = createHash('sha256').update(bytes).digest('hex');
assert.equal(artifactId, '308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9');
const page = { maxItems: 1, maxBytes: 2160, cursor: null };
const actualCursor = JSON.parse(corpus.actual.pages[0].response.result.content[0].text).next_cursor;
function ports(grantJson = grant) {
  const calls = { grant: 0, snapshot: 0, payload: 0, bytes: 0, shaCreate: 0, shaUpdate: 0, shaFinish: 0, shaDiscard: 0, shaBytes: 0, macCreate: 0, macSign: 0, macVerify: 0, macClose: 0, macSignedBytes: 0, macVerifiedBytes: 0 };
  const trace = [], identities = new Map(), liveHashes = new Map(), liveMacs = new Set(), reads = [], fingerprintBytes = [];
  const key = Buffer.alloc(32, 7), macBytes = b => createHmac('sha256', key).update(b).digest();
  let currentRevision = revision;
  const source = {
    async loadGrant() { calls.grant++; trace.push('grant'); return { status: 'success', grantJson }; },
    async loadArtifactsSnapshot() {
      calls.snapshot++; trace.push('snapshot'); const generation = calls.snapshot; identities.clear();
      return { status: 'success', schema: 'healthmd.native_agent_data_artifacts_snapshot', schemaVersion: 1, backing: 'database', indexRevision: currentRevision,
        artifacts: metadata.map(a => {
          const capability = Object.freeze(Object.create(null)); identities.set(capability, { generation, id: a.artifact_id });
          return { artifactId: a.artifact_id, byteCountRaw: String(a.byte_count), mediaType: a.media_type, physicalFormatRaw: a.physical_format, captureStatus: a.capture_status, recordCountRaw: String(a.record_count),
            schemasRaw: schemas.filter(s => s.artifact_id === a.artifact_id).map(s => ({ schema: s.schema, schemaVersionRaw: s.schema_version === null ? null : String(s.schema_version) })),
            detailLevelsRaw: levels.filter(l => l.artifact_id === a.artifact_id).map(l => l.detail_level), capability };
        }),
      };
    },
    async readVerifiedArtifact(capability) { const held = identities.get(capability); assert.ok(held, 'only SAME current snapshot capabilities'); assert.equal(held.generation, calls.snapshot); assert.equal(held.id, artifactId); calls.payload++; calls.bytes += bytes.length; reads.push({ bytes: bytes.length, generation: held.generation }); return { status: 'success', bytes: new Uint8Array(bytes) }; },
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
  return { source, sha, mac, calls, trace, reads, liveHashes, liveMacs, fingerprintBytes, setRevision(value) { currentRevision = value; }, signOffset(offset) { const parsed = JSON.parse(Buffer.from(actualCursor.split('.')[0], 'base64url')); const b = Buffer.from(JSON.stringify({ ...parsed, offset })); return b.toString('base64url') + '.' + macBytes(b).toString('base64url'); } };
}
async function ast(value) { const b = Buffer.from(JSON.stringify(value)); const parsed = await losslessJson.parse(b, { maximumBytes: b.length, yieldToHost: async () => {} }); assert.ok(parsed.ok); return parsed.value; }
async function response(result) {
  const values = { schema: await ast('healthmd.agent_query_response'), schema_version: await ast(1), operation: await ast('artifact_read'), items: { kind: 'array', items: result.items }, next_cursor: await ast(result.nextCursor), receipt: await ast({ index_revision: result.indexRevision, returned_items: result.items.length, source_kind: 'database', policy_enforced: true }) };
  const chunks = []; await losslessJson.writeCanonical({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) }, { async write(b) { chunks.push(Buffer.from(b)); } }, async () => {}); return Buffer.concat(chunks).toString();
}
const queryError = code => e => e.phase === 'query' && e.code === code;

test('actual Rust raw artifact_read84+79 twice: exact full grant/pages, original bytes and native frontiers', async () => {
  for (let replay = 0; replay < 2; replay++) {
    const p = ports(), context = await openAgentDataArtifactReadCursor(p.source, p.sha, p.mac);
    assert.deepEqual(p.trace, ['grant', 'snapshot', 'mac.create']);
    const owned = { ...page }, pending = context.artifactRead(owned, artifactId); owned.maxItems = 2; owned.maxBytes = 1;
    const first = await pending; assert.equal(first.nextOffset, 84n); assert.equal(first.nextCursor, actualCursor);
    const firstText = await response(first); assert.equal(firstText, corpus.actual.pages[0].response.result.content[0].text);
    assert.equal(p.calls.snapshot, 2); assert.equal(p.calls.payload, 1); assert.equal(p.calls.bytes, 163);
    const second = await context.artifactRead({ ...page, cursor: first.nextCursor }, artifactId); assert.equal(second.nextOffset, null); assert.equal(second.nextCursor, null);
    const secondText = await response(second); assert.equal(secondText, corpus.actual.pages[1].response.result.content[0].text);
    const chunks = [firstText, secondText].map(text => JSON.parse(text).items[0]);
    assert.deepEqual(chunks.map(c => [c.offset, c.byte_count, c.total_byte_count, c.complete, c.sha256]), [[0, 84, 163, false, artifactId], [84, 79, 163, true, artifactId]]);
    assert.deepEqual(Buffer.concat(chunks.map(c => Buffer.from(c.data, 'base64url'))), bytes, 'raw bytes, no parse/canonicalize/reserialize');
    assert.deepEqual(p.reads, [{ bytes: 163, generation: 2 }, { bytes: 163, generation: 3 }]);
    for (const b of p.fingerprintBytes) { assert.equal(b.length, 229); assert.equal(b.toString(), corpus.actual.inspection.source_derived_fingerprint_input_utf8); assert.equal(createHash('sha256').update(b).digest('hex'), corpus.actual.inspection.observed_fingerprint); }
    await context.close(); await context.close();
    assert.deepEqual(p.calls, { grant: 1, snapshot: 3, payload: 2, bytes: 326, shaCreate: 2, shaUpdate: 2, shaFinish: 2, shaDiscard: 0, shaBytes: 458, macCreate: 1, macSign: 1, macVerify: 1, macClose: 1, macSignedBytes: 196, macVerifiedBytes: 196 });
    assert.equal(p.liveHashes.size, 0); assert.equal(p.liveMacs.size, 0);
  }
});

test('authenticated offsets verify full native body before beyond-end rejection; equality is empty complete without value SHA', async () => {
  const p = ports(), ctx = await openAgentDataArtifactReadCursor(p.source, p.sha, p.mac);
  await assert.rejects(ctx.artifactRead({ ...page, cursor: p.signOffset(164) }, artifactId), queryError('healthmd_agent_cursor_invalid'));
  assert.equal(p.calls.payload, 1); assert.equal(p.calls.bytes, 163); assert.equal(p.calls.shaCreate, 1); assert.equal(p.calls.shaBytes, 229);
  const end = await ctx.artifactRead({ ...page, cursor: p.signOffset(163) }, artifactId), item = JSON.parse(await response(end)).items[0];
  assert.equal(end.nextCursor, null); assert.equal(end.nextOffset, null);
  assert.deepEqual([item.offset, item.byte_count, item.total_byte_count, item.complete, item.data, item.sha256], [163, 0, 163, true, '', artifactId]);
  assert.equal(p.calls.payload, 2); assert.equal(p.calls.shaCreate, 2); assert.equal(p.calls.shaBytes, 458); assert.equal(p.calls.macSign, 0); await ctx.close();
});

test('denied/unknown/budget/corrupt frontiers preserve native authority and source error precedence', async () => {
  const denied = bulk.cases.find(c => c.case_id === 'read-bulk-false-known').grant_json_utf8;
  for (const [grantJson, id, maxBytes, corrupt, expected, expectedBodies] of [
    [denied, '0'.repeat(64), 2048, false, 'healthmd_agent_bulk_download_denied', 0],
    [grant, '0'.repeat(64), 2048, false, 'healthmd_agent_artifact_unavailable', 0],
    [grant, artifactId, 2048, true, 'healthmd_agent_page_too_small', 0],
    [grant, artifactId, 2160, true, 'healthmd_agent_store_corrupt', 1],
  ]) {
    const p = ports(grantJson), originalRead = p.source.readVerifiedArtifact;
    if (corrupt) p.source.readVerifiedArtifact = async capability => { await originalRead(capability); return { status: 'failure', reason: 'store_corrupt' }; };
    const ctx = await openAgentDataArtifactReadCursor(p.source, p.sha, p.mac);
    await assert.rejects(ctx.artifactRead({ ...page, maxBytes }, id), queryError(expected));
    assert.equal(p.calls.payload, expectedBodies); assert.equal(p.calls.shaCreate, 1); assert.equal(p.calls.macSign, 0); await ctx.close();
  }
});

test('page/id and cursor validation precede body; index failure precedes MAC and failed admission creates no key', async () => {
  const p = ports(), ctx = await openAgentDataArtifactReadCursor(p.source, p.sha, p.mac), before = p.calls.snapshot;
  await assert.rejects(ctx.artifactRead({ ...page, maxItems: 0 }, artifactId), queryError('query_arguments'));
  await assert.rejects(ctx.artifactRead(page, artifactId.toUpperCase()), e => e.code === 'query_arguments' && e.message === 'invalid agent data artifact identifier'); assert.equal(p.calls.snapshot, before);
  await assert.rejects(ctx.artifactRead({ ...page, cursor: 'bad' }, artifactId), queryError('healthmd_agent_cursor_invalid'));
  await assert.rejects(ctx.artifactRead({ ...page, maxBytes: 2164, cursor: actualCursor }, artifactId), queryError('healthmd_agent_cursor_stale')); assert.equal(p.calls.payload, 0);
  const verifies = p.calls.macVerify; p.source.loadArtifactsSnapshot = async () => { throw Error('private'); };
  await assert.rejects(ctx.artifactRead({ ...page, cursor: actualCursor }, artifactId), queryError('healthmd_agent_index_failed')); assert.equal(p.calls.macVerify, verifies);
  await ctx.close(); await assert.rejects(ctx.artifactRead(page, artifactId), queryError('healthmd_agent_query_failed'));
  const early = ports(); early.source.loadArtifactsSnapshot = async () => { throw Error('private'); };
  await assert.rejects(openAgentDataArtifactReadCursor(early.source, early.sha, early.mac), e => e.phase === 'open'); assert.equal(early.calls.macCreate, 0);
});
