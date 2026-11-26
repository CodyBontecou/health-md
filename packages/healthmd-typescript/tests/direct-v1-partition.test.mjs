import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planDirectV1Partition } from '../dist/protocol/direct-v1-partition.js';

const session = {
  protocolVersion: 1, sessionID: 'S', jobID: 'J', requestFingerprint: { version: 1, sha256: 'b'.repeat(64) },
  peerBinding: { sourceInstallationID: 'P', destinationInstallationID: 'Q' },
  partitionTargetBytes: '33554432', createdAt: '2023-11-14T22:13:20.000000054Z',
};
const day = '2026-01-01';
const first = {
  index: '0', transferID: 'T', sourceDates: [day], byteCount: '3', chunkCount: '1', sha256: 'a'.repeat(64),
  itemSegment: { itemID: day, offset: '0', itemByteCount: '6', isFinalSegment: false },
};
const open = { session, partition: first };
const base = {
  session, committedCount: 0, manifest: id => id === day ? { byteCount: '6', hasDigest: true } : undefined,
  retained: () => undefined, verifyRetained: () => assert.fail('a fresh partition has no retained spool'),
};

test('v1 partition checks exact session and segment bounds before opening a new partition', () => {
  assert.deepEqual(planDirectV1Partition('raw', open, base), { status: 'needed' });
  assert.deepEqual(planDirectV1Partition('raw', {
    ...open, session: { ...session, createdAt: '2023-11-14T22:13:20.000000055Z' },
  }, base), { status: 'invalid_transfer' });
  for (const segment of [
    { ...first.itemSegment, offset: '9223372036854775807' },
    { ...first.itemSegment, offset: '3', isFinalSegment: false },
    { ...first.itemSegment, itemByteCount: '9223372036854775808' },
  ]) assert.deepEqual(planDirectV1Partition('raw', { ...open, partition: { ...first, itemSegment: segment } }, base),
    { status: 'invalid_transfer' });
});

test('v1 replay verifies an exact retained descriptor before planning a rewind or replay', () => {
  const retained = { ...base, committedCount: 1, previousSHA256: first.sha256, retained: index => index === 0 ? first : undefined };
  for (const [integrity, expected] of [
    ['verified', { status: 'already_committed' }], ['stale', { status: 'needed', rewindFrom: 0 }],
    ['storage_error', { status: 'storage_error' }],
  ]) assert.deepEqual(planDirectV1Partition('raw', open, {
    ...retained, verifyRetained: index => { assert.equal(index, 0); return integrity; },
  }), expected);
  assert.deepEqual(planDirectV1Partition('raw', { ...open, partition: { ...first, transferID: 'other' } }, retained),
    { status: 'invalid_transfer' });
});

test('v1 file manifests resolve UUID spellings without rewriting the source label', () => {
  const canonical = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
  for (const itemID of [canonical.replaceAll('-', ''), '{' + canonical + '}', 'urn:uuid:' + canonical.toUpperCase()]) {
    const partition = { ...first, sourceDates: [itemID], itemSegment: { ...first.itemSegment, itemID } };
    const journal = { ...base, manifest: id => id === canonical ? { byteCount: '6', hasDigest: true } : undefined };
    assert.deepEqual(planDirectV1Partition('file', { ...open, partition }, journal), { status: 'needed' });
    assert.deepEqual(planDirectV1Partition('file', { ...open, partition: { ...partition, sourceDates: [canonical] } }, journal),
      { status: 'invalid_transfer' });
  }
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_PARTITION_ORACLE;
if (oracle) {
  for (const { name, mode, open, journal, expected } of JSON.parse(readFileSync(oracle))) {
    test('native Direct v1 partition ' + name, () => {
      const result = planDirectV1Partition(mode, open, {
        ...journal, previousSHA256: journal.previousSHA256 ?? undefined,
        manifest: id => Object.hasOwn(journal.manifests, id) ? journal.manifests[id] : undefined,
        retained: index => journal.retained[index],
        verifyRetained: () => journal.integrity,
      });
      assert.deepEqual(result, expected);
    });
  }
}
