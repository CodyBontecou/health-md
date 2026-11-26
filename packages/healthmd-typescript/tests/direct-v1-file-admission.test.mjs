import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { replayDirectV1FileAdmission } from '../dist/desktop/internal/direct-v1-file-receipt-replay.mjs';
import { planDirectV1FileAdmission } from '../dist/protocol/direct-v1-file-admission.js';

const manifest = {
  jobID: '00000000-0000-4000-8000-000000000001', fileID: '00000000-0000-4000-8000-000000000002',
  relativePath: 'Daily/2026-07-23.md', byteCount: '1', sha256: 'a'.repeat(64), writeMode: 'append',
};
const journal = { jobID: manifest.jobID, history: false, acceptedDates: ['2026-07-23'], timeZone: 'UTC', manifests: [] };
const refused = { status: 'storage_error' };

test('keeps metadata refusals ahead of native destination errors', () => {
  assert.equal(planDirectV1FileAdmission({ ...manifest, byteCount: '01' }, journal, refused), 'invalid_transfer');
  assert.equal(planDirectV1FileAdmission(manifest, journal, refused), 'storage_error');
  assert.equal(planDirectV1FileAdmission(manifest, journal), 'unobserved');
  assert.equal(planDirectV1FileAdmission({ ...manifest, relativePath: '../outside' }, journal), 'invalid_transfer');
  assert.equal(planDirectV1FileAdmission(manifest, journal, {
    status: 'opened', matchesJournal: true, stage: refused,
  }), 'storage_error');
});

test('requires a matching retained manifest and root, without fresh size accounting', () => {
  const replay = { ...journal, manifests: [manifest], retainedDisposition: 'commit_plan' };
  const opened = { status: 'opened', matchesJournal: true };
  assert.equal(planDirectV1FileAdmission(manifest, replay, opened), 'replay');
  assert.equal(planDirectV1FileAdmission(manifest, replay, { ...opened, matchesJournal: false }), 'invalid_transfer');
  assert.equal(planDirectV1FileAdmission(manifest, { ...replay, manifests: [] }, opened), 'invalid_transfer');
  assert.equal(planDirectV1FileAdmission(manifest, { ...replay, retainedDisposition: undefined }, {
    ...opened, stage: { status: 'inspected', existingBytes: '3' },
  }), 'invalid_transfer');
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_FILE_ADMISSION_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 manifest admission / ${row.name}`, () => {
      assert.equal(planDirectV1FileAdmission(row.manifest, row.journal ?? undefined, row.destination), row.expected);
      assert.deepEqual(replayDirectV1FileAdmission({
        version: 1, role: 'direct_v1_file_admission_compare', manifest: row.manifest,
        journal: row.journal, destination: row.destination,
      }), { action: row.expected });
    });
  }
}
