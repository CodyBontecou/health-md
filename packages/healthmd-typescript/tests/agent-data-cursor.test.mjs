import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_CURSOR_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataCatalogCursor } = await import(moduleURL('operations/agent-data-cursor.js'));
const { decodeBase64UrlNoPad } = await import(moduleURL('encoding/base64-url-decode.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const root = new URL('../../../', import.meta.url);
function fixture(path, hash) { const b = readFileSync(new URL(path, root)); assert.equal(createHash('sha256').update(b).digest('hex'), hash); return JSON.parse(b); }
const corpus = fixture('apps/cli/tests/typescript-host/agent-data/fixtures/catalog-cursor-rust-v1.json', '4af163f264d609beb703c9b432e08e61a7d93cf57f6d537be456ae57ff66996c');
const raw = fixture('apps/cli/tests/typescript-host/agent-data/fixtures/catalog-raw-snapshot-v1.json', '1dc619e4141790da5ca77738de3898cb940f0d93e5f108817db2521e2ad2fc13');
const fullGrant = fixture('apps/cli/tests/typescript-host/agent-data/fixtures/catalog-rust-v1.json', '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac').cases.find(row => row.case_id === 'full').grant_utf8;
const rows = name => raw.tables[name].rows.map(row => Object.fromEntries(raw.tables[name].columns.map((k, at) => [k, row[at]])));
const revision = rows('store_meta').find(row => row.key === 'content_revision').value;
const recordScopes = rows('records').map(r => ({ metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level, ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time }));
const snapshot = () => ({ status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot', schemaVersion: 1, backing: 'database', indexRevision: revision, records: structuredClone(recordScopes) });
const page = { maxItems: 4, maxBytes: 262144, cursor: null };
function ports(key = Buffer.alloc(32, 7)) {
  const calls = [], handles = new Set(), hashes = new Map();
  const macBytes = bytes => createHmac('sha256', key).update(bytes).digest();
  const source = { async loadGrant() { calls.push('grant'); return { status: 'success', grantJson: fullGrant }; }, async loadSnapshot() { calls.push('snapshot'); return snapshot(); } };
  const sha = { async create() { calls.push('sha.create'); const h = {}; hashes.set(h, createHash('sha256')); return h; }, async update(h, b) { calls.push('sha.update'); assert.ok(b instanceof Uint8Array && b.length <= 65536); hashes.get(h).update(b); }, async finish(h) { calls.push('sha.finish'); const hash = hashes.get(h); hashes.delete(h); return hash.digest('hex'); }, async discard(h) { calls.push('sha.discard'); hashes.delete(h); } };
  const mac = { async create() { calls.push('mac.create'); const h = {}; handles.add(h); return h; }, async sign(h, bytes) { calls.push('mac.sign'); assert.ok(handles.has(h)); return new Uint8Array(macBytes(bytes)); }, async verify(h, bytes, signature) { calls.push('mac.verify'); assert.ok(handles.has(h)); return signature.length === 32 && timingSafeEqual(macBytes(bytes), signature); }, async close(h) { calls.push('mac.close'); handles.delete(h); } };
  return { calls, source, sha, mac, handles, hashes, signRaw(text) { const b = Buffer.from(text); return `${b.toString('base64url')}.${macBytes(b).toString('base64url')}`; } };
}
async function ast(value) { const b = Buffer.from(JSON.stringify(value)); const parsed = await losslessJson.parse(b, { maximumBytes: b.length, yieldToHost: async () => {} }); assert.ok(parsed.ok); return parsed.value; }
async function canonical(value) { const chunks = []; await losslessJson.writeCanonical(value, { async write(b) { chunks.push(Buffer.from(b)); } }, async () => {}); return Buffer.concat(chunks).toString(); }
async function response(result) { const values = { schema: await ast('healthmd.agent_query_response'), schema_version: await ast(1), operation: await ast('catalog'), items: { kind: 'array', items: result.items }, next_cursor: await ast(result.nextCursor), receipt: await ast({ index_revision: result.indexRevision, returned_items: result.items.length, source_kind: 'database', policy_enforced: true }) }; return canonical({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) }); }
const firstExpected = corpus.actual.pages[0].response.result.content[0].text;
const actualCursor = JSON.parse(firstExpected).next_cursor;
const payload = JSON.parse(Buffer.from(actualCursor.split('.')[0], 'base64url'));
const queryError = code => e => e.code === code && e.phase === 'query';

test('actual fixed-key Rust catalog two-page cursor and exact inner bytes, fresh contexts repeat', async () => {
  for (let replay = 0; replay < 2; replay++) {
    const p = ports(), context = await openAgentDataCatalogCursor(p.source, p.sha, p.mac);
    assert.deepEqual(p.calls, ['grant', 'snapshot', 'mac.create']);
    const first = await context.catalog(page); assert.equal(first.nextCursor, actualCursor); assert.equal(first.nextOffset, 4n);
    assert.equal(await response(first), firstExpected);
    const second = await context.catalog({ ...page, cursor: first.nextCursor });
    assert.equal(second.nextOffset, null); assert.equal(second.nextCursor, null);
    assert.equal(await response(second), corpus.actual.pages[1].response.result.content[0].text);
    assert.equal(p.calls.filter(x => x === 'snapshot').length, 3);
    assert.equal(p.calls.filter(x => x === 'sha.create').length, 2);
    assert.equal(p.calls.filter(x => x === 'mac.sign').length, 1);
    await context.close(); await context.close(); assert.equal(p.calls.filter(x => x === 'mac.close').length, 1); assert.equal(p.handles.size, 0);
  }
});

test('strict URL no-pad decoding enforces alphabet, padding and canonical trailing bits', () => {
  for (const b of [Buffer.alloc(0), Buffer.from([0]), Buffer.from([255, 254]), Buffer.from([0, 1, 2]), Buffer.from('🧪')]) assert.deepEqual(decodeBase64UrlNoPad(b.toString('base64url')), new Uint8Array(b));
  for (const bad of ['A', 'AB', 'AAB', 'AA=', 'AA==', 'AA\n', '+A', '/A', '🧪']) assert.equal(decodeBase64UrlNoPad(bad), undefined);
});

test('authenticated direct-struct typing preserves duplicates, unknowns, sequences, integer width and stale distinction', async () => {
  const p = ports(), ctx = await openAgentDataCatalogCursor(p.source, p.sha, p.mac), text = JSON.stringify(payload);
  const bad = [text.replace('"version":1', '"version":1,"version":1'), text.replace('"version":1', '"version":1,"vers\\u0069on":1'), text.replace('{', '{"unknown":0,'), text.replace('"version":1,', ''), text.replace('"version":1', '"version":1.0'), text.replace('"version":1', '"version":65536'), text.replace('"offset":4', '"offset":-0'), text.replace('"offset":4', '"offset":18446744073709551616'), '[1,"x","y"]', '[1,"x","y",4,5]'];
  for (const raw of bad) await assert.rejects(ctx.catalog({ ...page, cursor: p.signRaw(raw) }), queryError('healthmd_agent_cursor_invalid'));
  const sequence = JSON.stringify([1, payload.index_revision, payload.query_fingerprint, 4]);
  assert.equal((await ctx.catalog({ ...page, cursor: p.signRaw(sequence) })).items.length, 4);
  for (const raw of [text.replace('"version":1', '"version":2'), JSON.stringify({ ...payload, index_revision: 'not-a-digest\u0000' }), JSON.stringify({ ...payload, query_fingerprint: 'other' })]) await assert.rejects(ctx.catalog({ ...page, cursor: p.signRaw(raw) }), queryError('healthmd_agent_cursor_stale'));
  await assert.rejects(ctx.catalog({ ...page, cursor: p.signRaw(text.replace('"offset":4', '"offset":18446744073709551615')) }), queryError('healthmd_agent_cursor_invalid'));
  await assert.rejects(ctx.catalog({ ...page, maxItems: 5, cursor: actualCursor }), queryError('healthmd_agent_cursor_stale'));
  await ctx.close();
});

test('validation, refresh and fingerprint precede malformed cursor; create follows grant/index admission', async () => {
  const p = ports(), ctx = await openAgentDataCatalogCursor(p.source, p.sha, p.mac), before = p.calls.length;
  for (const v of [{ ...page, cursor: '🧪'.repeat(2049) }, { ...page, maxItems: 0 }]) await assert.rejects(ctx.catalog(v), queryError('query_arguments'));
  assert.equal(p.calls.length, before);
  p.source.loadSnapshot = async () => { p.calls.push('snapshot.failed'); throw Error('sensitive'); };
  await assert.rejects(ctx.catalog({ ...page, cursor: 'bad' }), queryError('healthmd_agent_index_failed'));
  assert.equal(p.calls.at(-1), 'snapshot.failed');
  p.source.loadSnapshot = async () => snapshot(); p.sha.create = async () => { throw Error('sensitive'); };
  await assert.rejects(ctx.catalog({ ...page, cursor: 'bad' }), queryError('healthmd_agent_query_failed'));
  const early = ports(); early.source.loadGrant = async () => { throw Error(); };
  await assert.rejects(openAgentDataCatalogCursor(early.source, early.sha, early.mac), e => e.phase === 'open'); assert.equal(early.calls.includes('mac.create'), false);
  const rng = ports(); rng.mac.create = async () => { throw Error('sensitive'); };
  await assert.rejects(openAgentDataCatalogCursor(rng.source, rng.sha, rng.mac), e => e.phase === 'open' && e.message === 'secure cursor state could not be initialized');
  await ctx.close();
});

test('native failures are sanitized, close invalidates in-flight results and does not poison another context', async () => {
  const p = ports(), ctx = await openAgentDataCatalogCursor(p.source, p.sha, p.mac);
  p.mac.sign = async () => new Uint8Array(31);
  await assert.rejects(ctx.catalog(page), queryError('healthmd_agent_query_failed'));
  p.mac.verify = async () => { throw Error('sensitive'); };
  await assert.rejects(ctx.catalog({ ...page, cursor: actualCursor }), queryError('healthmd_agent_query_failed'));
  let release; p.source.loadSnapshot = () => new Promise(resolve => { release = () => resolve(snapshot()); });
  const inFlight = ctx.catalog(page); await ctx.close(); release(); await assert.rejects(inFlight, queryError('healthmd_agent_query_failed'));
  await assert.rejects(ctx.catalog(page), queryError('healthmd_agent_query_failed'));
  const other = ports(Buffer.alloc(32, 8)), otherCtx = await openAgentDataCatalogCursor(other.source, other.sha, other.mac);
  await assert.rejects(otherCtx.catalog({ ...page, cursor: actualCursor }), queryError('healthmd_agent_cursor_invalid'));
  assert.equal((await otherCtx.catalog(page)).items.length, 4); await otherCtx.close();
});

// Canonical writer chunks may end inside a UTF-8 scalar; signed bytes must not.
test('cursor payload preserves Unicode across canonical writer chunk boundaries', async () => {
  const p = ports(), unicodeRevision = '🧪'.repeat(16385);
  p.source.loadSnapshot = async () => ({ ...snapshot(), indexRevision: unicodeRevision });
  const ctx = await openAgentDataCatalogCursor(p.source, p.sha, p.mac);
  const result = await ctx.catalog(page);
  const [encoded, signature] = result.nextCursor.split('.');
  const bytes = Buffer.from(encoded, 'base64url');
  const expected = Buffer.from(JSON.stringify({ version: 1, index_revision: unicodeRevision, query_fingerprint: payload.query_fingerprint, offset: 4 }));
  assert.deepEqual(bytes, expected);
  assert.deepEqual(Buffer.from(signature, 'base64url'), createHmac('sha256', Buffer.alloc(32, 7)).update(expected).digest());
  await ctx.close();
});
