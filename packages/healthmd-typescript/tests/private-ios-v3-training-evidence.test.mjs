import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_TRAINING_EVIDENCE_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { executePrivateTrainingEvidenceQuery, PrivateIosV3TrainingEvidenceScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/private-ios-v3-training-evidence.js')));
const { runDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/host.js')));
const { runClosedDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/closed-host.js')));
const digest = value => createHash('sha256').update(value).digest('hex');
const fixtureBytes = readFileSync(new URL('./fixtures/private-ios-v3-training-evidence-native-v1.json', import.meta.url));
assert.equal(digest(fixtureBytes), '1a700aae575d1d141217641b8a644dcd271351c8453e47cbe371c609886f4093');
const fixture = JSON.parse(fixtureBytes);
assert.equal(fixture.integration_receipt_sha256, '96f6de7ce7201f8686af5a0152df7e1ca734b3fced2bad4eafe18008a4904f9e');
assert.equal(fixture.cases.length, 2);
const [entry] = fixture.cases;
const bytes = text => new Uint8Array(Buffer.from(text));
const input = () => bytes(entry.arguments_utf8);
const frame = (sample = entry) => ({ schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
  queryJsonUtf8: bytes(sample.query_json_utf8), responseJsonUtf8: bytes(sample.response_json_utf8) });
const capability = queryValidatedPage => Object.freeze({
  schema: 'healthmd.native_validated_training_evidence_query', schemaVersion: 1, queryValidatedPage,
});
const scoped = error => error instanceof PrivateIosV3TrainingEvidenceScope &&
  error.message === 'Private native training evidence query unavailable.';

test('ordinary retained transcripts project exact 5503-byte stdout through one test port call each', async () => {
  for (const sample of fixture.cases) {
    let calls = 0;
    const result = await executePrivateTrainingEvidenceQuery(bytes(sample.arguments_utf8), capability(async query => {
      calls += 1;
      assert.deepEqual(query, bytes(sample.query_json_utf8));
      assert.equal(query.length, 339);
      assert.deepEqual(JSON.parse(Buffer.from(query)).operation, { type: 'derive_packet', kind: 'training', detail_ids: [] });
      return frame(sample);
    }));
    assert.equal(calls, 1);
    assert.ok(Object.isFrozen(result));
    assert.deepEqual(result, { stdout: sample.stdout_utf8, stderr: sample.stderr_utf8, exitCode: sample.exit });
    assert.equal(Buffer.byteLength(result.stdout), 5503);
    assert.equal(digest(result.stdout), '7e090b0769e4d27c861b981a435ae1908c798cb203c9e8f2dd92d908cfe2a682');
    assert.deepEqual([sample.request_wire_utf8, sample.response_wire_utf8, sample.response_json_utf8]
      .map(text => Buffer.byteLength(text)), [503, 4086, 3997]);
    const page = JSON.parse(result.stdout);
    assert.deepEqual(page, JSON.parse(sample.response_json_utf8));
    assert.deepEqual(page.items, []);
    assert.ok(!Object.hasOwn(page, 'next_cursor'));
    assert.equal(page.packet.packet_id, '4bd85fc2c93e970c1d9eacaa155579fd5e833b071187c44985c08cb48159773e');
    assert.equal(page.packet.metadata.generated_at, '2026-05-03T09:00:00Z');
    const [fact] = page.packet.facts;
    assert.equal(fact.fact_id, 'metric:2026-05-02:steps:b');
    assert.deepEqual(fact.value, { type: 'count', value: 5 });
    assert.equal(fact.evidence[0].evidence_id, 'synthetic-training-steps');
    assert.deepEqual(fact.evidence, page.evidence);
    assert.equal(page.metadata.history_assessment.observed_at, '2026-05-03T08:59:59.875000000Z');
  }
});

test('private input accepts equivalent JSON order and refuses scope or size changes before invoking native', async () => {
  const args = JSON.parse(entry.arguments_utf8);
  const shuffled = JSON.stringify({ page: args.page, dates: args.dates, metrics: args.metrics }, null, 2);
  let calls = 0;
  const port = capability(async () => { calls += 1; return frame(); });
  assert.equal((await executePrivateTrainingEvidenceQuery(bytes(shuffled), port)).stdout, entry.stdout_utf8);
  const rejected = ['null', '{}', entry.arguments_utf8 + '!', JSON.stringify({ ...args, all_pages: true }),
    JSON.stringify({ ...args, detail_ids: ['detail'] }), JSON.stringify({ ...args, detail_level: 'lossless' }),
    JSON.stringify({ ...args, metrics: { ...args.metrics, metric_ids: ['workouts'] } }),
    JSON.stringify({ ...args, page: { ...args.page, max_items: 2 } })];
  for (const value of rejected) await assert.rejects(executePrivateTrainingEvidenceQuery(bytes(value), port), scoped);
  await assert.rejects(executePrivateTrainingEvidenceQuery(new Uint8Array(8193), port), scoped);
  await assert.rejects(executePrivateTrainingEvidenceQuery(new Uint8Array(new SharedArrayBuffer(4)), port), scoped);
  assert.equal(calls, 1);
});

test('wrong capability and DTO descriptors fail closed, with no getter execution or error leakage', async () => {
  let reads = 0;
  let calls = 0;
  const port = capability(async () => { calls += 1; return frame(); });
  for (const invalid of [{ ...port }, Object.freeze({ ...port, schemaVersion: 2 }), Object.create(port),
    Object.freeze({ ...port, files: true }), Object.freeze({ ...port, get queryValidatedPage() {
      reads += 1; return port.queryValidatedPage;
    } })]) await assert.rejects(executePrivateTrainingEvidenceQuery(input(), invalid), scoped);
  assert.equal(calls, 0);
  const wrongEcho = frame();
  wrongEcho.queryJsonUtf8[0] = 0;
  for (const invalid of [null, { ...frame(), schemaVersion: 2 }, { ...frame(), appendix: 1 }, Object.create(frame()),
    wrongEcho, { ...frame(), responseJsonUtf8: new Uint8Array(65537) },
    { ...frame(), responseJsonUtf8: new Uint8Array(new SharedArrayBuffer(4)) },
    { ...frame(), get responseJsonUtf8() { reads += 1; return bytes('{}'); } }]) {
    await assert.rejects(executePrivateTrainingEvidenceQuery(input(), capability(async () => invalid)), scoped);
  }
  await assert.rejects(executePrivateTrainingEvidenceQuery(input(), capability(async () => { throw Error('private'); })), scoped);
  assert.equal(reads, 0);
});

test('one fact and one reference in a training packet are required, with empty items and absent cursor', async () => {
  const mutations = [
    page => { delete page.packet; },
    page => { page.items.push({}); },
    page => { page.next_cursor = null; },
    page => { page.packet.kind = 'daily_wellness'; },
    page => { page.packet.facts.push(page.packet.facts[0]); },
    page => { page.packet.facts[0].evidence = []; },
    page => { page.packet.facts[0].evidence[0].locator.type = 'other'; },
    page => { page.packet.facts[0].value.type = 'quantity'; },
    page => { page.packet.facts[0].value.value = 0.25; },
    page => { page.packet.facts[0].value.value = '5'; },
  ];
  for (const mutate of mutations) {
    const page = JSON.parse(entry.response_json_utf8);
    mutate(page);
    await assert.rejects(executePrivateTrainingEvidenceQuery(input(), capability(async () => ({
      ...frame(), responseJsonUtf8: bytes(JSON.stringify(page)),
    }))), scoped);
  }
});

test('test port preserves opaque native IDs, wide counts, and nanosecond metadata without numeric coercion', async () => {
  const page = JSON.parse(entry.response_json_utf8);
  page.packet.packet_id = 'another opaque native packet ID';
  page.packet.facts[0].fact_id = 'another opaque fact ID';
  page.packet.facts[0].value.value = 'I64_TOKEN';
  page.packet.metadata.generated_at = '2026-05-03T09:00:00.000000001Z';
  page.metadata.history_assessment.observed_at = '2026-05-03T08:59:59.875000001Z';
  const result = await executePrivateTrainingEvidenceQuery(input(), capability(async dispatch => {
    dispatch.fill(0);
    return { ...frame(), responseJsonUtf8: bytes(JSON.stringify(page).replace('"I64_TOKEN"', '9223372036854775807')) };
  }));
  assert.match(result.stdout, /"value": 9223372036854775807/u);
  const projected = JSON.parse(result.stdout);
  assert.equal(projected.packet.packet_id, page.packet.packet_id);
  assert.equal(projected.packet.facts[0].fact_id, page.packet.facts[0].fact_id);
  assert.equal(projected.packet.metadata.generated_at, page.packet.metadata.generated_at);
  assert.equal(projected.metadata.history_assessment.observed_at, page.metadata.history_assessment.observed_at);
});

const usage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';
const unavailable = 'healthmd: private native training evidence query unavailable\n';
const argvFor = sample => [
  '--json', '--port', '0', '--device', '00000000-0000-4000-8000-00000000A002',
  'query', 'healthmd_training_evidence', '--arguments', sample.arguments_utf8,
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

  test(`${run.name} dispatches exactly the frozen training evidence command`, async () => {
    for (const sample of fixture.cases) {
      let calls = 0;
      const trainingEvidence = capability(async query => {
        calls++;
        assert.deepEqual(query, bytes(sample.query_json_utf8));
        return frame(sample);
      });
      assert.deepEqual(await dispatch(argvFor(sample), { trainingEvidence }),
        { exit: 0, stdout: [sample.stdout_utf8], stderr: [] });
      assert.equal(calls, 1);
    }
  });

  test(`${run.name} leaves crossed or absent training evidence scope on the existing fallback`, async () => {
    let reads = 0;
    const trainingEvidence = capability(async () => { reads++; return frame(); });
    const scope = { trainingEvidence };
    const changed = (at, value) => argvFor(entry).map((argument, index) => index === at ? value : argument);
    for (const [argv, host, tty] of [
      [argvFor(entry), {}], [argvFor(entry), Object.create(scope)], [argvFor(entry), scope, true],
      [changed(2, '1'), scope], [changed(4, '00000000-0000-4000-8000-000000000003'), scope],
      [changed(8, entry.arguments_utf8 + ' '), scope], [changed(10, '6'), scope],
      [changed(12, '1'), scope], [argvFor(entry).slice(0, -1), scope],
    ]) assert.deepEqual(await dispatch(argv, host, tty), { exit: 2, stdout: [], stderr: [usage] });
    assert.equal(reads, 0);
  });

  test(`${run.name} refuses invalid training evidence authority and native page without releasing stdout`, async () => {
    let gets = 0, calls = 0;
    const good = capability(async () => { calls++; return frame(); });
    const refused = { exit: 1, stdout: [], stderr: [unavailable] };
    for (const host of [
      { get trainingEvidence() { gets++; return good; } },
      { trainingEvidence: Object.freeze({ ...good, schemaVersion: 2 }) },
    ]) assert.deepEqual(await dispatch(argvFor(entry), host), refused);
    assert.equal(gets, 0);
    assert.equal(calls, 0);
    const invalid = capability(async () => { calls++; return { ...frame(), queryJsonUtf8: bytes('{}') }; });
    assert.deepEqual(await dispatch(argvFor(entry), { trainingEvidence: invalid }), refused);
    assert.equal(calls, 1);
  });
}
