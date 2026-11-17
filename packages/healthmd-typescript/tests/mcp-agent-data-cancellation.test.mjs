import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

async function harness(beforeQuery) {
  const calls = { grant: 0, snapshot: 0, macCreate: 0, macClose: 0, hash: 0, hashBytes: 0 };
  const port = {
    async loadGrant() { calls.grant++; return { status: 'success', grantJson: grant }; },
    async loadSnapshot() {
      calls.snapshot++;
      return {
        status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot',
        schemaVersion: 1, backing: 'database', indexRevision: revision, records: structuredClone(scopes),
      };
    },
  };
  const mac = {
    async create() { calls.macCreate++; return {}; },
    async close() { calls.macClose++; },
    async sign() { assert.fail('this complete page needs no cursor'); },
    async verify() { assert.fail('this complete page has no incoming cursor'); },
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
    assert.ok(expected, 'unexpected reply');
    expected.resolve();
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
