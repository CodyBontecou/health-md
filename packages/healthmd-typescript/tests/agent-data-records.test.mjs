import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const dist = process.env.HEALTHMD_RECORDS_TEST_DIST;
const moduleURL = p => dist ? pathToFileURL(`${dist}/${p}`) : new URL(`../dist/${p}`, import.meta.url);
const { openAgentDataRecords, AgentDataRecordsScope } = await import(moduleURL('operations/agent-data-records.js'));
const { openAgentDataSession } = await import(moduleURL('operations/agent-data-session.js'));
const { losslessJson } = await import(moduleURL('encoding/json.js'));
const encoder = new TextEncoder();
const root = new URL('../../../', import.meta.url);
function fixture(name, sha) {
  const bytes = readFileSync(new URL('apps/cli/tests/typescript-host/agent-data/fixtures/' + name, root));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha); return bytes;
}
const corpus = JSON.parse(fixture('records-rust-v1.json', '12ad67d6b81df5dc4273058fd6a799bf8f87c92ca087d077fefefe21085f02c8'));
const raw = JSON.parse(fixture('records-raw-inputs-v1.json', 'ca815a9efad230141e2527cd900e70666d4390d04541ee1bf4f4c1862c36b362'));
const original = fixture('records-selected-artifact-v1.json', '308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9');
const rows = raw.tables.records.rows.map(row => Object.fromEntries(raw.tables.records.columns.map((k, i) => [k, row[i]])));
const revision = raw.tables.store_meta.rows.find(row => row[0] === 'content_revision')[1];
const selectedId = createHash('sha256').update(original).digest('hex');
const cases = Object.fromEntries(corpus.cases.map(row => [row.case_id, row]));
const page = { maxItems: 250, maxBytes: 262144, offset: 0n };
const queryValue = { metrics: { type: 'explicit', metric_ids: ['healthmd.health_data#/activity/steps'] }, detail_level: 'common' };
async function ast(value) { const text = typeof value === 'string' ? value : JSON.stringify(value); const bytes = encoder.encode(text); const r = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} }); assert.ok(r.ok); return r.value; }
async function canonical(value) { const chunks = []; await losslessJson.writeCanonical(value, { async write(bytes) { chunks.push(Buffer.from(bytes)); } }, async () => {}); return Buffer.concat(chunks).toString(); }
const object = values => ({ kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) });
function port(grant = cases['steps-only'].grant_json_utf8) {
  const capabilities = new Map();
  const snapshot = { status: 'success', schema: 'healthmd.native_agent_data_records_snapshot', schemaVersion: 1, backing: 'database', indexRevision: revision,
    records: rows.map(r => ({ metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level, ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time,
      recordId: r.record_id, artifactId: r.artifact_id, locatorType: r.locator_type, locatorValue: r.locator_value, sourceSchema: r.source_schema, sourceSchemaVersion: r.source_schema_version === null ? null : String(r.source_schema_version), captureStatus: r.capture_status })),
    artifacts: raw.tables.artifacts.rows.map(row => { const a = Object.fromEntries(raw.tables.artifacts.columns.map((k, i) => [k, row[i]])); const capability = Object.freeze(Object.create(null)); capabilities.set(capability, a.artifact_id); return { artifactId: a.artifact_id, byteCount: String(a.byte_count), capability }; }),
  };
  const calls = { grant: 0, snapshot: 0, payload: 0 };
  return { calls, snapshot, capabilities,
    async loadGrant() { calls.grant++; return { status: 'success', grantJson: grant }; },
    async loadRecordsSnapshot() { calls.snapshot++; return snapshot; },
    async readVerifiedArtifact(capability) { calls.payload++; assert.equal(capabilities.get(capability), selectedId, 'only authorized opaque artifact capability reaches native read'); return { status: 'success', bytes: new Uint8Array(original) }; },
  };
}
async function response(result) {
  assert.equal(result.nextOffset, null);
  return canonical(object({ schema: await ast('"healthmd.agent_query_response"'), schema_version: await ast('1'), operation: await ast('"records"'),
    items: { kind: 'array', items: result.items }, next_cursor: { kind: 'null' },
    receipt: await ast(JSON.stringify({ index_revision: result.indexRevision, returned_items: result.items.length, source_kind: 'database', policy_enforced: true })) }));
}

test('directory and object-store snapshots support grant-filtered records and exact payload bytes', async () => {
  const cursorPage = { maxItems: 250, maxBytes: 262144, cursor: null };
  for (const backing of ['directory', 'object_store']) {
    for (const grantScope of ['steps-only', 'full']) {
      const p = port(cases[grantScope].grant_json_utf8);
      p.snapshot.backing = backing;
      p.loadSnapshot = async () => ({
        status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot', schemaVersion: 1,
        backing, indexRevision: revision, records: [],
      });
      p.loadArtifactsSnapshot = async () => ({
        status: 'success', schema: 'healthmd.native_agent_data_artifacts_snapshot', schemaVersion: 1,
        backing, indexRevision: revision,
        artifacts: p.snapshot.artifacts.filter(item => item.artifactId === selectedId).map(item => ({
          artifactId: item.artifactId, byteCountRaw: item.byteCount, mediaType: 'application/json',
          physicalFormatRaw: 'json', captureStatus: 'complete', recordCountRaw: '1',
          schemasRaw: [], detailLevelsRaw: ['common'], capability: item.capability,
        })),
      });
      const sha = {
        async create() { return createHash('sha256'); },
        async update(hash, bytes) { hash.update(bytes); },
        async finish(hash) { return hash.digest('hex'); },
        async discard() {},
      };
      const mac = {
        async create() { return {}; }, async close() {},
        async sign() { assert.fail('the fixture fits one page'); }, async verify() { assert.fail('no cursor to verify'); },
      };
      const session = await openAgentDataSession(p, sha, mac, backing);
      try {
        const result = await session.records(cursorPage, await ast(queryValue));
        const first = JSON.parse(await canonical(result.items[0]));
        assert.equal(result.items.length, 1);
        const record = await session.recordRead(cursorPage, first.record_id);
        const chunk = JSON.parse(await canonical(record.items[0]));
        const value = Buffer.from(chunk.data, 'base64url');
        assert.deepEqual(JSON.parse(value), first.value);
        assert.equal(createHash('sha256').update(value).digest('hex'), chunk.sha256);
        if (grantScope === 'full') {
          const artifact = await session.artifactRead(cursorPage, selectedId);
          const raw = JSON.parse(await canonical(artifact.items[0]));
          assert.deepEqual(Buffer.from(raw.data, 'base64url'), original);
        } else {
          const before = p.calls.payload;
          await assert.rejects(session.artifactRead(cursorPage, selectedId), { code: 'healthmd_agent_bulk_download_denied' });
          assert.equal(p.calls.payload, before);
        }
      } finally { await session.close(); }
    }
  }
});
for (const row of corpus.cases) test(`actual Rust records ${row.case_id}: exact source bytes/error and native payload frontier`, async () => {
  const p = port(row.grant_json_utf8); const context = await openAgentDataRecords(p);
  assert.deepEqual(p.calls, { grant: 1, snapshot: 1, payload: 0 });
  const request = JSON.parse(row.requests_ndjson_utf8.trim().split('\n').at(-1));
  const { page: bounds, all_pages: ignored, ...query } = request.params.arguments;
  const expected = JSON.parse(row.stdout_utf8.trim().split('\n').at(-1)).result;
  let actual;
  try { actual = await response(await context.records({ ...page, ...(bounds ? { maxItems: bounds.max_items, maxBytes: bounds.max_bytes } : {}) }, await ast(query))); }
  catch (failure) { assert.equal(expected.isError, true); actual = JSON.stringify({ error: failure.code, message: failure.message }); }
  assert.equal(actual, expected.content[0].text);
  assert.deepEqual(p.calls, { grant: 1, snapshot: 2, payload: row.case_id === 'empty' ? 0 : 1 });
});

test('query ANY metric differs from grant ALL, and denied scopes never read or enter NDJSON', async () => {
  const p = port(cases.full.grant_json_utf8), r = p.snapshot.records.find(row => row.artifactId === selectedId);
  r.metricIdsJson = '["healthmd.health_data#/activity/steps","other"]';
  const c = await openAgentDataRecords(p); assert.equal((await c.records(page, await ast(queryValue))).items.length, 1);
  const restricted = port(); restricted.snapshot.records.find(row => row.artifactId === selectedId).metricIdsJson = r.metricIdsJson;
  const deny = await openAgentDataRecords(restricted); assert.equal((await deny.records(page, await ast(queryValue))).items.length, 0); assert.equal(restricted.calls.payload, 0);
  const empty = port(cases.empty.grant_json_utf8); const e = await openAgentDataRecords(empty);
  assert.equal((await e.records(page, await ast({ metrics: { type: 'all_available' }, detail_level: 'lossless' }))).items.length, 0); assert.equal(empty.calls.payload, 0);
});

test('native store failures and invalid source JSON/pointers retain exact public classifications', async () => {
  for (const reason of ['index_invalid', 'store_corrupt']) {
    const p = port(); p.readVerifiedArtifact = async () => ({ status: 'failure', reason }); const c = await openAgentDataRecords(p);
    await assert.rejects(c.records(page, await ast(queryValue)), e => e.code === `healthmd_agent_${reason}`);
  }
  for (const malformed of ['not JSON', '{"activity":{}}']) {
    const p = port(); const bytes = encoder.encode(malformed); p.snapshot.artifacts.find(a => a.artifactId === selectedId).byteCount = String(bytes.length);
    p.readVerifiedArtifact = async () => ({ status: 'success', bytes }); const c = await openAgentDataRecords(p);
    await assert.rejects(c.records(page, await ast(queryValue)), e => e.code === 'healthmd_agent_source_changed');
  }
  const p = port(); p.readVerifiedArtifact = async () => ({ status: 'success', bytes: new Uint8Array(0) }); const c = await openAgentDataRecords(p);
  await assert.rejects(c.records(page, await ast(queryValue)), e => e.code === 'healthmd_agent_store_corrupt');
});

test('all rich fields are copied before parse yields and caller query/page are copied before native awaits', async () => {
  const p = port(); const originalLoad = p.loadRecordsSnapshot.bind(p); let resume;
  const pending = new Promise(resolve => { resume = resolve; });
  p.loadRecordsSnapshot = async () => { const result = await originalLoad(); if (p.calls.snapshot === 2) await pending; return result; };
  const c = await openAgentDataRecords(p); const q = await ast(queryValue), bounds = { ...page };
  const result = c.records(bounds, q); bounds.maxBytes = 1; q.entries.length = 0; resume();
  assert.equal((await result).items.length, 1);
  const owned = port(); const records = owned.snapshot.records; const record = records.find(r => r.artifactId === selectedId);
  const artifact = owned.snapshot.artifacts.find(a => a.artifactId === selectedId);
  const originalSource = record.sourceSchema;
  // First microtask precedes await delivery; the second follows synchronous
  // descriptor capture but precedes the lossless parser's async continuation.
  owned.loadRecordsSnapshot = async () => {
    owned.calls.snapshot++;
    if (owned.calls.snapshot === 2) queueMicrotask(() => queueMicrotask(() => {
      record.sourceSchema = 'mutated'; record.locatorValue = '/denied'; artifact.byteCount = '0'; records.length = 0;
    }));
    return owned.snapshot;
  };
  const shared = new Uint8Array(original);
  owned.readVerifiedArtifact = async capability => {
    owned.calls.payload++; assert.equal(owned.capabilities.get(capability), selectedId);
    queueMicrotask(() => queueMicrotask(() => shared.fill(0)));
    return { status: 'success', bytes: shared };
  };
  const context = await openAgentDataRecords(owned);
  const projected = await context.records(page, await ast(queryValue));
  const value = JSON.parse(await canonical(projected.items[0]));
  assert.equal(value.artifact.schema, originalSource);
  assert.equal(value.locator.pointer, '/activity/steps');
  assert.equal(value.value, 12345);
  assert.equal(records.length, 0, 'borrowed metadata was actually changed during parsing');
  assert.ok(shared.every(byte => byte === 0), 'borrowed payload was actually changed after delivery');
});

test('malformed native shapes/accessors fail without calling getters or payload methods', async () => {
  for (const path of ['row', 'artifact']) {
    const p = port(); let getters = 0;
    const target = path === 'row' ? p.snapshot.records[0] : p.snapshot.artifacts[0];
    Object.defineProperty(target, path === 'row' ? 'sourceSchema' : 'byteCount', { enumerable: true, get() { getters++; throw Error('private diagnostic'); } });
    await assert.rejects(openAgentDataRecords(p), e => e.code === 'open'); assert.equal(getters, 0); assert.equal(p.calls.payload, 0);
  }
  const p = port(); p.snapshot.artifacts[0].capability = selectedId;
  await assert.rejects(openAgentDataRecords(p), e => e.code === 'open');
});

test('record JSON cache is query-owned, wrong NDJSON wrapper fails after verified native read', async () => {
  const p = port(), selected = p.snapshot.records.find(r => r.artifactId === selectedId);
  p.snapshot.records = [selected, { ...selected, recordId: 'other-record' }];
  const c = await openAgentDataRecords(p); const result = await c.records(page, await ast(queryValue));
  assert.equal(result.items.length, 2); assert.equal(p.calls.payload, 1);
  await c.records(page, await ast(queryValue)); assert.equal(p.calls.payload, 2);
  const emptyItemLength = (await canonical(result.items[0])).length;
  assert.equal(emptyItemLength, 532);
  const n = port(cases.full.grant_json_utf8); const nc = await openAgentDataRecords(n);
  const wrong = new Uint8Array(original);
  n.snapshot.artifacts.forEach(a => { a.byteCount = String(wrong.length); });
  n.readVerifiedArtifact = async () => { n.calls.payload++; return { status: 'success', bytes: wrong }; };
  await assert.rejects(nc.records(page, await ast({ metrics: { type: 'explicit', metric_ids: ['healthmd.raw-snapshot#wire:steps'] }, detail_level: 'lossless' })), e => e.code === 'healthmd_agent_source_changed');
  assert.equal(n.calls.payload, 1);
});

test('signed SQLite schema versions retain their precise width and negative-to-null policy', async () => {
  for (const version of ['65536', '9223372036854775807', '-1']) {
    const p = port(); p.snapshot.records.find(r => r.artifactId === selectedId).sourceSchemaVersion = version;
    const context = await openAgentDataRecords(p);
    const result = await context.records(page, await ast(queryValue));
    const output = await canonical(result.items[0]);
    assert.ok(output.includes('"schema_version":' + (version === '-1' ? 'null' : version) + '}'));
  }
  const p = port(); p.snapshot.records[0].sourceSchemaVersion = '9223372036854775808';
  await assert.rejects(openAgentDataRecords(p), e => e.code === 'open');
});

test('candidate source errors precede accumulated byte break, while maxItems bounds candidate reads', async () => {
  const p = port(), selected = p.snapshot.records.find(r => r.artifactId === selectedId);
  p.snapshot.records = [selected, { ...selected, recordId: 'second', locatorValue: '/z-missing' }];
  const context = await openAgentDataRecords(p);
  await assert.rejects(context.records({ ...page, maxBytes: 532 }, await ast(queryValue)), e => e.code === 'healthmd_agent_source_changed');
  const bounded = await context.records({ ...page, maxBytes: 532, maxItems: 1 }, await ast(queryValue));
  assert.equal(bounded.items.length, 1); assert.equal(bounded.nextOffset, 1n);
});

test('query and page validation precedes query snapshot and payload access', async () => {
  for (const invalid of [{ detail_level: 'common' }, { ...queryValue, unknown: true },
    { ...queryValue, metrics: { type: 'explicit', metric_ids: [] } }, { ...queryValue, detail_level: 'summary' }]) {
    const p = port(); const context = await openAgentDataRecords(p);
    await assert.rejects(context.records(page, await ast(invalid)), e => e.code === 'query_arguments');
    assert.deepEqual(p.calls, { grant: 1, snapshot: 1, payload: 0 });
  }
  const p = port(); const context = await openAgentDataRecords(p); let reads = 0;
  const invalid = { ...page }; Object.defineProperty(invalid, 'maxBytes', { enumerable: true, get() { reads++; return 1; } });
  await assert.rejects(context.records(invalid, await ast(queryValue)), e => e.code === 'query_arguments');
  assert.equal(reads, 0); assert.deepEqual(p.calls, { grant: 1, snapshot: 1, payload: 0 });
});
