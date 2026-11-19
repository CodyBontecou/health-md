import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_QUERY_REJECTED_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { executePrivateQueryRejected, PrivateIosV3QueryRejectedScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/private-ios-v3-query-rejected.js')));
const raw = readFileSync(new URL('./fixtures/private-ios-v3-query-rejected-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),
  'd7c5122acd67a8b8cbf4c3a3e8e24e2f53b134c298d2f9fb9ab0825bee0b69d8');
const fixture = JSON.parse(raw);
assert.equal(fixture.cases.length, 2);
const entry = fixture.cases[0];
const bytes = value => new Uint8Array(Buffer.from(value));
const input = () => bytes(entry.arguments_utf8);
const capability = queryValidatedRejection => Object.freeze({
  schema: 'healthmd.native_validated_coverage_rejection_query', schemaVersion: 1, queryValidatedRejection,
});
const frame = (sample = entry) => {
  // Original native rejection, not its expected public projection. UUID binding/authentication
  // belongs to the native owner, which supplies only the already validated typed fields here.
  const native = JSON.parse(sample.rejection_json_utf8);
  return {
    schema: 'healthmd.native_validated_query_rejection', schemaVersion: 1,
    queryJsonUtf8: bytes(sample.query_json_utf8),
    code: native.code, message: native.message, retryable: native.retryable,
  };
};
const privateScope = error => error instanceof PrivateIosV3QueryRejectedScope &&
  error.message === 'Private native query rejection unavailable.';
const exact = (actual, sample = entry) => {
  assert.equal(actual.stdout, sample.stdout_utf8);
  assert.equal(actual.stderr, sample.stderr_utf8);
  assert.equal(actual.exitCode, sample.exit);
  assert.equal(Buffer.byteLength(actual.stdout), 689);
  assert.equal(createHash('sha256').update(actual.stdout).digest('hex'), sample.stdout_sha256);
  assert.ok(Object.isFrozen(actual));
};

test('synthetic validated rejection projects both original native captures byte-exactly', async () => {
  // Test-port proof only. Actual mounted native composition remains a separate gate.
  for (const sample of fixture.cases) {
    let calls = 0;
    const result = await executePrivateQueryRejected(bytes(sample.arguments_utf8), capability(async query => {
      calls += 1;
      assert.deepEqual(query, bytes(sample.query_json_utf8));
      assert.equal(query.length, 247);
      return frame(sample);
    }));
    exact(result, sample);
    assert.equal(calls, 1);
    assert.ok(!result.stdout.includes('query_unavailable'));
    assert.ok(!result.stdout.includes(JSON.parse(sample.rejection_json_utf8).requestID));
    assert.ok(!result.stdout.includes('retryable'));
  }
});

test('argument and dispatched query are detached before asynchronous native work', async () => {
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  let deliver;
  const pending = new Promise(resolve => { deliver = resolve; });
  const originalInput = input();
  let query;
  const result = executePrivateQueryRejected(originalInput, capability(value => {
    query = value;
    started();
    return pending;
  }));
  originalInput.fill(0);
  await entered;
  assert.deepEqual(query, bytes(entry.query_json_utf8));
  query.fill(0); // Must not mutate the adapter's own correlation bytes.
  deliver(frame());
  exact(await result);
});

test('intrinsic byte ownership ignores typed array accessors and rejects shared buffers', async () => {
  let getters = 0;
  class HostileBytes extends Uint8Array {
    get buffer() { getters += 1; throw Error('not read'); }
    get byteLength() { getters += 1; throw Error('not read'); }
    [Symbol.iterator]() { getters += 1; throw Error('not read'); }
  }
  const source = input();
  const hostile = new HostileBytes(source.length);
  Uint8Array.prototype.set.call(hostile, source);
  const native = frame();
  const hostileQuery = new HostileBytes(native.queryJsonUtf8.length);
  Uint8Array.prototype.set.call(hostileQuery, native.queryJsonUtf8);
  native.queryJsonUtf8 = hostileQuery;
  exact(await executePrivateQueryRejected(hostile, capability(async () => native)));
  assert.equal(getters, 0);
  const shared = new Uint8Array(new SharedArrayBuffer(source.length));
  shared.set(source);
  let calls = 0;
  await assert.rejects(executePrivateQueryRejected(shared, capability(async () => {
    calls += 1;
    return frame();
  })), privateScope);
  assert.equal(calls, 0);
  const reply = frame();
  reply.queryJsonUtf8 = new Uint8Array(new SharedArrayBuffer(reply.queryJsonUtf8.length));
  await assert.rejects(executePrivateQueryRejected(input(), capability(async () => reply)), privateScope);
});

test('private argument scope refuses invalid or expanded requests before native dispatch', async () => {
  const bad = [
    '{}', '[]', '{', '{"dates":{"type":"all_available"}}',
    '{"dates":{"type":"all_available"},"metrics":{"type":"explicit","metric_ids":["steps"]}}',
    '{"dates":{"type":"all_available"},"metrics":{"type":"all_available"},"page":{"cursor":null}}',
    '{"dates":{"type":"all_available"},"metrics":{"type":"all_available"},"all_pages":true}',
    ' '.repeat(8_193),
  ];
  for (const text of bad) {
    let calls = 0;
    await assert.rejects(executePrivateQueryRejected(bytes(text), capability(async () => {
      calls += 1;
      return frame();
    })), privateScope);
    assert.equal(calls, 0);
  }
});

test('native purpose and closed own-data reply reject accessors without evaluating them', async () => {
  let calls = 0;
  const valid = capability(async () => { calls += 1; return frame(); });
  for (const bad of [
    { ...valid }, Object.freeze({ ...valid, schema: 'healthmd.native_validated_coverage_query' }),
    Object.freeze({ ...valid, schemaVersion: 2 }), Object.freeze({ ...valid, extra: true }),
    Object.freeze({ ...valid, queryValidatedRejection: null }),
  ]) {
    await assert.rejects(executePrivateQueryRejected(input(), bad), privateScope);
  }
  let getters = 0;
  const getterCap = Object.freeze(Object.defineProperty({
    schema: valid.schema, schemaVersion: 1,
  }, 'queryValidatedRejection', { enumerable: true, get() { getters += 1; return valid.queryValidatedRejection; } }));
  await assert.rejects(executePrivateQueryRejected(input(), getterCap), privateScope);
  const getterReply = frame();
  Object.defineProperty(getterReply, 'message', { enumerable: true, get() { getters += 1; return 'not read'; } });
  await assert.rejects(executePrivateQueryRejected(input(), capability(async () => getterReply)), privateScope);
  assert.equal(getters, 0);
  assert.equal(calls, 0);
});

test('foreign, malformed and failed native outcomes fail privately once with no public partial output', async () => {
  const base = frame();
  const bad = [null, [], { ...base, code: 'different_code' }, { ...base, message: 'sensitive synthetic diagnostic' },
    { ...base, retryable: false }, { ...base, retryable: 'true' }, { ...base, schemaVersion: 2 },
    { ...base, schema: 'healthmd.native_validated_query_page' }, { ...base, extra: 1 },
    { ...base, queryJsonUtf8: bytes('{}') }, { ...base, queryJsonUtf8: new Uint8Array(8_193) },
    { ...base, stdout: entry.stdout_utf8 }]; // Expected public output is never a port input.
  for (const native of bad) {
    let calls = 0;
    await assert.rejects(executePrivateQueryRejected(input(), capability(async () => {
      calls += 1;
      return native;
    })), privateScope);
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(executePrivateQueryRejected(input(), capability(async () => {
    calls += 1;
    throw Error('synthetic private native fault');
  })), privateScope);
  assert.equal(calls, 1);
});
