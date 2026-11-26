import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { directV1TransferOffer, negotiateDirectV1Transfer } from '../dist/protocol/direct-v1-transfer-negotiation.js';

test('the two current offers agree on a 48 MiB partition and four in-flight chunks', () => {
  const local = directV1TransferOffer();
  const peer = directV1TransferOffer();
  assert.deepEqual(negotiateDirectV1Transfer(local, peer), {
    protocolVersion: 1, binaryFrameVersion: 1, partitionTargetBytes: '50331648', maximumInFlightChunks: 4,
  });
  peer.binaryFrameVersions.push(2);
  assert.deepEqual(local.binaryFrameVersions, [1]);
});

test('selects the highest shared protocol and frame independently and clamps to the overlapping range', () => {
  const local = {
    ...directV1TransferOffer(), protocolVersions: [3, 1, 2, 3], binaryFrameVersions: [1, 4, 5],
    minimumPartitionBytes: 100, preferredPartitionBytes: 300, maximumPartitionBytes: 500, maximumInFlightChunks: 32,
  };
  const peer = {
    ...directV1TransferOffer(), protocolVersions: [2, 1, 4], binaryFrameVersions: [5, 4, 7],
    minimumPartitionBytes: 350, preferredPartitionBytes: 800, maximumPartitionBytes: 400, maximumInFlightChunks: 11,
  };
  assert.deepEqual(negotiateDirectV1Transfer(local, peer), {
    protocolVersion: 2, binaryFrameVersion: 5, partitionTargetBytes: '400', maximumInFlightChunks: 8,
  });
  assert.deepEqual(negotiateDirectV1Transfer({ ...local, preferredPartitionBytes: 0 },
    { ...peer, preferredPartitionBytes: 0, maximumInFlightChunks: -1 }), {
    protocolVersion: 2, binaryFrameVersion: 5, partitionTargetBytes: '350', maximumInFlightChunks: 1,
  });
  assert.equal(negotiateDirectV1Transfer(local, { ...peer, minimumPartitionBytes: 501 }), undefined);
  assert.equal(negotiateDirectV1Transfer(local, { ...peer, binaryFrameVersions: [7] }), undefined);
});

test('keeps large signed partition counts exact and refuses lossy or out-of-range inputs', () => {
  const local = { ...directV1TransferOffer(), minimumPartitionBytes: '9007199254740993',
    preferredPartitionBytes: '9007199254740995', maximumPartitionBytes: '9223372036854775807' };
  assert.equal(negotiateDirectV1Transfer(local, local).partitionTargetBytes, '9007199254740995');
  for (const change of [
    { preferredPartitionBytes: 9_007_199_254_740_992 }, { preferredPartitionBytes: '9223372036854775808' },
    { minimumPartitionBytes: '-9223372036854775809' }, { minimumPartitionBytes: '1\n' },
    { preferredPartitionBytes: '00' }, { maximumInFlightChunks: 2_147_483_648 },
    { protocolVersions: [1, 2_147_483_648] }, { binaryFrameVersions: [1, 1.5] },
  ]) assert.equal(negotiateDirectV1Transfer(local, { ...local, ...change }), undefined);
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_TRANSFER_ORACLE;
if (oracle) {
  const cases = JSON.parse(readFileSync(oracle));
  test('all immutable negotiation matrix cases are present', () => assert.equal(cases.length, 324));
  for (const [index, { local, peer, expected }] of cases.entries()) {
    test('native Direct v1 negotiation case ' + index, () => {
      assert.deepEqual(negotiateDirectV1Transfer(local, peer) ?? null, expected);
    });
  }
}
