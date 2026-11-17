import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openAgentDataSessionConformance, openAgentDataCatalogConformance, AgentDataConformanceScope } from '../dist/desktop/agent-data-catalog-conformance.js';
const root = new URL('../../../', import.meta.url);
const fixtureBytes = readFileSync(new URL('apps/cli/tests/typescript-host/agent-data/fixtures/ui-negotiation-rust-v1.json', root));
assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'), 'dbc7e0f7dd9ef6cb4b843f2da14cde1fdf1b4d4e4e1e5759fd39834eb8fb4aba');
const fixture = JSON.parse(fixtureBytes), inputs = JSON.parse(fixture.frozen_inputs_utf8);
const originalBytes = readFileSync(new URL('apps/cli/tests/typescript-host/agent-data/fixtures/catalog-rust-v1.json', root));
assert.equal(createHash('sha256').update(originalBytes).digest('hex'), '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac');
const grant = JSON.parse(originalBytes).cases.find(row => row.case_id === 'full').grant_utf8;
assert.equal(createHash('sha256').update(grant).digest('hex'), inputs.grant_sha256);
const version = readFileSync(new URL('apps/cli/Cargo.toml', root), 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1];
assert.ok(version);
function ports() {
  const calls = { grant: 0, snapshot: 0, key: 0, close: 0 };
  const source = {
    async loadGrant() { calls.grant++; return { status: 'success', grantJson: grant }; },
    async loadSnapshot() { calls.snapshot++; return { status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot', schemaVersion: 1, backing: 'database', indexRevision: 'synthetic', records: [] }; },
  };
  const mac = { async create() { calls.key++; return {}; }, async close() { calls.close++; },
    async sign() { assert.fail('UI negotiation must not sign data cursors'); }, async verify() { assert.fail('UI negotiation must not verify data cursors'); } };
  const hash = { async create() { assert.fail('UI negotiation must not hash data or fetch payloads'); } };
  return { source, mac, hash, calls };
}
test('all-tools Agent Data UI negotiation and resource lifecycle match exact actual Rust transcript', async () => {
  const native = ports();
  const session = await openAgentDataSessionConformance(native.source, native.hash, native.mac, version);
  const actual = [];
  try {
    for (const row of inputs.requests) {
      const result = await session.handle(Buffer.from(JSON.stringify(row.request)));
      assert.ok(result instanceof Uint8Array, row.case_id);
      actual.push(Buffer.from(result), Buffer.from('\n'));
    }
    assert.deepEqual(Buffer.concat(actual), Buffer.from(fixture.actual.stdout_utf8));
    assert.equal(fixture.actual.stderr_utf8, '');
    assert.equal(fixture.actual.exit, 0);
    assert.equal(inputs.requests.length, 17);
    const tools = fixture.actual.responses[2].result.tools;
    assert.equal(tools.length, 5);
    assert.deepEqual(fixture.actual.responses[4].result.tools, tools);
    assert.deepEqual(fixture.actual.responses[13].result.tools, tools);
  } finally { await session.close(); }
  assert.deepEqual(native.calls, { grant: 1, snapshot: 1, key: 1, close: 1 });
});
test('narrow non-all routing retains its existing UI and resources scope guards', async () => {
  const native = ports();
  const session = await openAgentDataCatalogConformance(native.source, version);
  const ui = inputs.requests.find(r => r.case_id === 'initialize-supported-ui').request;
  await assert.rejects(session.handle(Buffer.from(JSON.stringify(ui))), AgentDataConformanceScope);
  await assert.rejects(session.handle(Buffer.from('{"jsonrpc":"2.0","id":50,"method":"resources/list"}')), AgentDataConformanceScope);
  assert.deepEqual(native.calls, { grant: 1, snapshot: 1, key: 0, close: 0 });
});
