import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planDirectV2ManifestAdmission } from '../dist/protocol/direct-v2-manifest-admission.js';
import { replayDirectV2ManifestAdmission } from '../dist/desktop/internal/direct-v2-manifest-admission-replay.mjs';

const job = '00000000-0000-0000-0000-000000000001';
const candidate = {
  job_id: job, artifact_id: '00000000-0000-0000-0000-000000000002', kind: 'generated_file',
  schema: { id: 'healthmd.generated-files', major: 1 }, media_type: 'application/json',
  byte_count: '1', sha256: 'a'.repeat(64), write_mode: 'overwrite', relative_path: 'Café/day.json',
};
const journal = {
  job, product: 'generated_files_v1', scopeVersion: null, exact: null, provider: null,
  acceptedProvider: null, format: null, saved: null, others: [],
  range: { start_date: '2028-02-28', end_date: '2028-02-29', time_zone_id: 'UTC' },
};
const input = { candidate, journal, zoneKnown: false };
const frame = checks => ({ version: 1, role: 'direct_v2_manifest_admission_compare', checks });

test('manifest shape precedes access to the journal', () => {
  const changed = { ...candidate, sha256: candidate.sha256 + '\n' };
  assert.deepEqual(planDirectV2ManifestAdmission(changed, null, false),
    { action: 'refuse', reason: 'artifact manifest is invalid' });
});

test('relative path collision precedes the total-byte limit', () => {
  const occupied = { ...journal, others: [{ path: 'CAFE\u0301', bytes: '18446744073709551615' }] };
  assert.deepEqual(replayDirectV2ManifestAdmission(frame([{ ...input, journal: occupied }])),
    { actions: [{ action: 'refuse', reason: 'generated artifact destination collision' }] });
});

test('the private adapter rejects crossed, oversized, or malformed facts', () => {
  for (const checks of [
    [], Array(65).fill(input), [{ ...input, actualPath: '/synthetic' }],
    [{ ...input, candidate: { ...candidate, byte_count: 1 } }],
    [{ ...input, journal: { ...journal, saved: { ...candidate, artifact_id: job } } }],
  ]) assert.throws(() => replayDirectV2ManifestAdmission(frame(checks)));
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V2_MANIFEST_ADMISSION_ORACLE;
if (oracle) {
  for (const { name, frame: input, expected } of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v2 manifest admission / ${name}`, () => {
      assert.deepEqual(replayDirectV2ManifestAdmission(input), expected);
    });
  }
}
