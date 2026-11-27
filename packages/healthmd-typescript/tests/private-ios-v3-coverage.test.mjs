import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_COVERAGE_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { executePrivateCoverageQuery, PrivateIosV3CoverageScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/private-ios-v3-coverage.js')));
const fixtureBytes = readFileSync(new URL('./fixtures/private-ios-v3-coverage-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'),
  '67d0c6588aa6327ea1c16c5a83e9e19c37f61bb6934beb5c2a1717440d26bf79');
const fixture = JSON.parse(fixtureBytes);
assert.equal(fixture.cases.length, 2);
const entry = fixture.cases[0];
const bytes = value => new Uint8Array(Buffer.from(value));
const input = () => bytes(entry.arguments_utf8);
const frame = (sample = entry) => ({
  schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
  queryJsonUtf8: bytes(sample.query_json_utf8), responseJsonUtf8: bytes(sample.response_json_utf8),
});
const capability = queryValidatedPage => Object.freeze({
  schema: 'healthmd.native_validated_coverage_query', schemaVersion: 1, queryValidatedPage,
});
const privateScope = error => error instanceof PrivateIosV3CoverageScope &&
  error.message === 'Private native coverage query unavailable.';
const exact = (actual, sample = entry) => {
  assert.equal(actual.stdout, sample.stdout_utf8);
  assert.equal(actual.stderr, sample.stderr_utf8);
  assert.equal(actual.exitCode, sample.exit);
  assert.equal(Buffer.byteLength(actual.stdout), 319);
  assert.equal(createHash('sha256').update(actual.stdout).digest('hex'), sample.stdout_sha256);
  assert.ok(Object.isFrozen(actual));
};

test('synthetic native capability uses actual captured request/page and literal public stdout twice', async () => {
  // This proves the portable slice with a fake capability, NOT installed native composition.
  for (const sample of fixture.cases) {
    let calls = 0;
    const cap = capability(async query => {
      calls += 1;
      assert.deepEqual(query, bytes(sample.query_json_utf8));
      assert.equal(query.length, 247);
      return frame(sample);
    });
    exact(await executePrivateCoverageQuery(bytes(sample.arguments_utf8), cap), sample);
    assert.equal(calls, 1);
  }
});

test('argument, dispatched request and returned native byte views have separate ownership', async () => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let deliver;
  const received = frame();
  let getters = 0;
  for (const key of ['byteLength', 'buffer', Symbol.iterator]) {
    Object.defineProperty(received.responseJsonUtf8, key, { get() {
      getters += 1;
      throw Error('Native byte copy must use typed-array intrinsics');
    } });
  }
  let calls = 0;
  const cap = capability(request => {
    calls += 1;
    assert.deepEqual(request, bytes(entry.query_json_utf8));
    // A native caller must copy on dispatch; mutation cannot change TS's retained request binding.
    request.fill(0);
    entered();
    return new Promise(resolve => { deliver = resolve; });
  });
  const originalArguments = input();
  const pending = executePrivateCoverageQuery(originalArguments, cap);
  originalArguments.fill(0);
  await started;
  deliver(received);
  await Promise.resolve();
  received.queryJsonUtf8.fill(0);
  received.responseJsonUtf8.fill(0);
  exact(await pending);
  assert.equal(calls, 1);
  assert.equal(getters, 0);
});

test('unsupported private inputs and malformed capability never dispatch native authority', async () => {
  let calls = 0;
  const cap = capability(async () => { calls += 1; return frame(); });
  const rejected = [
    '{', '{}',
    '{"dates":{"type":"all_available"},"metrics":{"type":"explicit","metric_ids":["sleep_total"]}}',
    '{"dates":{"type":"all_available"},"metrics":{"type":"all_available"},"all_pages":true}',
    '{"dates":{"type":"all_available"},"metrics":{"type":"all_available"},"__proto__":{}}',
  ];
  for (const value of rejected) await assert.rejects(executePrivateCoverageQuery(bytes(value), cap), privateScope);
  await assert.rejects(executePrivateCoverageQuery(new Uint8Array([0xff]), cap), privateScope);
  await assert.rejects(executePrivateCoverageQuery(new Uint8Array(8_193), cap), privateScope);
  await assert.rejects(executePrivateCoverageQuery(new Uint8Array(new SharedArrayBuffer(8)), cap), privateScope);
  let getters = 0;
  const accessor = { schema: cap.schema, schemaVersion: 1 };
  Object.defineProperty(accessor, 'queryValidatedPage', { enumerable: true, get() { getters += 1; return cap.queryValidatedPage; } });
  Object.freeze(accessor);
  await assert.rejects(executePrivateCoverageQuery(input(), accessor), privateScope);
  await assert.rejects(executePrivateCoverageQuery(input(), { ...cap }), privateScope);
  await assert.rejects(executePrivateCoverageQuery(input(), Object.freeze({ ...cap, schemaVersion: 2 })), privateScope);
  assert.equal(getters, 0);
  assert.equal(calls, 0);
});

test('Serde duplicate-last-wins values preserve the exact native request and output', async () => {
  let calls = 0;
  const cap = capability(async request => {
    calls += 1;
    assert.deepEqual(request, bytes(entry.query_json_utf8));
    const response = entry.response_json_utf8.replace('"days_considered":0',
      '"days_considered":18446744073709551615,"days_considered":0');
    return { ...frame(), responseJsonUtf8: bytes(response) };
  });
  const duplicates = '{"dates":{"type":"wrong"},"dates":{"type":"all_available"},"metrics":{"type":"wrong","type":"all_available"}}';
  exact(await executePrivateCoverageQuery(bytes(duplicates), cap));
  assert.equal(calls, 1);
});

test('native boundary faults stay private and never retry or release partial output', async () => {
  const altered = text => ({ ...frame(), responseJsonUtf8: bytes(text) });
  const page = JSON.parse(entry.response_json_utf8);
  const replies = [
    { ...frame(), schema: 'other' },
    { ...frame(), schemaVersion: 2 },
    { ...frame(), historyDisclosure: 'Outside the coverage page scope.' },
    { ...frame(), queryJsonUtf8: bytes('{}') },
    { ...frame(), responseJsonUtf8: new Uint8Array(262_145) },
    { ...frame(), responseJsonUtf8: new Uint8Array(new SharedArrayBuffer(8)) },
    altered('{'),
    altered(JSON.stringify({ ...page, items: [{}] })),
    altered(JSON.stringify({ ...page, metadata: { unexpected: 'private diagnostic' } })),
    altered(entry.response_json_utf8.replace('"days_considered":0', '"days_considered":18446744073709551615')),
    altered(entry.response_json_utf8.replace('"days_considered":0', '"days_considered":0.0')),
  ];
  for (const reply of replies) {
    let calls = 0;
    await assert.rejects(executePrivateCoverageQuery(input(), capability(async () => {
      calls += 1;
      return reply;
    })), privateScope);
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(executePrivateCoverageQuery(input(), capability(async () => {
    calls += 1;
    throw Error('native private paths and credentials must not escape');
  })), privateScope);
  assert.equal(calls, 1);
});
