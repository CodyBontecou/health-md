import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  PrivateLocalDirectCapabilitiesScope,
  serveSyntheticLocalDirectCapabilities as serve,
  serveSyntheticLocalReadOnlyDiscovery,
  serveSyntheticLocalReadOnlyMetadataSession,
  serveSyntheticLocalReadOnlyMetadataWithUnpairedDoctor,
  serveSyntheticLocalReadOnlyMetadataWithUnpairedSource,
} from '../dist/desktop/mcp-local-direct-capabilities-conformance.js';

const marker = hasRead => Object.freeze({ version: 1, route: 'local_direct_mcp_capabilities', hasRead });
const initialize = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-11-25', capabilities: {},
    clientInfo: { name: 'healthmd-c1-capability-oracle', version: '1' } },
};
const notification = { jsonrpc: '2.0', method: 'notifications/initialized', params: {} };
const call = (id, name = 'healthmd_capabilities', argumentsValue = {}) => ({
  jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: argumentsValue },
});
const hash = value => createHash('sha256').update(value).digest('hex');
const doctorScope = Object.freeze({ ...marker(true), route: 'local_read_only_mcp_metadata_with_unpaired_doctor' });
const sourceScope = Object.freeze({ ...marker(true), route: 'local_read_only_mcp_metadata_with_unpaired_source' });
async function* chunks(rows, trailingLf = true) {
  const raw = Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + (trailingLf ? '\n' : ''));
  for (let at = 0; at < raw.length; at += 13) yield raw.subarray(at, at + 13);
}

test('one native-bound session distinguishes unpaired status from unpaired doctor', async () => {
  const input = await readFile(new URL('./fixtures/mcp-local-read-only-metadata-unpaired-source-v1.ndjson', import.meta.url));
  assert.equal(hash(input), '9669858f8469e07701294b7f6ed1f448e2295a7af2b0ff0f83e00ec7bf7c6f2e');
  const requests = input.toString().trimEnd().split('\n').map(line => JSON.parse(line));
  const lines = [];
  const reads = [];
  const doctor = Object.freeze({ async readUnpairedDoctor() {
    assert.equal(this, doctor);
    assert.equal(arguments.length, 0);
    reads.push(['doctor', lines.length]);
    return Object.freeze({ source: 'unpaired', wake: 'disabled_wait_only' });
  } });
  const status = Object.freeze({ async readUnpairedStatus() {
    assert.equal(this, status);
    assert.equal(arguments.length, 0);
    reads.push(['status', lines.length]);
    return Object.freeze({ source: 'unpaired', deviceSelection: 'unspecified' });
  } });
  await serveSyntheticLocalReadOnlyMetadataWithUnpairedSource(sourceScope, chunks(requests),
    async line => lines.push(line), Object.freeze({ doctor, status }));
  const wire = lines.join('');
  assert.equal(Buffer.byteLength(wire), 3701);
  assert.equal(hash(wire), '08d4de7be44f01b1713643f7b91be4e63fad2c3da6eae7b96898179e01d4209b');
  assert.deepEqual(reads, [['status', 3], ['doctor', 4], ['status', 8]]);
  const replies = lines.map(line => JSON.parse(line));
  assert.equal(replies[3].result.isError, true);
  assert.equal(JSON.parse(replies[3].result.content[0].text).error, 'healthmd_not_paired');
  assert.equal(replies[4].result.isError, false);
  assert.equal(JSON.parse(replies[4].result.content[0].text).status, 'not_paired');
});

test('unpaired source observations remain distinct and rejected requests never open a port', async () => {
  let effects = 0;
  const forbidden = () => { effects++; throw Error('unexpected access'); };
  const native = new Proxy({}, { getPrototypeOf: forbidden, ownKeys: forbidden });
  const output = [];
  await serveSyntheticLocalReadOnlyMetadataWithUnpairedSource(sourceScope,
    chunks([call(1, 'healthmd_status', { device_id: 'synthetic' }), call(2, 'healthmd_pairing_start')]),
    async line => output.push(JSON.parse(line)), native);
  assert.deepEqual(output.map(reply => reply.error.message), ['Invalid tool arguments', 'Unknown tool']);
  const status = proof => Object.freeze({ async readUnpairedStatus() { return proof; } });
  for (const proof of [Object.freeze({ source: 'unpaired', deviceSelection: 'explicit' }),
    Object.freeze({ source: 'paired', deviceSelection: 'unspecified' }),
    Object.freeze({ source: 'unpaired', wake: 'disabled_wait_only' })]) {
    await assert.rejects(serveSyntheticLocalReadOnlyMetadataWithUnpairedSource(sourceScope,
      chunks([call(1, 'healthmd_status')]), forbidden, Object.freeze({ doctor: native, status: status(proof) })),
    PrivateLocalDirectCapabilitiesScope);
  }
  assert.equal(effects, 0);
});

test('the metadata session calls native unpaired doctor only for valid distinct requests', async () => {
  const input = await readFile(new URL('./fixtures/mcp-local-read-only-metadata-doctor-v1.ndjson', import.meta.url));
  assert.equal(hash(input), '42e328777feaeb406e36eebdd9444903f4571b4f5a1ed223102d73c7b5016729');
  const output = [];
  const state = Object.freeze({ source: 'unpaired', wake: 'disabled_wait_only' });
  const calls = [];
  const native = Object.freeze({ async readUnpairedDoctor() {
    assert.equal(this, native);
    assert.equal(arguments.length, 0);
    calls.push(output.length);
    return state;
  } });
  const requests = input.toString().trimEnd().split('\n').map(line => JSON.parse(line));
  await serveSyntheticLocalReadOnlyMetadataWithUnpairedDoctor(doctorScope, chunks(requests),
    async line => output.push(line), native);
  const transcript = output.join('');
  assert.equal(Buffer.byteLength(transcript), 92631);
  assert.equal(hash(transcript), '9a531ae4181f97559e6f3947203ceaacb3cb8bfc5ab59ead4db89bcf2fab2721');
  const replies = output.map(line => JSON.parse(line));
  assert.deepEqual(calls, [5, 11]);
  assert.deepEqual(replies.map(reply => reply.error?.message ?? null), [
    null, null, null, 'Invalid tool arguments', 'Unknown tool', null, 'Duplicate request identifier',
    null, null, null, 'Method not found', null,
  ]);
  assert.deepEqual(replies[5].result, replies[11].result);
  assert.equal(JSON.parse(replies[5].result.content[0].text).status, 'not_paired');
  assert.equal(output.length, 12);
});

test('read-only doctor proof is inspected only after route, tool and arguments are admitted', async () => {
  let effects = 0;
  const forbidden = () => { effects++; throw Error('unexpected access'); };
  const native = new Proxy({}, { getPrototypeOf: forbidden, ownKeys: forbidden });
  const blockedInput = { get [Symbol.asyncIterator]() { return forbidden(); } };
  for (const scope of [marker(true), Object.freeze({ ...doctorScope, hasRead: false }), { ...doctorScope }]) {
    await assert.rejects(serveSyntheticLocalReadOnlyMetadataWithUnpairedDoctor(scope, blockedInput, forbidden, native),
      PrivateLocalDirectCapabilitiesScope);
  }
  const metadataScope = Object.freeze({ ...doctorScope, route: 'local_read_only_mcp_metadata_session' });
  await assert.rejects(serveSyntheticLocalReadOnlyMetadataSession(metadataScope, blockedInput, forbidden, native),
    PrivateLocalDirectCapabilitiesScope);
  const metadataOnly = [];
  await serveSyntheticLocalReadOnlyMetadataSession(metadataScope, chunks([call(1, 'healthmd_doctor')]),
    async line => metadataOnly.push(JSON.parse(line)));
  assert.equal(metadataOnly[0].error.message, 'Unknown tool');
  const prefix = [initialize, call(2, 'healthmd_pairing_start'), call(3, 'healthmd_doctor', null)];
  const output = [];
  await serveSyntheticLocalReadOnlyMetadataWithUnpairedDoctor(doctorScope, chunks(prefix),
    async line => output.push(JSON.parse(line)), native);
  assert.deepEqual(output.slice(1).map(reply => reply.error.message), ['Unknown tool', 'Invalid tool arguments']);
  assert.equal(effects, 0);

  const bad = Object.freeze({ async readUnpairedDoctor() { return Object.freeze({ source: 'paired', wake: 'disabled_wait_only' }); } });
  await assert.rejects(serveSyntheticLocalReadOnlyMetadataWithUnpairedDoctor(doctorScope, chunks([call(1, 'healthmd_doctor')]),
    forbidden, bad), PrivateLocalDirectCapabilitiesScope);
  assert.equal(effects, 0);
});

test('one local read-only session matches the complete native metadata exchange', async () => {
  const scope = Object.freeze({ ...marker(true), route: 'local_read_only_mcp_metadata_session' });
  const withApps = { ...initialize, params: { ...initialize.params, capabilities: { extensions: {
    'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
  } } } };
  const rpc = (id, method) => ({ id, jsonrpc: '2.0', method });
  const read = (id, uri) => ({ ...rpc(id, 'resources/read'), params: { uri } });
  const chart = 'ui://healthmd/query-visualization-v1';
  const metadata = [
    notification, rpc(2, 'tools/list'), rpc(3, 'resources/list'), call(4),
    read(5, chart), call(6, 'healthmd_metrics'), read(7, 'ui://healthmd/pairing-qr-v1'),
    rpc(2, 'ping'), rpc(8, 'ping'), call(9, 'healthmd_pairing_start'),
    call(10, undefined, { unexpected: true }), read(11, 'ui://healthmd/unregistered'),
  ];
  const negotiated = [withApps, 137959, 'e18821313b8100dfb1a268cf978102b7fef83ad182df4920ca9886e2cd18cf70'];
  const plain = [initialize, 98542, '71eb9819290c4c90fb19a9887fbdcdce9b8976e5dcc65bd82b23a4bfa60257be'];
  // Native captures start fresh for each run. Repeat Apps after the plain session to prove isolation.
  for (const [init, size, sha256] of [negotiated, plain, negotiated]) {
    const output = [];
    await serveSyntheticLocalReadOnlyMetadataSession(scope, chunks([init, ...metadata]), async line => { output.push(line); });
    const wire = output.join('');
    assert.equal(Buffer.byteLength(wire), size);
    assert.equal(hash(wire), sha256);
    const replies = output.map(line => JSON.parse(line));
    assert.deepEqual(replies.map(reply => reply.id), [1, 2, 3, 4, 5, 6, 7, 2, 8, 9, 10, 11]);
    assert.equal(replies[1].result.tools.length, 13);
    assert.equal(replies[1].result.tools.filter(tool => tool._meta?.ui).length, init === withApps ? 9 : 0);
    assert.deepEqual(replies[7].error, { code: -32600, message: 'Duplicate request identifier' });
    assert.deepEqual(replies[8].result, {});
    assert.deepEqual(replies[9].error, { code: -32602, message: 'Unknown tool' });
    if (init === withApps) {
      assert.deepEqual(replies[2].result.resources.map(resource => resource.uri), [chart]);
      assert.deepEqual(replies[4].result.contents.map(resource => resource.uri), [chart]);
      assert.deepEqual(replies[6].error, { code: -32601, message: 'Unknown resource URI' });
    } else {
      for (const index of [2, 4, 6]) assert.deepEqual(replies[index].error, { code: -32601, message: 'Method not found' });
    }
  }

  const output = [];
  await serveSyntheticLocalReadOnlyMetadataSession(scope,
    chunks([initialize, ...metadata, rpc(12, 'ping'), rpc(12, 'ping')]),
    async line => { output.push(JSON.parse(line)); });
  assert.equal(output.length, 14);
  assert.deepEqual(output.at(-2), { id: 12, jsonrpc: '2.0', result: {} });
  assert.deepEqual(output.at(-1).error, { code: -32600, message: 'Duplicate request identifier' });

  async function* unopened() { assert.fail('metadata input read without admitted scope'); }
  for (const invalid of [marker(true), { ...scope }, Object.freeze({ ...scope, hasRead: false })]) {
    await assert.rejects(serveSyntheticLocalReadOnlyMetadataSession(invalid, unopened(),
      async () => assert.fail('metadata written without admitted scope')), PrivateLocalDirectCapabilitiesScope);
  }
});

test('metadata requests use native IDs, repeat negotiation and the session request limit', async () => {
  const scope = Object.freeze({ ...marker(true), route: 'local_read_only_mcp_metadata_session' });
  const fixture = await readFile(new URL('./fixtures/mcp-local-read-only-metadata-lifecycle-v1.ndjson', import.meta.url));
  async function* frames() {
    yield fixture;
    yield Buffer.from('{"jsonrpc":"2.0","id":"query","method":"tools/call","params":{"name":"healthmd_query"}}');
  }
  const output = [];
  await serveSyntheticLocalReadOnlyMetadataSession(scope, frames(), async line => output.push(line));
  const nativeWitness = output.slice(0, -1).join('');
  assert.equal(Buffer.byteLength(nativeWitness), 52076);
  assert.equal(hash(nativeWitness), '00f9db26715f44dd845ea2de2b0b7fca219f62f95dffad7bc7080fac74693e87');
  const replies = output.map(line => JSON.parse(line));
  assert.ok(output[1].startsWith('{"id":-9223372036854775808,'));
  assert.ok(output[2].includes('"id":9223372036854775808,'));
  assert.deepEqual(replies.map(reply => reply.error?.code ?? 0),
    [0, 0, -32600, -32600, 0, 0, 0, -32600, 0, -32600, -32600, 0, 0, -32602, 0, 0, -32601, -32602]);
  assert.equal(replies[11].result.tools.length, 13);
  assert.equal(replies[12].result.protocolVersion, '2024-11-05');
  assert.equal(replies[14].result.resources[0].uri, 'ui://healthmd/query-visualization-v1');
  assert.equal(replies[15].result.protocolVersion, '2025-06-18');

  async function* fill() {
    for (let id = 0; id <= 16384; id++) yield Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }) + '\n');
    yield Buffer.from('{"jsonrpc":"2.0","id":0,"method":"ping"}\n');
  }
  let count = 0;
  await serveSyntheticLocalReadOnlyMetadataSession(scope, fill(), async line => {
    const reply = JSON.parse(line);
    if (count < 16384) assert.deepEqual(reply.result, {});
    else assert.deepEqual(reply.error, count === 16384
      ? { code: -32001, message: 'Session request limit exceeded' }
      : { code: -32600, message: 'Duplicate request identifier' });
    count++;
  });
  assert.equal(count, 16386);
});

test('metadata stdio recovers from oversized frames and uses incumbent replacement decoding', async () => {
  const scope = Object.freeze({ ...marker(true), route: 'local_read_only_mcp_metadata_session' });
  async function* frames() {
    yield Buffer.from('\u0085\n\ufeff{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    yield Buffer.alloc(2 * 1024 * 1024 + 1, ' ');
    yield Buffer.from('\n{"jsonrpc":"2.0","id":"');
    yield Buffer.from([0xff]);
    yield Buffer.from('","method":"ping"}\n{"jsonrpc":"1.0","id":1,"method":"ping"}\n');
    yield Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  }
  const replies = [];
  await serveSyntheticLocalReadOnlyMetadataSession(scope, frames(), async line => replies.push(JSON.parse(line)));
  assert.deepEqual(replies.map(reply => [reply.id, reply.error?.code ?? 0]),
    [[null, -32700], [null, -32700], ['\ufffd', 0], [null, -32600], [1, 0]]);
});

test('LocalReadOnly capabilities and metric declarations match native wire with and without Apps', async () => {
  const readOnly = Object.freeze({ ...marker(true), route: 'local_read_only_mcp_discovery' });
  const withApps = { ...initialize, params: { ...initialize.params, capabilities: { extensions: {
    'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
  } } } };
  // Independently captured from Rust's LocalReadOnly dispatcher using static Direct metadata.
  const cases = [
    [initialize, call(2), 2545, 'a48263d62d6501f8dadc48c6dfe7719c28b4b252867951e2e0b345f968dc366b', 'capabilities'],
    [withApps, call(2), 2685, 'aa62914cefd4f6c3ace12f68dcc7a01b95d98917ab0dde18b052af664422eb57', 'capabilities'],
    [initialize, call(2, 'healthmd_metrics'), 47062, '358568dc9aced47ffcb2b664eaa828e7bcb05d734aada3c9a63e86e29acbe632', 'metrics'],
    [withApps, call(2, 'healthmd_metrics'), 47202, '1064c6071863ee74bfbb9cbdfe8b7ce3dd384b7f5f475dad8d9279097f70f223', 'metrics'],
    [withApps, call(2, 'healthmd_pairing_start'), 879, 'c9fd6fa29cac671a271b031a260d4fe2c8c69d8bae5a687130321f4d9af2bba8', 'Unknown tool'],
    [initialize, call(2, undefined, { unexpected: true }), 749, '8b79e46325e225bc47ce5c999874d0f2ee5029f9d18c7c4fe67062352800acd5', 'Invalid tool arguments'],
  ];
  for (const [init, request, size, sha256, outcome] of cases) {
    const output = [];
    await serveSyntheticLocalReadOnlyDiscovery(readOnly, chunks([init, notification, request]), async line => { output.push(line); });
    assert.equal(output.length, 2);
    assert.equal(Buffer.byteLength(output.join('')), size);
    assert.equal(hash(output.join('')), sha256);
    const reply = JSON.parse(output[1]);
    if (outcome === 'capabilities') {
      const capabilities = JSON.parse(reply.result.content[0].text);
      assert.equal(capabilities.surface_profile, 'local_read_only');
      for (const field of ['supports_local_pairing', 'supports_local_file_exports', 'supports_local_raw_exports']) {
        assert.equal(capabilities[field], false);
      }
      assert.equal(capabilities.operations.length, 13);
      assert.ok(capabilities.operations.every(tool => !/(pairing|export|healthmd_data_)/.test(tool)));
      assert.ok(!capabilities.result_fallbacks.includes('png_pairing_qr'));
    } else if (outcome === 'metrics') {
      assert.equal(JSON.parse(reply.result.content[0].text).metrics.length, 230);
    } else {
      assert.deepEqual(reply.error, { code: -32602, message: outcome });
    }
  }

  async function* unopened() { assert.fail('discovery input read without admitted scope'); }
  for (const invalid of [marker(true), { ...readOnly }, Object.freeze({ ...readOnly, hasRead: false })]) {
    await assert.rejects(serveSyntheticLocalReadOnlyDiscovery(invalid, unopened(),
      async () => assert.fail('discovery written without admitted scope')), PrivateLocalDirectCapabilitiesScope);
  }
});

test('reproduces the exact native LocalDirect transcript including nested compact JSON', async () => {
  const output = [];
  await serve(marker(true), chunks([initialize, notification, call(2), call(3, undefined, { include: 'unsupported' }),
    call(4, undefined, []), call(5, 'healthmd_data_catalog')]), async line => { output.push(line); });
  assert.deepEqual(output.map(line => JSON.parse(line).id), [1, 2, 3, 4, 5]);
  assert.equal(Buffer.byteLength(output.join('')), 3540);
  assert.equal(hash(output.join('')), '35686795eed357516351e1b393f5536fa42ad142c72734bbb72ff3186a3fe06e');
  assert.equal(Buffer.byteLength(output[1]), 2122);
  assert.equal(hash(output[1]), '1063760c5c3fb8c94e2788998652e640257871313f510c8812ff89e404f4e966');
  const result = JSON.parse(output[1]).result;
  assert.deepEqual(Object.keys(result), ['content', 'isError']);
  assert.equal(JSON.parse(result.content[0].text).operations.length, 21);
});

test('uses only the host scope and drains the final request at EOF', async () => {
  const output = [];
  await serve(marker(false), chunks([initialize, notification, call(2)], false), async line => { output.push(line); });
  assert.equal(Buffer.byteLength(output.join('')), 1289);
  assert.equal(hash(output.join('')), '237ff871d86d3106d399c3a02a46dc8fbe889a6b9a7f111beaada8a429de445a');
  assert.equal(JSON.parse(output[1]).error.code, -32003);
});

test('refuses other tools without accepting an operation backend or accessing marker getters', async () => {
  const written = [];
  const toolCalls = [call(2, 'healthmd_export_raw'), call(3, 'healthmd_sleep_sessions'), call(4, 'healthmd_pairing_start')];
  await serve(marker(true), chunks([initialize, notification, ...toolCalls]), async line => { written.push(line); });
  assert.deepEqual(written.slice(1).map(line => JSON.parse(line).error), Array(3).fill({ code: -32602, message: 'Unknown tool' }));

  let calls = 0;
  let reads = 0;
  async function* forbiddenInput() { reads += 1; yield Buffer.alloc(0); }
  const accessor = Object.freeze({
    version: 1, route: 'local_direct_mcp_capabilities', get hasRead() { calls += 1; return true; },
  });
  for (const input of [undefined, { ...marker(true) }, accessor,
    Object.freeze({ ...marker(true), route: 'data_read_only' }),
    Object.freeze({ ...marker(true), backend() { calls += 1; } })]) {
    await assert.rejects(serve(input, forbiddenInput(), async () => { calls += 1; }), PrivateLocalDirectCapabilitiesScope);
  }
  assert.equal(calls, 0);
  assert.equal(reads, 0);
});
