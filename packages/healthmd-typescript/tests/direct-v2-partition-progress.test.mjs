import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { replayDirectV2PartitionProgress } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const transfer = '00000000-0000-0000-0000-000000000001';
const sha256 = 'a'.repeat(64);
const pending = { transfer, sha256, index: '0', bytes: '3', chunks: '1', received: '0', nextSequence: 1 };
const chunk = { transfer, sequence: '1', bytes: '3', sha256, measuredSha256: sha256 };
const frame = checks => ({ version: 1, role: 'direct_v2_partition_progress_compare', checks });

test('spool inspection preserves the distinction between a failed open and a digest mismatch', () => {
  assert.deepEqual(replayDirectV2PartitionProgress(frame([
    { kind: 'spool', pending, spool: 'storage_error' },
    { kind: 'spool', pending, spool: { bytes: '3', sha256: 'b'.repeat(64) } },
    { kind: 'spool', pending, spool: { bytes: '3', sha256 } },
  ])), { actions: [
    { action: 'storage_error' }, { action: 'refuse', reason: 'v2 partition digest mismatch' }, { action: 'publish' },
  ] });
});

test('the private adapter refuses surplus fields and imprecise counts', () => {
  const input = { kind: 'append', pending, chunk };
  for (const checks of [
    [], Array(65).fill(input), [{ ...input, destination: '/synthetic' }],
    [{ ...input, chunk: { ...chunk, bytes: 3 } }],
    [{ ...input, pending: { ...pending, received: '18446744073709551616' } }],
    [{ ...input, pending: { ...pending, nextSequence: 0 } }],
  ]) assert.throws(() => replayDirectV2PartitionProgress(frame(checks)));
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V2_PARTITION_PROGRESS_ORACLE;
if (oracle) {
  for (const { name, frame: input, expected } of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v2 partition progress / ${name}`, () => {
      assert.deepEqual(replayDirectV2PartitionProgress(input), expected);
    });
  }
}
