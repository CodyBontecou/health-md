import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { verifyDirectV1RetainedResult } from '../dist/protocol/direct-v1-retained-result.js';

const artifact = { byteCount: '153', sha256: 'a'.repeat(64), historySHA256: 'b'.repeat(64) };
const sidecar = { byteCount: '42', sha256: 'c'.repeat(64), pathTag: 'd'.repeat(64) };
const job = { mode: 'file', jobID: 'retained-job', requestSHA256: 'e'.repeat(64), artifact };
const receipt = { jobID: job.jobID, historySHA256: artifact.historySHA256, skippedPathTags: ['a', 'b'], sidecar };
const journal = { ...receipt, requestSHA256: job.requestSHA256, manifestStatuses: [] };
const read = value => ({ status: 'read', value });
const invalid = { status: 'invalid_transfer' };

function reader(overrides = {}) {
  return {
    async inspectArtifact() { return read(artifact); },
    async readReceipt() { return read(receipt); },
    async readJournal() { return read(journal); },
    async inspectSidecar() { return read(sidecar); },
    ...overrides,
  };
}

test('requires an artifact and raw profile before any native reads', async () => {
  const operations = [];
  const unavailable = async () => { operations.push('unavailable'); throw Error('fixture'); };
  const port = reader({ inspectArtifact: unavailable });
  assert.deepEqual(await verifyDirectV1RetainedResult({ ...job, artifact: undefined }, port), invalid);
  assert.deepEqual(await verifyDirectV1RetainedResult({ ...job, mode: 'raw' }, port), invalid);
  assert.deepEqual(operations, []);
});

test('checks ordered skip facts and sidecar identity before reading private sidecar bytes', async () => {
  const operations = [];
  const inspectSidecar = async () => { operations.push('sidecar'); return read(sidecar); };
  for (const changed of [
    { ...receipt, skippedPathTags: ['b', 'a'] },
    { ...receipt, sidecar: { ...sidecar, pathTag: 'crossed' } },
    { ...receipt, sidecar: { ...sidecar, byteCount: '042' } },
  ]) {
    assert.deepEqual(await verifyDirectV1RetainedResult(job, reader({
      async readReceipt() { return read(changed); }, inspectSidecar,
    })), invalid);
  }
  assert.deepEqual(operations, []);
  assert.deepEqual(await verifyDirectV1RetainedResult(job, reader({ inspectSidecar })),
    { status: 'verified', mode: 'file' });
  assert.deepEqual(operations, ['sidecar']);
});

test('snapshots the job and receipt facts across native awaits', async () => {
  const input = structuredClone(job);
  const output = structuredClone(receipt);
  const observed = await verifyDirectV1RetainedResult(input, reader({
    async inspectArtifact() {
      input.artifact.sha256 = 'crossed';
      input.jobID = 'crossed';
      return read(artifact);
    },
    async readReceipt() { return read(output); },
    async readJournal() {
      output.skippedPathTags.reverse();
      output.sidecar.sha256 = 'crossed';
      return read(journal);
    },
  }));
  assert.deepEqual(observed, { status: 'verified', mode: 'file' });
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_RETAINED_RESULT_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 retained result / ${row.name}`, async () => {
      const trace = [];
      const operations = ['inspectArtifact', 'readReceipt', 'readJournal', 'inspectSidecar'];
      const port = Object.fromEntries(operations.map(op => [op, async () => {
        const position = trace.length;
        trace.push(op);
        const recorded = row.facts[position];
        if (recorded?.op !== op) throw Error('unexpected native read');
        return recorded.result;
      }]));
      assert.deepEqual(await verifyDirectV1RetainedResult(row.job, port), row.expected);
      assert.deepEqual(trace, row.facts.map(fact => fact.op));
    });
  }
}
