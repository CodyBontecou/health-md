import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_CURSOR_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataCatalogCursorConformance } = await import(moduleURL('desktop/agent-data-catalog-conformance.js'));
const root = new URL('../../../', import.meta.url);
const hash = b => createHash('sha256').update(b).digest('hex');
function fixture(path, sha) { const b = readFileSync(new URL(`apps/cli/tests/typescript-host/agent-data/fixtures/${path}`, root)); assert.equal(hash(b), sha); return JSON.parse(b); }
const corpus = fixture('catalog-cursor-controls-rust-v1.json', 'c443571f9aff6a14d43347da13fd7009f3792e45eca930bd5fc673e70aa62f3a');
const inputs = fixture('catalog-cursor-controls-inputs-v1.json', '2890e4c0fa0942b16deaa968b9e1816afd2f37645a1b0bc01493840f54e78aaf');
const raw = fixture('catalog-raw-snapshot-v1.json', '1dc619e4141790da5ca77738de3898cb940f0d93e5f108817db2521e2ad2fc13');
const grant = fixture('catalog-rust-v1.json', '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac').cases.find(c => c.case_id === 'full').grant_utf8;
const versionSource = readFileSync(new URL('apps/cli/Cargo.toml', root));
const productVersion = versionSource.toString().match(/^version\s*=\s*"([^"]+)"/m)?.[1];
assert.ok(productVersion);
const records = raw.tables.records.rows.map(row => Object.fromEntries(raw.tables.records.columns.map((key, at) => [key, row[at]])));
const revision = raw.tables.store_meta.rows.find(row => row[0] === 'content_revision')[1];
const scopes = records.map(r => ({ metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level, ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time }));

function ports() {
  const calls = { grant: 0, snapshot: 0, shaCreate: 0, shaUpdate: 0, shaFinish: 0, shaDiscard: 0, macCreate: 0, macSign: 0, macVerify: 0, macClose: 0 };
  const bytes = { shaUpdated: 0, macSigned: 0, macVerifiedPayload: 0, macVerifiedSignature: 0 };
  const handles = new Set(), digests = new Map(), key = Buffer.alloc(32, 7);
  const macBytes = b => createHmac('sha256', key).update(b).digest();
  const source = {
    async loadGrant() { calls.grant++; return { status: 'success', grantJson: grant }; },
    async loadSnapshot() { calls.snapshot++; return { status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot', schemaVersion: 1, backing: 'database', indexRevision: revision, records: structuredClone(scopes) }; },
  };
  const sha = {
    async create() { calls.shaCreate++; const handle = {}; digests.set(handle, createHash('sha256')); return handle; },
    async update(handle, chunk) { calls.shaUpdate++; assert.ok(digests.has(handle)); assert.ok(chunk instanceof Uint8Array && chunk.length <= 65536); bytes.shaUpdated += chunk.length; digests.get(handle).update(chunk); },
    async finish(handle) { calls.shaFinish++; const digest = digests.get(handle); assert.ok(digest); digests.delete(handle); return digest.digest('hex'); },
    async discard(handle) { calls.shaDiscard++; digests.delete(handle); },
  };
  const mac = {
    async create() { calls.macCreate++; const handle = {}; handles.add(handle); return handle; },
    async sign(handle, chunk) { calls.macSign++; assert.ok(handles.has(handle)); bytes.macSigned += chunk.length; return new Uint8Array(macBytes(chunk)); },
    async verify(handle, chunk, signature) { calls.macVerify++; assert.ok(handles.has(handle)); bytes.macVerifiedPayload += chunk.length; bytes.macVerifiedSignature += signature.length; return signature.length === 32 && timingSafeEqual(macBytes(chunk), signature); },
    async close(handle) { calls.macClose++; handles.delete(handle); },
  };
  return { calls, bytes, source, sha, mac, handles, digests };
}

test('44 actual Rust cursor controls: two fresh native-port contexts reproduce entire MCP NDJSON exactly', async () => {
  const observed = [];
  for (let replay = 1; replay <= 2; replay++) {
    const p = ports(), session = await openAgentDataCatalogCursorConformance(p.source, p.sha, p.mac, productVersion), output = [], frontiers = [];
    try {
      for (const line of inputs.initialize_ndjson_utf8.trimEnd().split('\n')) {
        const reply = await session.handle(Buffer.from(line)); if (reply !== undefined) output.push(Buffer.from(reply), Buffer.from('\n'));
      }
      for (const row of inputs.cases) {
        const before = { ...p.bytes }, reply = await session.handle(Buffer.from(row.request_ndjson_utf8));
        assert.ok(reply instanceof Uint8Array); output.push(Buffer.from(reply), Buffer.from('\n'));
        frontiers.push({ case_id: row.case_id, shaUpdated: p.bytes.shaUpdated - before.shaUpdated, macSigned: p.bytes.macSigned - before.macSigned, macVerifiedPayload: p.bytes.macVerifiedPayload - before.macVerifiedPayload, macVerifiedSignature: p.bytes.macVerifiedSignature - before.macVerifiedSignature });
      }
    } finally { await session.close(); }
    const stdout = Buffer.concat(output), expected = Buffer.from(corpus.actual.stdout_utf8);
    const actualLines = stdout.toString().trimEnd().split('\n'), expectedLines = expected.toString().trimEnd().split('\n');
    assert.equal(actualLines.length, 45);
    for (let i = 0; i < actualLines.length; i++) assert.equal(actualLines[i], expectedLines[i], i === 0 ? 'initialize' : inputs.cases[i - 1].case_id);
    assert.deepEqual(stdout, expected, 'complete original Rust NDJSON, including IDs/errors/escaping/key order');
    assert.equal(p.calls.grant, 1); assert.equal(p.calls.snapshot, 45);
    assert.equal(p.calls.shaCreate, 44); assert.equal(p.calls.shaFinish, 44); assert.equal(p.calls.shaDiscard, 0);
    assert.equal(p.calls.macCreate, 1); assert.equal(p.calls.macClose, 1); assert.equal(p.handles.size, 0); assert.equal(p.digests.size, 0);
    observed.push({ replay, calls: p.calls, bytes: p.bytes, frontiers, handlesLive: p.handles.size, hashesLive: p.digests.size, stdout_sha256: hash(stdout) });
  }
  assert.deepEqual(observed[0], { ...observed[1], replay: 1 });
  if (process.env.HEALTHMD_CURSOR_FRONTIER_RECEIPT) writeFileSync(process.env.HEALTHMD_CURSOR_FRONTIER_RECEIPT, JSON.stringify({ schema: 'healthmd.migration.cursor_controls_consumer_byte_frontier', schema_version: 1, productVersion, product_version_source_sha256: hash(versionSource), inputs_sha256: '2890e4c0fa0942b16deaa968b9e1816afd2f37645a1b0bc01493840f54e78aaf', actual_Rust_corpus_sha256: 'c443571f9aff6a14d43347da13fd7009f3792e45eca930bd5fc673e70aa62f3a', observed, scope: 'Synthetic standard Nodecrypto native-port adapter only; does not qualify OS/native authority or installed SDK.' }, null, 2) + '\n');
});
