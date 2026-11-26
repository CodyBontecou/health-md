import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planDirectV1ExportControl } from '../dist/protocol/direct-v1-export-control.js';
import { replayDirectV1ExportControl } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const jobID = '00000000-0000-4000-8000-000000000001';
const event = { kind: 'progress', jobID, processedDays: '1', totalDays: '2',
  committedPartitions: '4', committedBytes: '9', message: 'synthetic progress' };

test('distinguishes valid progress without native state from a protocol refusal', () => {
  assert.deepEqual(planDirectV1ExportControl(jobID, event), { action: 'unobserved' });
  assert.deepEqual(planDirectV1ExportControl(jobID, { ...event, processedDays: '3' }), { action: 'unexpected_message' });
});

test('the private role admits only the decoded and bounded control projection', () => {
  const frame = { version: 1, role: 'direct_v1_export_control_compare', jobID, event, record: null };
  assert.deepEqual(replayDirectV1ExportControl(frame), { action: 'unobserved' });
  assert.throws(() => replayDirectV1ExportControl({
    ...frame, event: { ...event, currentDate: '2026-07-23' },
  }));
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_EXPORT_CONTROL_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 export control / ${row.name}`, () => {
      assert.deepEqual(planDirectV1ExportControl(row.jobID, row.event, row.record ?? undefined), row.expected);
      assert.deepEqual(replayDirectV1ExportControl({
        version: 1, role: 'direct_v1_export_control_compare', jobID: row.jobID,
        event: row.event, record: row.record,
      }), row.expected);
    });
  }
}
