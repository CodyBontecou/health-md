import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_SOURCE_RECORDS_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { executePrivateSourceRecordsQuery, PrivateIosV3SourceRecordsScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/private-ios-v3-source-records.js')));
const raw = readFileSync(new URL('./fixtures/private-ios-v3-source-records-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'), '37871f1a2b5b087d4abdccdae74f4c5339a58a578f74d6f6d16e3c02e4ff95c8');
const fixture = JSON.parse(raw);
assert.equal(fixture.cases.length, 2);
assert.equal(fixture.native_receipt_sha256, 'ce36681c8d43925cb3835075027d54f53c404bf1c7597907ce95421341ae2499');
const entry = fixture.cases[0];
const bytes = value => new Uint8Array(Buffer.from(value));
const input = () => bytes(entry.arguments_utf8);
const frame = (sample = entry) => ({ schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
  queryJsonUtf8: bytes(sample.query_json_utf8), responseJsonUtf8: bytes(sample.response_json_utf8) });
const capability = queryValidatedPage => Object.freeze({
  schema: 'healthmd.native_validated_source_records_query', schemaVersion: 1, queryValidatedPage,
});
const scope = error => error instanceof PrivateIosV3SourceRecordsScope &&
  error.message === 'Private native source records query unavailable.';
const exact = (result, sample = entry) => {
  assert.deepEqual(result, { stdout: sample.stdout_utf8, stderr: sample.stderr_utf8, exitCode: sample.exit });
  assert.equal(Buffer.byteLength(result.stdout), 4324);
  assert.equal(createHash('sha256').update(result.stdout).digest('hex'), sample.stdout_sha256);
  assert.ok(Object.isFrozen(result));
};

test('test capability projects both actual native lossless evidence pages exactly; installed composition remains separate', async () => {
  for (const sample of fixture.cases) {
    let calls = 0;
    exact(await executePrivateSourceRecordsQuery(bytes(sample.arguments_utf8), capability(async query => {
      calls += 1;
      assert.deepEqual(query, bytes(sample.query_json_utf8));
      assert.equal(query.length, 318);
      assert.deepEqual(JSON.parse(Buffer.from(query).toString()), JSON.parse(sample.arguments_utf8).request);
      return frame(sample);
    })), sample);
    assert.equal(calls, 1);
    const page = JSON.parse(sample.stdout_utf8);
    assert.deepEqual(page, JSON.parse(sample.response_json_utf8));
    assert.ok(!Object.hasOwn(page, 'packet') && !Object.hasOwn(page, 'next_cursor'));
    const record = page.items[0].evidence;
    assert.equal(page.items[0].type, 'evidence');
    assert.equal(record.value.type, 'canonical_healthkit_record');
    assert.equal(record.value.value.start, '2026-07-02T08:00:00.000000000Z');
    assert.equal(record.reference.locator.uuid, '00000000-0000-0000-0000-000000000001');
    assert.deepEqual(page.evidence, [record.reference]);
    assert.deepEqual(page.limitations.map(value => value.code), ['history_access_unverified', 'history_assessment_observation']);
    assert.equal(page.metadata.history_assessment.observed_at, '2026-07-03T08:59:59.875000000Z');
    assert.equal(page.metadata.history_assessment.capture_completed_at, '2026-07-03T09:00:00.125000000Z');
  }
});

test('unqualified authorization and operation scopes refuse before native reflection or callbacks', async () => {
  const base = JSON.parse(entry.arguments_utf8);
  const changed = change => { const value = structuredClone(base); change(value); return value; };
  const invalid = [ {}, { ...base, detail_level: 'summary' }, { ...base, all_pages: false },
    changed(v => { delete v.detail_level; }),
    changed(v => { v.request.metrics = { type: 'all_available' }; }),
    changed(v => { v.request.metrics.metric_ids = ['steps']; }),
    changed(v => { v.request.sources = { type: 'explicit', source_ids: ['apple_health'], provider_ids: [] }; }),
    changed(v => { v.request.operation = { type: 'derive_packet', kind: 'training', detail_ids: [] }; }),
    changed(v => { v.request.page.cursor = null; }),
    changed(v => { v.request.page.max_items = 2; }),
    changed(v => { v.request.page.max_bytes = 65537; }),
    changed(v => { v.request.dates.range.start_date = '2026-07-01'; }),
    changed(v => { v.request.schema_version = 2; }) ];
  let reflections = 0;
  const poison = new Proxy({}, {
    getPrototypeOf() { reflections += 1; throw new Error('poison'); },
    ownKeys() { reflections += 1; throw new Error('poison'); },
    getOwnPropertyDescriptor() { reflections += 1; throw new Error('poison'); },
    get() { reflections += 1; throw new Error('poison'); },
  });
  for (const value of invalid) {
    let calls = 0;
    await assert.rejects(executePrivateSourceRecordsQuery(bytes(JSON.stringify(value)), capability(async () => {
      calls += 1; return frame();
    })), scope);
    assert.equal(calls, 0);
    await assert.rejects(executePrivateSourceRecordsQuery(bytes(JSON.stringify(value)), poison), scope);
  }
  for (const bad of [bytes('{'), new Uint8Array([255]), new Uint8Array(8193)]) {
    await assert.rejects(executePrivateSourceRecordsQuery(bad, poison), scope);
  }
  assert.equal(reflections, 0);
});

test('input, callback and reply buffers detach across awaits', async () => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let deliver;
  const pending = new Promise(resolve => { deliver = resolve; });
  let sent;
  const original = input();
  const result = executePrivateSourceRecordsQuery(original, capability(query => {
    sent = query; entered(); return pending;
  }));
  original.fill(0);
  await started;
  assert.deepEqual(sent, bytes(entry.query_json_utf8));
  sent.fill(0);
  const reply = frame();
  deliver(reply);
  await Promise.resolve();
  reply.queryJsonUtf8.fill(0); reply.responseJsonUtf8.fill(0);
  exact(await result);
});

test('helper-only approved strings and exact metadata scalars survive without a native policy claim', async () => {
  const page = JSON.parse(entry.response_json_utf8);
  page.items[0].evidence.value.value.start = '2026-07-02T08:00:00.000000001Z';
  page.metadata.helper = 'braces{}[] quote" slash\\ 🧪\n\t';
  Object.defineProperty(page.metadata, '__proto__', { value: { text: 'owned' }, enumerable: true });
  page.metadata.wide = 'WIDE_MARKER';
  const changed = JSON.stringify(page).replace('"WIDE_MARKER"', '18446744073709551615');
  const reply = frame(); reply.responseJsonUtf8 = bytes(changed);
  const result = await executePrivateSourceRecordsQuery(input(), capability(async () => reply));
  assert.match(result.stdout, /"wide": 18446744073709551615/u);
  const projected = JSON.parse(result.stdout);
  assert.equal(projected.items[0].evidence.value.value.start, page.items[0].evidence.value.value.start);
  assert.equal(projected.metadata.helper, page.metadata.helper);
  assert.ok(Object.hasOwn(projected.metadata, '__proto__'));
  assert.deepEqual(projected.metadata.__proto__, { text: 'owned' });
  assert.equal({}.text, undefined);
});

test('wrong capability, accessor DTO, invalid echo/body and provider denial cannot produce stdout', async () => {
  const method = async () => frame();
  for (const cap of [ { schema: 'healthmd.native_validated_source_records_query', schemaVersion: 1, queryValidatedPage: method },
    Object.freeze({ schema: 'healthmd.native_validated_workouts_query', schemaVersion: 1, queryValidatedPage: method }),
    Object.freeze({ schema: 'healthmd.native_validated_source_records_query', schemaVersion: 2, queryValidatedPage: method }),
    Object.freeze({ schema: 'healthmd.native_validated_source_records_query', schemaVersion: 1, queryValidatedPage: method, extra: true }) ]) {
    await assert.rejects(executePrivateSourceRecordsQuery(input(), cap), scope);
  }
  let getters = 0;
  const cap = { schema: 'healthmd.native_validated_source_records_query', schemaVersion: 1 };
  Object.defineProperty(cap, 'queryValidatedPage', { enumerable: true, get() { getters += 1; return method; } });
  await assert.rejects(executePrivateSourceRecordsQuery(input(), Object.freeze(cap)), scope);
  const mutate = change => { const page = JSON.parse(entry.response_json_utf8); change(page); const reply = frame(); reply.responseJsonUtf8 = bytes(JSON.stringify(page)); return reply; };
  const replies = [ null, {}, { ...frame(), extra: true }, { ...frame(), schemaVersion: 2 },
    { ...frame(), queryJsonUtf8: bytes('{}') }, { ...frame(), responseJsonUtf8: new Uint8Array([255]) },
    { ...frame(), responseJsonUtf8: new Uint8Array(65537) },
    mutate(p => { p.packet = null; }), mutate(p => { p.next_cursor = null; }),
    mutate(p => { p.schema_version = 2; }), mutate(p => { p.coverage.status = 'complete'; }),
    mutate(p => { delete p.metadata.history_assessment; }), mutate(p => { p.items = []; }),
    mutate(p => { p.items[0].type = 'metric'; }), mutate(p => { p.items[0].evidence.value = null; }),
    mutate(p => { p.items[0].evidence.value.value.start = null; }),
    mutate(p => { p.items[0].evidence.reference.locator.type = 'summary_key'; }),
    mutate(p => { p.items[0].evidence.metric_ids = ['steps']; }) ];
  const accessor = { ...frame() };
  Object.defineProperty(accessor, 'responseJsonUtf8', { enumerable: true, get() { getters += 1; return bytes(entry.response_json_utf8); } });
  replies.push(accessor);
  for (const reply of replies) await assert.rejects(executePrivateSourceRecordsQuery(input(), capability(async () => reply)), scope);
  await assert.rejects(executePrivateSourceRecordsQuery(input(), capability(async () => { throw new Error('private native detail'); })), scope);
  assert.equal(getters, 0);
});

test('intrinsic byte admission rejects shared buffers and ignores shadowed typed-array getters', async () => {
  let getters = 0;
  const original = input();
  for (const key of ['byteLength', 'buffer']) Object.defineProperty(original, key, { get() { getters += 1; throw new Error('poison'); } });
  exact(await executePrivateSourceRecordsQuery(original, capability(async () => frame())));
  assert.equal(getters, 0);
  if (typeof SharedArrayBuffer !== 'undefined') {
    await assert.rejects(executePrivateSourceRecordsQuery(new Uint8Array(new SharedArrayBuffer(input().length)), capability(async () => frame())), scope);
    const reply = frame(); reply.responseJsonUtf8 = new Uint8Array(new SharedArrayBuffer(1));
    await assert.rejects(executePrivateSourceRecordsQuery(input(), capability(async () => reply)), scope);
  }
});
