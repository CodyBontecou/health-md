import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readAdmittedDirectV2FinalizationArtifacts, planDirectV2Finalization, projectDirectV2FinalAcknowledgement } from '../dist/protocol/direct-v2-finalization.js';
import { replayDirectV2Finalization } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const hash = async value => createHash('sha256').update(value).digest('hex');
const job = '00000000-0000-0000-0000-000000000001';
const session = '00000000-0000-0000-0000-000000000002';
const second = '00000000-0000-0000-0000-000000000003';
const terminalDigest = 'a'.repeat(64);
const valid = { job, session, fingerprint: await hash('{}'), partitions: '1', bytes: '3', terminalDigest };
const journal = {
  job, session, requestBody: '{}',
  partitions: [{ artifact: job, bytes: '3', sha256: terminalDigest }],
  manifests: [{ artifact: job, bytes: '3' }],
};
const frame = checks => ({ version: 1, role: 'direct_v2_finalization_compare', checks });

test('matching aggregate counts cannot substitute one artifact for another', async () => {
  assert.deepEqual(await planDirectV2Finalization(valid, journal, hash), { action: 'admit' });
  assert.deepEqual(await planDirectV2Finalization(valid, {
    ...journal, manifests: [{ artifact: job, bytes: '2' }, { artifact: second, bytes: '1' }],
  }, hash), { action: 'refuse', reason: 'artifact transfer is incomplete' });
  const empty = { artifact: job, bytes: '0' };
  const emptyFinalization = { ...valid, partitions: '0', bytes: '0', terminalDigest: null };
  assert.deepEqual(await planDirectV2Finalization(emptyFinalization, {
    ...journal, partitions: [], manifests: [empty, empty],
  }, hash), { action: 'refuse', reason: 'artifact transfer is incomplete' });
  assert.deepEqual(await planDirectV2Finalization({ ...valid, bytes: '0' }, {
    ...journal, partitions: [{ ...empty, artifact: second, sha256: terminalDigest }], manifests: [empty],
  }, hash), { action: 'refuse', reason: 'artifact transfer is incomplete' });
});

test('reads a bounded, consistently bound inventory across native pages', async () => {
  const finalize = { ...valid, partitions: '129', bytes: '129' };
  const seen = [];
  const pages = offset => ({
    job, session, offset, partitionCount: 129, manifestCount: 1,
    partitions: Array(offset === 0 ? 128 : 1).fill([job, '1', terminalDigest]),
    manifests: offset === 0 ? [[job, '129']] : [],
  });
  const body = Buffer.from('{}');
  assert.deepEqual(await readAdmittedDirectV2FinalizationArtifacts(finalize, body, async offset => {
    seen.push(offset);
    return pages(offset);
  }, hash), new Set([job]));
  assert.deepEqual(seen, [0, 128]);
  for (const change of [
    { offset: 0 }, { session: second }, { partitions: [] }, { manifestCount: 2 },
    { partitionCount: 16_385 }, { partitions: [[job, '18446744073709551616', terminalDigest]] },
    { partitions: [[second, '1', terminalDigest]] },
  ]) {
    assert.equal(await readAdmittedDirectV2FinalizationArtifacts(finalize, body, async offset =>
      offset === 0 ? pages(offset) : { ...pages(offset), ...change }, hash), undefined);
  }
});

test('acknowledgement projects exact published receipt bytes and skipped-note status', () => {
  const ack = projectDirectV2FinalAcknowledgement({ ...valid, terminalDigest: null }, {
    job, session, responseSha256: terminalDigest, responseBytes: '9007199254740993', skipped: true,
  });
  assert.equal(ack.response_byte_count, '9007199254740993');
  assert.equal(ack.response_sha256, terminalDigest);
  assert.equal(ack.message, 'Android export processed with skipped notes.');
  assert.equal(Object.hasOwn(ack, 'final_partition_sha256'), false);
});

test('the private adapter rejects malformed counts and surplus facts', async () => {
  const check = { kind: 'admission', finalize: valid, journal };
  for (const checks of [
    [], Array(65).fill(check), [{ ...check, destination: '/synthetic' }],
    [{ ...check, finalize: { ...valid, bytes: 3 } }],
    [{ ...check, journal: { ...journal, manifests: [{ artifact: job, bytes: '18446744073709551616' }] } }],
  ]) await assert.rejects(replayDirectV2Finalization(frame(checks)));
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V2_FINALIZATION_ORACLE;
if (oracle) {
  for (const { name, frame: input, expected } of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v2 finalization / ${name}`, async () => {
      assert.deepEqual(await replayDirectV2Finalization(input), expected);
    });
  }
}
