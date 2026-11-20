import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_MCP_APPS_PERIOD_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const {
  serveSyntheticLocalDirectAppsPeriodComparison, serveSyntheticLocalDirectPeriodComparison, PrivateLocalDirectCapabilitiesScope,
} = await import(pathToFileURL(resolve(dist, 'desktop/mcp-local-direct-capabilities-conformance.js')));
const readFixture = name => readFileSync(new URL('./fixtures/' + name, import.meta.url));
const digest = value => createHash('sha256').update(value).digest('hex');
const raw = readFixture('mcp-local-direct-apps-period-native-v1.json');
assert.equal(digest(raw), 'c300665dbb31efff56f7c579b336299740e43caa19f289d1ddb2dff29bbedb78');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, '8aa1af010afb4844bbdb5ef6327a61f7061904257c44f724a9e52f8aec85a593');
const noAppsRaw = readFixture('mcp-local-direct-period-comparison-native-v1.json');
assert.equal(digest(noAppsRaw), '442ea93bf035134b1156547be4ee33265ffec5f9f20835048482505a875e6b47');
const noApps = JSON.parse(noAppsRaw);
const periodRaw = readFixture('private-ios-v3-period-comparison-native-v1.json');
assert.equal(digest(periodRaw), 'f5a2fa2ba23413e00b2b3db7a0a10f6a62c29bfdb46ca184a45bba2b293b73be');
const [period] = JSON.parse(periodRaw).cases;
const request = () => fixture.stdin_utf8.trimEnd().split('\n').map(line => JSON.parse(line));
const encode = rows => rows.map(row => JSON.stringify(row) + '\n').join('');
const bytes = value => new Uint8Array(Buffer.from(value));
const noAppsRoute = 'local_direct_mcp_period_comparison';
const scope = Object.freeze({ version: 1, route: 'local_direct_mcp_apps_period_comparison', hasRead: true });
const unavailable = error => error instanceof PrivateLocalDirectCapabilitiesScope &&
  error.message === 'Private LocalDirect MCP capabilities unavailable.';

function port(queryValidatedPage) {
  return Object.freeze({
    schema: 'healthmd.native_validated_period_comparison_query', schemaVersion: 1, queryValidatedPage,
  });
}
function page(payload = period.response_json_utf8) {
  return Object.freeze({
    schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
    queryJsonUtf8: bytes(period.query_json_utf8), responseJsonUtf8: bytes(payload),
  });
}
async function* chunks(stdio) {
  const data = bytes(stdio);
  for (let at = 0; at < data.length; at += 61) yield data.subarray(at, at + 61);
}
async function capture(capability, stdio = fixture.stdin_utf8, marker = scope) {
  const lines = [];
  await serveSyntheticLocalDirectAppsPeriodComparison(marker, chunks(stdio), async line => { lines.push(line); }, capability);
  return lines;
}
function assertRefusal(lines, code, message) {
  assert.deepEqual(JSON.parse(lines.at(-1)), { id: 6, jsonrpc: '2.0', error: { code, message } });
}
function structuredWire(line) {
  const separator = ',"structuredContent":';
  assert.equal(line.split(separator).length, 2);
  assert.ok(line.endsWith('}}\n'));
  return line.split(separator)[1].slice(0, -3);
}

test('Apps extends the prior native comparison with the exact validated structured page', async () => {
  let calls = 0;
  const capability = port(async query => {
    calls += 1;
    assert.deepEqual(query, bytes(period.query_json_utf8));
    assert.equal(query.length, 482);
    return page();
  });
  assert.equal(digest(fixture.stdin_utf8), fixture.stdin_sha256);
  assert.deepEqual(fixture.cases.map(sample => sample.id), ['first', 'repeat']);
  const prior = [];
  await serveSyntheticLocalDirectPeriodComparison(Object.freeze({ ...scope, route: noAppsRoute }),
    chunks(noApps.stdin_utf8), async line => { prior.push(line); }, capability);
  assert.equal(prior.join(''), noApps.stdout_utf8);
  const off = JSON.parse(prior[5]).result;
  assert.deepEqual(Object.keys(off).sort(), ['content', 'isError']);
  for (const sample of fixture.cases) {
    const lines = await capture(capability);
    assert.equal(lines.length, 6);
    assert.equal(Buffer.byteLength(lines.join('')), sample.stdout_bytes);
    assert.equal(digest(lines.join('')), sample.stdout_sha256);
    assert.deepEqual(lines.map(line => Buffer.byteLength(line)), sample.response_bytes);
    assert.deepEqual(lines.map(digest), sample.response_sha256);
    assert.deepEqual(lines.slice(1, 5), prior.slice(1, 5));
    const wire = structuredWire(lines[5]);
    assert.equal(wire, period.response_json_utf8);
    assert.equal(Buffer.byteLength(wire), sample.structured_content_bytes);
    assert.equal(digest(wire), sample.structured_content_sha256);
    const { structuredContent, ...result } = JSON.parse(lines[5]).result;
    assert.deepEqual(result, off);
    assert.deepEqual(structuredContent, JSON.parse(result.content[0].text));
  }
  assert.equal(calls, 3);
});

test('off, malformed Apps, wrong lifecycle and other entry markers never reach the native port', async () => {
  let calls = 0;
  const capability = port(async () => { calls += 1; return page(); });
  await assert.rejects(capture(capability, noApps.stdin_utf8), unavailable);
  for (const capabilities of [
    { extensions: { 'io.modelcontextprotocol/ui': {} } },
    { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html'] } } },
    { ...request()[0].params.capabilities, extra: {} },
  ]) {
    const frames = request();
    frames[0].params.capabilities = capabilities;
    await assert.rejects(capture(capability, encode(frames)), unavailable);
  }
  const missingReady = request();
  missingReady.splice(1, 1);
  await assert.rejects(capture(capability, encode(missingReady)), unavailable);
  const skippedId = request();
  skippedId.splice(3, 1);
  await assert.rejects(capture(capability, encode(skippedId)), unavailable);
  for (const marker of [{ ...scope }, Object.create(scope), Object.freeze({ ...scope, route: noAppsRoute }),
    Object.freeze({ ...scope, path: 'opaque' }), Object.freeze({ ...scope, get hasRead() { assert.fail('getter read'); } })]) {
    await assert.rejects(capture(capability, fixture.stdin_utf8, marker), unavailable);
  }
  await assert.rejects(serveSyntheticLocalDirectPeriodComparison(Object.freeze({ ...scope, route: noAppsRoute }),
    chunks(fixture.stdin_utf8), async () => assert.fail('Apps output on the ordinary entry'), capability), unavailable);
  assert.equal(calls, 0);
});

test('operation, progress, wrong pagination and absent or malformed authority release no page', async () => {
  let calls = 0;
  const capability = port(async () => { calls += 1; return page(); });
  assertRefusal(await capture(undefined), -32602, 'Unknown tool');
  assertRefusal(await capture(capability, fixture.stdin_utf8, Object.freeze({ ...scope, hasRead: false })),
    -32003, 'The caller lacks the required Health.md read scope.');
  assertRefusal(await capture(Object.freeze({ ...capability, schemaVersion: 2 })), -32603, 'Internal error');
  assertRefusal(await capture(Object.freeze({ ...capability, get queryValidatedPage() { assert.fail('getter read'); } })),
    -32603, 'Internal error');
  const unknown = request(); unknown.at(-1).params.name = 'healthmd_workouts';
  assertRefusal(await capture(capability, encode(unknown)), -32602, 'Unknown tool');
  const progress = request(); progress.at(-1).params._meta = { progressToken: 'synthetic' };
  assertRefusal(await capture(capability, encode(progress)), -32602, 'Invalid tool arguments');
  for (const extra of [{ cursor: 'synthetic' }, { all_pages: true }, { page: { max_items: 2, max_bytes: 65536 } }]) {
    const frames = request();
    Object.assign(frames.at(-1).params.arguments, extra);
    assertRefusal(await capture(capability, encode(frames)), -32603, 'Internal error');
  }
  assert.equal(calls, 0);
});

test('native rejection and wrong page refuse, while both presenters preserve signed 64-bit lexemes', async () => {
  let calls = 0;
  const failure = port(async () => { calls += 1; throw Error('private native error'); });
  assertRefusal(await capture(failure), -32603, 'Internal error');
  const invalid = port(async () => { calls += 1; return { ...page(), schemaVersion: 2 }; });
  assertRefusal(await capture(invalid), -32603, 'Internal error');
  const changed = period.response_json_utf8.replace('"value":5', '"value":9223372036854775807');
  assert.notEqual(changed, period.response_json_utf8);
  const valid = port(async () => { calls += 1; return page(changed); });
  const lastRequest = fixture.stdin_utf8.trimEnd().split('\n').at(-1) + '\n';
  const lines = await capture(valid, fixture.stdin_utf8 + lastRequest);
  assertRefusal(lines, -32600, 'Duplicate request identifier');
  const lastReply = lines.at(-2);
  assert.equal(structuredWire(lastReply), changed);
  assert.equal(JSON.parse(lastReply).result.content[0].text, changed);
  assert.equal(calls, 3);
});
