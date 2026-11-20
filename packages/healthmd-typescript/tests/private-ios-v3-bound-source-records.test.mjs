import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const { executePrivateBoundSourceRecordsQuery, PrivateIosV3BoundSourceRecordsScope } =
  await import('../dist/desktop/private-ios-v3-bound-source-records.js');
const raw = readFileSync(new URL('./fixtures/private-bound-source-records-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'), '0fb8736efd20453a3b2f03775fdbb8ed95f54c16b3f78802226469c8481778a3');
const fixture = JSON.parse(raw);
assert.equal(fixture.cases.length, 4);
const bytes = value => new Uint8Array(Buffer.from(value));
const unavailable = error => error instanceof PrivateIosV3BoundSourceRecordsScope &&
  error.message === 'Private native bound source records query unavailable.';
const descriptor = row => Object.freeze({ schema: 'healthmd.native_bound_query_invocation', schemaVersion: 1,
  detailLevel: 'lossless', queryJsonUtf8: bytes(row.query_json_utf8) });
const frame = row => ({ schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
  queryJsonUtf8: bytes(row.query_json_utf8), responseJsonUtf8: bytes(row.response_json_utf8) });
const capability = (row, callback) => Object.freeze({ schema: 'healthmd.native_bound_source_records_query',
  schemaVersion: 1, invocation: descriptor(row), queryValidatedPage: callback });
const july = fixture.cases.find(row => row.scope === 'july');
const empty = fixture.cases.find(row => row.scope === 'empty-january');

test('unit ports: one source-independent implementation preserves all four actual native outputs', async () => {
  for (const row of fixture.cases) {
    let calls = 0;
    const result = await executePrivateBoundSourceRecordsQuery(bytes(row.arguments_utf8), capability(row, async query => {
      calls += 1;
      assert.deepEqual(query, bytes(row.query_json_utf8));
      query.fill(0); // The callback does not own the held binding copy.
      return frame(row);
    }));
    assert.deepEqual(result, { stdout: row.stdout_utf8, stderr: '', exitCode: 0 });
    assert.equal(calls, 1);
    assert.ok(Object.isFrozen(result));
    assert.equal(createHash('sha256').update(result.stdout).digest('hex'), row.stdout_sha256);
    assert.equal(Buffer.byteLength(result.stdout), row.scope === 'july' ? 4324 : 3893);
  }
});

test('crossed descriptors refuse before callback; JS metadata is not native authentication', async () => {
  for (const [args, bound] of [[july, empty], [empty, july]]) {
    let calls = 0;
    await assert.rejects(executePrivateBoundSourceRecordsQuery(bytes(args.arguments_utf8), capability(bound, async () => {
      calls += 1; return frame(args);
    })), unavailable);
    assert.equal(calls, 0);
  }
  // Physical denial of a malicious forged view belongs to the independent native host,
  // not these constructible unit port records; the installed supervisor tests that separately.
});

test('outer scope denial does not reflect on a native port or acquire an unrelated operation', async () => {
  let reflections = 0;
  const poison = new Proxy({}, {
    getPrototypeOf() { reflections += 1; throw Error('poison'); },
    ownKeys() { reflections += 1; throw Error('poison'); },
    getOwnPropertyDescriptor() { reflections += 1; throw Error('poison'); },
    get() { reflections += 1; throw Error('poison'); },
  });
  const base = JSON.parse(empty.arguments_utf8);
  for (const value of [{}, { ...base, all_pages: false }, { ...base, detail_level: 'summary' },
    { ...base, request: { ...base.request, operation: { type: 'coverage' } } }]) {
    await assert.rejects(executePrivateBoundSourceRecordsQuery(bytes(JSON.stringify(value)), poison), unavailable);
  }
  for (const input of [new Uint8Array([255]), new Uint8Array(8193)]) {
    await assert.rejects(executePrivateBoundSourceRecordsQuery(input, poison), unavailable);
  }
  assert.equal(reflections, 0);
});

test('purpose, descriptor/reply ownership, echo and representation errors fail without output', async () => {
  const callback = async () => frame(empty);
  const good = capability(empty, callback);
  const accessor = { ...descriptor(empty) };
  let getters = 0;
  Object.defineProperty(accessor, 'queryJsonUtf8', { enumerable: true, get() { getters += 1; return bytes(empty.query_json_utf8); } });
  for (const cap of [{ ...good }, Object.freeze({ ...good, schemaVersion: 2 }),
    Object.freeze({ ...good, invocation: { ...descriptor(empty) } }),
    Object.freeze({ ...good, invocation: Object.freeze({ ...descriptor(empty), detailLevel: 'summary' }) }),
    Object.freeze({ ...good, invocation: Object.freeze(accessor) })]) {
    await assert.rejects(executePrivateBoundSourceRecordsQuery(bytes(empty.arguments_utf8), cap), unavailable);
  }
  const changed = change => { const page = JSON.parse(empty.response_json_utf8); change(page); const reply = frame(empty); reply.responseJsonUtf8 = bytes(JSON.stringify(page)); return reply; };
  for (const reply of [null, {}, { ...frame(empty), extra: true },
    { ...frame(empty), queryJsonUtf8: bytes(july.query_json_utf8) },
    { ...frame(empty), responseJsonUtf8: new Uint8Array(65537) },
    changed(page => { page.packet = null; }), changed(page => { page.coverage.status = 'unsupported'; }),
    changed(page => { delete page.metadata.history_assessment; })]) {
    await assert.rejects(executePrivateBoundSourceRecordsQuery(bytes(empty.arguments_utf8), capability(empty, async () => reply)), unavailable);
  }
  await assert.rejects(executePrivateBoundSourceRecordsQuery(bytes(empty.arguments_utf8), capability(empty, async () => { throw Error('private provider contents'); })), unavailable);
  assert.equal(getters, 0);
  if (typeof SharedArrayBuffer !== 'undefined') {
    const shared = Object.freeze({ ...descriptor(empty), queryJsonUtf8: new Uint8Array(new SharedArrayBuffer(1)) });
    await assert.rejects(executePrivateBoundSourceRecordsQuery(bytes(empty.arguments_utf8), Object.freeze({ ...good, invocation: shared })), unavailable);
  }
});
