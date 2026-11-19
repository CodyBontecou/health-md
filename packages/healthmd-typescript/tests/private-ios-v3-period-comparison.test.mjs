import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_COMPARISON_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { executePrivatePeriodComparisonQuery, PrivateIosV3PeriodComparisonScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/private-ios-v3-period-comparison.js')));
const raw = readFileSync(new URL('./fixtures/private-ios-v3-period-comparison-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),
  'f5a2fa2ba23413e00b2b3db7a0a10f6a62c29bfdb46ca184a45bba2b293b73be');
const fixture = JSON.parse(raw);
assert.equal(fixture.cases.length, 2);
assert.equal(fixture.native_receipt_sha256, 'd161e942ba2566956cb0702ab281418d427d6e9bd8421cb5de0c34998ae04ae7');
const entry = fixture.cases[0];
const bytes = text => new Uint8Array(Buffer.from(text));
const input = () => bytes(entry.arguments_utf8);
const frame = (sample = entry) => ({ schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
  queryJsonUtf8: bytes(sample.query_json_utf8), responseJsonUtf8: bytes(sample.response_json_utf8) });
const capability = queryValidatedPage => Object.freeze({
  schema: 'healthmd.native_validated_period_comparison_query', schemaVersion: 1, queryValidatedPage,
});
const scope = error => error instanceof PrivateIosV3PeriodComparisonScope &&
  error.message === 'Private native period comparison query unavailable.';
const exact = (value, sample = entry) => {
  assert.deepEqual(value, { stdout: sample.stdout_utf8, stderr: sample.stderr_utf8, exitCode: sample.exit });
  assert.equal(Buffer.byteLength(value.stdout), 4530);
  assert.equal(createHash('sha256').update(value.stdout).digest('hex'), sample.stdout_sha256);
  assert.ok(Object.isFrozen(value));
};

test('test port projects both actual native zero-baseline comparison outputs byte-exact, not installed proof', async () => {
  for (const sample of fixture.cases) {
    let calls = 0;
    exact(await executePrivatePeriodComparisonQuery(bytes(sample.arguments_utf8), capability(async query => {
      calls += 1;
      assert.deepEqual(query, bytes(sample.query_json_utf8));
      assert.equal(query.length, 482);
      const parsed = JSON.parse(Buffer.from(query).toString());
      assert.deepEqual(parsed.metrics, { metric_ids: ['steps'], type: 'explicit' });
      assert.deepEqual(parsed.operation, { type: 'period_comparison',
        first: { start_date: '2026-05-01', end_date: '2026-05-01' },
        second: { start_date: '2026-05-02', end_date: '2026-05-02' },
        aggregations: [{ metric_id: 'steps', kind: 'sum' }] });
      assert.deepEqual(parsed.page, { max_items: 1, max_bytes: 65536 });
      return frame(sample);
    })), sample);
    assert.equal(calls, 1);
    const page = JSON.parse(sample.stdout_utf8);
    assert.deepEqual(page, JSON.parse(sample.response_json_utf8));
    assert.ok(!Object.hasOwn(page, 'packet') && !Object.hasOwn(page, 'next_cursor'));
    const comparison = page.items[0].comparison;
    assert.deepEqual(comparison.first_value, { type: 'count', value: 0 });
    assert.deepEqual(comparison.second_value, { type: 'count', value: 5 });
    assert.deepEqual(comparison.absolute_change, { type: 'count', value: 5 });
    assert.equal(comparison.direction, 'increased');
    assert.ok(!Object.hasOwn(comparison, 'percent_change'));
    assert.equal(sample.stdout_utf8.includes('"percent_change"'), false);
    assert.deepEqual(comparison.limitations.map(item => item.code), ['zero_baseline']);
    assert.deepEqual(page.limitations.map(item => item.code), ['history_access_unverified', 'history_assessment_observation']);
    assert.equal(page.metadata.history_assessment.observed_at, '2026-05-03T08:59:59.875000000Z');
  }
});

test('helper-only exact signed-count and opaque metadata preservation does not qualify native policy', async () => {
  const page = JSON.parse(entry.response_json_utf8);
  page.items[0].comparison.second_value.value = 'I64_TOKEN';
  page.items[0].comparison.absolute_change.value = 'I64_TOKEN';
  page.metadata.wide = 'U64_TOKEN';
  page.metadata.history_assessment.observed_at = '2026-05-03T08:59:59.875000001Z';
  page.metadata.helper = 'quotes" slash\\ brackets{}[] 🧪\n\t';
  Object.defineProperty(page.metadata, '__proto__', { value: { text: 'owned key' }, enumerable: true });
  const changed = JSON.stringify(page).replaceAll('"I64_TOKEN"', '9223372036854775807')
    .replace('"U64_TOKEN"', '18446744073709551615');
  const reply = frame(); reply.responseJsonUtf8 = bytes(changed);
  const result = await executePrivatePeriodComparisonQuery(input(), capability(async () => reply));
  assert.equal((result.stdout.match(/"value": 9223372036854775807/gu) ?? []).length, 2);
  assert.match(result.stdout, /"wide": 18446744073709551615/u);
  const projected = JSON.parse(result.stdout); // Exact wide values were asserted as raw decimal tokens above.
  assert.equal(projected.metadata.history_assessment.observed_at, page.metadata.history_assessment.observed_at);
  assert.equal(projected.metadata.helper, page.metadata.helper);
  assert.ok(Object.hasOwn(projected.metadata, '__proto__'));
  assert.deepEqual(projected.metadata.__proto__, { text: 'owned key' });
  assert.equal({}.text, undefined);
});

test('arguments, dispatched request and reply views detach at each await frontier', async () => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let deliver;
  const pending = new Promise(resolve => { deliver = resolve; });
  const original = input();
  let sent;
  const result = executePrivatePeriodComparisonQuery(original, capability(query => {
    sent = query;
    entered();
    return pending;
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

test('fixed scope rejects malformed or neighboring argv before any native call', async () => {
  const base = JSON.parse(entry.arguments_utf8);
  const invalid = [ {}, { ...base, detail_level: 'summary' }, { ...base, sources: { type: 'all_available' } },
    { ...base, all_pages: true }, { ...base, page: { ...base.page, cursor: null } },
    { ...base, page: { ...base.page, max_items: 2 } },
    { ...base, dates: { type: 'exact', start_date: '2026-05-01', end_date: '2026-05-02' } },
    { ...base, first: { start_date: '2026-05-01', end_date: '2026-05-02' } },
    { ...base, metrics: { type: 'all_available' } },
    { ...base, aggregations: [{ metric_id: 'steps', kind: 'average' }] },
    { ...base, aggregations: [{ metric_id: 'steps', kind: 'sum', expected_unit: 'count' }] } ];
  for (const value of invalid) {
    let calls = 0;
    await assert.rejects(executePrivatePeriodComparisonQuery(bytes(JSON.stringify(value)), capability(async () => {
      calls += 1; return frame();
    })), scope);
    assert.equal(calls, 0);
  }
  for (const bad of [bytes('{'), new Uint8Array([255]), new Uint8Array(8193)]) {
    await assert.rejects(executePrivatePeriodComparisonQuery(bad, capability(async () => assert.fail('unexpected callback'))), scope);
  }
});

test('purpose, DTO ownership, bounds and unsupported representations fail privately without a result', async () => {
  const method = async () => frame();
  for (const value of [ { schema: 'healthmd.native_validated_period_comparison_query', schemaVersion: 1, queryValidatedPage: method },
    Object.freeze({ schema: 'healthmd.native_validated_sleep_sessions_query', schemaVersion: 1, queryValidatedPage: method }),
    Object.freeze({ schema: 'healthmd.native_validated_period_comparison_query', schemaVersion: 2, queryValidatedPage: method }),
    Object.freeze({ schema: 'healthmd.native_validated_period_comparison_query', schemaVersion: 1, queryValidatedPage: method, extra: true }) ]) {
    await assert.rejects(executePrivatePeriodComparisonQuery(input(), value), scope);
  }
  let getters = 0;
  const accessor = { schema: 'healthmd.native_validated_period_comparison_query', schemaVersion: 1 };
  Object.defineProperty(accessor, 'queryValidatedPage', { enumerable: true, get() { getters += 1; return method; } });
  await assert.rejects(executePrivatePeriodComparisonQuery(input(), Object.freeze(accessor)), scope);
  assert.equal(getters, 0);
  const mutate = change => { const page = JSON.parse(entry.response_json_utf8); change(page); const reply = frame(); reply.responseJsonUtf8 = bytes(JSON.stringify(page)); return reply; };
  const badReplies = [null, {}, { ...frame(), extra: true }, { ...frame(), schemaVersion: 2 },
    { ...frame(), queryJsonUtf8: bytes('{}') }, { ...frame(), responseJsonUtf8: new Uint8Array([255]) },
    { ...frame(), responseJsonUtf8: new Uint8Array(65537) },
    mutate(p => { p.packet = null; }), mutate(p => { p.next_cursor = null; }),
    mutate(p => { p.schema_version = 2; }), mutate(p => { p.coverage.status = 'complete'; }),
    mutate(p => { p.coverage.days_considered = 3; }), mutate(p => { delete p.metadata.history_assessment; }),
    mutate(p => { p.items[0].type = 'sleep_session'; }), mutate(p => { p.items = []; }),
    mutate(p => { p.items[0].comparison.percent_change = null; }),
    mutate(p => { p.items[0].comparison.percent_change = 0; }),
    mutate(p => { delete p.items[0].comparison.first_value; }),
    mutate(p => { p.items[0].comparison.first_value = null; }),
    mutate(p => { p.items[0].comparison.second_value.value = 5.5; }),
    mutate(p => { p.items[0].comparison.absolute_change.value = '5'; }),
    mutate(p => { p.items[0].comparison.second_value.type = 'quantity'; }),
    mutate(p => { p.items[0].comparison.aggregation.kind = 'average'; }),
    mutate(p => { p.items[0].comparison.coverage.days_with_values = 1; }),
    mutate(p => { delete p.items[0].comparison.second_range; }) ];
  const replyGetter = { ...frame() };
  Object.defineProperty(replyGetter, 'responseJsonUtf8', { enumerable: true, get() { getters += 1; return bytes(entry.response_json_utf8); } });
  badReplies.push(replyGetter);
  for (const reply of badReplies) await assert.rejects(executePrivatePeriodComparisonQuery(input(), capability(async () => reply)), scope);
  await assert.rejects(executePrivatePeriodComparisonQuery(input(), capability(async () => { throw new Error('private provider contents'); })), scope);
  assert.equal(getters, 0);
});

test('typed array intrinsic admission rejects shared buffers and does not evaluate shadowed getters', async () => {
  let getters = 0;
  const original = input();
  for (const name of ['byteLength', 'buffer']) Object.defineProperty(original, name, { get() { getters += 1; throw new Error('getter'); } });
  exact(await executePrivatePeriodComparisonQuery(original, capability(async () => frame())));
  assert.equal(getters, 0);
  if (typeof SharedArrayBuffer !== 'undefined') {
    await assert.rejects(executePrivatePeriodComparisonQuery(new Uint8Array(new SharedArrayBuffer(input().length)), capability(async () => assert.fail('shared input'))), scope);
    const sharedReply = frame(); sharedReply.responseJsonUtf8 = new Uint8Array(new SharedArrayBuffer(1));
    await assert.rejects(executePrivatePeriodComparisonQuery(input(), capability(async () => sharedReply)), scope);
  }
});
