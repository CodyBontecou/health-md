import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planDirectV1JobAdmission } from '../dist/operations/direct-v1-job-admission.js';
import { replayDirectV1JobAdmission } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const source = '00000000-0000-4000-8000-000000000001';
const resume = {
  operation: 'resume', state: 'paused', cancellationRequested: false, pinnedDevice: source, requestedDevice: null,
};
const frame = input => ({ version: 1, role: 'direct_v1_job_admission_compare', input });

test('a dormant cancellation marker prevents resume but can be redelivered', () => {
  const input = { ...resume, cancellationRequested: true, requestedDevice: source };
  assert.deepEqual(planDirectV1JobAdmission(input), { action: 'not_resumable' });
  assert.deepEqual(planDirectV1JobAdmission({ ...input, operation: 'cancel' }), { action: 'proceed', deviceID: source });
});

test('the v1 admission frame rejects unknown state, unknown operation, malformed peers and surplus facts', () => {
  assert.deepEqual(replayDirectV1JobAdmission(frame(resume)), { action: 'proceed', deviceID: source });
  for (const invalid of [
    { state: 'archived' }, { operation: 'open' }, { pinnedDevice: 'synthetic' },
    { cancellationRequested: 'false' }, { requestedDevice: undefined }, { destination: '/synthetic' },
  ]) {
    assert.throws(() => replayDirectV1JobAdmission(frame({ ...resume, ...invalid })));
  }
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_JOB_ADMISSION_ORACLE;
if (oracle) {
  for (const { name, input, expected } of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 job admission / ${name}`, () => {
      assert.deepEqual(planDirectV1JobAdmission(input), expected);
      assert.deepEqual(replayDirectV1JobAdmission(frame(input)), expected);
    });
  }
}
