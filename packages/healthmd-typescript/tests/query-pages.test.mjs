import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_QUERY_PAGES_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { collectQueryPages } = await import(moduleURL('operations/internal/query-pages.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const root = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
const fixture = readFileSync(new URL('catalog-all-pages-rust-v1.json', root));
assert.equal(createHash('sha256').update(fixture).digest('hex'), '03715f5990789df3eafbaef1f4766ab624e0c028009e2f8511d5da94c43352a0');
const corpus = JSON.parse(fixture), expectedText = corpus.actual.response.result.content[0].text;
async function parse(text) { const bytes = Buffer.from(text); const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} }); assert.ok(parsed.ok); return parsed.value; }
const ast = value => parse(JSON.stringify(value));
async function canonical(value) { const chunks = []; await losslessJson.writeCanonical(value, { async write(b) { chunks.push(Buffer.from(b)); } }, async () => {}); return Buffer.concat(chunks).toString(); }
const field = (v, key) => v.kind === 'object' ? v.entries.findLast(e => e.key === key)?.value : undefined;
async function decoded(v) { return JSON.parse(await canonical(v)); }
const failure = code => e => e.phase === 'query' && e.code === code;
const limit = bytes => ({ maximumPages: 10, maximumBytes: 16384 + bytes });

test('actual Rust catalog all_pages: full nested page byte accounting and aggregate exact', async () => {
  const original = await parse(expectedText), pages = field(original, 'pages').items, cursors = [], pageBytes = [];
  const result = await collectQueryPages(null, async cursor => {
    cursors.push(cursor); const page = pages[cursors.length - 1]; assert.ok(page);
    pageBytes.push(Buffer.byteLength(await canonical(page))); return page;
  });
  assert.deepEqual(cursors, [null, field(pages[0], 'next_cursor').value]);
  assert.deepEqual(pageBytes, [1681, 1419]); assert.equal(pageBytes.reduce((a, b) => a + b), 3100);
  assert.equal(await canonical(result), expectedText);
  assert.equal(Buffer.byteLength(expectedText), 3297);
});

test('full page budget is inclusive; later overflow discards page and continues at REQUESTED cursor', async () => {
  const firstValue = { items: ['a'], next_cursor: 'resume-a', packet: { facts: ['f'] } };
  const secondValue = { items: ['b'], next_cursor: 'resume-b', extra: 'size includes every full page field' };
  const firstSize = Buffer.byteLength(JSON.stringify(firstValue)), secondSize = Buffer.byteLength(JSON.stringify(secondValue));
  // Canonical ordering preserves these ASCII byte lengths, independently of key order.
  const fetch = () => { const cursors = []; return { cursors, async page(cursor) { cursors.push(cursor); return ast(cursors.length === 1 ? firstValue : cursors.length === 2 ? secondValue : { items: [], next_cursor: null }); } }; };
  const inclusive = fetch();
  const all = await decoded(await collectQueryPages(null, inclusive.page, limit(firstSize + secondSize + 31)));
  // Determine exact final-page budget through the owning writer, not JSON whitespace assumptions.
  const emptySize = Buffer.byteLength(await canonical(await ast({ items: [], next_cursor: null })));
  assert.equal(emptySize, 31); assert.equal(all.pages.length, 3); assert.equal(all.receipt.traversal_complete, true);
  const cut = fetch(), result = await decoded(await collectQueryPages(null, cut.page, limit(firstSize + secondSize - 1)));
  assert.deepEqual(cut.cursors, [null, 'resume-a']);
  assert.deepEqual(result.pages, [firstValue]);
  assert.deepEqual(result.receipt, { page_count: 1, item_count: 1, packet_fact_count: 1, traversal_complete: false, next_cursor: 'resume-a', limit_reason: 'maximum_aggregate_bytes' });
});

test('first oversized page errors; reserve subtraction saturates and final aggregate is not recapped', async () => {
  const value = { items: ['x'], next_cursor: null }, size = Buffer.byteLength(await canonical(await ast(value)));
  let calls = 0;
  await assert.rejects(collectQueryPages(null, async () => { calls++; return ast(value); }, limit(size - 1)), e => failure('healthmd_response_too_large')(e) && e.message === 'The response exceeded the bounded MCP aggregate limit.');
  assert.equal(calls, 1);
  await assert.rejects(collectQueryPages(null, () => ast(value), { maximumPages: 2, maximumBytes: 0 }), failure('healthmd_response_too_large'));
  const exact = await collectQueryPages(null, () => ast(value), limit(size));
  assert.equal((await decoded(exact)).receipt.traversal_complete, true);
  assert.ok(Buffer.byteLength(await canonical(exact)) > size, 'envelope size is not the backend-page accounting unit');
});

test('maximum pages checked BEFORE fetching another page; default4096 bound has no4097th fetch', async () => {
  const cursors = [];
  const small = await decoded(await collectQueryPages('start', async cursor => { cursors.push(cursor); return ast({ items: [], next_cursor: 'next-' + cursors.length }); }, { maximumPages: 2, maximumBytes: 2097152 }));
  assert.deepEqual(cursors, ['start', 'next-1']);
  assert.deepEqual(small.receipt, { page_count: 2, item_count: 0, packet_fact_count: 0, traversal_complete: false, next_cursor: 'next-2', limit_reason: 'maximum_pages' });
  let count = 0;
  const result = await collectQueryPages(null, async () => ast({ next_cursor: 'n' + ++count }));
  assert.equal(count, 4096); assert.equal(field(result, 'pages').items.length, 4096);
  assert.equal(field(field(result, 'receipt'), 'next_cursor').value, 'n4096');
});

test('cursor cycles include starting token and are checked AFTER budget acceptance', async () => {
  let calls = 0;
  await assert.rejects(collectQueryPages('seed', async () => { calls++; return ast({ next_cursor: 'seed' }); }), e => failure('healthmd_protocol_error')(e) && e.message === 'The Health.md source returned an invalid pagination cursor cycle.');
  assert.equal(calls, 1);
  const first = { items: [], next_cursor: 'a' }, repeating = { items: ['more'], next_cursor: 'a' };
  calls = 0; await assert.rejects(collectQueryPages(null, async () => ast(++calls === 1 ? first : repeating)), failure('healthmd_protocol_error')); assert.equal(calls, 2);
  const size = Buffer.byteLength(await canonical(await ast(first))); calls = 0;
  const cut = await decoded(await collectQueryPages(null, async () => ast(++calls === 1 ? first : repeating), limit(size)));
  assert.equal(calls, 2); assert.equal(cut.receipt.limit_reason, 'maximum_aggregate_bytes'); assert.equal(cut.receipt.next_cursor, 'a');
});

test('backend failures after an accepted page propagate identically; encoding failure maps fixed source error', async () => {
  const sentinel = Error('synthetic backend failure'); let calls = 0;
  await assert.rejects(collectQueryPages(null, async () => { if (++calls === 2) throw sentinel; return ast({ items: ['accepted'], next_cursor: 'next' }); }), e => e === sentinel);
  assert.equal(calls, 2);
  await assert.rejects(collectQueryPages(null, async () => ({ kind: 'string', value: '\ud800' })), e => failure('healthmd_encoding_failed')(e) && e.message === 'The Health.md response could not be encoded.');
});

test('nonstring cursor stops, array-only receipt counters, and supplied starting cursor is retained at zero page limit', async () => {
  let calls = 0;
  const value = await decoded(await collectQueryPages(null, async () => { calls++; return ast({ items: 'not-array', packet: { facts: [1, 2] }, next_cursor: 123 }); }));
  assert.equal(calls, 1); assert.equal(value.receipt.item_count, 0); assert.equal(value.receipt.packet_fact_count, 2); assert.equal(value.receipt.traversal_complete, true);
  const none = await decoded(await collectQueryPages('requested', async () => { throw Error('must not fetch'); }, { maximumPages: 0, maximumBytes: 2097152 }));
  assert.equal(none.pages.length, 0); assert.equal(none.receipt.next_cursor, 'requested'); assert.equal(none.receipt.limit_reason, 'maximum_pages');
});
