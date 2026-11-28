import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_MCP_APPS_RESOURCE_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const {
  serveSyntheticLocalDirectAppsResource, serveSyntheticLocalDirectAppsMetadata,
  serveSyntheticLocalReadOnlyAppsResources, PrivateLocalDirectCapabilitiesScope,
} = await import(pathToFileURL(resolve(dist, 'desktop/mcp-local-direct-capabilities-conformance.js')));
const digest = value => createHash('sha256').update(value).digest('hex');
const raw = readFileSync(new URL('./fixtures/mcp-local-direct-apps-resource-native-v1.json', import.meta.url));
assert.equal(digest(raw), 'ca906877312712bb67739746b332cfab28a1638f76126daa9d3bc719faa57026');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, 'cde1c6a349fa2187cd6a95ca457a553b2ddcf6ed1846c80486a75b9b19f0e57a');
assert.equal(fixture.fresh_native_processes, 6);
assert.equal(fixture.pairing_qr.native_receipt_sha256, '42696085c85143810963d8bdf8d966eddeecdb3e4ebf6a0d623be5fdd4054dc8');
assert.equal(fixture.pairing_qr.fresh_native_processes, 4);
const marker = Object.freeze({ version: 1, route: 'local_direct_mcp_apps_resource', hasRead: true });
const metadataMarker = Object.freeze({ ...marker, route: 'local_direct_mcp_apps_metadata' });
const refusal = error => error instanceof PrivateLocalDirectCapabilitiesScope &&
  error.message === 'Private LocalDirect MCP capabilities unavailable.';
const [registered, unnegotiated, unknown] = fixture.cases;
const [pairing, pairingUnnegotiated] = fixture.pairing_qr.cases;
const frames = sample => sample.stdin_utf8.trimEnd().split('\n').map(line => JSON.parse(line));
const encode = input => input.map(row => JSON.stringify(row) + '\n').join('');
const fixedError = (code, message) => ({ id: 2, jsonrpc: '2.0', error: { code, message } });

async function* source(text) {
  const data = new Uint8Array(Buffer.from(text));
  for (let at = 0; at < data.length; at += 61) yield data.subarray(at, at + 61);
}

test('LocalReadOnly advertises and serves only the negotiated chart resource with exact native wire', async () => {
  const readOnly = Object.freeze({ ...marker, route: 'local_read_only_mcp_apps_resources' });
  const queryUri = 'ui://healthmd/query-visualization-v1';
  const listRequest = { id: 2, jsonrpc: '2.0', method: 'resources/list' };
  const deniedWithoutApps = 'f203bd917fc2e52ed74ae52b2c612d292f00f4453b330c4d9038433499ef233a';
  const deniedUri = 'd52c6fc89aa413195a8da2b8e9782bdb8a1fa40b4d20402139c8efc60e0baf6b';
  // Captured twice per case from Rust's local read-only JSON-RPC dispatcher.
  const samples = [
    [registered, listRequest, 1261, '5f596670aa4d86063354fb4e089bc600d6a972e0c8e536ae5fa26fb43b9b0ba8', 'list'],
    [unnegotiated, listRequest, 743, deniedWithoutApps, 'Method not found'],
    [registered, frames(registered)[2], 38937, '763adbcb122c6aabedb36265de6611661363c97e6bd3056d32b1d978bbec6709', 'read'],
    [unnegotiated, frames(registered)[2], 743, deniedWithoutApps, 'Method not found'],
    [registered, frames(pairing)[2], 887, deniedUri, 'Unknown resource URI'],
    [registered, { ...frames(registered)[2], params: { uri: 'ui://healthmd/unregistered' } }, 887, deniedUri, 'Unknown resource URI'],
  ];
  for (const [sample, request, size, sha256, outcome] of samples) {
    const output = [];
    const exchange = encode([...frames(sample).slice(0, 2), request]);
    await serveSyntheticLocalReadOnlyAppsResources(readOnly, source(exchange), async line => { output.push(line); });
    assert.equal(output.length, 2);
    const wire = output.join('');
    assert.equal(Buffer.byteLength(wire), size);
    assert.equal(digest(wire), sha256);
    const reply = JSON.parse(output[1]);
    if (outcome === 'list') assert.deepEqual(reply.result.resources.map(resource => resource.uri), [queryUri]);
    else if (outcome === 'read') assert.deepEqual(reply.result.contents.map(resource => resource.uri), [queryUri]);
    else assert.deepEqual(reply, fixedError(-32601, outcome));
  }

  async function* unopened() { assert.fail('resource input read without admitted scope'); }
  for (const invalid of [marker, metadataMarker, { ...readOnly }, Object.freeze({ ...readOnly, hasRead: false })]) {
    await assert.rejects(serveSyntheticLocalReadOnlyAppsResources(invalid, unopened(),
      async () => assert.fail('resource written without admitted scope')), refusal);
  }
});

async function capture(input) {
  const lines = [];
  await serveSyntheticLocalDirectAppsResource(marker, source(input), async line => { lines.push(line); });
  return lines;
}

test('both exact resource URIs match native whole and per-frame wire sizes and hashes across fresh sessions', async () => {
  assert.deepEqual(fixture.cases.map(sample => sample.id), ['with-apps', 'without-apps', 'unknown-ui-uri']);
  assert.deepEqual(fixture.cases.map(sample => sample.stdout_bytes), [39448, 1254, 1398]);
  assert.deepEqual(fixture.cases.map(sample => sample.response_bytes[1]), [38132, 78, 82]);
  assert.deepEqual(fixture.pairing_qr.cases.map(sample => sample.id), ['with-apps', 'without-apps']);
  assert.deepEqual(fixture.pairing_qr.cases.map(sample => sample.stdout_bytes), [11122, 1254]);
  assert.deepEqual(fixture.pairing_qr.cases.map(sample => sample.response_bytes[1]), [9806, 78]);
  assert.equal(pairingUnnegotiated.stdout_sha256, unnegotiated.stdout_sha256);
  for (const sample of [registered, unnegotiated, unknown, pairing, pairingUnnegotiated, registered]) {
    assert.equal(digest(sample.stdin_utf8), sample.stdin_sha256);
    const output = await capture(sample.stdin_utf8);
    assert.equal(output.length, 2);
    const stdout = output.join('');
    assert.equal(Buffer.byteLength(stdout), sample.stdout_bytes);
    assert.equal(digest(stdout), sample.stdout_sha256);
    assert.deepEqual(output.map(line => Buffer.byteLength(line)), sample.response_bytes);
    assert.deepEqual(output.map(digest), sample.response_sha256);
    const reply = JSON.parse(output[1]);
    if (sample.id !== 'with-apps') {
      assert.deepEqual(reply, fixedError(-32601, sample.content_or_refusal.native_error));
      continue;
    }
    assert.deepEqual(Object.keys(reply.result), ['contents']);
    assert.equal(reply.result.contents.length, 1);
    const [resource] = reply.result.contents;
    assert.equal(resource.uri, sample.content_or_refusal.uri);
    assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
    assert.equal(Buffer.byteLength(resource.text), sample.content_or_refusal.content_bytes);
    assert.equal(digest(resource.text), sample.content_or_refusal.content_sha256);
    assert.deepEqual(resource._meta, { ui: {
      csp: { baseUriDomains: [], connectDomains: [], frameDomains: [], resourceDomains: [] }, prefersBorder: true,
    } });
  }
});

test('the resource entry requires its own frozen marker and accepts no fourth authority argument', async () => {
  let read = 0;
  const write = async () => assert.fail('resource emitted without an admitted owner');
  async function* input() { read += 1; yield new Uint8Array(); }
  for (const scope of [{ ...marker }, Object.create(marker), metadataMarker, Object.freeze({ ...marker, hasRead: false }),
    Object.freeze({ ...marker, get route() { read += 1; return marker.route; } }),
    Object.freeze({ ...marker, uri: 'ui://healthmd/query-visualization-v1' })]) {
    await assert.rejects(serveSyntheticLocalDirectAppsResource(scope, input(), write), refusal);
  }
  await assert.rejects(serveSyntheticLocalDirectAppsResource(marker, input(), write, {}), refusal);
  assert.equal(read, 0);
});

test('no path, alternate resource, extra argument, or tool call can read the registered content', async () => {
  for (const uri of ['file:///synthetic-placeholder', '/synthetic-placeholder',
    'ui://healthmd/query-visualization-v1#fragment', 'ui://healthmd/query-visualization-v1?variant=1',
    'ui://healthmd/pairing-qr-v1#fragment', 'ui://healthmd/pairing-qr-v1?variant=1']) {
    const request = frames(registered);
    request[2].params.uri = uri;
    assert.deepEqual(JSON.parse((await capture(encode(request)))[1]), fixedError(-32601, 'Unknown resource URI'));
  }
  const extra = frames(registered);
  extra[2].params.read = true;
  assert.deepEqual(JSON.parse((await capture(encode(extra)))[1]), fixedError(-32602, 'Invalid resource read arguments'));
  const wrong = frames(registered);
  wrong[2] = { id: 2, jsonrpc: '2.0', method: 'tools/call', params: { name: 'healthmd_pairing_start' } };
  assert.deepEqual(JSON.parse((await capture(encode(wrong)))[1]), fixedError(-32601, 'Method not found'));
});

test('initialization and readiness remain required, and metadata-only routing does not read content', async () => {
  const noReady = frames(registered);
  noReady.splice(1, 1);
  const partial = [];
  await assert.rejects(serveSyntheticLocalDirectAppsResource(marker, source(encode(noReady)),
    async line => { partial.push(line); }), refusal);
  assert.equal(partial.length, 1);
  const metadata = [];
  await serveSyntheticLocalDirectAppsMetadata(metadataMarker, source(registered.stdin_utf8),
    async line => { metadata.push(line); });
  assert.equal(metadata.length, 2);
  assert.deepEqual(JSON.parse(metadata[1]), fixedError(-32601, 'Method not found'));
});
