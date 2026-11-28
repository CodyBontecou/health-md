import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_MCP_APPS_TOOLS_LIST_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const {
  serveSyntheticLocalDirectAppsToolsList, serveSyntheticLocalDirectAppsMetadata,
  serveSyntheticLocalReadOnlyAppsToolsList, PrivateLocalDirectCapabilitiesScope,
} = await import(pathToFileURL(resolve(dist, 'desktop/mcp-local-direct-capabilities-conformance.js')));
const digest = data => createHash('sha256').update(data).digest('hex');
const raw = readFileSync(new URL('./fixtures/mcp-local-direct-apps-tools-list-native-v1.json', import.meta.url));
assert.equal(digest(raw), 'f9d22afe02d9e453cf22dc5bbff98c3bc8d45be75b9ca21989a3653060a52ac4');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, '4cdaaaac55651211fedb5384f4f8bac43ea704cc36b2cfb8f879c5d1e49a588b');
assert.equal(fixture.fresh_native_processes, 4);
const [off, on] = fixture.cases;
const scope = Object.freeze({ version: 1, route: 'local_direct_mcp_apps_tools_list', hasRead: true });
const metadata = Object.freeze({ ...scope, route: 'local_direct_mcp_apps_metadata' });
const unavailable = error => error instanceof PrivateLocalDirectCapabilitiesScope &&
  error.message === 'Private LocalDirect MCP capabilities unavailable.';
const frames = sample => sample.stdin_utf8.trimEnd().split('\n').map(line => JSON.parse(line));
const encode = rows => rows.map(row => JSON.stringify(row) + '\n').join('');
const protocolError = (code, message) => ({ id: 2, jsonrpc: '2.0', error: { code, message } });

async function* input(text) {
  const raw = new Uint8Array(Buffer.from(text));
  for (let at = 0; at < raw.length; at += 47) yield raw.subarray(at, at + 47);
}
async function replay(stdio) {
  const output = [];
  await serveSyntheticLocalDirectAppsToolsList(scope, input(stdio), async line => { output.push(line); });
  return output;
}
function exactCatalogWire(line) {
  const prefix = '{"id":2,"jsonrpc":"2.0","result":{"tools":';
  assert.ok(line.startsWith(prefix) && line.endsWith('}}\n'));
  return line.slice(prefix.length, -3);
}

test('LocalReadOnly matches native initialize and tools/list with Apps off and on', async () => {
  const readOnly = Object.freeze({ ...scope, route: 'local_read_only_mcp_apps_tools_list' });
  // Two independent native JSON-RPC sessions for each mode, using the same input frames.
  const witnesses = [
    [off, [665, 49001], 'cd0975df0dd359f9cf1dff0c8b827f2b27f5a719487221563e9a19ef2500ff48', 0],
    [on, [805, 49838], '4e278d144f784537635fc2e9ae99df77a0f6ec5d33fdd576dfb91dfb288e6141', 9],
  ];
  for (const [sample, sizes, sha256, appCount] of witnesses) {
    assert.equal(digest(sample.stdin_utf8), sample.stdin_sha256);
    const output = [];
    await serveSyntheticLocalReadOnlyAppsToolsList(readOnly, input(sample.stdin_utf8), async line => { output.push(line); });
    assert.deepEqual(output.map(line => Buffer.byteLength(line)), sizes);
    assert.equal(digest(output.join('')), sha256);
    const tools = JSON.parse(exactCatalogWire(output[1]));
    assert.equal(tools.length, 13);
    assert.equal(tools.filter(tool => tool._meta?.ui?.resourceUri === 'ui://healthmd/query-visualization-v1').length, appCount);
    assert.ok(tools.every(tool => !/(pairing|export|healthmd_data_)/.test(tool.name)));
  }

  const request = frames(on);
  request[2] = { id: 2, jsonrpc: '2.0', method: 'tools/call', params: { name: 'healthmd_pairing_start' } };
  const denied = [];
  await serveSyntheticLocalReadOnlyAppsToolsList(readOnly, input(encode(request)), async line => { denied.push(line); });
  assert.deepEqual(JSON.parse(denied[1]), protocolError(-32601, 'Method not found'));
  for (const marker of [scope, { ...readOnly }, Object.freeze({ ...readOnly, hasRead: false })]) {
    async function* unopened() { assert.fail('catalog input read without admitted scope'); }
    await assert.rejects(serveSyntheticLocalReadOnlyAppsToolsList(marker, unopened(),
      async () => assert.fail('catalog written without admitted scope')), unavailable);
  }
});

test('Apps on/off preserve exact native stdio frames and all 21 ordered catalog declaration bytes', async () => {
  assert.deepEqual(fixture.cases.map(sample => sample.id), ['without-apps', 'with-apps']);
  assert.deepEqual(fixture.cases.map(sample => sample.stdout_bytes), [56972, 58541]);
  assert.deepEqual(fixture.cases.map(sample => sample.response_bytes[1]), [55796, 57225]);
  for (const sample of [off, on, off]) {
    assert.equal(digest(sample.stdin_utf8), sample.stdin_sha256);
    const lines = await replay(sample.stdin_utf8);
    assert.equal(lines.length, 2);
    const output = lines.join('');
    assert.equal(Buffer.byteLength(output), sample.stdout_bytes);
    assert.equal(digest(output), sample.stdout_sha256);
    assert.deepEqual(lines.map(line => Buffer.byteLength(line)), sample.response_bytes);
    assert.deepEqual(lines.map(digest), sample.response_sha256);
    const wire = exactCatalogWire(lines[1]);
    assert.equal(Buffer.byteLength(wire), sample.catalog_bytes);
    assert.equal(digest(wire), sample.catalog_sha256);
    const tools = JSON.parse(wire);
    assert.equal(tools.length, 21);
    assert.deepEqual(tools.map(tool => tool.name), sample.tool_names);
    assert.equal(tools.filter(tool => Object.hasOwn(tool._meta ?? {}, 'ui')).length, sample.apps_metadata_count);
  }
});

test('negotiation adds only the 16 existing Apps declaration hints and keeps interaction annotations intact', async () => {
  const ordinary = JSON.parse(exactCatalogWire((await replay(off.stdin_utf8))[1]));
  const decorated = JSON.parse(exactCatalogWire((await replay(on.stdin_utf8))[1]));
  const exclusions = ['healthmd_status', 'healthmd_doctor', 'healthmd_capabilities', 'healthmd_metrics', 'healthmd_pairing_status'];
  assert.deepEqual(decorated.filter(row => !row._meta?.ui).map(row => row.name), exclusions);
  for (let i = 0; i < ordinary.length; i += 1) {
    const row = decorated[i];
    if (exclusions.includes(row.name)) {
      assert.deepEqual(row, ordinary[i]);
      continue;
    }
    const resourceUri = row.name === 'healthmd_pairing_start' ?
      'ui://healthmd/pairing-qr-v1' : 'ui://healthmd/query-visualization-v1';
    assert.deepEqual(row._meta.ui, { resourceUri, visibility: ['model'] });
    delete row._meta.ui;
    if (Object.keys(row._meta).length === 0) delete row._meta;
    assert.deepEqual(row, ordinary[i]);
  }
});

test('catalog dispatch requires its frozen own marker before input and accepts no authority argument', async () => {
  let reads = 0;
  async function* unopened() { reads += 1; yield new Uint8Array(); }
  const write = async () => assert.fail('catalog written without admitted marker');
  for (const marker of [{ ...scope }, Object.create(scope), metadata, Object.freeze({ ...scope, hasRead: false }),
    Object.freeze({ ...scope, path: 'ignored' }), Object.freeze({ ...scope, get hasRead() { reads += 1; return true; } })]) {
    await assert.rejects(serveSyntheticLocalDirectAppsToolsList(marker, unopened(), write), unavailable);
  }
  await assert.rejects(serveSyntheticLocalDirectAppsToolsList(scope, unopened(), write, {}), unavailable);
  assert.equal(reads, 0);
});

test('tool work, resource methods and params cannot use the catalog entry; previous metadata route remains distinct', async () => {
  for (const forbidden of [
    { id: 2, jsonrpc: '2.0', method: 'tools/call', params: { name: 'healthmd_pairing_start' } },
    { id: 2, jsonrpc: '2.0', method: 'resources/list' },
    { id: 2, jsonrpc: '2.0', method: 'resources/read', params: { uri: 'ui://healthmd/query-visualization-v1' } },
  ]) {
    const request = frames(on);
    request[2] = forbidden;
    const lines = await replay(encode(request));
    assert.deepEqual(JSON.parse(lines[1]), protocolError(-32601, 'Method not found'));
  }
  const cursor = frames(on);
  cursor[2].params = { cursor: 'unadmitted' };
  assert.deepEqual(JSON.parse((await replay(encode(cursor)))[1]), protocolError(-32602, 'Invalid tool list arguments'));
  const notReady = frames(on);
  notReady.splice(1, 1);
  await assert.rejects(replay(encode(notReady)), unavailable);
  const previous = [];
  await serveSyntheticLocalDirectAppsMetadata(metadata, input(on.stdin_utf8), async line => { previous.push(line); });
  assert.deepEqual(JSON.parse(previous[1]), protocolError(-32601, 'Method not found'));
});
