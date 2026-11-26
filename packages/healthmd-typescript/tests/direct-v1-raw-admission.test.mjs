import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planDirectV1RawAdmission } from '../dist/protocol/direct-v1-raw-admission.js';
import { replayDirectV1RawAdmission } from '../dist/desktop/internal/direct-v1-raw-response-replay.mjs';

const manifest = {
  jobID: '00000000-0000-4000-8000-000000000001', date: '2026-07-23', status: 'partial',
  sampleCount: '0', recordCount: '0', integrityWarningCount: '0', partialFailureCount: '0',
  queryStatusCounts: { failure: '1', success: '5' }, integrityWarningCodes: [], partialFailureTypes: [],
  documentByteCount: '0',
};
const journal = { jobID: manifest.jobID, dates: [manifest.date], manifests: [manifest] };

test('compares query maps independently of entry order and reads count strings losslessly', () => {
  assert.equal(planDirectV1RawAdmission({
    ...manifest, queryStatusCounts: { success: '5', failure: '1' },
  }, journal), 'store');
  assert.equal(planDirectV1RawAdmission({ ...manifest, recordCount: '00' }, {
    ...journal, manifests: [],
  }), 'invalid_transfer');
});

test('rejects unbound private metadata fields before invoking the planner', () => {
  const frame = { version: 1, role: 'direct_v1_raw_admission_compare', manifest, journal };
  assert.deepEqual(replayDirectV1RawAdmission(frame), { action: 'store' });
  assert.throws(() => replayDirectV1RawAdmission({
    ...frame, manifest: { ...manifest, localPath: '/synthetic/outside' },
  }));
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_RAW_ADMISSION_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 raw manifest admission / ${row.name}`, () => {
      assert.equal(planDirectV1RawAdmission(row.manifest, row.journal ?? undefined), row.expected);
      assert.deepEqual(replayDirectV1RawAdmission({
        version: 1, role: 'direct_v1_raw_admission_compare', manifest: row.manifest, journal: row.journal,
      }), { action: row.expected });
    });
  }
}
