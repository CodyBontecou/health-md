import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_SLEEP_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { executePrivateSleepSessionsQuery, PrivateIosV3SleepSessionsScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/private-ios-v3-sleep-sessions.js')));
const raw = readFileSync(new URL('./fixtures/private-ios-v3-sleep-sessions-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),
  '7bdebcbc89c7290edf8365749d3a8efc27a5b6bd021eb779a3d34dff6d4190a5');
const fixture = JSON.parse(raw);
assert.equal(fixture.cases.length, 2);
const entry = fixture.cases[0];
const bytes = text => new Uint8Array(Buffer.from(text));
const input = () => bytes(entry.arguments_utf8);
const frame = (sample = entry) => ({ schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
  queryJsonUtf8: bytes(sample.query_json_utf8), responseJsonUtf8: bytes(sample.response_json_utf8) });
const capability = queryValidatedPage => Object.freeze({
  schema: 'healthmd.native_validated_sleep_sessions_query', schemaVersion: 1, queryValidatedPage,
});
const privateScope = error => error instanceof PrivateIosV3SleepSessionsScope &&
  error.message === 'Private native sleep query unavailable.';
const exact = (result, sample = entry) => {
  assert.deepEqual(result, { stdout: sample.stdout_utf8, stderr: sample.stderr_utf8, exitCode: sample.exit });
  assert.equal(Buffer.byteLength(result.stdout), 8686);
  assert.equal(createHash('sha256').update(result.stdout).digest('hex'), sample.stdout_sha256);
  assert.ok(Object.isFrozen(result));
};

test('synthetic validated page reproduces both actual native complete lossless sleep outputs', async () => {
  // This uses a test port. Actual native installed composition is a separate gate.
  for (const sample of fixture.cases) {
    let calls = 0;
    const result = await executePrivateSleepSessionsQuery(bytes(sample.arguments_utf8), capability(async query => {
      calls += 1;
      assert.deepEqual(query, bytes(sample.query_json_utf8));
      assert.equal(query.length, 510);
      const normalized = JSON.parse(Buffer.from(query).toString());
      assert.deepEqual(normalized.metrics.metric_ids, ['heart_rate', 'sleep_awake', 'sleep_bedtime', 'sleep_core',
        'sleep_deep', 'sleep_in_bed', 'sleep_rem', 'sleep_total', 'sleep_wake']);
      assert.deepEqual(normalized.page, { max_bytes: 65536, max_items: 1 });
      return frame(sample);
    }));
    exact(result, sample);
    const page = JSON.parse(result.stdout);
    assert.ok(!Object.hasOwn(page, 'next_cursor') && !Object.hasOwn(page, 'packet'));
    const original = JSON.parse(sample.response_json_utf8);
    assert.deepEqual(page, original, 'Complete source, evidence, record, coverage and metadata tree');
    assert.equal(page.metadata.history_assessment.observed_at, '2026-07-02T13:59:59.875000000Z');
    assert.equal(page.metadata.history_assessment.capture_completed_at, '2026-07-02T14:00:00.125000000Z');
    assert.equal(page.items[0].sleep_session.local_start, '2026-07-01T22:00:00-07:00');
    assert.equal(page.items[0].sleep_session.session_id, original.items[0].sleep_session.session_id);
    assert.equal(calls, 1);
  }
});

test('helper-only identity, nanosecond, scalar and escaped metadata preservation is not native qualification', async () => {
  // No new golden or native/authentication inference: only serializer/owned DTO controls.
  const value = JSON.parse(entry.response_json_utf8);
  const session = value.items[0].sleep_session;
  session.session_id = 'sleep:' + 'b'.repeat(64);
  value.metadata.history_assessment.observed_at = '2026-07-02T13:59:59.875000001Z';
  value.metadata.history_assessment.capture_completed_at = '2026-07-02T14:00:00.125000001Z';
  value.metadata.helper_text = 'quote" slash\\ brackets{}[] comma, colon: 🧪\n\t';
  Object.defineProperty(value.metadata, '__proto__', { value: { text: 'owned dictionary key' }, enumerable: true });
  const changed = JSON.stringify(value).replace('"sample_count":1', '"sample_count":9223372036854775807')
    .replace('"awake_duration_seconds":0', '"awake_duration_seconds":0.125');
  const response = frame(); response.responseJsonUtf8 = bytes(changed);
  const result = await executePrivateSleepSessionsQuery(input(), capability(async () => response));
  assert.match(result.stdout, /"sample_count": 9223372036854775807/u);
  assert.match(result.stdout, /"awake_duration_seconds": 0\.125/u);
  const projected = JSON.parse(result.stdout); // Not used to compare the exact wide integer.
  assert.equal(projected.items[0].sleep_session.session_id, session.session_id);
  assert.equal(projected.metadata.history_assessment.observed_at, value.metadata.history_assessment.observed_at);
  assert.equal(projected.metadata.history_assessment.capture_completed_at, value.metadata.history_assessment.capture_completed_at);
  assert.equal(projected.metadata.helper_text, value.metadata.helper_text);
  assert.ok(Object.hasOwn(projected.metadata, '__proto__'));
  assert.deepEqual(projected.metadata.__proto__, { text: 'owned dictionary key' });
  assert.equal({}.text, undefined);
});

test('argument, dispatched request and reply views have independent ownership across awaits', async () => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let deliver;
  const pending = new Promise(resolve => { deliver = resolve; });
  const originalInput = input();
  let sent;
  const result = executePrivateSleepSessionsQuery(originalInput, capability(query => {
    sent = query;
    entered();
    return pending;
  }));
  originalInput.fill(0);
  await started;
  assert.deepEqual(sent, bytes(entry.query_json_utf8));
  sent.fill(0);
  const reply = frame();
  deliver(reply);
  await Promise.resolve(); // Adapter owns both replies before parser/canonical yields.
  reply.queryJsonUtf8.fill(0); reply.responseJsonUtf8.fill(0);
  exact(await result);
});

test('only exact typed argument scope and frozen native purpose are admitted before dispatch', async () => {
  const original = JSON.parse(entry.arguments_utf8);
  const bad = ['{}', '[1]', '{', ' '.repeat(8193),
    JSON.stringify({ ...original, detail_level: 'summary' }), JSON.stringify({ ...original, all_pages: true }),
    JSON.stringify({ ...original, include_naps: true }),
    JSON.stringify({ ...original, metrics: { type: 'all_available' } }),
    JSON.stringify({ ...original, page: { ...original.page, cursor: null } }),
    JSON.stringify({ ...original, page: { ...original.page, max_items: 2 } }),
    JSON.stringify({ ...original, window: { ...original.window, duration_seconds: 14401 } })];
  for (const text of bad) {
    let calls = 0;
    await assert.rejects(executePrivateSleepSessionsQuery(bytes(text), capability(async () => {
      calls += 1; return frame();
    })), privateScope);
    assert.equal(calls, 0);
  }
  let calls = 0, getters = 0;
  const valid = capability(async () => { calls += 1; return frame(); });
  for (const cap of [{ ...valid }, Object.freeze({ ...valid, schema: 'healthmd.native_validated_metric_series_query' }),
    Object.freeze({ ...valid, schemaVersion: 2 }), Object.freeze({ ...valid, extra: true })]) {
    await assert.rejects(executePrivateSleepSessionsQuery(input(), cap), privateScope);
  }
  const accessor = Object.freeze(Object.defineProperty({ schema: valid.schema, schemaVersion: 1 },
    'queryValidatedPage', { enumerable: true, get() { getters += 1; return valid.queryValidatedPage; } }));
  await assert.rejects(executePrivateSleepSessionsQuery(input(), accessor), privateScope);
  assert.equal(getters, 0); assert.equal(calls, 0);
});

test('wrong page representation/profile and native faults fail before returning any output', async () => {
  const mutate = change => {
    const body = JSON.parse(entry.response_json_utf8); change(body); return bytes(JSON.stringify(body));
  };
  const bodies = [bytes('[]'), new Uint8Array([0xff]), new Uint8Array(65537),
    mutate(body => { body.schema = 'wrong'; }), mutate(body => { body.items = []; }),
    mutate(body => { body.items[0].type = 'metric'; }), mutate(body => { body.metadata = null; }),
    mutate(body => { body.metadata.history_assessment = null; }), mutate(body => { body.next_cursor = null; }),
    mutate(body => { body.packet = null; }), mutate(body => { body.items[0].sleep_session.session_id = 7; }),
    mutate(body => { delete body.items[0].sleep_session.start; }),
    mutate(body => { body.items[0].sleep_session.stage_durations_seconds = []; }),
    mutate(body => { body.items[0].sleep_session.physiology[0].sample_count = 1.25; }),
    bytes(entry.response_json_utf8.replace('"sample_count":1', '"sample_count":9223372036854775808'))];
  for (const body of bodies) {
    let calls = 0;
    await assert.rejects(executePrivateSleepSessionsQuery(input(), capability(async () => {
      calls += 1; const reply = frame(); reply.responseJsonUtf8 = body; return reply;
    })), privateScope);
    assert.equal(calls, 1);
  }
  const malformed = frame(); malformed.queryJsonUtf8 = bytes('{}');
  await assert.rejects(executePrivateSleepSessionsQuery(input(), capability(async () => malformed)), privateScope);
  const wrong = { ...frame(), extra: true };
  await assert.rejects(executePrivateSleepSessionsQuery(input(), capability(async () => wrong)), privateScope);
  let calls = 0;
  await assert.rejects(executePrivateSleepSessionsQuery(input(), capability(async () => {
    calls += 1; throw Error('private native validator rejected the page');
  })), privateScope);
  assert.equal(calls, 1);
});

test('native DTO accessors never execute and byte intrinsics reject shared storage', async () => {
  let getters = 0;
  const reply = frame();
  Object.defineProperty(reply, 'responseJsonUtf8', { enumerable: true, get() { getters += 1; return bytes(entry.response_json_utf8); } });
  await assert.rejects(executePrivateSleepSessionsQuery(input(), capability(async () => reply)), privateScope);
  assert.equal(getters, 0);
  class HostileBytes extends Uint8Array {
    get buffer() { getters += 1; throw Error('not read'); }
    get byteLength() { getters += 1; throw Error('not read'); }
    [Symbol.iterator]() { getters += 1; throw Error('not read'); }
  }
  const rawResponse = bytes(entry.response_json_utf8), hostile = new HostileBytes(rawResponse.length);
  Uint8Array.prototype.set.call(hostile, rawResponse);
  const owned = frame(); owned.responseJsonUtf8 = hostile;
  exact(await executePrivateSleepSessionsQuery(input(), capability(async () => owned)));
  assert.equal(getters, 0);
  const shared = frame(); shared.responseJsonUtf8 = new Uint8Array(new SharedArrayBuffer(rawResponse.length));
  shared.responseJsonUtf8.set(rawResponse);
  await assert.rejects(executePrivateSleepSessionsQuery(input(), capability(async () => shared)), privateScope);
});
