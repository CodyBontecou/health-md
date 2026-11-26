import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { admitsDirectV2Destination, writeDirectV2DestinationIdentity } from '../dist/operations/direct-v2-destination-identity.js';
import { replayDirectV2DestinationIdentity } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const frame = checks => ({ version: 1, role: 'direct_v2_destination_identity_compare', checks });
const identity = { platform: 'unix', canonicalPath: '/synthetic/é', device: '9007199254740993', inode: '18446744073709551615' };
const native = '{"canonical_path":"/synthetic/é","device":9007199254740993,"inode":18446744073709551615}';
const sha = createHash('sha256').update(native).digest('hex');
const check = {
  phase: 'retained_manifest',
  observation: { kind: 'opened', identity, expectedSha256: sha },
};

test('directory identity preserves exact integer bytes and emits the retained stage decision', async () => {
  const chunks = [];
  await writeDirectV2DestinationIdentity(identity, { async write(bytes) { chunks.push(bytes); } }, async () => {});
  assert.equal(Buffer.concat(chunks).toString('utf8'), native);
  assert.deepEqual(await replayDirectV2DestinationIdentity(frame([check])), { actions: [{ action: 'reuse_stage', sha256: sha }] });
});

test('the private role refuses unsafe scalar forms and mixed native identity shapes', async () => {
  for (const candidate of [
    { ...identity, inode: '18446744073709551616' }, { ...identity, inode: '01' },
    { ...identity, inode: 1 }, { ...identity, canonicalPath: '\ud800' },
    { ...identity, fileIndex: '3' },
    { platform: 'windows', canonicalPath: 'C:\\Synthetic', volumeSerialNumber: '4294967296', fileIndex: '1' },
  ]) {
    await assert.rejects(replayDirectV2DestinationIdentity(frame([
      { ...check, observation: { ...check.observation, identity: candidate } },
    ])));
  }
  await assert.rejects(replayDirectV2DestinationIdentity(frame(Array(65).fill(check))));
});

test('live destination admission binds the operation and both digests to the original request', () => {
  const opened = { phase: 'fresh_manifest', expectedSha256: sha, observedSha256: sha };
  assert.equal(admitsDirectV2Destination('manifest', sha, opened), true);
  assert.equal(admitsDirectV2Destination('manifest', sha, { ...opened, phase: 'retained_manifest' }), true);
  assert.equal(admitsDirectV2Destination('finalize', sha, { ...opened, phase: 'finalize' }), true);
  for (const crossed of [
    { phase: 'finalize' }, { observedSha256: '0'.repeat(64) }, { expectedSha256: '0'.repeat(64) },
    { expectedSha256: '0'.repeat(64), observedSha256: '0'.repeat(64) },
    { canonicalPath: '/synthetic' },
  ]) assert.equal(admitsDirectV2Destination('manifest', sha, { ...opened, ...crossed }), false);
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V2_DESTINATION_IDENTITY_ORACLE;
if (oracle) {
  test('the private destination planner matches the locked Rust canonical digest matrix', async () => {
    const { frame: input, expected } = JSON.parse(readFileSync(oracle, 'utf8'));
    assert.equal(input.checks.length, 21);
    assert.deepEqual(await replayDirectV2DestinationIdentity(input), expected);
  });
}
