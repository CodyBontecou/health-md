import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  planDirectV1Finalization,
  projectDirectV1FinalAcknowledgement,
} from '../dist/protocol/direct-v1-finalization.js';

const digest = 'a'.repeat(64);
const resolvedDates = ['2026-01-01', '2026-01-02'];
const raw = {
  mode: 'raw',
  sessionID: 'session', jobID: 'job', requestFingerprint: { version: 1, sha256: digest },
  finalPartitionSHA256: digest, partitionByteCounts: ['1', '2'],
};
const file = { ...raw, mode: 'file', resolvedDates, historyPathConflict: false };
const request = {
  sessionID: raw.sessionID, jobID: raw.jobID, requestFingerprint: raw.requestFingerprint,
  totalPartitions: '2', totalBytes: '3', finalPartitionSHA256: digest,
};
const verified = async () => 'verified';

test('binds the exact durable frontier and per-job byte cap before corpus verification', async () => {
  let inspections = 0;
  const inspect = async () => { inspections++; return 'verified'; };
  for (const [journal, value] of [
    [null, request],
    [raw, { ...request, totalBytes: '03' }],
    [raw, { ...request, finalPartitionSHA256: undefined }],
    [{ ...raw, partitionByteCounts: ['-1', '4'] }, request],
    [{ ...raw, partitionByteCounts: ['9223372036854775807', '9223372036854775807'] }, request],
    [{ ...raw, partitionByteCounts: ['68719476736', '1'] }, { ...request, totalBytes: '68719476737' }],
    [{ ...file, historyPathConflict: true }, request],
  ]) {
    assert.deepEqual(await planDirectV1Finalization(journal, value, inspect), { status: 'invalid_transfer' });
  }
  assert.equal(inspections, 0);
  const exact = { ...raw, partitionByteCounts: ['68719476735', '1'] };
  assert.equal((await planDirectV1Finalization(exact, { ...request, totalBytes: '68719476736' }, inspect)).status,
    'assemble_raw');
  assert.equal(inspections, 1);
});

test('uses native corpus verification before interpreting a malformed file outcome', async () => {
  const outcome = { status: 'failure', successCount: '0', totalCount: '2', failedDateIdentifiers: [] };
  const input = { ...request, outcome };
  assert.deepEqual(await planDirectV1Finalization(file, input, async () => 'storage_error'), { status: 'storage_error' });
  assert.deepEqual(await planDirectV1Finalization(file, input, verified), { status: 'invalid_transfer' });
  assert.equal((await planDirectV1Finalization(raw, input, verified)).status, 'assemble_raw');
  assert.deepEqual(await planDirectV1Finalization(file, input, async () => { throw Error('synthetic adapter failure'); }),
    { status: 'storage_error' });
});

test('snapshots accepted dates, outcome, and acknowledgement binding across asynchronous verification', async () => {
  const journal = structuredClone(file);
  const outcome = {
    status: 'partial_success', successCount: '1', totalCount: '2', failedDateIdentifiers: [resolvedDates[1]],
  };
  const input = { ...request, outcome: structuredClone(outcome) };
  const plan = await planDirectV1Finalization(journal, input, async () => {
    await Promise.resolve();
    journal.resolvedDates[1] = 'crossed';
    input.outcome.failedDateIdentifiers[0] = 'crossed';
    input.outcome.successCount = '2';
    input.jobID = 'crossed';
    return 'verified';
  });
  assert.equal(plan.status, 'commit_files');
  assert.deepEqual(plan.outcome, outcome);
  assert.equal(plan.acknowledgement.jobID, request.jobID);
});

test('projects the skipped-note acknowledgement and refuses crossed or invalid durable results', async () => {
  const plan = await planDirectV1Finalization(file, request, verified);
  assert.equal(plan.status, 'commit_files');
  assert.deepEqual(projectDirectV1FinalAcknowledgement(plan, { mode: 'file', byteCount: '128', sha256: digest, skippedNotes: true }), {
    ...plan.acknowledgement, accepted: true, responseByteCount: '128', responseSHA256: digest,
    message: 'CLI processed the export with skipped notes.',
  });
  for (const durable of [
    { mode: 'raw', byteCount: '128', sha256: digest },
    { mode: 'file', byteCount: '0128', sha256: digest, skippedNotes: false },
    { mode: 'file', byteCount: '128', sha256: digest.toUpperCase(), skippedNotes: false },
  ]) {
    assert.equal(projectDirectV1FinalAcknowledgement(plan, durable), undefined);
  }
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_FINALIZATION_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 finalization / ${row.name}`, async () => {
      let inspected = false;
      const plan = await planDirectV1Finalization(row.journal, row.request, async () => {
        assert.ok(row.inspection, 'native preflight rejected before corpus verification');
        inspected = true;
        return row.inspection;
      });
      assert.equal(inspected, row.inspection !== null);
      assert.equal(plan.status, row.expectedStatus);
      if (row.expectedAcknowledgement) {
        assert.deepEqual(plan.outcome ?? null, row.expectedOutcome);
        assert.deepEqual(projectDirectV1FinalAcknowledgement(plan, row.durable), row.expectedAcknowledgement);
      }
    });
  }
}
