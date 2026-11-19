import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
  PrivateLocalDirectCapabilitiesScope,
  serveSyntheticLocalDirectCapabilities as serve,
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
