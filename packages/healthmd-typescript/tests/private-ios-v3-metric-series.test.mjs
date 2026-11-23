import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_PRIVATE_METRIC_SERIES_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { executePrivateMetricSeriesQuery, PrivateIosV3MetricSeriesScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/private-ios-v3-metric-series.js')));
const { runDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/host.js')));
const { runClosedDesktopCli } = await import(pathToFileURL(resolve(dist, 'desktop/closed-host.js')));
const fixtureBytes = readFileSync(new URL('./fixtures/private-ios-v3-metric-series-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'),
  'edef35052b4d9e7126eb94aa9f03051d66a24a670096b24584f5024dfe94b7a7');
const fixture = JSON.parse(fixtureBytes);
assert.equal(fixture.cases.length, 2);
const sample = fixture.cases[0];
const bytes = value => new Uint8Array(Buffer.from(value));
const input = () => bytes(sample.arguments_utf8);
const frame = (response = sample.response_json_utf8, query = sample.query_json_utf8) => ({
  schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
  queryJsonUtf8: bytes(query), responseJsonUtf8: bytes(response),
});
const capability = queryValidatedPage => Object.freeze({
  schema: 'healthmd.native_validated_metric_series_query', schemaVersion: 1, queryValidatedPage,
});
const scopeError = error => error instanceof PrivateIosV3MetricSeriesScope &&
  error.message === 'Private native metric query unavailable.';
const exact = (result, entry = sample) => {
  assert.equal(result.stdout, entry.stdout_utf8);
  assert.equal(Buffer.byteLength(result.stdout), 2188);
  assert.equal(createHash('sha256').update(result.stdout).digest('hex'), entry.stdout_sha256);
  assert.equal(result.stderr, entry.stderr_utf8);
  assert.equal(result.exitCode, entry.exit);
  assert.ok(Object.isFrozen(result));
};

const argv = [
  '--json', '--port', '0', '--device', '00000000-0000-4000-8000-000000000002',
  'query', 'healthmd_metric_chart', '--arguments', sample.arguments_utf8,
  '--timeout', '5', '--wake-timeout', '0', '--no-wake',
];
const usage = { exitCode: 2, stdout: '', stderr: 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n' };
async function invoke(host, arguments_, ports, isTTY = false) {
  let stdout = '';
  let stderr = '';
  const exitCode = await host(arguments_, {
    stdout: { isTTY, write(value) { stdout += value; } },
    stderr: { write(value) { stderr += value; } },
  }, ports);
  return { exitCode, stdout, stderr };
}

test('both desktop hosts route the bound metric query once and match the incumbent transcript', async () => {
  for (const host of [runDesktopCli, runClosedDesktopCli]) {
    for (const entry of fixture.cases) {
      let calls = 0;
      const metricSeries = capability(async function (request) {
        calls += 1;
        assert.equal(this, metricSeries);
        assert.deepEqual(request, bytes(entry.query_json_utf8));
        return frame(entry.response_json_utf8, entry.query_json_utf8);
      });
      assert.deepEqual(await invoke(host, argv, { metricSeries }), {
        exitCode: entry.exit, stdout: entry.stdout_utf8, stderr: entry.stderr_utf8,
      });
      assert.equal(calls, 1);
    }
  }
});

test('metric dispatch requires exact non-TTY argv and an own native capability', async () => {
  for (const host of [runDesktopCli, runClosedDesktopCli]) {
    let gets = 0;
    let calls = 0;
    const sentinel = capability(async () => { calls += 1; return frame(); });
    const ports = { get metricSeries() { gets += 1; return sentinel; } };
    const drift = [
      [2, '17647'], [4, '00000000-0000-4000-8000-00000000A002'],
      [8, sample.arguments_utf8 + ' '], [10, '6'], [12, '1'],
    ];
    for (const [index, replacement] of drift) {
      assert.deepEqual(await invoke(host, argv.map((value, at) => at === index ? replacement : value), ports), usage);
    }
    const unknown = await invoke(host, argv.map((value, at) => at === 6 ? 'healthmd_source_records' : value), ports);
    assert.equal(unknown.exitCode, 1);
    assert.equal(unknown.stderr, '');
    assert.equal(JSON.parse(unknown.stdout).message, 'unknown query tool');
    assert.deepEqual(await invoke(host, argv, ports, true), usage);
    assert.deepEqual(await invoke(host, argv), usage);
    assert.deepEqual(await invoke(host, argv, Object.create({ metricSeries: sentinel })), usage);
    const unavailable = { exitCode: 1, stdout: '', stderr: 'healthmd: private native metric query unavailable\n' };
    assert.deepEqual(await invoke(host, argv, ports), unavailable);
    assert.deepEqual(await invoke(host, argv, { metricSeries: capability(async () => {
      calls += 1;
      return frame('{}');
    }) }), unavailable);
    assert.equal(gets, 0);
    assert.equal(calls, 1);
  }
});

test('synthetic capability projects both actual native metric pages without claiming composition', async () => {
  for (const entry of fixture.cases) {
    let calls = 0;
    const result = await executePrivateMetricSeriesQuery(bytes(entry.arguments_utf8), capability(async request => {
      calls += 1;
      assert.deepEqual(request, bytes(entry.query_json_utf8));
      assert.equal(request.length, 308);
      return frame(entry.response_json_utf8, entry.query_json_utf8);
    }));
    exact(result, entry);
    assert.equal(calls, 1);
    assert.equal(result.stdout.includes('"metadata"'), false);
    assert.equal(result.stdout.includes('"packet"'), false);
    assert.equal(JSON.parse(result.stdout).next_cursor, 'synthetic-opaque-authenticated-cursor');
  }
});

test('native i64 count lexemes remain exact in the private serializer, no Number round-trip', async () => {
  // Synthetic helper controls, not newly qualified native fixtures or real observations.
  for (const count of ['-9223372036854775808', '0', '9007199254740993', '9223372036854775807']) {
    const response = sample.response_json_utf8.replace('"value":12345', '"value":' + count);
    assert.notEqual(response, sample.response_json_utf8);
    const result = await executePrivateMetricSeriesQuery(input(), capability(async () => frame(response)));
    assert.ok(result.stdout.includes('"value": ' + count + '\n'));
    assert.equal(result.stderr, '');
  }
  for (const count of ['9223372036854775808', '-9223372036854775809', '1e0', '-0']) {
    const response = sample.response_json_utf8.replace('"value":12345', '"value":' + count);
    await assert.rejects(executePrivateMetricSeriesQuery(input(), capability(async () => frame(response))), scopeError);
  }
});

test('pretty whitespace never interprets string braces, escapes, Unicode, dates or opaque cursors', async () => {
  const value = JSON.parse(sample.response_json_utf8);
  const cursor = 'opaque🧪":{,}\\\n\t/é';
  const display = 'Steps "quoted", [braces]: 🧪\\\n';
  const reason = 'literal \\u0000 is text; comma, colon: and braces{}[]';
  value.next_cursor = cursor;
  value.items[0].metric.display_name = display;
  value.coverage.missing[0].reason = reason;
  const result = await executePrivateMetricSeriesQuery(input(), capability(async () => frame(JSON.stringify(value))));
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.next_cursor, cursor);
  assert.equal(parsed.items[0].metric.display_name, display);
  assert.equal(parsed.coverage.missing[0].reason, reason);
  assert.equal(parsed.items[0].metric.owner_date, '2026-03-15');
  assert.equal(Object.hasOwn(parsed, 'metadata'), false);
  assert.equal(Object.hasOwn(parsed, 'packet'), false);
});

test('owned argument/request/reply views survive mutation and reject overridden byte accessors', async () => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let deliver;
  let calls = 0;
  let getters = 0;
  const reply = frame();
  for (const key of ['buffer', 'byteLength', Symbol.iterator]) {
    Object.defineProperty(reply.responseJsonUtf8, key, { get() { getters += 1; throw Error('private'); } });
  }
  const args = input();
  const pending = executePrivateMetricSeriesQuery(args, capability(request => {
    calls += 1;
    assert.deepEqual(request, bytes(sample.query_json_utf8));
    request.fill(0);
    entered();
    return new Promise(resolve => { deliver = resolve; });
  }));
  args.fill(0);
  await started;
  deliver(reply);
  await Promise.resolve();
  reply.responseJsonUtf8.fill(0);
  reply.queryJsonUtf8.fill(0);
  exact(await pending);
  assert.equal(calls, 1);
  assert.equal(getters, 0);
});

test('unsupported scope/capability refuses before native dispatch and preserves page omission', async () => {
  let calls = 0;
  const cap = capability(async () => { calls += 1; return frame(); });
  const original = JSON.parse(sample.arguments_utf8);
  for (const value of [
    { ...original, all_pages: true },
    { ...original, page: { ...original.page, cursor: null } },
    { ...original, dates: { type: 'all_available' } },
    { ...original, metrics: { type: 'all_available' } },
    { ...original, sources: { type: 'explicit', source_ids: ['apple_health'] } },
  ]) await assert.rejects(executePrivateMetricSeriesQuery(bytes(JSON.stringify(value)), cap), scopeError);
  await assert.rejects(executePrivateMetricSeriesQuery(new Uint8Array([0xff]), cap), scopeError);
  await assert.rejects(executePrivateMetricSeriesQuery(new Uint8Array(8193), cap), scopeError);
  await assert.rejects(executePrivateMetricSeriesQuery(new Uint8Array(new SharedArrayBuffer(8)), cap), scopeError);
  await assert.rejects(executePrivateMetricSeriesQuery(input(), Object.freeze({ ...cap, schema: 'healthmd.native_validated_coverage_query' })), scopeError);
  let getters = 0;
  const accessor = { schema: cap.schema, schemaVersion: 1 };
  Object.defineProperty(accessor, 'queryValidatedPage', { enumerable: true, get() { getters += 1; throw Error('private'); } });
  await assert.rejects(executePrivateMetricSeriesQuery(input(), Object.freeze(accessor)), scopeError);
  assert.equal(getters, 0);
  assert.equal(calls, 0);
});

test('invalid native representation is private, never retries or returns partial output', async () => {
  const source = JSON.parse(sample.response_json_utf8);
  const replies = [
    { ...frame(), schemaVersion: 2 },
    frame(sample.response_json_utf8, '{}'),
    frame('{'),
    frame(JSON.stringify({ ...source, metadata: {} })),
    frame(JSON.stringify({ ...source, packet: null })),
    frame(JSON.stringify({ ...source, next_cursor: null })),
    frame(JSON.stringify({ ...source, items: [] })),
    { ...frame(), responseJsonUtf8: new Uint8Array(262145) },
    { ...frame(), responseJsonUtf8: new Uint8Array(new SharedArrayBuffer(8)) },
  ];
  for (const reply of replies) {
    let calls = 0;
    await assert.rejects(executePrivateMetricSeriesQuery(input(), capability(async () => { calls += 1; return reply; })), scopeError);
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(executePrivateMetricSeriesQuery(input(), capability(async () => {
    calls += 1;
    throw Error('private native credential/path details');
  })), scopeError);
  assert.equal(calls, 1);
});
