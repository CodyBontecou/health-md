import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const { executePrivateBoundSourceRecordsQueryV2: execute, PrivateIosV3BoundSourceRecordsScope } =
  await import('../dist/desktop/private-ios-v3-bound-source-records.js');
const raw = readFileSync(new URL('./fixtures/private-bound-source-records-native-v2.json', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
assert.equal(hash(raw), '703b2b77048e056298711fbd363984aa14193b42ba7e4c0b4d12a8d2f65c52c0');
const fixture = JSON.parse(raw);
assert.equal(fixture.schema, 'healthmd.private_bound_source_records_native_fixture/v2');
assert.equal(fixture.receipt_sha256, '4114a24b6084775b1638d90880ab7a4141172b23729c16f0c7c1160a70a18ddc');
for (const [value, length, sha256] of [
  [fixture.requested_query_json_utf8, 290, '441289097907710effc52a5bf9d34827ae7474f4100c5a5af70432bbd3ac4302'],
  [fixture.admitted_query_json_utf8, 288, '55c1d1fb73f4a8a11f9d14ac565758cabfc99236c1e876c41feed62c671d4825'],
  [fixture.response_json_utf8, 2796, 'bab9725c5356d60614ab744b13963f6fd041f4653a7ce45a0bf4ea8424670dbb'],
  [fixture.stdout_utf8, 3893, '3cc1df982404f3fda312255d776625936d7c4b2ab8eaec787a47d108b30529da'],
]) {
  assert.equal(Buffer.byteLength(value), length);
  assert.equal(hash(value), sha256);
}

const bytes = value => new TextEncoder().encode(value);
const input = () => bytes(fixture.arguments_utf8);
const requested = () => bytes(fixture.requested_query_json_utf8);
const admitted = () => bytes(fixture.admitted_query_json_utf8);
const unavailable = error => error instanceof PrivateIosV3BoundSourceRecordsScope &&
  error.message === 'Private native bound source records query unavailable.';
const descriptor = (fields = {}) => Object.freeze({ schema: 'healthmd.native_bound_query_invocation', schemaVersion: 2,
  detailLevel: 'lossless', requestedQueryJsonUtf8: requested(), admittedQueryJsonUtf8: admitted(), ...fields });
const frame = (fields = {}) => ({ schema: 'healthmd.native_validated_query_page', schemaVersion: 2,
  requestedQueryJsonUtf8: requested(), admittedQueryJsonUtf8: admitted(),
  responseJsonUtf8: bytes(fixture.response_json_utf8), ...fields });
const capability = (callback, invocation = descriptor()) => Object.freeze({ schema: 'healthmd.native_bound_source_records_query',
  schemaVersion: 2, invocation, queryValidatedPage: callback });

test('canonical caller and exact dual native capture project all stdout bytes', async () => {
  const args = bytes(JSON.stringify(JSON.parse(fixture.arguments_utf8), null, 2));
  const invocation = descriptor();
  let calls = 0;
  const native = capability(async function (requestedBytes, admittedBytes) {
    calls += 1;
    assert.equal(this, native);
    assert.deepEqual(requestedBytes, requested());
    assert.deepEqual(admittedBytes, admitted());
    requestedBytes.fill(0);
    admittedBytes.fill(0);
    return frame();
  }, invocation);
  const pending = execute(args, native);
  args.fill(0);
  invocation.requestedQueryJsonUtf8.fill(0);
  invocation.admittedQueryJsonUtf8.fill(0);
  const result = await pending;
  assert.deepEqual(result, { stdout: fixture.stdout_utf8, stderr: '', exitCode: 0 });
  assert.ok(Object.isFrozen(result));
  assert.equal(calls, 1);
});

test('scope and the normalized requested binding are checked before callback', async () => {
  let calls = 0;
  const callback = async () => { calls += 1; return frame(); };
  const parsed = JSON.parse(fixture.arguments_utf8);
  const badInputs = [
    bytes('{}'), new Uint8Array([255]), new Uint8Array(8193),
    bytes(JSON.stringify({ ...parsed, all_pages: false })),
    bytes(JSON.stringify({ ...parsed, detail_level: 'summary' })),
    bytes(JSON.stringify({ ...parsed, request: { ...parsed.request, operation: { type: 'coverage' } } })),
    bytes(JSON.stringify({ ...parsed, request: JSON.parse(fixture.admitted_query_json_utf8) })),
  ];
  for (const args of badInputs) await assert.rejects(execute(args, capability(callback)), unavailable);
  await assert.rejects(execute(input(), capability(callback, descriptor({ requestedQueryJsonUtf8: admitted() }))), unavailable);
  assert.equal(calls, 0);
});

test('both echoes are checked independently and native refusal has the fixed error', async () => {
  for (const reply of [
    frame({ requestedQueryJsonUtf8: admitted() }),
    frame({ admittedQueryJsonUtf8: requested() }),
    frame({ requestedQueryJsonUtf8: admitted(), admittedQueryJsonUtf8: requested() }),
  ]) {
    let calls = 0;
    await assert.rejects(execute(input(), capability(async () => { calls += 1; return reply; })), unavailable);
    assert.equal(calls, 1);
  }

  const mismatchedAdmission = descriptor({ admittedQueryJsonUtf8: requested() });
  const calls = [];
  await assert.rejects(execute(input(), capability(async (...pair) => {
    calls.push(pair);
    throw Error('private provider refusal');
  }, mismatchedAdmission)), unavailable);
  assert.deepEqual(calls, [[requested(), requested()]]);
});

test('exact data fields, byte ownership, version and response limits fail closed', async () => {
  let calls = 0;
  const callback = async () => { calls += 1; return frame(); };
  const good = capability(callback);
  let getters = 0;
  const accessor = (record, key) => Object.defineProperty(record, key, { enumerable: true, get() { getters += 1; } });
  const badPorts = [
    { ...good }, Object.freeze({ ...good, schemaVersion: 1 }), Object.freeze({ ...good, extra: true }),
    Object.freeze(accessor({ ...good }, 'queryValidatedPage')),
    capability(callback, { ...descriptor() }), capability(callback, descriptor({ schemaVersion: 1 })),
    capability(callback, descriptor({ detailLevel: 'summary' })),
  ];
  const badReplies = [null, frame({ extra: true }), frame({ schemaVersion: 1 }),
    frame({ responseJsonUtf8: new Uint8Array(65537) }), frame({ responseJsonUtf8: bytes('{}') })];
  for (const field of ['requestedQueryJsonUtf8', 'admittedQueryJsonUtf8']) {
    badPorts.push(capability(callback, Object.freeze(accessor({ ...descriptor() }, field))),
      capability(callback, descriptor({ [field]: new Uint8Array(8193) })),
      capability(callback, descriptor({ [field]: new Uint8Array(new SharedArrayBuffer(1)) })));
    badReplies.push(accessor(frame(), field), frame({ [field]: new Uint8Array(8193) }));
  }
  for (const port of badPorts) await assert.rejects(execute(input(), port), unavailable);
  for (const reply of badReplies) await assert.rejects(execute(input(), capability(async () => reply)), unavailable);
  assert.equal(getters, 0);
  assert.equal(calls, 0);
});
