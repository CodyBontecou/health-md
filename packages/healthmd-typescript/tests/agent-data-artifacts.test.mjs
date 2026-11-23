import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_ARTIFACTS_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataArtifacts } = await import(moduleURL('operations/agent-data-artifacts.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const root = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
function fixture(name, hash) { const b = readFileSync(new URL(name, root)); assert.equal(createHash('sha256').update(b).digest('hex'), hash); return b; }
const corpus = JSON.parse(fixture('artifacts-rust-v1.json', 'ce0d55b08a9a9ba37fb9269519164e79386d994380dc981e1e8524c0f5e95ef9'));
const bulk = JSON.parse(fixture('artifacts-bulk-read-rust-v1.json', '701768a79a24ec7c064d256c1c0f7f8f8759ff3478836b4fa674771ac4a6d328'));
const boundaries = JSON.parse(fixture('artifact-boundaries-rust-v1.json', '40bb26e3d463238918c52445584ab378d035877b836729984d056a5686bd926c'));
const raw = JSON.parse(fixture('artifacts-raw-v1.json', 'c5de78b86bdd90446f48158c286e46493f4d26c4d3b9d2721462baad0f43517a'));
const metadata = JSON.parse(fixture('artifact-metadata-rust-v1.json', '353842108e1acb39ef4519a62364e3c95e16e9ad19ba8c56fcbab20efe2da87f').toString(), (_key, value, context) => typeof value === 'number' && !Number.isSafeInteger(value) ? context.source : value);
const original = fixture('artifacts-selected-payload-v1.json', '308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9');
const originalId = createHash('sha256').update(original).digest('hex');
const page = { maxItems: 250, maxBytes: 262144, offset: 0n };
const fullGrant = corpus.cases.find(row => row.case_id === 'full').grant_json_utf8;
function port(grantJson = fullGrant, tables = raw.tables) {
  const rows = name => tables[name].rows.map(row => Object.fromEntries(tables[name].columns.map((key, at) => [key, row[at]])));
  const schemas = rows('artifact_schemas').sort((a, b) => a.position - b.position), levels = rows('artifact_detail_levels');
  const revision = rows('store_meta').find(row => row.key === 'content_revision').value;
  const calls = { grant: 0, snapshot: 0, payload: 0 }, capabilities = new Map();
  const snapshot = { status: 'success', schema: 'healthmd.native_agent_data_artifacts_snapshot', schemaVersion: 1, backing: 'database', indexRevision: revision,
    artifacts: rows('artifacts').sort((a, b) => a.artifact_id < b.artifact_id ? -1 : a.artifact_id > b.artifact_id ? 1 : 0).map(a => { const capability = Object.freeze({}); capabilities.set(capability, a.artifact_id); return {
      artifactId: a.artifact_id, byteCountRaw: String(a.byte_count), mediaType: a.media_type, physicalFormatRaw: a.physical_format, captureStatus: a.capture_status, recordCountRaw: String(a.record_count),
      schemasRaw: schemas.filter(s => s.artifact_id === a.artifact_id).map(s => ({ schema: s.schema, schemaVersionRaw: s.schema_version === null ? null : String(s.schema_version) })),
      detailLevelsRaw: levels.filter(l => l.artifact_id === a.artifact_id).map(l => l.detail_level), capability,
    }; }) };
  return { calls, snapshot, async loadGrant() { calls.grant++; return { status: 'success', grantJson }; }, async loadArtifactsSnapshot() { calls.snapshot++; return snapshot; },
    async readVerifiedArtifact(capability) { calls.payload++; assert.equal(capabilities.get(capability), originalId); return { status: 'success', bytes: new Uint8Array(original) }; } };
}
const encoder = new TextEncoder();
async function ast(value) { const b = encoder.encode(JSON.stringify(value)); const r = await losslessJson.parse(b, { maximumBytes: b.length, yieldToHost: async () => {} }); assert.ok(r.ok); return r.value; }
async function canonical(value) { const parts = []; await losslessJson.writeCanonical(value, { async write(b) { parts.push(Buffer.from(b)); } }, async () => {}); return Buffer.concat(parts).toString(); }
const object = values => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
async function response(result, operation) { assert.equal(result.nextOffset, null); return canonical(object({ schema: await ast('healthmd.agent_query_response'), schema_version: await ast(1), operation: await ast(operation), items: { kind: 'array', items: result.items }, next_cursor: { kind: 'null' }, receipt: await ast({ index_revision: result.indexRevision, returned_items: result.items.length, source_kind: 'database', policy_enforced: true }) })); }
for (const row of [...corpus.cases, ...bulk.cases]) test(`actual Rust artifacts ${row.case_id}: exact output and payload frontier`, async () => {
  const p = port(row.grant_json_utf8), context = await openAgentDataArtifacts(p);
  const call = JSON.parse(row.requests_ndjson_utf8.trim().split('\n').at(-1)).params;
  const bounds = { ...page, ...(call.arguments.page ? { maxItems: call.arguments.page.max_items, maxBytes: call.arguments.page.max_bytes } : {}) };
  const reading = call.name === 'healthmd_data_artifact_read', expected = JSON.parse(row.stdout_utf8.trim().split('\n').at(-1)).result;
  let actual;
  try { actual = await response(reading ? await context.artifactRead(bounds, call.arguments.artifact_id) : await context.artifacts(bounds), reading ? 'artifact_read' : 'artifacts'); }
  catch (e) { assert.equal(expected.isError, true); actual = JSON.stringify({ error: e.code, message: e.message }); }
  assert.equal(actual, expected.content[0].text);
  assert.deepEqual(p.calls, { grant: 1, snapshot: 2, payload: row.case_id === 'read-full-known' ? 1 : 0 });
});

for (const row of boundaries.cases) test(`actual Rust artifact boundary ${row.case_id}: exact failure precedence and body admission`, async () => {
  const p = port(row.grant_json_utf8);
  if (row.database_variant === 'corrupt') p.readVerifiedArtifact = async () => { p.calls.payload++; return { status: 'failure', reason: 'store_corrupt' }; };
  const context = await openAgentDataArtifacts(p);
  const args = JSON.parse(row.requests_ndjson_utf8.trim().split('\n').at(-1)).params.arguments;
  const expected = JSON.parse(row.stdout_utf8.trim().split('\n').at(-1)).result;
  let actual;
  try { actual = await response(await context.artifactRead({ ...page, ...(args.page ? { maxItems: args.page.max_items, maxBytes: args.page.max_bytes } : {}) }, args.artifact_id), 'artifact_read'); }
  catch (e) { assert.equal(expected.isError, true); actual = JSON.stringify({ error: e.code, message: e.message }); }
  assert.equal(actual, expected.content[0].text);
  assert.deepEqual(p.calls, { grant: 1, snapshot: 2, payload: ['known-page-2268', 'corrupt-default'].includes(row.case_id) ? 1 : 0 });
});

test('raw signed SQLite metadata keeps precise width, schema position and recognized detail set', async () => {
  const p = port(), raw = p.snapshot.artifacts[0];
  raw.byteCountRaw = '-1'; raw.recordCountRaw = '9223372036854775807'; raw.physicalFormatRaw = 'future';
  raw.schemasRaw = [{ schema: 'z-first', schemaVersionRaw: '-1' }, { schema: 'a-second', schemaVersionRaw: '9223372036854775807' }];
  raw.detailLevelsRaw = ['lossless', 'unknown', 'common', 'lossless'];
  const context = await openAgentDataArtifacts(p), listed = await context.artifacts(page);
  const actual = await canonical(listed.items[0]);
  assert.ok(actual.includes('"byte_count":0')); assert.ok(actual.includes('"record_count":9223372036854775807'));
  assert.ok(actual.includes('"physical_format":"json"')); assert.ok(actual.includes('"detail_levels":["common","lossless"]'));
  assert.ok(actual.includes('"schemas":[{"schema":"z-first","schema_version":null},{"schema":"a-second","schema_version":9223372036854775807}]'));
  assert.equal(p.calls.payload, 0);
  for (const bad of ['9223372036854775808', '-9223372036854775809', '1.0']) {
    const invalid = port(); invalid.snapshot.artifacts[0].byteCountRaw = bad;
    await assert.rejects(openAgentDataArtifacts(invalid), e => e.code === 'open'); assert.equal(invalid.calls.payload, 0);
  }
});

test('list pagination and partial raw reads return honest offsets and preserve artifact SHA without value hashing', async () => {
  const p = port(), context = await openAgentDataArtifacts(p), first = await context.artifacts({ ...page, maxItems: 2 });
  assert.equal(first.items.length, 2); assert.equal(first.nextOffset, 2n); assert.equal(p.calls.payload, 0);
  const last = await context.artifacts({ ...page, offset: 5n }); assert.equal(last.items.length, 0); assert.equal(last.nextOffset, null);
  await assert.rejects(context.artifacts({ ...page, offset: 6n }), e => e.code === 'healthmd_agent_cursor_invalid');
  await assert.rejects(context.artifacts({ ...page, maxBytes: 1 }), e => e.code === 'healthmd_agent_page_too_small' && e.message === 'The requested Agent Data page is too small for one catalog item.');
  for (const [offset, maxBytes, length, next] of [[1n, 2052, 3, 4n], [162n, 2049, 1, null], [163n, 2268, 0, null]]) {
    const result = await context.artifactRead({ ...page, offset, maxBytes }, originalId), item = JSON.parse(await canonical(result.items[0]));
    assert.equal(item.data, original.subarray(Number(offset), Number(offset) + length).toString('base64url'));
    assert.equal(item.sha256, originalId); assert.equal(item.total_byte_count, 163); assert.equal(result.nextOffset, next);
    assert.equal(item.complete, next === null);
  }
  const before = p.calls.payload;
  await assert.rejects(context.artifactRead({ ...page, offset: 164n }, originalId), e => e.code === 'healthmd_agent_cursor_invalid');
  assert.equal(p.calls.payload, before + 1, 'invalid offset follows whole-body verification');
});

test('native metadata/accessors and page validation fail closed without invoking getters', async () => {
  const p = port(); let getters = 0;
  Object.defineProperty(p.snapshot.artifacts[0], 'mediaType', { enumerable: true, get() { getters++; throw Error('private'); } });
  await assert.rejects(openAgentDataArtifacts(p), e => e.code === 'open'); assert.equal(getters, 0); assert.equal(p.calls.payload, 0);
  const good = port(), context = await openAgentDataArtifacts(good), bad = { ...page };
  Object.defineProperty(bad, 'maxBytes', { enumerable: true, get() { getters++; return 1; } });
  await assert.rejects(context.artifacts(bad), e => e.code === 'query_arguments');
  await assert.rejects(context.artifactRead(page, 'NOT-AN-ID'), e => e.code === 'query_arguments');
  assert.equal(getters, 0); assert.deepEqual(good.calls, { grant: 1, snapshot: 1, payload: 0 });
});

test('verified windows preserve offsets beyond the legacy payload cap and reject inconsistent native replies', async () => {
  const p = port();
  const artifact = p.snapshot.artifacts.find(a => a.artifactId === originalId);
  const count = 9007199254740997n;
  artifact.byteCountRaw = String(count);
  const bytes = Uint8Array.of(1, 2, 3);
  let nativeReply = { status: 'success', bytes, totalByteCount: String(count) };
  const windows = [];
  p.readVerifiedArtifactChunk = async (...args) => {
    windows.push(args);
    return nativeReply;
  };
  const context = await openAgentDataArtifacts(p);
  const requested = { ...page, offset: count - 4n, maxBytes: 2052 };
  const result = await context.artifactRead(requested, originalId);
  assert.deepEqual(windows, [[artifact.capability, count - 4n, 3]]);
  assert.equal(result.nextOffset, count - 1n);
  assert.match(await canonical(result.items[0]), /"total_byte_count":9007199254740997/);
  assert.equal(p.calls.payload, 0);
  for (const invalid of [
    { ...nativeReply, totalByteCount: String(count - 1n) },
    { ...nativeReply, bytes: bytes.subarray(0, 2) },
    { ...nativeReply, bytes: Uint8Array.of(1, 2, 3, 4) },
  ]) {
    nativeReply = invalid;
    await assert.rejects(context.artifactRead(requested, originalId), e => e.code === 'healthmd_agent_store_corrupt');
  }
  nativeReply = { status: 'success', bytes: new Uint8Array(), totalByteCount: String(count) };
  assert.equal((await context.artifactRead({ ...requested, offset: count }, originalId)).nextOffset, null);
  nativeReply = { status: 'failure', reason: 'cursor_invalid' };
  await assert.rejects(context.artifactRead({ ...requested, offset: count + 1n }, originalId), e => e.code === 'healthmd_agent_cursor_invalid');
  nativeReply = { status: 'failure', reason: 'source_changed' };
  await assert.rejects(context.artifactRead(requested, originalId), e => e.code === 'healthmd_agent_source_changed');
  assert.equal(p.calls.payload, 0);
});

test('metadata/page and verified payload ownership survives mutation after native delivery', async () => {
  const p = port(), expected = JSON.parse(JSON.parse(corpus.cases.find(r => r.case_id === 'full').stdout_utf8.trim().split('\n').at(-1)).result.content[0].text).items;
  p.loadArtifactsSnapshot = async () => {
    p.calls.snapshot++;
    if (p.calls.snapshot === 2) queueMicrotask(() => queueMicrotask(() => { p.snapshot.artifacts[0].schemasRaw.length = 0; p.snapshot.artifacts[0].mediaType = 'mutated'; p.snapshot.artifacts.length = 0; }));
    return p.snapshot;
  };
  const context = await openAgentDataArtifacts(p), requested = { ...page }, pending = context.artifacts(requested); requested.maxBytes = 1;
  const result = await pending;
  assert.equal(await canonical({ kind: 'array', items: result.items }), JSON.stringify(expected)); assert.equal(p.snapshot.artifacts.length, 0);
  const body = port(), shared = new Uint8Array(original);
  body.readVerifiedArtifact = async () => { body.calls.payload++; queueMicrotask(() => queueMicrotask(() => shared.fill(0))); return { status: 'success', bytes: shared }; };
  const read = await openAgentDataArtifacts(body), chunk = await read.artifactRead(page, originalId);
  assert.equal(JSON.parse(await canonical(chunk.items[0])).data, original.toString('base64url')); assert.ok(shared.every(b => b === 0));
});

for (const row of metadata.cases) test(`actual Rust raw metadata ${row.case_id}: native table projection exact and no body read`, async () => {
  const p = port(fullGrant, row.setup.all_tables_before_read), context = await openAgentDataArtifacts(p);
  const listed = await context.artifacts(page);
  const expected = JSON.parse(row.stdout_utf8.trim().split('\n').at(-1)).result;
  assert.equal(listed.items.length, 5);
  assert.equal(await response(listed, 'artifacts'), expected.content[0].text);
  assert.deepEqual(p.calls, { grant: 1, snapshot: 2, payload: 0 });
});
