import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_ALIGNMENT_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { executePrivateTrainingAlignmentQuery, PrivateIosV3TrainingAlignmentScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/private-ios-v3-training-alignment.js')));
const { runDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/host.js')));
const { runClosedDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/closed-host.js')));
const raw = readFileSync(new URL('./fixtures/private-ios-v3-training-alignment-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),
  '9e3ca4ce50aa352fc5c60019450e5d7e55c7fc97a36736f527a23b1d88aa8fa5');
const fixture = JSON.parse(raw);
assert.equal(fixture.cases.length, 2);
assert.equal(fixture.native_receipt_sha256, '1971332f64309e6998579b67aa1dc87fc9d4b61384ebb8dc0e74ad03681bd828');
const entry = fixture.cases[0];
const bytes = text => new Uint8Array(Buffer.from(text));
const input = () => bytes(entry.arguments_utf8);
const frame = (sample = entry) => ({ schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
  queryJsonUtf8: bytes(sample.query_json_utf8), responseJsonUtf8: bytes(sample.response_json_utf8) });
const capability = queryValidatedPage => Object.freeze({
  schema: 'healthmd.native_validated_training_alignment_query', schemaVersion: 1, queryValidatedPage,
});
const scope = error => error instanceof PrivateIosV3TrainingAlignmentScope &&
  error.message === 'Private native training alignment query unavailable.';
const exact = (value, sample = entry) => {
  assert.deepEqual(value, { stdout: sample.stdout_utf8, stderr: sample.stderr_utf8, exitCode: sample.exit });
  assert.equal(Buffer.byteLength(value.stdout), 7788);
  assert.equal(createHash('sha256').update(value.stdout).digest('hex'), sample.stdout_sha256);
  assert.ok(Object.isFrozen(value));
};

test('test capability projects both actual native lossless factual alignment byte-exact, not installed qualification', async () => {
  for (const sample of fixture.cases) {
    let calls = 0;
    exact(await executePrivateTrainingAlignmentQuery(bytes(sample.arguments_utf8), capability(async query => {
      calls += 1;
      assert.deepEqual(query, bytes(sample.query_json_utf8));
      assert.equal(query.length, 539);
      const parsed = JSON.parse(Buffer.from(query).toString());
      assert.deepEqual(parsed.metrics, { metric_ids: ['sleep_awake', 'sleep_bedtime', 'sleep_core',
        'sleep_deep', 'sleep_in_bed', 'sleep_rem', 'sleep_total', 'sleep_wake', 'workouts'], type: 'explicit' });
      assert.deepEqual(parsed.operation, { type: 'workout_sleep_alignment', include_naps: false,
        workout_activity: 'running', window: { duration_seconds: 14400, start_offset_seconds: 0 } });
      assert.deepEqual(parsed.dates, { range: { start_date: '2026-07-01', end_date: '2026-07-02' }, type: 'exact' });
      assert.deepEqual(parsed.page, { max_bytes: 65536, max_items: 1 });
      return frame(sample);
    })), sample);
    assert.equal(calls, 1);
    const sourceAlignment = JSON.parse(sample.response_json_utf8).items[0].workout_sleep_alignment;
    assert.equal(sourceAlignment.status, 'complete');
    assert.equal(sourceAlignment.preceding_sleep.elapsed_duration_seconds, 14400);
    assert.equal(sourceAlignment.following_sleep.elapsed_duration_seconds, 14400);
    assert.equal(sourceAlignment.seconds_from_preceding_sleep, 39600);
    assert.equal(sourceAlignment.seconds_until_following_sleep, 18000);
    const page = JSON.parse(sample.stdout_utf8);
    assert.deepEqual(page, JSON.parse(sample.response_json_utf8));
    assert.ok(!Object.hasOwn(page, 'packet') && !Object.hasOwn(page, 'next_cursor'));
    assert.equal(page.items[0].workout_sleep_alignment.workout.activity, 'running');
    assert.equal(page.items[0].workout_sleep_alignment.workout.start, '2026-07-02T17:00:00Z');
    assert.deepEqual(page.limitations.map(item => item.code), ['history_access_unverified', 'history_assessment_observation', 'temporal_alignment_only']);
    assert.equal(page.metadata.history_assessment.observed_at, '2026-07-03T08:59:59.875000000Z');
    assert.equal(page.metadata.history_assessment.capture_completed_at, '2026-07-03T09:00:00.125000000Z');
  }
});

test('helper-only opaque identities, exact integers and escaped metadata survive without native-policy claims', async () => {
  const page = JSON.parse(entry.response_json_utf8);
  page.items[0].workout_sleep_alignment.workout.workout_id = 'workout:different-native-approved-id';
  page.items[0].workout_sleep_alignment.alignment_id = 'alignment:different-native-approved-id';
  page.items[0].workout_sleep_alignment.preceding_sleep.session_id = 'sleep:opaque-id';
  page.items[0].workout_sleep_alignment.seconds_from_preceding_sleep = 39600.125;
  page.coverage.missing[0].reason = 'opaque native reason';
  page.metadata.history_assessment.observed_at = '2026-07-03T08:59:59.875000001Z';
  page.metadata.helper = 'brackets {}[] quote" slash\\ 🧪\n\t';
  Object.defineProperty(page.metadata, '__proto__', { value: { text: 'owned key' }, enumerable: true });
  page.metadata.wide = 'WIDE_MARKER';
  const changed = JSON.stringify(page).replace('"WIDE_MARKER"', '18446744073709551615');
  const reply = frame(); reply.responseJsonUtf8 = bytes(changed);
  const result = await executePrivateTrainingAlignmentQuery(input(), capability(async () => reply));
  assert.match(result.stdout, /"wide": 18446744073709551615/u);
  const projected = JSON.parse(result.stdout);
  assert.equal(projected.items[0].workout_sleep_alignment.workout.workout_id, page.items[0].workout_sleep_alignment.workout.workout_id);
  assert.equal(projected.items[0].workout_sleep_alignment.alignment_id, page.items[0].workout_sleep_alignment.alignment_id);
  assert.equal(projected.items[0].workout_sleep_alignment.preceding_sleep.session_id, 'sleep:opaque-id');
  assert.equal(projected.items[0].workout_sleep_alignment.seconds_from_preceding_sleep, 39600.125);
  assert.equal(projected.coverage.missing[0].reason, 'opaque native reason');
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
  const result = executePrivateTrainingAlignmentQuery(original, capability(query => {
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
    { ...base, dates: { type: 'exact', range: { start_date: '2026-07-01', end_date: '2026-07-03' } } },
    { ...base, include_naps: true }, { ...base, workout_activity: 'cycling' },
    { ...base, window: { duration_seconds: 14401, start_offset_seconds: 0 } } ];
  for (const value of invalid) {
    let calls = 0;
    await assert.rejects(executePrivateTrainingAlignmentQuery(bytes(JSON.stringify(value)), capability(async () => {
      calls += 1; return frame();
    })), scope);
    assert.equal(calls, 0);
  }
  for (const bad of [bytes('{'), new Uint8Array([255]), new Uint8Array(8193)]) {
    await assert.rejects(executePrivateTrainingAlignmentQuery(bad, capability(async () => assert.fail('unexpected callback'))), scope);
  }
});

test('purpose, DTO ownership, bounds and unsupported representations fail privately without a result', async () => {
  const method = async () => frame();
  for (const value of [ { schema: 'healthmd.native_validated_training_alignment_query', schemaVersion: 1, queryValidatedPage: method },
    Object.freeze({ schema: 'healthmd.native_validated_sleep_sessions_query', schemaVersion: 1, queryValidatedPage: method }),
    Object.freeze({ schema: 'healthmd.native_validated_training_alignment_query', schemaVersion: 2, queryValidatedPage: method }),
    Object.freeze({ schema: 'healthmd.native_validated_training_alignment_query', schemaVersion: 1, queryValidatedPage: method, extra: true }) ]) {
    await assert.rejects(executePrivateTrainingAlignmentQuery(input(), value), scope);
  }
  let getters = 0;
  const accessor = { schema: 'healthmd.native_validated_training_alignment_query', schemaVersion: 1 };
  Object.defineProperty(accessor, 'queryValidatedPage', { enumerable: true, get() { getters += 1; return method; } });
  await assert.rejects(executePrivateTrainingAlignmentQuery(input(), Object.freeze(accessor)), scope);
  assert.equal(getters, 0);
  const mutate = change => { const page = JSON.parse(entry.response_json_utf8); change(page); const reply = frame(); reply.responseJsonUtf8 = bytes(JSON.stringify(page)); return reply; };
  const badReplies = [null, {}, { ...frame(), extra: true }, { ...frame(), schemaVersion: 2 },
    { ...frame(), queryJsonUtf8: bytes('{}') }, { ...frame(), responseJsonUtf8: new Uint8Array([255]) },
    { ...frame(), responseJsonUtf8: new Uint8Array(65537) },
    mutate(p => { p.packet = null; }), mutate(p => { p.next_cursor = null; }),
    mutate(p => { p.schema_version = 2; }), mutate(p => { p.coverage.status = 'complete'; }),
    mutate(p => { p.coverage.days_considered = 3; }), mutate(p => { delete p.metadata.history_assessment; }),
    mutate(p => { p.items[0].type = 'sleep_session'; }), mutate(p => { p.items = []; }),
    mutate(p => { p.items[0].workout_sleep_alignment.workout.details = { duration: { type: 'duration', seconds: 3600 } }; }),
    mutate(p => { p.items[0].workout_sleep_alignment.workout.evidence_ids = ['new']; }),
    mutate(p => { p.items[0].workout_sleep_alignment.following_sleep = null; }),
    mutate(p => { delete p.items[0].workout_sleep_alignment.preceding_sleep; }),
    mutate(p => { delete p.items[0].workout_sleep_alignment.seconds_until_following_sleep; }),
    mutate(p => { p.items[0].workout_sleep_alignment.status = 'partial'; }),
    mutate(p => { p.items[0].workout_sleep_alignment.following_sleep.physiology = [{}]; }),
    mutate(p => { delete p.items[0].workout_sleep_alignment.preceding_sleep.analysis_start; }),
    mutate(p => { p.items[0].workout_sleep_alignment.following_sleep.stage_durations_seconds.core = null; }),
    mutate(p => { p.metadata.aligned_workout_count = 1.5; }),
    mutate(p => { p.items[0].workout_sleep_alignment.workout.start = null; }), mutate(p => { delete p.items[0].workout_sleep_alignment.workout.end; }) ];
  const replyGetter = { ...frame() };
  Object.defineProperty(replyGetter, 'responseJsonUtf8', { enumerable: true, get() { getters += 1; return bytes(entry.response_json_utf8); } });
  badReplies.push(replyGetter);
  for (const reply of badReplies) await assert.rejects(executePrivateTrainingAlignmentQuery(input(), capability(async () => reply)), scope);
  await assert.rejects(executePrivateTrainingAlignmentQuery(input(), capability(async () => { throw new Error('private provider contents'); })), scope);
  assert.equal(getters, 0);
});

test('typed array intrinsic admission rejects shared buffers and does not evaluate shadowed getters', async () => {
  let getters = 0;
  const original = input();
  for (const name of ['byteLength', 'buffer']) Object.defineProperty(original, name, { get() { getters += 1; throw new Error('getter'); } });
  exact(await executePrivateTrainingAlignmentQuery(original, capability(async () => frame())));
  assert.equal(getters, 0);
  if (typeof SharedArrayBuffer !== 'undefined') {
    await assert.rejects(executePrivateTrainingAlignmentQuery(new Uint8Array(new SharedArrayBuffer(input().length)), capability(async () => assert.fail('shared input'))), scope);
    const sharedReply = frame(); sharedReply.responseJsonUtf8 = new Uint8Array(new SharedArrayBuffer(1));
    await assert.rejects(executePrivateTrainingAlignmentQuery(input(), capability(async () => sharedReply)), scope);
  }
});

const usage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';
const routerRefusal = 'healthmd: private native training alignment query unavailable\n';
const argvFor = sample => [
  '--json', '--port', '0', '--device', '00000000-0000-4000-8000-00000000A002',
  'query', 'healthmd_training_alignment', '--arguments', sample.arguments_utf8,
  '--timeout', '5', '--wake-timeout', '0', '--no-wake',
];


for (const run of [runDesktopCli, runClosedDesktopCli]) {
  async function dispatch(argv, scope, isTTY = false) {
    const stdout = [], stderr = [];
    const exit = await run(argv, {
      stdout: { isTTY, write(text) { stdout.push(text); } },
      stderr: { write(text) { stderr.push(text); } },
    }, scope);
    return { exit, stdout, stderr };
  }

  test(`${run.name} dispatches exactly the frozen training alignment command`, async () => {
    for (const sample of fixture.cases) {
      let calls = 0;
      const trainingAlignment = capability(async query => {
        calls++;
        assert.deepEqual(query, bytes(sample.query_json_utf8));
        return frame(sample);
      });
      assert.deepEqual(await dispatch(argvFor(sample), { trainingAlignment }),
        { exit: 0, stdout: [sample.stdout_utf8], stderr: [] });
      assert.equal(calls, 1);
    }
  });

  test(`${run.name} leaves crossed or absent training alignment scope on the existing fallback`, async () => {
    let reads = 0;
    const trainingAlignment = capability(async () => { reads++; return frame(); });
    const scope = { trainingAlignment };
    const changed = (at, value) => argvFor(entry).map((argument, index) => index === at ? value : argument);
    for (const [argv, host, tty] of [
      [argvFor(entry), {}], [argvFor(entry), Object.create(scope)], [argvFor(entry), scope, true],
      [changed(2, '1'), scope], [changed(4, '00000000-0000-4000-8000-000000000003'), scope],
      [changed(8, entry.arguments_utf8 + ' '), scope], [changed(10, '6'), scope],
      [changed(12, '1'), scope], [argvFor(entry).slice(0, -1), scope],
    ]) assert.deepEqual(await dispatch(argv, host, tty), { exit: 2, stdout: [], stderr: [usage] });
    assert.equal(reads, 0);
  });

  test(`${run.name} refuses invalid training alignment authority and native page without releasing stdout`, async () => {
    let gets = 0, calls = 0;
    const good = capability(async () => { calls++; return frame(); });
    const refused = { exit: 1, stdout: [], stderr: [routerRefusal] };
    for (const host of [
      { get trainingAlignment() { gets++; return good; } },
      { trainingAlignment: Object.freeze({ ...good, schemaVersion: 2 }) },
    ]) assert.deepEqual(await dispatch(argvFor(entry), host), refused);
    assert.equal(gets, 0);
    assert.equal(calls, 0);
    const invalid = capability(async () => { calls++; return { ...frame(), queryJsonUtf8: bytes('{}') }; });
    assert.deepEqual(await dispatch(argvFor(entry), { trainingAlignment: invalid }), refused);
    assert.equal(calls, 1);
  });
}
