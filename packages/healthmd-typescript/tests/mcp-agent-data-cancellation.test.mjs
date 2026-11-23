import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openScheduledAgentDataSessionConformance } from '../dist/desktop/agent-data-catalog-conformance.js';

const root = new URL('../../../', import.meta.url);
const fixtures = new URL('apps/cli/tests/typescript-host/agent-data/fixtures/', root);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function readFixture(name, sha256) {
  const bytes = readFileSync(new URL(name, fixtures));
  assert.equal(hash(bytes), sha256);
  return JSON.parse(bytes);
}

const active = readFixture('agent-data-active-cancellation-rust-v1.json', '6dea4ee3312951ce2df150390d9966687be41ae04d02913162a4aec8521209af');
const inactive = readFixture('agent-data-inactive-cancellation-rust-v1.json', '53eb44828b2e8635d858fc918028fae5f3e7fd354c5bf16d419107af618c3c3c');
const admission = readFixture('stdio-admission-rust-v1.json', '009ce40c3c968c84574b15583b083839b23a7fa44da0c48476c7f1e0b9919f63');
const catalog = readFixture('catalog-rust-v1.json', '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac');
const raw = readFixture('catalog-raw-snapshot-v1.json', '1dc619e4141790da5ca77738de3898cb940f0d93e5f108817db2521e2ad2fc13');
const grant = catalog.cases.find(entry => entry.case_id === 'full').grant_utf8;
const table = raw.tables.records;
const scopes = table.rows.map(row => {
  const record = Object.fromEntries(table.columns.map((column, index) => [column, row[index]]));
  return {
    metricIdsJson: record.metric_ids, sourceId: record.source_id, detailLevel: record.detail_level,
    ownerDate: record.owner_date, startTime: record.start_time, endTime: record.end_time,
  };
});
const revision = raw.tables.store_meta.rows.find(([key]) => key === 'content_revision')[1];
const manifest = readFileSync(new URL('apps/cli/Cargo.toml', root), 'utf8');
const version = manifest.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
assert.ok(version);

async function harness(beforeQuery, allowBackgroundReplies = false, controls = {}) {
  const calls = { grant: 0, snapshot: 0, macCreate: 0, macClose: 0, hash: 0, hashBytes: 0 };
  const port = {
    async loadGrant() { calls.grant++; return { status: 'success', grantJson: grant }; },
    async loadSnapshot() {
      calls.snapshot++;
      await controls.beforeSnapshot?.(calls.snapshot);
      return {
        status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot',
        schemaVersion: 1, backing: 'database', indexRevision: revision, records: structuredClone(scopes),
      };
    },
    ...controls.recordsPort,
  };
  const mac = {
    async create() { calls.macCreate++; return {}; },
    async close() { calls.macClose++; },
    async sign(_, value) {
      assert.ok(controls.sign, 'this complete page needs no cursor');
      return controls.sign(value);
    },
    async verify(_, value, signature) {
      assert.ok(controls.sign, 'this complete page has no incoming cursor');
      return controls.sign(value).equals(signature);
    },
  };
  const sha256 = {
    async create() { calls.hash++; return createHash('sha256'); },
    async update(handle, value) { calls.hashBytes += value.length; handle.update(value); },
    async finish(handle) { return handle.digest('hex'); },
    async discard() {},
  };
  const replies = [];
  let received;
  const session = await openScheduledAgentDataSessionConformance(port, sha256, mac, version, async reply => {
    replies.push(Buffer.from(reply), Buffer.from('\n'));
    const expected = received;
    received = undefined;
    if (expected === undefined) assert.ok(allowBackgroundReplies, 'unexpected reply');
    else expected.resolve();
  }, beforeQuery);

  return {
    calls, replies, session,
    async request(frame, waitsForReply) {
      if (!waitsForReply) {
        await session.accept(frame);
        return;
      }
      assert.equal(received, undefined);
      const response = Promise.withResolvers();
      received = response;
      await session.accept(frame);
      await response.promise;
    },
  };
}

const encode = value => Buffer.from(JSON.stringify(value));
const expected = (value, replies) => assert.deepEqual(Buffer.concat(replies), Buffer.from(value.actual.stdout_utf8));

test('scheduled Agent Data returns actual Rust cancellation bytes before releasing the query gate', { timeout: 5000 }, async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let held = true;
  let requests = 0;
  const h = await harness(async () => {
    requests++;
    if (requests === 1) {
      entered.resolve();
      await release.promise;
      held = false;
    }
  });
  const [initialize, cancelled, notification, later] = active.requests;
  try {
    await h.request(encode(initialize), true);
    await h.request(encode(cancelled), false);
    await entered.promise;
    await h.request(encode(notification), true);
    assert.equal(held, true);
    assert.equal(h.calls.snapshot, 1, 'no query snapshot before cancellation');
    assert.equal(h.calls.hash, 0);
    release.resolve();
    await h.request(encode(later), true);
    expected(active, h.replies);
  } finally {
    release.resolve();
    await h.session.close();
  }
  assert.deepEqual(h.calls, { grant: 1, snapshot: 2, macCreate: 1, macClose: 1, hash: 1, hashBytes: 146 });
});

test('unknown and finished cancellation controls plus progress silence match actual Rust', { timeout: 5000 }, async () => {
  const h = await harness(async () => {});
  try {
    for (const line of inactive.requests_ndjson_utf8.trimEnd().split('\n')) {
      const frame = JSON.parse(line);
      await h.request(Buffer.from(line), Object.hasOwn(frame, 'id'));
    }
    expected(inactive, h.replies);
  } finally {
    await h.session.close();
  }
  assert.deepEqual(h.calls, { grant: 1, snapshot: 3, macCreate: 1, macClose: 1, hash: 2, hashBytes: 292 });
});

test('cancellation drains the admitted native page without following its continuation cursor', { timeout: 5000 }, async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let signedCursors = 0;
  const h = await harness(async () => {}, false, {
    async beforeSnapshot(calls) {
      if (calls !== 2) return;
      entered.resolve();
      await release.promise;
    },
    sign(value) {
      signedCursors++;
      return createHmac('sha256', Buffer.alloc(32, 7)).update(value).digest();
    },
  });
  const [initialize, catalog, notification] = active.requests;
  const query = { ...catalog, params: {
    ...catalog.params, arguments: { page: { max_items: 1, max_bytes: 262144 }, all_pages: true },
  } };
  try {
    await h.request(encode(initialize), true);
    await h.request(encode(query), false);
    await entered.promise;
    await h.request(encode(notification), true);
    const expected = active.actual.stdout_utf8.split('\n').slice(0, 2).join('\n') + '\n';
    assert.deepEqual(Buffer.concat(h.replies), Buffer.from(expected));
    assert.equal(h.calls.macClose, 0);
    assert.equal(signedCursors, 0);
  } finally {
    release.resolve();
    await h.session.close();
  }
  assert.equal(h.calls.snapshot, 2, 'no second page was admitted');
  assert.equal(signedCursors, 0, 'cancelled snapshot did not sign a cursor');
  assert.equal(h.calls.macClose, 1);
  assert.equal(h.replies.length, 4, 'late page completion emitted no third reply');
});

test('cancellation drains one held record read and skips queued native snapshot work', { timeout: 5000 }, async () => {
  const captured = readFixture('records-expansion-raw-v1.json', '60a34ff57a8e59e45100253bc5f82107f67112b3c18c3145998d8fb0d403fdd0');
  const recordGrant = readFixture('records-expansion-rust-v1.json', 'ec30587537376dbe4d31c06170c704796feeaf6b287193659acf7b3d1b36ef85')
    .cases.find(row => row.case_id === 'all-common-full').grant_json_utf8;
  const recordTable = captured.tables.records;
  const records = recordTable.rows.map(row => {
    const r = Object.fromEntries(recordTable.columns.map((key, index) => [key, row[index]]));
    return {
      metricIdsJson: r.metric_ids, sourceId: r.source_id, detailLevel: r.detail_level,
      ownerDate: r.owner_date, startTime: r.start_time, endTime: r.end_time, recordId: r.record_id,
      artifactId: r.artifact_id, locatorType: r.locator_type, locatorValue: r.locator_value, sourceSchema: r.source_schema,
      sourceSchemaVersion: r.source_schema_version === null ? null : String(r.source_schema_version), captureStatus: r.capture_status,
    };
  });
  const payloads = new Map();
  const artifacts = captured.artifact_payloads.map(row => {
    const bytes = readFileSync(new URL(`records-expansion-payloads/${row.artifact_id}`, fixtures));
    assert.equal(hash(bytes), row.payload_sha256);
    const capability = Object.freeze({});
    payloads.set(capability, bytes);
    return { artifactId: row.artifact_id, byteCount: String(row.byte_count), capability };
  });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let snapshots = 0, artifactSnapshots = 0, payloadReads = 0;
  const h = await harness(async () => {}, false, {
    recordsPort: {
      async loadGrant() { return { status: 'success', grantJson: recordGrant }; },
      async loadRecordsSnapshot() {
        snapshots++;
        return { status: 'success', schema: 'healthmd.native_agent_data_records_snapshot', schemaVersion: 1,
          backing: 'database', indexRevision: captured.tables.store_meta.rows.find(([key]) => key === 'content_revision')[1],
          records, artifacts };
      },
      async loadArtifactsSnapshot() {
        artifactSnapshots++;
        assert.fail('cancelled queued work opened an artifact snapshot');
      },
      async readVerifiedArtifact(capability) {
        const bytes = payloads.get(capability);
        assert.ok(bytes);
        if (++payloadReads === 1) {
          entered.resolve();
          await release.promise;
        }
        return { status: 'success', bytes: new Uint8Array(bytes) };
      },
    },
  });
  const [initialize, catalog, notification] = active.requests;
  const request = { ...catalog, params: {
    name: 'healthmd_data_records', arguments: { metrics: { type: 'all_available' }, detail_level: 'common' },
  } };
  const queued = [
    request.params,
    { name: 'healthmd_data_catalog', arguments: {} },
    { name: 'healthmd_data_artifacts', arguments: {} },
    { name: 'healthmd_data_record_read', arguments: { record_id: 'a'.repeat(64) } },
    { name: 'healthmd_data_artifact_read', arguments: { artifact_id: 'b'.repeat(64) } },
  ];
  try {
    await h.request(encode(initialize), true);
    await h.request(encode(request), false);
    await entered.promise;
    for (const [index, params] of queued.entries()) {
      await h.request(encode({ ...request, id: index + 3, params }), false);
    }
    for (const index of queued.keys()) {
      await h.request(encode({ ...notification, params: { requestId: index + 3 } }), true);
    }
    await h.request(encode(notification), true);
    const [initialized, cancelled] = active.actual.stdout_utf8.split('\n');
    const cancelledQueued = queued.map((_, index) => JSON.stringify({ ...JSON.parse(cancelled), id: index + 3 }));
    assert.deepEqual(Buffer.concat(h.replies), Buffer.from([initialized, ...cancelledQueued, cancelled, ''].join('\n')));
    assert.equal(snapshots, 1);
    assert.equal(payloadReads, 1);
    assert.equal(h.calls.macClose, 0);
  } finally {
    release.resolve();
    await h.session.close();
  }
  assert.equal(snapshots, 1, 'cancelled queued request did not open a snapshot');
  assert.equal(artifactSnapshots, 0);
  assert.equal(h.calls.snapshot, 1, 'only startup took a catalog snapshot');
  assert.equal(payloadReads, 1, 'cancelled page did not open another artifact');
  assert.equal(h.calls.macClose, 1);
  assert.equal(h.replies.length, (queued.length + 2) * 2);
});

test('scheduled stdio overload preserves the session and allows the same refused ID to retry', { timeout: 5000 }, async () => {
  const gates = [];
  const h = await harness(() => {
    const gate = Promise.withResolvers();
    gates.push(gate);
    return gate.promise;
  }, true);
  const [initialize, catalog] = active.requests;
  const frame = (id, method, params) => encode({ jsonrpc: '2.0', id, method, params });
  const last = () => JSON.parse(h.replies.at(-2));
  const matchesNative = key => assert.deepEqual(Buffer.concat(h.replies.slice(-2)), Buffer.from(admission.replies[key]));
  try {
    await h.request(encode(initialize), true);
    for (let id = 2; id <= 65; id++) await h.request(encode({ ...catalog, id }), false);
    assert.equal(gates.length, admission.in_flight_requests);
    assert.equal(h.calls.snapshot, 1);

    await h.request(frame(2, 'ping'), true);
    matchesNative('active_duplicate');
    for (const [id, reply] of [[1, 'completed_id_while_full'], [66, 'overloaded_ping'], ['next', 'overloaded_string_ping']]) {
      await h.request(frame(id, 'ping'), true);
      matchesNative(reply);
    }
    await h.request(encode({ ...catalog, id: 67 }), true);
    matchesNative('overloaded_tool');
    assert.equal(gates.length, 64, 'refused tool call did not start a query');
    const beforeNotification = h.replies.length;
    await h.request(encode({ jsonrpc: 'other', method: 'notifications/initialized' }), false);
    assert.equal(h.replies.length, beforeNotification);

    await h.request(encode({ method: 'notifications/cancelled', params: { requestId: 2 } }), true);
    assert.equal(last().id, 2);
    assert.equal(JSON.parse(last().result.content[0].text).status, 'cancelled');
    await h.request(frame(66, 'ping'), true);
    matchesNative('overloaded_ping');
    gates[0].resolve();
    await new Promise(setImmediate);

    await h.request(frame(66, 'ping'), true);
    matchesNative('retried_ping');
    await h.request(frame(66, 'ping'), true);
    matchesNative('retried_ping_duplicate');
    await h.request(encode({ ...catalog, id: 67 }), false);
    assert.equal(gates.length, 65, 'same ID acquired the released slot');
    assert.equal(h.calls.snapshot, 1, 'all admitted store requests are still held');
  } finally {
    for (const gate of gates) gate.resolve();
    await h.session.close();
  }
  assert.equal(h.calls.macClose, 1);
});
