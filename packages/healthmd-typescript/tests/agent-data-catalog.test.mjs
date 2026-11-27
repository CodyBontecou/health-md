import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_CATALOG_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataCatalog, AgentDataCatalogFailure } = await import(moduleURL('operations/agent-data-catalog.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const encoder = new TextEncoder();
const root = new URL('../../../', import.meta.url);
function fixture(path, hash) {
  const bytes = readFileSync(new URL(path, root));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
  return JSON.parse(bytes);
}
const corpus = fixture('apps/cli/tests/typescript-host/agent-data/fixtures/catalog-rust-v1.json', '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac');
const raw = fixture('apps/cli/tests/typescript-host/agent-data/fixtures/catalog-raw-snapshot-v1.json', '1dc619e4141790da5ca77738de3898cb940f0d93e5f108817db2521e2ad2fc13');
const rows = raw.tables.records.rows.map(row => Object.fromEntries(raw.tables.records.columns.map((key, i) => [key, row[i]])));
const revision = raw.tables.store_meta.rows.find(r => r[0] === 'content_revision')[1];
const recordScopes = rows.map(r => ({ metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level, ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time }));
const defaultPage = { maxItems: 250, maxBytes: 262144, offset: 0n };
const snapshot = (records = recordScopes, indexRevision = revision) => ({ status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot', schemaVersion: 1, backing: 'database', indexRevision, records });
function port(grant, records = recordScopes) {
  const calls = { grant: 0, snapshot: 0 };
  return { calls, async loadGrant() { calls.grant++; return { status: 'success', grantJson: grant }; }, async loadSnapshot() { calls.snapshot++; return snapshot(records); } };
}
async function ast(text) {
  const parsed = await losslessJson.parse(encoder.encode(text), { maximumBytes: encoder.encode(text).length, yieldToHost: async () => {} });
  assert.ok(parsed.ok); return parsed.value;
}
async function canonical(value) {
  const chunks = [];
  await losslessJson.writeCanonical(value, { async write(bytes) { chunks.push(Buffer.from(bytes)); } }, async () => {});
  return Buffer.concat(chunks).toString('utf8');
}
const object = values => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
async function response(result) {
  assert.equal(result.nextOffset, null, 'this exact transcript has no cursor');
  return canonical(object({
    schema: await ast('"healthmd.agent_query_response"'), schema_version: await ast('1'), operation: await ast('"catalog"'),
    items: { kind: 'array', items: result.items }, next_cursor: { kind: 'null' },
    receipt: await ast(JSON.stringify({ index_revision: result.indexRevision, returned_items: result.items.length, source_kind: 'database', policy_enforced: true })),
  }));
}
function expectedInner(item) { return JSON.parse(item.stdout_utf8.trim().split('\n')[1]).result.content[0].text; }
const cases = Object.fromEntries(corpus.cases.map(c => [c.case_id, c]));

for (const name of ['steps-only', 'empty', 'full']) {
  test(`actual Rust SQLite ${name}: exact canonical inner response from raw unfiltered metadata`, async () => {
    const p = port(cases[name].grant_utf8);
    const context = await openAgentDataCatalog(p);
    assert.deepEqual(p.calls, { grant: 1, snapshot: 1 }, 'eager open validates the index');
    assert.equal(await response(await context.catalog(defaultPage)), expectedInner(cases[name]));
    assert.deepEqual(p.calls, { grant: 1, snapshot: 2 });
  });
}

test('grant is retained once, each page sees fresh owned snapshot and revision', async () => {
  const p = port(cases.full.grant_utf8);
  const context = await openAgentDataCatalog(p);
  p.loadGrant = async () => { throw Error('must not reload'); };
  const first = await context.catalog({ ...defaultPage, maxItems: 1 });
  assert.equal(first.nextOffset, 1n);
  const rest = await context.catalog({ ...defaultPage, offset: first.nextOffset });
  assert.equal(rest.nextOffset, null);
  const all = await context.catalog(defaultPage);
  assert.equal(await canonical({ kind: 'array', items: [...first.items, ...rest.items] }), await canonical({ kind: 'array', items: all.items }));
  p.loadSnapshot = async () => snapshot([], 'fresh-revision');
  assert.deepEqual(await context.catalog(defaultPage), { indexRevision: 'fresh-revision', items: [], nextOffset: null });
});

test('item-only byte budget exact boundary, offset equality and excessive offset', async () => {
  const ctx = await openAgentDataCatalog(port(cases.full.grant_utf8));
  const all = await ctx.catalog(defaultPage);
  const firstSize = Buffer.byteLength(await canonical(all.items[0]));
  const one = await ctx.catalog({ ...defaultPage, maxItems: 1, maxBytes: firstSize });
  assert.equal(one.nextOffset, 1n);
  await assert.rejects(ctx.catalog({ ...defaultPage, maxBytes: firstSize - 1 }), e => e.code === 'healthmd_agent_page_too_small' && e.phase === 'query');
  assert.deepEqual((await ctx.catalog({ ...defaultPage, offset: BigInt(all.items.length) })).items, []);
  await assert.rejects(ctx.catalog({ ...defaultPage, offset: BigInt(all.items.length + 1) }), e => e.code === 'healthmd_agent_cursor_invalid');
  for (const page of [{ ...defaultPage, maxItems: 0 }, { ...defaultPage, maxItems: 1001 }, { ...defaultPage, maxBytes: 0 }, { ...defaultPage, maxBytes: 1048577 }, { ...defaultPage, offset: -1n }, { ...defaultPage, offset: 18446744073709551616n }]) await assert.rejects(ctx.catalog(page), e => e instanceof AgentDataCatalogFailure && e.code === 'query_arguments' && e.phase === 'query');
});

test('Value duplicate-last-wins grants preserve typed integer distinction and closed fields', async () => {
  const original = cases['steps-only'].grant_utf8;
  const duplicate = original.replace('"schema_version":1', '"schema_version":2,"schema_version":1');
  assert.equal(await response(await (await openAgentDataCatalog(port(duplicate))).catalog(defaultPage)), expectedInner(cases['steps-only']));
  for (const text of [original.replace('"schema_version":1', '"schema_version":1.0'), original.replace('"schema_version":1', '"schema_version":1e0'), original.replace('"schema_version":1', '"schema_version":65536'), original.replace('{', '{"constructor":0,'), original.replace('"detail_levels":["common"]', '"detail_levels":["common","common"]')]) {
    const p = port(text);
    await assert.rejects(openAgentDataCatalog(p), e => e.code === 'open' && e.message === 'the Agent Data grant is invalid');
    assert.equal(p.calls.snapshot, 0);
  }
  await assert.rejects(openAgentDataCatalog(port('{"bad":"\\ud800"}')), e => e.message === 'the Agent Data grant is not valid JSON');
});

test('an all-available selector must contain only its tag before the catalog loads its index', async () => {
  const full = JSON.parse(cases.full.grant_utf8);
  for (const [selector, payload] of [
    ['metrics', { metric_ids: ['synthetic-metric'] }],
    ['sources', { source_ids: ['synthetic-source'] }],
    ['dates', { start_date: '2026-01-01' }],
    ['times', { start_inclusive: '2026-01-01T00:00:00Z' }],
  ]) {
    assert.deepEqual(full[selector], { type: 'all_available' });
    const p = port(JSON.stringify({ ...full, [selector]: { ...full[selector], ...payload } }));
    await assert.rejects(openAgentDataCatalog(p),
      e => e.code === 'open' && e.message === 'the Agent Data grant is invalid');
    assert.deepEqual(p.calls, { grant: 1, snapshot: 0 });
  }
});

test('native malformed/accessor/failure responses and exceptions remain health-free', async () => {
  const secret = 'synthetic-never-echo';
  for (const raw of [null, { status: 'failure', reason: secret }, { status: 'success', grantJson: cases.full.grant_utf8, secret }, { status: 'success', get grantJson() { throw Error(secret); } }]) {
    await assert.rejects(openAgentDataCatalog({ async loadGrant() { return raw; }, async loadSnapshot() { throw Error('unreachable'); } }), e => e.phase === 'open' && !String(e).includes(secret));
  }
  const p = port(cases.full.grant_utf8); const ctx = await openAgentDataCatalog(p);
  p.loadSnapshot = async () => { throw new AgentDataCatalogFailure(secret, secret, 'open'); };
  await assert.rejects(ctx.catalog(defaultPage), e => e.code === 'healthmd_agent_index_failed' && e.phase === 'query' && !String(e).includes(secret));
  p.loadSnapshot = async () => snapshot([{ ...recordScopes[0], get metricIdsJson() { throw Error(secret); } }]);
  await assert.rejects(ctx.catalog(defaultPage), e => e.code === 'healthmd_agent_index_failed' && !String(e).includes(secret));
});

// These malformed-metadata reader cases mutated owned DB clones, not production importer output.
// Their unchanged input revision comes from the separately frozen raw store_meta above.
const derived = fixture('packages/healthmd-typescript/tests/fixtures/agent-data-catalog-derived-rust-v1.json', 'e3bbbbfef777f8ce41e72a3d28210e5cf1d0adde74291a6eb7d1e53818da1351');
for (const item of derived.cases) test(`actual Rust derived metadata ${item.case_id}`, async () => {
  const ctx = await openAgentDataCatalog(port(item.grantJson, item.records));
  assert.equal(await response(await ctx.catalog(defaultPage)), item.expected_inner_utf8);
});

test('native row ownership is detached before asynchronous lossless JSON parsing', async () => {
  const records = [{ ...recordScopes[0], metricIdsJson: JSON.stringify(['x'.repeat(70000)]) }, { ...recordScopes[1] }];
  const p = port(cases.full.grant_utf8, records);
  const ctx = await openAgentDataCatalog(p);
  const expected = await response(await ctx.catalog(defaultPage));
  const inFlight = ctx.catalog(defaultPage);
  queueMicrotask(() => { records[1].sourceId = 'mutated-after-port-return'; });
  assert.equal(await response(await inFlight), expected);
});


test('typed page is detached before native await and malformed/accessor pages are rejected', async () => {
  const p = port(cases.full.grant_utf8);
  const ctx = await openAgentDataCatalog(p);
  const page = { ...defaultPage, maxItems: 1 };
  const pending = ctx.catalog(page);
  page.offset = 1000n; page.maxItems = 1000; page.maxBytes = 1;
  assert.equal((await pending).nextOffset, 1n);
  let invoked = false;
  for (const malformed of [null, {}, { ...defaultPage, extra: true }, { ...defaultPage, get maxItems() { invoked = true; throw Error('private'); } }]) {
    await assert.rejects(ctx.catalog(malformed), e => e.code === 'query_arguments' && !String(e).includes('private'));
  }
  assert.equal(invoked, false);
});
