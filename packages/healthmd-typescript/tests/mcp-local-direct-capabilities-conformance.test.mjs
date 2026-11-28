import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
  PrivateLocalDirectCapabilitiesScope,
  serveSyntheticLocalDirectCapabilities as serve,
  serveSyntheticLocalReadOnlyDiscovery,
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
async function* chunks(rows, trailingLf = true) {
  const raw = Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + (trailingLf ? '\n' : ''));
  for (let at = 0; at < raw.length; at += 13) yield raw.subarray(at, at + 13);
}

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
