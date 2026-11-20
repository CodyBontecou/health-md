import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_MCP_METRICS_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const {
  serveSyntheticLocalDirectMetrics: serve,
  serveSyntheticLocalDirectCapabilities,
  serveSyntheticLocalDirectAppsMetadata,
  PrivateLocalDirectCapabilitiesScope,
} = await import(pathToFileURL(resolve(dist, 'desktop/mcp-local-direct-capabilities-conformance.js')));
const hash = value => createHash('sha256').update(value).digest('hex');
const raw = readFileSync(new URL('./fixtures/mcp-local-direct-metrics-native-v1.json', import.meta.url));
assert.equal(hash(raw), '8287c7fd7cc98ad37731632edd96566af978986ff9a72814f98217d30898ffdd');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, '1ed728d6ec8034839269a558c6556d5f971152a5f91c1a04594324e9d2a356d9');
assert.equal(fixture.fresh_native_processes, 4);
assert.equal(new Set(fixture.cases.map(row => row.native_pid)).size, 4);
assert.equal(fixture.native_asserted_initial_capability_reads, 1);
assert.equal(fixture.native_asserted_operational_backend_calls, 0);
const scope = hasRead => Object.freeze({ version: 1, route: 'local_direct_mcp_metrics', hasRead });
const refused = error => error instanceof PrivateLocalDirectCapabilitiesScope &&
  error.message === 'Private LocalDirect MCP capabilities unavailable.';
const frames = sample => sample.stdin_utf8.trimEnd().split('\n').map(line => JSON.parse(line));
const encode = rows => rows.map(row => JSON.stringify(row) + '\n').join('');
async function* source(text) {
  const bytes = new Uint8Array(Buffer.from(text));
  for (let at = 0; at < bytes.length; at += 17) yield bytes.subarray(at, at + 17);
}
async function render(sample, factory = serve, marker = scope(sample.has_read)) {
  const written = [];
  await factory(marker, source(sample.stdin_utf8), async line => { written.push(line); });
  return written;
}

test('all four actual native sessions match entire raw stdout, including compact nested catalog and refusals', async () => {
  assert.deepEqual(fixture.cases.map(row => row.case_id), [
    'first-local-direct', 'first-local-direct-without-read',
    'repeat-local-direct', 'repeat-local-direct-without-read',
  ]);
  for (const sample of fixture.cases) {
    assert.equal(hash(sample.stdin_utf8), sample.stdin_sha256);
    const written = await render(sample);
    const stdout = written.join('');
    assert.equal(stdout, sample.stdout_utf8);
    assert.equal(hash(stdout), sample.stdout_sha256);
    assert.equal(Buffer.byteLength(stdout), sample.stdout_bytes);
    assert.equal(sample.exit, 0); assert.equal(sample.stderr_utf8, '');
    const messages = written.map(line => JSON.parse(line));
    assert.equal(messages[0].result.protocolVersion, '2025-11-25');
    if (sample.has_read) {
      assert.equal(Buffer.byteLength(stdout), 47815);
      assert.deepEqual(messages.map(row => row.id), [1, 2, 3, 4, 5]);
      const result = messages[1].result;
      assert.deepEqual(Object.keys(result), ['content', 'isError']);
      assert.equal(result.isError, false); assert.equal(result.content.length, 1);
      assert.equal(result.content[0].type, 'text');
      const catalogText = result.content[0].text;
      assert.equal(Buffer.byteLength(catalogText), 40317);
      assert.equal(hash(catalogText), fixture.registered_catalog_sha256);
      const catalog = JSON.parse(catalogText);
      assert.equal(catalog.registry_version, 1); assert.equal(catalog.metrics.length, 230);
      assert.ok(catalog.metrics.every(row => row.status === 'backed'));
      assert.ok(catalog.metrics.some(row => row.default_enabled === false));
      assert.ok(catalog.metrics.every(row => typeof row.default_enabled === 'boolean'));
      assert.deepEqual(messages.slice(2).map(row => row.error.code), [-32602, -32602, -32602]);
    } else {
      assert.equal(Buffer.byteLength(stdout), 1402);
      assert.deepEqual(messages.map(row => row.id), [1, 2, 3]);
      assert.deepEqual(messages.slice(1).map(row => row.error), Array(2).fill({
        code: -32003, message: 'The caller lacks the required Health.md read scope.',
      }));
    }
  }
});

test('marker ownership and exact arity are checked before input, getters, output or a backend capability', async () => {
  let accesses = 0;
  async function* poisonInput() { accesses++; throw Error('input must stay unopened'); }
  const poisonWrite = async () => { accesses++; assert.fail('unexpected output'); };
  const invalid = [undefined, { ...scope(true) }, Object.create(scope(true)),
    Object.freeze({ ...scope(true), version: 2 }),
    Object.freeze({ ...scope(true), route: 'local_direct_mcp_capabilities' }),
    Object.freeze({ ...scope(true), backend: () => { accesses++; } }),
    Object.freeze({ ...scope(true), get hasRead() { accesses++; return true; } }),
    Object.freeze({ ...scope(true), hasRead: 'true' }),
  ];
  for (const marker of invalid) await assert.rejects(serve(marker, poisonInput(), poisonWrite), refused);
  await assert.rejects(serve(scope(true), poisonInput(), poisonWrite, { backend() { accesses++; } }), refused);
  assert.equal(accesses, 0);
});

test('unqualified initialization, missing initialized notification and other legitimate operations fail closed', async () => {
  const original = frames(fixture.cases[0]);
  const variants = [
    [original[2]],
    [original[0], original[2]],
    [original[0], original[1], { ...original[2], params: { name: 'healthmd_capabilities', arguments: {} } }],
    [{ ...original[0], params: { ...original[0].params, capabilities: { extensions: {
      'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
    } } } }, original[1]],
  ];
  for (const rows of variants) {
    const output = [];
    await assert.rejects(serve(scope(true), source(encode(rows)), async line => output.push(line)), refused);
    assert.ok(output.every(line => JSON.parse(line).id === 1));
    assert.ok(output.every(line => !line.includes('healthmd.metric_catalog')));
  }
});

test('existing capabilities factory retains its exact old native output and rejects the new marker', async () => {
  const rows = frames(fixture.cases[0]);
  for (const row of rows) if (row.params?.name === 'healthmd_metrics') row.params.name = 'healthmd_capabilities';
  const output = [];
  await serveSyntheticLocalDirectCapabilities(Object.freeze({ version: 1, route: 'local_direct_mcp_capabilities', hasRead: true }),
    source(encode(rows)), async line => output.push(line));
  assert.equal(Buffer.byteLength(output.join('')), 3540);
  assert.equal(hash(output.join('')), '35686795eed357516351e1b393f5536fa42ad142c72734bbb72ff3186a3fe06e');
  await assert.rejects(serveSyntheticLocalDirectCapabilities(scope(true), source(''), async () => {}), refused);
});

test('previous Apps metadata negotiation outputs remain their actual immutable native bytes', async () => {
  const appsRaw = readFileSync(new URL('./fixtures/mcp-local-direct-apps-metadata-native-v1.json', import.meta.url));
  assert.equal(hash(appsRaw), '306ccbc94d49c7d8e7755af465eeb5ec8d53e4b6ee2cf27dfeb8d7e73d4f673f');
  for (const sample of JSON.parse(appsRaw).cases) {
    const output = [];
    await serveSyntheticLocalDirectAppsMetadata(Object.freeze({ version: 1, route: 'local_direct_mcp_apps_metadata', hasRead: true }),
      source(sample.stdin_utf8), async line => output.push(line));
    assert.equal(output.join(''), sample.stdout_utf8);
    assert.equal(hash(output.join('')), sample.stdout_sha256);
  }
});
