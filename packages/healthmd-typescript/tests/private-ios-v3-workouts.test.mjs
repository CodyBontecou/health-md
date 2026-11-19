import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_WORKOUT_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { executePrivateWorkoutsQuery, PrivateIosV3WorkoutsScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/private-ios-v3-workouts.js')));
const raw = readFileSync(new URL('./fixtures/private-ios-v3-workouts-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),
  '29b581b504e6efe9af46741aed6eafcfd5548143eb57d5a256cdd4719b92fa46');
const fixture = JSON.parse(raw);
assert.equal(fixture.cases.length, 2);
assert.equal(fixture.native_receipt_sha256, '3e06ac8f42df7084c89c4a343fddeb7d690ad407c8006df07a631821274993ac');
const entry = fixture.cases[0];
const bytes = text => new Uint8Array(Buffer.from(text));
const input = () => bytes(entry.arguments_utf8);
const frame = (sample = entry) => ({ schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
  queryJsonUtf8: bytes(sample.query_json_utf8), responseJsonUtf8: bytes(sample.response_json_utf8) });
const capability = queryValidatedPage => Object.freeze({
  schema: 'healthmd.native_validated_workouts_query', schemaVersion: 1, queryValidatedPage,
});
const scope = error => error instanceof PrivateIosV3WorkoutsScope &&
  error.message === 'Private native workouts query unavailable.';
const exact = (value, sample = entry) => {
  assert.deepEqual(value, { stdout: sample.stdout_utf8, stderr: sample.stderr_utf8, exitCode: sample.exit });
  assert.equal(Buffer.byteLength(value.stdout), 3318);
  assert.equal(createHash('sha256').update(value.stdout).digest('hex'), sample.stdout_sha256);
  assert.ok(Object.isFrozen(value));
};

test('test capability projects both actual native summary workouts byte-exact, not installed qualification', async () => {
  for (const sample of fixture.cases) {
    let calls = 0;
    exact(await executePrivateWorkoutsQuery(bytes(sample.arguments_utf8), capability(async query => {
      calls += 1;
      assert.deepEqual(query, bytes(sample.query_json_utf8));
      assert.equal(query.length, 310);
      const parsed = JSON.parse(Buffer.from(query).toString());
      assert.deepEqual(parsed.metrics, { metric_ids: ['workouts'], type: 'explicit' });
      assert.deepEqual(parsed.operation, { type: 'workout_listing' });
      assert.deepEqual(parsed.dates, { range: { start_date: '2026-07-02', end_date: '2026-07-02' }, type: 'exact' });
      assert.deepEqual(parsed.page, { max_bytes: 65536, max_items: 1 });
      return frame(sample);
    })), sample);
    assert.equal(calls, 1);
    const page = JSON.parse(sample.stdout_utf8);
    assert.deepEqual(page, JSON.parse(sample.response_json_utf8));
    assert.ok(!Object.hasOwn(page, 'packet') && !Object.hasOwn(page, 'next_cursor'));
    assert.equal(page.items[0].workout.activity, 'running');
    assert.equal(page.items[0].workout.start, '2026-07-02T17:00:00Z');
    assert.deepEqual(page.limitations.map(item => item.code), ['history_access_unverified', 'history_assessment_observation']);
    assert.equal(page.metadata.history_assessment.observed_at, '2026-07-02T19:59:59.875000000Z');
    assert.equal(page.metadata.history_assessment.capture_completed_at, '2026-07-02T20:00:00.125000000Z');
  }
});

test('helper-only opaque identities, exact integers and escaped metadata survive without native-policy claims', async () => {
  const page = JSON.parse(entry.response_json_utf8);
  page.items[0].workout.workout_id = 'workout:different-native-approved-id';
  page.metadata.history_assessment.observed_at = '2026-07-02T19:59:59.875000001Z';
  page.metadata.helper = 'brackets {}[] quote" slash\\ 🧪\n\t';
  Object.defineProperty(page.metadata, '__proto__', { value: { text: 'owned key' }, enumerable: true });
  page.metadata.wide = 'WIDE_MARKER';
  const changed = JSON.stringify(page).replace('"WIDE_MARKER"', '18446744073709551615');
  const reply = frame(); reply.responseJsonUtf8 = bytes(changed);
  const result = await executePrivateWorkoutsQuery(input(), capability(async () => reply));
  assert.match(result.stdout, /"wide": 18446744073709551615/u);
  const projected = JSON.parse(result.stdout);
  assert.equal(projected.items[0].workout.workout_id, page.items[0].workout.workout_id);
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
  const result = executePrivateWorkoutsQuery(original, capability(query => {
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
  const invalid = [ {}, { ...base, detail_level: 'lossless' }, { ...base, sources: { type: 'all_available' } },
    { ...base, all_pages: true }, { ...base, page: { ...base.page, cursor: null } },
    { ...base, page: { ...base.page, max_items: 2 } },
    { ...base, dates: { type: 'exact', start_date: '2026-07-02', end_date: '2026-07-02' } },
    { ...base, dates: { type: 'exact', range: { start_date: '2026-07-01', end_date: '2026-07-02' } } } ];
  for (const value of invalid) {
    let calls = 0;
    await assert.rejects(executePrivateWorkoutsQuery(bytes(JSON.stringify(value)), capability(async () => {
      calls += 1; return frame();
    })), scope);
    assert.equal(calls, 0);
  }
  for (const bad of [bytes('{'), new Uint8Array([255]), new Uint8Array(8193)]) {
    await assert.rejects(executePrivateWorkoutsQuery(bad, capability(async () => assert.fail('unexpected callback'))), scope);
  }
});

test('purpose, DTO ownership, bounds and unsupported representations fail privately without a result', async () => {
  const method = async () => frame();
  for (const value of [ { schema: 'healthmd.native_validated_workouts_query', schemaVersion: 1, queryValidatedPage: method },
    Object.freeze({ schema: 'healthmd.native_validated_sleep_sessions_query', schemaVersion: 1, queryValidatedPage: method }),
    Object.freeze({ schema: 'healthmd.native_validated_workouts_query', schemaVersion: 2, queryValidatedPage: method }),
    Object.freeze({ schema: 'healthmd.native_validated_workouts_query', schemaVersion: 1, queryValidatedPage: method, extra: true }) ]) {
    await assert.rejects(executePrivateWorkoutsQuery(input(), value), scope);
  }
  let getters = 0;
  const accessor = { schema: 'healthmd.native_validated_workouts_query', schemaVersion: 1 };
  Object.defineProperty(accessor, 'queryValidatedPage', { enumerable: true, get() { getters += 1; return method; } });
  await assert.rejects(executePrivateWorkoutsQuery(input(), Object.freeze(accessor)), scope);
  assert.equal(getters, 0);
  const mutate = change => { const page = JSON.parse(entry.response_json_utf8); change(page); const reply = frame(); reply.responseJsonUtf8 = bytes(JSON.stringify(page)); return reply; };
  const badReplies = [null, {}, { ...frame(), extra: true }, { ...frame(), schemaVersion: 2 },
    { ...frame(), queryJsonUtf8: bytes('{}') }, { ...frame(), responseJsonUtf8: new Uint8Array([255]) },
    { ...frame(), responseJsonUtf8: new Uint8Array(65537) },
    mutate(p => { p.packet = null; }), mutate(p => { p.next_cursor = null; }),
    mutate(p => { p.schema_version = 2; }), mutate(p => { p.coverage.status = 'complete'; }),
    mutate(p => { p.coverage.days_considered = 2; }), mutate(p => { delete p.metadata.history_assessment; }),
    mutate(p => { p.items[0].type = 'sleep_session'; }), mutate(p => { p.items = []; }),
    mutate(p => { p.items[0].workout.details = { duration: { type: 'duration', seconds: 3600 } }; }),
    mutate(p => { p.items[0].workout.evidence_ids = ['new']; }),
    mutate(p => { p.items[0].workout.start = null; }), mutate(p => { delete p.items[0].workout.end; }) ];
  const replyGetter = { ...frame() };
  Object.defineProperty(replyGetter, 'responseJsonUtf8', { enumerable: true, get() { getters += 1; return bytes(entry.response_json_utf8); } });
  badReplies.push(replyGetter);
  for (const reply of badReplies) await assert.rejects(executePrivateWorkoutsQuery(input(), capability(async () => reply)), scope);
  await assert.rejects(executePrivateWorkoutsQuery(input(), capability(async () => { throw new Error('private provider contents'); })), scope);
  assert.equal(getters, 0);
});

test('typed array intrinsic admission rejects shared buffers and does not evaluate shadowed getters', async () => {
  let getters = 0;
  const original = input();
  for (const name of ['byteLength', 'buffer']) Object.defineProperty(original, name, { get() { getters += 1; throw new Error('getter'); } });
  exact(await executePrivateWorkoutsQuery(original, capability(async () => frame())));
  assert.equal(getters, 0);
  if (typeof SharedArrayBuffer !== 'undefined') {
    await assert.rejects(executePrivateWorkoutsQuery(new Uint8Array(new SharedArrayBuffer(input().length)), capability(async () => assert.fail('shared input'))), scope);
    const sharedReply = frame(); sharedReply.responseJsonUtf8 = new Uint8Array(new SharedArrayBuffer(1));
    await assert.rejects(executePrivateWorkoutsQuery(input(), capability(async () => sharedReply)), scope);
  }
});
