import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_ADVANCED_QUERY_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const load = name => import(pathToFileURL(resolve(dist, name)));
const { normalizeAdvancedQueryInvocation, executePrivateSourceRecordsQuery, PrivateIosV3SourceRecordsScope } =
  await load('desktop/private-ios-v3-source-records.js');
const { losslessJson } = await load('encoding/json.js');
const raw = readFileSync(new URL('./fixtures/private-advanced-query-invocation-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'), '29d3c9f998b56afad0e3128d0c976e9dd657a8aa79965a24ca2e44b994948731');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_validation_sha256, 'cb74902a316b4d15693e80dac25be5f6e6a003499cccaf791f994ad34ca1909b');
assert.equal(createHash('sha256').update(fixture.raw_stdout_ndjson_utf8).digest('hex'),
  '8951331ecda4edda0441ee5a326e86d967a1f07f713f6b21a9bac7a2f7ea6f03');
assert.equal(Buffer.byteLength(fixture.raw_stdout_ndjson_utf8), 5347);
assert.deepEqual(fixture.cases, fixture.raw_stdout_ndjson_utf8.trimEnd().split('\n').map(line => JSON.parse(line)));
const bytes = value => new Uint8Array(Buffer.from(value));
const parse = async value => {
  const input = bytes(value);
  return losslessJson.parse(input, { maximumBytes: input.length, yieldToHost: async () => {} });
};
const unavailable = error => error instanceof PrivateIosV3SourceRecordsScope &&
  error.message === 'Private native source records query unavailable.';

test('actual Rust corpus: ten opaque canonical values and seven invocation errors exact, parser frontier separate', async () => {
  assert.equal(fixture.cases.length, 18);
  for (let repetition = 0; repetition < 2; repetition += 1) {
    let accepted = 0; let rejected = 0; let parseRejected = 0; let helperCalls = 0;
    for (const row of fixture.cases) {
      const parsed = await parse(row.arguments_json_utf8);
      if (row.status === 'parse_error') {
        assert.deepEqual(parsed, { ok: false, reason: 'malformed' });
        // Native diagnostic line/column text is retained in the fixture; this Value-input
        // normalizer is not invoked and does not pretend to recreate Serde parser messages.
        parseRejected += 1;
        continue;
      }
      assert.ok(parsed.ok);
      helperCalls += 1;
      const result = await normalizeAdvancedQueryInvocation(parsed.value);
      assert.ok(Object.isFrozen(result));
      if (row.status === 'invocation_error') {
        assert.deepEqual(result, { ok: false, errorUtf8: row.error_utf8 });
        rejected += 1;
      } else {
        assert.deepEqual(Object.keys(result).sort(), ['allPages', 'detailLevel', 'ok', 'queryJsonUtf8']);
        assert.equal(result.ok, true);
        assert.deepEqual(result.queryJsonUtf8, bytes(row.query_json_utf8));
        assert.equal(result.detailLevel, row.detail_level);
        assert.equal(result.allPages, row.all_pages);
        accepted += 1;
      }
    }
    assert.deepEqual({ accepted, rejected, parseRejected, helperCalls },
      { accepted: 10, rejected: 7, parseRejected: 1, helperCalls: 17 });
  }
});

test('native scalar/key serialization and fresh owned output buffers stay outside JS Number conversion', async () => {
  const row = fixture.cases.find(row => row.case_id === 'opaque-values');
  const parsed = await parse(row.arguments_json_utf8);
  assert.ok(parsed.ok);
  const first = await normalizeAdvancedQueryInvocation(parsed.value);
  const second = await normalizeAdvancedQueryInvocation(parsed.value);
  assert.ok(first.ok && second.ok);
  assert.notEqual(first.queryJsonUtf8, second.queryJsonUtf8);
  assert.deepEqual(first.queryJsonUtf8, bytes(row.query_json_utf8));
  assert.match(Buffer.from(second.queryJsonUtf8).toString(), /"u":18446744073709551615/u);
  assert.match(Buffer.from(second.queryJsonUtf8).toString(), /"f":1\.0/u);
  assert.match(Buffer.from(second.queryJsonUtf8).toString(), /"neg":-0\.0/u);
  first.queryJsonUtf8.fill(0);
  assert.deepEqual(second.queryJsonUtf8, bytes(row.query_json_utf8));
});

const pageRaw = readFileSync(new URL('./fixtures/private-ios-v3-source-records-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(pageRaw).digest('hex'),
  '37871f1a2b5b087d4abdccdae74f4c5339a58a578f74d6f6d16e3c02e4ff95c8');
const pages = JSON.parse(pageRaw).cases;

test('real private entry reuses normalizer after unchanged fence and still projects both original native pages', async () => {
  for (const row of pages) {
    let calls = 0;
    const capability = Object.freeze({ schema: 'healthmd.native_validated_source_records_query', schemaVersion: 1,
      async queryValidatedPage(queryJsonUtf8) {
        calls += 1;
        assert.deepEqual(queryJsonUtf8, bytes(row.query_json_utf8));
        return { schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
          queryJsonUtf8: bytes(row.query_json_utf8), responseJsonUtf8: bytes(row.response_json_utf8) };
      } });
    const result = await executePrivateSourceRecordsQuery(bytes(row.arguments_utf8), capability);
    assert.deepEqual(result, { stdout: row.stdout_utf8, stderr: row.stderr_utf8, exitCode: row.exit });
    assert.equal(calls, 1);
    assert.equal(Buffer.byteLength(result.stdout), 4324);
    assert.equal(createHash('sha256').update(result.stdout).digest('hex'), row.stdout_sha256);
  }
});

test('generic parser success never expands private date/metric/detail/page scope or touches a poison native port', async () => {
  let reflections = 0;
  const poison = new Proxy({}, {
    getPrototypeOf() { reflections += 1; throw new Error('poison'); },
    ownKeys() { reflections += 1; throw new Error('poison'); },
    getOwnPropertyDescriptor() { reflections += 1; throw new Error('poison'); },
    get() { reflections += 1; throw new Error('poison'); },
  });
  let denied = 0;
  for (const row of fixture.cases.filter(row => row.status === 'ok' && row.case_id !== 'qualified-heart-lossless')) {
    const parsed = await parse(row.arguments_json_utf8);
    assert.ok(parsed.ok);
    assert.equal((await normalizeAdvancedQueryInvocation(parsed.value)).ok, true);
    await assert.rejects(executePrivateSourceRecordsQuery(bytes(row.arguments_json_utf8), poison), unavailable);
    denied += 1;
  }
  assert.equal(denied, 9);
  assert.equal(reflections, 0);
});
