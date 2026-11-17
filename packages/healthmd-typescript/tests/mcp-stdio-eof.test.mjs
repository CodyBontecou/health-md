import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openAgentDataCatalogConformance } from '../dist/desktop/agent-data-catalog-conformance.js';
import { pumpAgentDataConformanceFrames } from '../dist/desktop/internal/mcp-frames.js';

const repository = new URL('../../../', import.meta.url);
const fixtureDirectory = new URL('apps/cli/tests/typescript-host/agent-data/fixtures/', repository);

function readFixture(name, sha256) {
  const bytes = readFileSync(new URL(name, fixtureDirectory));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
  return JSON.parse(bytes);
}

const { cases } = readFixture('stdio-eof-rust-v1.json', 'a088dff392ca741b0b529f5c2cd5c707396cab37a270825cadf39772b5e4e0d9');
const catalog = readFixture('catalog-rust-v1.json', '3484a2288609ed7987c48fa7b1db6052c7e481d2e9cf9b117784a53bc6fe64ac');
const grant = catalog.cases.find(entry => entry.case_id === 'full').grant_utf8;
const { tables } = readFixture('catalog-raw-snapshot-v1.json', '1dc619e4141790da5ca77738de3898cb940f0d93e5f108817db2521e2ad2fc13');
const records = tables.records.rows.map(row => {
  const record = Object.fromEntries(tables.records.columns.map((column, index) => [column, row[index]]));
  return {
    metricIdsJson: record.metric_ids,
    sourceId: record.source_id,
    detailLevel: record.detail_level,
    ownerDate: record.owner_date,
    startTime: record.start_time,
    endTime: record.end_time,
  };
});
const revision = tables.store_meta.rows.find(([key]) => key === 'content_revision')[1];
const cargo = readFileSync(new URL('apps/cli/Cargo.toml', repository), 'utf8');
const version = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
assert.ok(version);

async function* chunks(bytes, size) {
  for (let start = 0; start < bytes.length; start += size) {
    yield bytes.subarray(start, start + size);
  }
}

test('framed initialize and ping match Rust across EOF, LF and byte boundaries', async () => {
  for (const entry of cases) {
    for (const size of [1, 7, 65536]) {
      const calls = { grant: 0, snapshot: 0 };
      const session = await openAgentDataCatalogConformance({
        async loadGrant() {
          calls.grant++;
          return { status: 'success', grantJson: grant };
        },
        async loadSnapshot() {
          calls.snapshot++;
          return {
            status: 'success',
            schema: 'healthmd.native_agent_data_catalog_snapshot',
            schemaVersion: 1,
            backing: 'database',
            indexRevision: revision,
            records,
          };
        },
      }, version);
      const output = [];
      try {
        await pumpAgentDataConformanceFrames(chunks(Buffer.from(entry.stdin_hex, 'hex'), size), async frame => {
          const reply = await session.handle(frame);
          if (reply !== undefined) output.push(reply, Buffer.from('\n'));
        });
        assert.deepEqual(Buffer.concat(output), Buffer.from(entry.stdout_utf8));
        assert.deepEqual(calls, { grant: 1, snapshot: 1 });
      } finally {
        await session.close?.();
      }
    }
  }
});

test('private framer owns each frame, awaits the EOF tail and enforces the size bound', async () => {
  const frames = [];
  await pumpAgentDataConformanceFrames(chunks(Buffer.from('a\nb'), 1), async frame => {
    frames.push(frame);
  });
  assert.deepEqual(frames.map(frame => Buffer.from(frame).toString()), ['a', 'b']);
  frames[0][0] = 120;
  assert.equal(frames[1][0], 98);

  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let finished = false;
  const pending = pumpAgentDataConformanceFrames(chunks(Buffer.from('tail'), 2), async () => {
    entered.resolve();
    await release.promise;
  }).then(() => { finished = true; });
  await entered.promise;
  assert.equal(finished, false);
  release.resolve();
  await pending;

  const maximum = 1024 * 1024;
  const exactBound = new Uint8Array(maximum);
  await pumpAgentDataConformanceFrames(chunks(exactBound, 200000), async frame => {
    assert.deepEqual(frame, exactBound);
  });
  await assert.rejects(
    pumpAgentDataConformanceFrames(chunks(new Uint8Array(maximum + 1), 65536), async () => {
      assert.fail('oversized frame was dispatched');
    }),
    /private frame bound/,
  );
  const failure = new Error('synthetic handler failure');
  await assert.rejects(pumpAgentDataConformanceFrames(chunks(Buffer.from('tail'), 4), async () => {
    throw failure;
  }), { message: failure.message });
});
