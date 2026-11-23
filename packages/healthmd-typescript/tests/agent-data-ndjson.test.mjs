import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
const dist = process.env.HEALTHMD_RECORDS_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataRecords } = await import(moduleURL('operations/agent-data-records.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const root = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
function fixture(name, hash) { const b = readFileSync(new URL(name, root)); assert.equal(createHash('sha256').update(b).digest('hex'), hash); return JSON.parse(b); }
const corpus = fixture('records-expansion-rust-v1.json', 'ec30587537376dbe4d31c06170c704796feeaf6b287193659acf7b3d1b36ef85');
const raw = fixture('records-expansion-raw-v1.json', '60a34ff57a8e59e45100253bc5f82107f67112b3c18c3145998d8fb0d403fdd0');
const rows = raw.tables.records.rows.map(row => Object.fromEntries(raw.tables.records.columns.map((key, at) => [key, row[at]])));
const revision = raw.tables.store_meta.rows.find(row => row[0] === 'content_revision')[1];
const payloads = new Map(raw.artifact_payloads.map(item => {
  const bytes = readFileSync(new URL('records-expansion-payloads/' + item.artifact_id, root));
  assert.equal(bytes.length, item.byte_count); assert.equal(createHash('sha256').update(bytes).digest('hex'), item.payload_sha256);
  return [item.artifact_id, new Uint8Array(bytes)];
}));
const encoder = new TextEncoder();
async function ast(value) { const bytes = encoder.encode(JSON.stringify(value)); const r = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} }); assert.ok(r.ok); return r.value; }
async function canonical(value) { const chunks = []; await losslessJson.writeCanonical(value, { async write(bytes) { chunks.push(Buffer.from(bytes)); } }, async () => {}); return Buffer.concat(chunks).toString('utf8'); }
const object = values => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function port(grantJson) {
  const identities = new Map(); const calls = { grant: 0, snapshot: 0, payload: 0, bytes: 0 };
  const snapshot = { status: 'success', schema: 'healthmd.native_agent_data_records_snapshot', schemaVersion: 1, backing: 'database', indexRevision: revision,
    records: rows.map(r => ({ metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level, ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time,
      recordId: r.record_id, artifactId: r.artifact_id, locatorType: r.locator_type, locatorValue: r.locator_value, sourceSchema: r.source_schema, sourceSchemaVersion: r.source_schema_version === null ? null : String(r.source_schema_version), captureStatus: r.capture_status })),
    artifacts: raw.artifact_payloads.map(a => { const capability = Object.freeze(Object.create(null)); identities.set(capability, a.artifact_id); return { artifactId: a.artifact_id, byteCount: String(a.byte_count), capability }; }),
  };
  return { calls, snapshot, async loadGrant() { calls.grant++; return { status: 'success', grantJson }; }, async loadRecordsSnapshot() { calls.snapshot++; return snapshot; },
    async readVerifiedArtifact(capability) { const id = identities.get(capability); assert.ok(id, 'only minted opaque capability'); const bytes = payloads.get(id); assert.ok(bytes); calls.payload++; calls.bytes += bytes.length; return { status: 'success', bytes: new Uint8Array(bytes) }; },
  };
}
for (const row of corpus.cases) test(`actual Rust expanded records ${row.case_id}: exact output and artifact traversal`, async () => {
  const p = port(row.grant_json_utf8); const context = await openAgentDataRecords(p);
  const request = JSON.parse(row.requests_ndjson_utf8.trim().split('\n').at(-1));
  const { page, all_pages, ...query } = request.params.arguments;
  const result = await context.records({ maxItems: page?.max_items ?? 250, maxBytes: page?.max_bytes ?? 262144, offset: 0n }, await ast(query));
  assert.equal(result.nextOffset, null);
  const actual = await canonical(object({ schema: await ast('healthmd.agent_query_response'), schema_version: await ast(1), operation: await ast('records'), items: { kind: 'array', items: result.items }, next_cursor: { kind: 'null' },
    receipt: await ast({ index_revision: result.indexRevision, returned_items: result.items.length, source_kind: 'database', policy_enforced: true }) }));
  const expected = JSON.parse(row.stdout_utf8.trim().split('\n').at(-1)).result;
  assert.equal(expected.isError, false); assert.equal(actual, expected.content[0].text);
  const [reads, bytes] = row.case_id.endsWith('empty') ? [0, 0] : row.case_id.startsWith('all-common') ? [3, 7113] : row.case_id.startsWith('snapshot-steps') ? [1, 459] : [4, 8014];
  assert.deepEqual(p.calls, { grant: 1, snapshot: 2, payload: reads, bytes });
});

const edges = fixture('records-ndjson-edges-rust-v1.json', '8a552b7743e3a4e3f1b6d5b09496360a2eec717687023bb42a9c7512d8a9527d');
assert.equal(edges.cases.length, 12);
for (const row of edges.cases) test(`actual Rust NDJSON edge ${row.case_id}: byte scan/selected decoding/error precedence`, async () => {
  function decompressed(kind) {
    const descriptor = row.setup[kind];
    const zipped = readFileSync(new URL(`records-ndjson-edges/${row.case_id}/${descriptor.file}`, root));
    assert.equal(createHash('sha256').update(zipped).digest('hex'), descriptor.gzip_sha256);
    const bytes = gunzipSync(zipped);
    assert.equal(bytes.length, descriptor.decompressed_bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), descriptor.decompressed_sha256);
    return bytes;
  }
  decompressed('compressed_database'); // Original stored fixture identity, not a fabricated DB replay.
  const bytes = decompressed('compressed_payload');
  const mutation = row.setup.mutation;
  assert.equal(bytes.length, mutation.byte_count);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), mutation.artifact_id);
  const grant = corpus.cases.find(item => item.case_id === 'all-lossless-full').grant_json_utf8;
  assert.equal(createHash('sha256').update(grant).digest('hex'), row.setup.base_grant_sha256);
  const p = port(grant);
  // These are original raw SQLite columns captured BEFORE the Rust query, not
  // fields recovered from its expected response or a newly inferred mutation.
  p.snapshot.records = mutation.raw_metadata.records.map(values => {
    const r = Object.fromEntries(raw.tables.records.columns.map((key, at) => [key, values[at]]));
    return { metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level, ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time,
      recordId: r.record_id, artifactId: r.artifact_id, locatorType: r.locator_type, locatorValue: r.locator_value, sourceSchema: r.source_schema,
      sourceSchemaVersion: r.source_schema_version === null ? null : String(r.source_schema_version), captureStatus: r.capture_status };
  });
  p.snapshot.indexRevision = mutation.raw_metadata.store_meta.find(item => item[0] === 'content_revision')[1];
  const selected = Object.freeze(Object.create(null));
  p.snapshot.artifacts = mutation.raw_metadata.artifacts.map(values => {
    const a = Object.fromEntries(raw.tables.artifacts.columns.map((key, at) => [key, values[at]]));
    return { artifactId: a.artifact_id, byteCount: String(a.byte_count), capability: a.artifact_id === mutation.artifact_id ? selected : Object.freeze(Object.create(null)) };
  });
  p.readVerifiedArtifact = async capability => {
    assert.equal(capability, selected, 'only the selected native-minted artifact capability is used');
    p.calls.payload++; p.calls.bytes += bytes.length;
    return { status: 'success', bytes: new Uint8Array(bytes) };
  };
  const context = await openAgentDataRecords(p);
  const request = JSON.parse(row.requests_ndjson_utf8.trim().split('\n').at(-1));
  const { page, all_pages, ...query } = request.params.arguments;
  let actual;
  try {
    const result = await context.records({ maxItems: page?.max_items ?? 250, maxBytes: page?.max_bytes ?? 262144, offset: 0n }, await ast(query));
    assert.equal(result.nextOffset, null);
    actual = await canonical(object({ schema: await ast('healthmd.agent_query_response'), schema_version: await ast(1), operation: await ast('records'),
      items: { kind: 'array', items: result.items }, next_cursor: { kind: 'null' },
      receipt: await ast({ index_revision: result.indexRevision, returned_items: result.items.length, source_kind: 'database', policy_enforced: true }) }));
  } catch (failure) {
    assert.equal(row.reply.result.isError, true);
    actual = JSON.stringify({ error: failure.code, message: failure.message });
  }
  assert.equal(actual, row.reply.result.content[0].text);
  assert.deepEqual(p.calls, { grant: 1, snapshot: 2, payload: 1, bytes: bytes.length });
});

test('usize locator normalization retains plus/leading zeros and rejects overflow without a giant integer conversion', async () => {
  const base = corpus.cases.find(row => row.case_id === 'snapshot-steps-full');
  const request = JSON.parse(base.requests_ndjson_utf8.trim().split('\n').at(-1));
  const { page: ignored, all_pages, ...query } = request.params.arguments;
  const p = port(base.grant_json_utf8);
  const selected = p.snapshot.records.find(r => r.metricIdsJson.includes('healthmd.raw-snapshot#wire:steps'));
  const originalLocator = selected.locatorValue;
  selected.locatorValue = '+' + '0'.repeat(100000) + originalLocator;
  const context = await openAgentDataRecords(p);
  const actual = await context.records({ maxItems: 250, maxBytes: 262144, offset: 0n }, await ast(query));
  assert.equal(await canonical({ kind: 'array', items: actual.items }), JSON.stringify(JSON.parse(JSON.parse(base.stdout_utf8.trim().split('\n').at(-1)).result.content[0].text).items));
  for (const invalid of ['18446744073709551616', '+ 2', '-1', '0'.repeat(100000)]) {
    selected.locatorValue = invalid;
    await assert.rejects(context.records({ maxItems: 250, maxBytes: 262144, offset: 0n }, await ast(query)), e => e.code === 'healthmd_agent_source_changed');
  }
});

test('bounded NDJSON extraction requires a native line capability and never falls back to the whole artifact', async () => {
  const base = corpus.cases.find(row => row.case_id === 'snapshot-steps-full');
  const request = JSON.parse(base.requests_ndjson_utf8.trim().split('\n').at(-1));
  const { page: ignored, all_pages, ...query } = request.params.arguments;
  const p = port(base.grant_json_utf8);
  for (const record of p.snapshot.records) record.lineCapability = null;
  const selected = p.snapshot.records.find(r => r.metricIdsJson.includes('healthmd.raw-snapshot#wire:steps'));
  const artifact = p.snapshot.artifacts.find(a => a.artifactId === selected.artifactId);
  artifact.byteCount = String(65 * 1024 * 1024);
  const capability = Object.freeze({});
  selected.lineCapability = capability;
  const body = Buffer.from(payloads.get(artifact.artifactId)).toString('utf8');
  let bytes = Buffer.from(body.split('\n')[Number(selected.locatorValue) - 1]);
  let reads = 0;
  p.readVerifiedNdjsonRecord = async (...tokens) => {
    assert.deepEqual(tokens, [artifact.capability, capability]);
    reads++;
    return { status: 'success', bytes };
  };
  const context = await openAgentDataRecords(p);
  const bounds = { maxItems: 250, maxBytes: 262144, offset: 0n };
  const queryAst = await ast(query);
  const actual = await context.records(bounds, queryAst);
  const frozen = JSON.parse(base.stdout_utf8.trim().split('\n').at(-1)).result.content[0].text;
  assert.equal(await canonical({ kind: 'array', items: actual.items }), JSON.stringify(JSON.parse(frozen).items));
  bytes = new Uint8Array(2_097_153);
  await assert.rejects(context.records(bounds, queryAst), e => e.code === 'healthmd_agent_store_corrupt');
  selected.lineCapability = null;
  await assert.rejects(context.records(bounds, queryAst), e => e.code === 'healthmd_agent_index_invalid');
  assert.equal(reads, 2);
  assert.equal(p.calls.payload, 0);
});
