import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decodeDirectBinaryChunk, encodeDirectBinaryChunk } from '../dist/protocol/direct-transfer-binary-frame.js';

const swift = JSON.parse(readFileSync(new URL('../../contracts/direct-protocol/v1/fixtures/swift-reference.json', import.meta.url)));
const fixture = Buffer.from(swift.binary_frame_base64, 'base64');
const sha256 = async payload => createHash('sha256').update(payload).digest('hex');
const transferId = '11111111-2222-4333-8444-555555555555';

test('reads and re-encodes the exact deployed Swift frame', async () => {
  const decoded = await decodeDirectBinaryChunk(fixture, sha256);
  assert.equal(decoded.transferId, transferId);
  assert.equal(decoded.sequence, 1);
  assert.deepEqual(Buffer.from(decoded.payload), Buffer.alloc(32, 0xab));
  assert.equal(decoded.sha256, await sha256(decoded.payload));
  assert.deepEqual(Buffer.from(await encodeDirectBinaryChunk(decoded, sha256)), fixture);
});

test('preserves the shared unsigned sequence bound, Android signed bound and empty payload', async () => {
  for (const [sequence, payload] of [
    [1, new Uint8Array()],
    [0x7fff_ffff, Buffer.alloc(512 * 1024, 0xab)],
    [0xffff_ffff, Uint8Array.of(0xff, 0, 0x80)],
  ]) {
    const digest = await sha256(payload);
    const frame = await encodeDirectBinaryChunk({ transferId, sequence, payload, sha256: digest }, sha256);
    const decoded = await decodeDirectBinaryChunk(frame, sha256);
    assert.equal(frame.length, 66 + payload.length);
    assert.equal(decoded.sequence, sequence);
    assert.deepEqual(Buffer.from(decoded.payload), Buffer.from(payload));
    if (sequence === 0x7fff_ffff) {
      assert.equal(await sha256(frame), '93452878b6f9d94c4030cb45f398217345c0b35208e8590564dfa430fadfd7f2');
    }
  }
});

test('refuses malformed layout before hashing and refuses corrupted payload bytes', async () => {
  let hashes = 0;
  const observedHash = async bytes => {
    hashes++;
    return sha256(bytes);
  };
  const changed = (index, value) => Buffer.from(fixture).fill(value, index, index + 1);
  for (const [input, reason] of [
    [fixture.subarray(0, 65), 'invalid_frame'],
    [changed(0, 0), 'invalid_frame'],
    [changed(9, 2), 'unsupported_version'],
    [changed(29, 0), 'invalid_frame'],
    [changed(33, 31), 'invalid_frame'],
    [new Uint8Array(66 + 512 * 1024 + 1), 'too_large'],
  ]) {
    await assert.rejects(decodeDirectBinaryChunk(input, observedHash), { reason });
  }
  assert.equal(hashes, 0);
  await assert.rejects(decodeDirectBinaryChunk(changed(66, 0), observedHash), { reason: 'invalid_chunk' });
  assert.equal(hashes, 1);
});

test('snapshots caller and hash port bytes and rejects invalid outbound metadata', async () => {
  const callerFrame = Buffer.from(fixture);
  const decoded = await decodeDirectBinaryChunk(callerFrame, async owned => {
    callerFrame.fill(0);
    const digest = await sha256(owned);
    owned.fill(0);
    return digest;
  });
  const frame = await encodeDirectBinaryChunk(decoded, async owned => {
    decoded.payload.fill(0);
    const digest = await sha256(owned);
    owned.fill(0);
    return digest;
  });
  assert.deepEqual(Buffer.from(frame), fixture);
  const original = await decodeDirectBinaryChunk(fixture, sha256);
  for (const overrides of [{ sequence: 0 }, { sequence: 2 ** 32 }, { sequence: 1.2 }, { transferId: 'invalid' }, { sha256: 'A'.repeat(64) }]) {
    await assert.rejects(encodeDirectBinaryChunk({ ...original, ...overrides }, sha256), { reason: 'invalid_chunk' });
  }
  await assert.rejects(encodeDirectBinaryChunk({ ...original, sha256: '0'.repeat(64) }, sha256), { reason: 'invalid_chunk' });
  await assert.rejects(encodeDirectBinaryChunk({ ...original, payload: Buffer.alloc(512 * 1024 + 1) }, sha256), { reason: 'too_large' });
  await assert.rejects(encodeDirectBinaryChunk(original, async () => { throw Error('private hash error'); }), {
    reason: 'hash_unavailable',
    message: 'Private Direct binary transfer frame is unavailable.',
  });
});
