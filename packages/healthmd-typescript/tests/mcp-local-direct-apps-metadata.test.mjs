import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_MCP_APPS_METADATA_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const { serveSyntheticLocalDirectAppsMetadata, PrivateLocalDirectCapabilitiesScope } = await import(
  pathToFileURL(resolve(dist, 'desktop/mcp-local-direct-capabilities-conformance.js')));
const digest = value => createHash('sha256').update(value).digest('hex');
const raw = readFileSync(new URL('./fixtures/mcp-local-direct-apps-metadata-native-v1.json', import.meta.url));
assert.equal(digest(raw), '306ccbc94d49c7d8e7755af465eeb5ec8d53e4b6ee2cf27dfeb8d7e73d4f673f');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, 'b16634ba8506675ca8f6d2df2b4315e97d8904a061919657628e693b4122326f');
assert.equal(fixture.fresh_native_processes, 4);
const [on, off] = fixture.cases;
const scope = Object.freeze({ version: 1, route: 'local_direct_mcp_apps_metadata', hasRead: true });
const mime = 'text/html;profile=mcp-app';
const extension = 'io.modelcontextprotocol/ui';
const refused = error => error instanceof PrivateLocalDirectCapabilitiesScope &&
  error.message === 'Private LocalDirect MCP capabilities unavailable.';
const nativeFrames = sample => sample.stdin_utf8.trimEnd().split('\n').map(line => JSON.parse(line));
const encode = frames => frames.map(value => JSON.stringify(value) + '\n').join('');

async function* source(text) {
  const utf8 = new Uint8Array(Buffer.from(text));
  for (let offset = 0; offset < utf8.length; offset += 41) yield utf8.subarray(offset, offset + 41);
}
async function render(text) {
  const lines = [];
  await serveSyntheticLocalDirectAppsMetadata(scope, source(text), async line => { lines.push(line); });
  return lines;
}

test('both actual native profiles preserve ordered LocalDirect Apps metadata and whole raw stdout', async () => {
  assert.deepEqual(fixture.cases.map(sample => sample.id), ['with-apps', 'without-apps']);
  for (const sample of [on, off, on]) {
    assert.equal(digest(sample.stdin_utf8), sample.stdin_sha256);
    const response = await render(sample.stdin_utf8);
    const stdout = response.join('');
    assert.equal(response.length, 2);
    assert.equal(stdout, sample.stdout_utf8);
    assert.equal(Buffer.byteLength(stdout), sample.id === 'with-apps' ? 2095 : 1254);
    assert.equal(digest(stdout), sample.stdout_sha256);
    assert.deepEqual(response.map(digest), sample.response_sha256);
    const [initialize, outcome] = response.map(line => JSON.parse(line));
    assert.equal(initialize.result.protocolVersion, '2025-11-25');
    if (sample.id === 'with-apps') {
      assert.deepEqual(initialize.result.capabilities.extensions, { [extension]: { mimeTypes: [mime] } });
      assert.deepEqual(initialize.result.capabilities.resources, { listChanged: false, subscribe: false });
      assert.deepEqual(outcome.result.resources.map(row => row.uri), sample.ordered_resource_uris);
      for (const row of outcome.result.resources) {
        assert.equal(row.mimeType, mime);
        assert.equal(Object.hasOwn(row, 'text'), false);
        assert.deepEqual(row._meta, { ui: {
          csp: { baseUriDomains: [], connectDomains: [], frameDomains: [], resourceDomains: [] }, prefersBorder: true,
        } });
      }
    } else {
      assert.deepEqual(initialize.result.capabilities, { tools: { listChanged: false } });
      assert.deepEqual(outcome.error, { code: -32601, message: 'Method not found' });
    }
  }
});

test('metadata admission checks the frozen own local marker before input or output access', async () => {
  let reads = 0;
  async function* unopened() { reads += 1; yield new Uint8Array(); }
  const write = async () => assert.fail('unexpected metadata output');
  const invalid = [undefined, { ...scope }, Object.create(scope), Object.freeze({ ...scope, hasRead: false }),
    Object.freeze({ ...scope, route: 'local_direct_mcp_capabilities' }), Object.freeze({ ...scope, path: '/ignored' }),
    Object.freeze({ ...scope, get hasRead() { reads += 1; return true; } }),
  ];
  for (const marked of invalid) await assert.rejects(serveSyntheticLocalDirectAppsMetadata(marked, unopened(), write), refused);
  await assert.rejects(serveSyntheticLocalDirectAppsMetadata(scope, unopened(), write, {}), refused);
  assert.equal(reads, 0);
});

test('unsupported negotiation and invalid lifecycle never return resources', async () => {
  const variants = [
    frames => { frames[0].params.capabilities.extensions[extension].mimeTypes = ['text/html']; },
    frames => { frames[0].params.capabilities.extensions[extension].mimeTypes.push('other'); },
    frames => { frames[0].params.capabilities.extra = true; },
    frames => { frames[0].params.clientInfo.name = 'unadmitted'; },
    frames => { frames[0].params.protocolVersion = '2019-11-01'; },
  ];
  for (const mutate of variants) {
    const frames = nativeFrames(on);
    mutate(frames);
    const lines = [];
    await assert.rejects(serveSyntheticLocalDirectAppsMetadata(scope, source(encode(frames)),
      async line => { lines.push(line); }), refused);
    assert.deepEqual(lines, []);
  }
  const frames = nativeFrames(on);
  frames.splice(1, 1);
  const lines = [];
  await assert.rejects(serveSyntheticLocalDirectAppsMetadata(scope, source(encode(frames)),
    async line => { lines.push(line); }), refused);
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).id, 1);
});

test('read and tool requests stay outside the metadata route and list params are held closed', async () => {
  for (const forbidden of [
    { id: 2, jsonrpc: '2.0', method: 'resources/read', params: { uri: on.ordered_resource_uris[0] } },
    { id: 2, jsonrpc: '2.0', method: 'tools/call', params: { name: 'healthmd_pairing_start', arguments: {} } },
    { id: 2, jsonrpc: '2.0', method: 'tools/list' },
  ]) {
    const frames = nativeFrames(on);
    frames[2] = forbidden;
    const lines = await render(encode(frames));
    assert.deepEqual(JSON.parse(lines[1]), { id: 2, jsonrpc: '2.0', error: { code: -32601, message: 'Method not found' } });
  }
  const frames = nativeFrames(on);
  frames[2].params = { cursor: 'unadmitted' };
  const lines = await render(encode(frames));
  assert.deepEqual(JSON.parse(lines[1]), { id: 2, jsonrpc: '2.0', error: { code: -32602, message: 'Invalid resource list arguments' } });
});
