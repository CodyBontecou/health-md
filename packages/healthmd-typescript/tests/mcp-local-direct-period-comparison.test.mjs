import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_MCP_PERIOD_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const {
  serveSyntheticLocalDirectPeriodComparison, serveSyntheticLocalDirectCapabilities, PrivateLocalDirectCapabilitiesScope,
} = await import(pathToFileURL(resolve(dist, 'desktop/mcp-local-direct-capabilities-conformance.js')));
const readFixture = name => readFileSync(new URL('./fixtures/' + name, import.meta.url));
const digest = value => createHash('sha256').update(value).digest('hex');
const raw = readFixture('mcp-local-direct-period-comparison-native-v1.json');
assert.equal(digest(raw), '442ea93bf035134b1156547be4ee33265ffec5f9f20835048482505a875e6b47');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, '4e5ac5bdec67437e05337f6ff61c8de34546fc8d8bb7bfc10c3a191d8671199d');
const periodRaw = readFixture('private-ios-v3-period-comparison-native-v1.json');
assert.equal(digest(periodRaw), 'f5a2fa2ba23413e00b2b3db7a0a10f6a62c29bfdb46ca184a45bba2b293b73be');
const [period] = JSON.parse(periodRaw).cases;
const request = () => fixture.stdin_utf8.trimEnd().split('\n').map(line => JSON.parse(line));
const requestText = frames => frames.map(frame => JSON.stringify(frame) + '\n').join('');
const fixedLines = fixture.stdin_utf8.trimEnd().split('\n').map(line => line + '\n');
const bytes = text => new Uint8Array(Buffer.from(text));

function marker(hasRead = true, route = 'local_direct_mcp_period_comparison') {
  return Object.freeze({ version: 1, route, hasRead });
}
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
async function* chunks(text) {
  const data = bytes(text);
  for (let at = 0; at < data.length; at += 61) yield data.subarray(at, at + 61);
}
async function capture(capability, scope = marker(), text = fixture.stdin_utf8) {
  const lines = [];
  await serveSyntheticLocalDirectPeriodComparison(scope, chunks(text), async line => { lines.push(line); }, capability);
  return lines;
}
function refusal(lines, code, message) {
  const final = JSON.parse(lines.at(-1));
  assert.deepEqual(final, { jsonrpc: '2.0', id: 6, error: { code, message } });
}

test('all seven frozen LocalDirect frames reproduce both ordinary native transcripts through one port call', async () => {
  let calls = 0;
  const lines = await capture(port(async query => {
    calls += 1;
    assert.deepEqual(query, bytes(period.query_json_utf8));
    assert.equal(query.length, 482);
    return page();
  }));
  assert.equal(calls, 1);
  assert.equal(lines.length, 6);
  assert.equal(lines.join(''), fixture.stdout_utf8);
  for (const sample of fixture.cases) {
    assert.equal(Buffer.byteLength(lines.join('')), sample.stdout_bytes);
    assert.equal(digest(lines.join('')), sample.stdout_sha256);
    assert.equal(Buffer.byteLength(lines.at(-1)), sample.id6_bytes);
    assert.equal(digest(lines.at(-1)), sample.id6_sha256);
  }
  const result = JSON.parse(lines.at(-1)).result;
  assert.equal(result.isError, false);
  assert.equal(result.content[0].text, period.response_json_utf8);
  assert.ok(result.content.every(choice => choice.type === 'text'));
  assert.match(result.content[1].text, /^History: supplied assessment metadata is unverified by this presenter/u);
  assert.ok(!Object.hasOwn(result, 'structuredContent'));
});

test('missing, wrong or malformed authority exposes no page and does not invoke a native callback', async () => {
  let calls = 0;
  let getterReads = 0;
  const valid = port(async () => { calls += 1; return page(); });
  refusal(await capture(undefined), -32602, 'Unknown tool');
  refusal(await capture(valid, marker(false)), -32003, 'The caller lacks the required Health.md read scope.');
  for (const invalid of [
    null, { ...valid }, Object.create(valid), Object.freeze({ ...valid, schemaVersion: 2 }),
    Object.freeze({ ...valid, get queryValidatedPage() { getterReads += 1; return valid.queryValidatedPage; } }),
  ]) refusal(await capture(invalid), -32603, 'Internal error');
  for (const scope of [marker(true, 'data_read_only'), marker(true, 'local_direct_mcp_capabilities'),
    Object.freeze({ ...marker(), token: 'unsupported' }), Object.create(marker())]) {
    await assert.rejects(capture(valid, scope), PrivateLocalDirectCapabilitiesScope);
  }
  assert.equal(getterReads, 0);
  assert.equal(calls, 0);
});

test('unadmitted operation, progress, pagination and Apps negotiation cannot reach the port', async () => {
  let calls = 0;
  const valid = port(async () => { calls += 1; return page(); });
  const unknown = request(); unknown.at(-1).params.name = 'healthmd_training_evidence';
  refusal(await capture(valid, marker(), requestText(unknown)), -32602, 'Unknown tool');
  const progress = request(); progress.at(-1).params._meta = { progressToken: 'synthetic' };
  refusal(await capture(valid, marker(), requestText(progress)), -32602, 'Invalid tool arguments');
  for (const field of [{ all_pages: true }, { cursor: 'synthetic' }, { page: { max_items: 2, max_bytes: 65536 } }]) {
    const more = request();
    Object.assign(more.at(-1).params.arguments, field);
    refusal(await capture(valid, marker(), requestText(more)), -32603, 'Internal error');
  }
  const apps = request(); apps[0].params.capabilities = { extensions: { 'io.modelcontextprotocol/ui': {} } };
  await assert.rejects(capture(valid, marker(), requestText(apps)), PrivateLocalDirectCapabilitiesScope);
  const noReady = request(); noReady.splice(1, 1);
  await assert.rejects(capture(valid, marker(), requestText(noReady)), PrivateLocalDirectCapabilitiesScope);
  assert.equal(calls, 0);
});

test('a native failure produces a fixed error and one admitted comparison cannot dispatch twice', async () => {
  let calls = 0;
  const failure = port(async () => { calls += 1; throw Error('private native error'); });
  refusal(await capture(failure), -32603, 'Internal error');
  const invalid = port(async () => { calls += 1; return { ...page(), schemaVersion: 2 }; });
  refusal(await capture(invalid), -32603, 'Internal error');
  const valid = port(async () => { calls += 1; return page(); });
  const result = await capture(valid, marker(), fixture.stdin_utf8 + fixedLines.at(-1));
  refusal(result, -32600, 'Duplicate request identifier');
  assert.equal(result.slice(0, -1).join(''), fixture.stdout_utf8);
  assert.equal(calls, 3);
});

test('the compact native MCP text preserves signed 64-bit count lexemes without Number coercion', async () => {
  const changed = period.response_json_utf8.replace('"value":5', '"value":9223372036854775807');
  assert.notEqual(changed, period.response_json_utf8);
  const lines = await capture(port(async () => page(changed)));
  const result = JSON.parse(lines.at(-1)).result;
  assert.equal(result.content[0].text, changed);
});

test('final output backpressure precedes natural input disposal, and the original entry accepts no port', async () => {
  let reachedWrite;
  const writing = new Promise(resolveWrite => { reachedWrite = resolveWrite; });
  let release;
  const blocked = new Promise(resolveWrite => { release = resolveWrite; });
  let disposed = false;
  let calls = 0;
  async function* source() {
    try { yield bytes(fixture.stdin_utf8); } finally { disposed = true; }
  }
  const capability = port(async () => { calls += 1; return page(); });
  const process = serveSyntheticLocalDirectPeriodComparison(marker(), source(), async line => {
    if (JSON.parse(line).id === 6) { reachedWrite(); await blocked; }
  }, capability);
  try {
    await Promise.race([writing, process.then(() => assert.fail('ID6 not emitted'))]);
    assert.equal(disposed, false);
    assert.equal(calls, 1);
  } finally { release(); }
  await process;
  assert.equal(disposed, true);
  await assert.rejects(serveSyntheticLocalDirectCapabilities(marker(true, 'local_direct_mcp_capabilities'),
    chunks(fixture.stdin_utf8), async () => {}, capability), PrivateLocalDirectCapabilitiesScope);
  assert.equal(calls, 1);
});
