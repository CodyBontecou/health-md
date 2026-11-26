import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { matchesDirectV2PartitionDisposition, planDirectV2PartitionAdmission } from '../dist/protocol/direct-v2-partition-admission.js';
import { replayDirectV2PartitionAdmission } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const session = { body: '{}', nanos: 0, targetBytes: '33554432' };
const partition = {
  index: '0', transfer: '00000000-0000-0000-0000-000000000001',
  artifact: '00000000-0000-0000-0000-000000000002', offset: '0', bytes: '3',
  chunks: '1', sha256: 'a'.repeat(64), previous: null,
};
const journal = { session, manifestBytes: '3', committed: [partition] };
const input = { session, partition, journal, pending: true, spool: 'verified' };
const frame = checks => ({ version: 1, role: 'direct_v2_partition_admission_compare', checks });

test('verified replay and stale replacement take distinct paths while another partition is pending', () => {
  assert.deepEqual(planDirectV2PartitionAdmission(input), { action: 'already_committed' });
  assert.deepEqual(planDirectV2PartitionAdmission({ ...input, spool: 'stale' }),
    { action: 'refuse', reason: 'v2 partitions must be globally contiguous' });
  assert.deepEqual(planDirectV2PartitionAdmission({ ...input, pending: false, spool: 'stale' }),
    { action: 'needed', replace: 0 });
});

test('a changed committed digest is refused before treating a spool as stale', () => {
  assert.deepEqual(replayDirectV2PartitionAdmission(frame([
    { ...input, partition: { ...partition, sha256: 'b'.repeat(64) }, spool: 'unobserved' },
  ])), { actions: [{ action: 'refuse', reason: 'committed v2 partition changed' }] });
});

test('compact native facts must agree before acknowledging a fresh, retained or repaired spool', () => {
  const facts = {
    ...input, pending: false,
    journal: {
      session, manifestBytes: '3', committedCount: 1, retained: partition,
      transferReused: false, previous: null, artifactOffset: '0',
    },
  };
  assert.equal(matchesDirectV2PartitionDisposition(facts, 'already_committed'), true);
  assert.equal(matchesDirectV2PartitionDisposition(facts, 'needed'), false);
  assert.equal(matchesDirectV2PartitionDisposition({ ...facts, spool: 'stale' }, 'needed'), true);
  assert.equal(matchesDirectV2PartitionDisposition({
    ...facts, spool: 'unobserved', journal: { ...facts.journal, committedCount: 0, retained: null },
  }, 'needed'), true);
  for (const change of [
    { previous: 'b'.repeat(64) }, { transferReused: true }, { artifactOffset: '1' }, { committedCount: 16_385 },
    { retained: { ...partition, sha256: 'b'.repeat(64) } },
  ]) {
    assert.equal(matchesDirectV2PartitionDisposition({ ...facts, journal: { ...facts.journal, ...change } }, 'already_committed'), false);
  }
});

test('the private adapter rejects surplus fields, imprecise counts and missing probes', () => {
  for (const checks of [
    [], Array(65).fill(input), [{ ...input, path: '/synthetic' }],
    [{ ...input, partition: { ...partition, offset: 0 } }],
    [{ ...input, partition: { ...partition, index: '18446744073709551616' } }],
    [{ ...input, spool: 'unobserved' }],
  ]) assert.throws(() => replayDirectV2PartitionAdmission(frame(checks)));
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V2_PARTITION_ADMISSION_ORACLE;
if (oracle) {
  for (const { name, frame: input, expected } of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v2 partition admission / ${name}`, () => {
      assert.deepEqual(replayDirectV2PartitionAdmission(input), expected);
    });
  }
}
