import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  DirectV2StatusRequestUnsupported,
  encodeDirectV2StatusRequest,
} from '../dist/protocol/direct-v2-status-request.js';

const fixture = JSON.parse(readFileSync(new URL('../../contracts/direct-protocol/v2/fixtures/interop.json', import.meta.url)));
const original = Buffer.from(fixture.status_request_envelope_json_base64, 'base64');
const requestedAt = JSON.parse(original).payload.requested_at;
const unavailable = {
  name: 'DirectV2StatusRequestUnsupported',
  message: 'Private Direct v2 status request is unavailable.',
};

test('encodes all bytes of the frozen Rust and Kotlin status envelope', async () => {
  assert.equal(original.length, 96);
  assert.equal(createHash('sha256').update(original).digest('hex'),
    'ab00220e64e9aa87308f2554897f46bf8d88ba84e3636e3be76529e2cb856ae9');
  const first = await encodeDirectV2StatusRequest(requestedAt);
  const second = await encodeDirectV2StatusRequest(requestedAt);
  assert.deepEqual(Buffer.from(first), original);
  assert.deepEqual(Buffer.from(second), original);
  assert.notEqual(first.buffer, second.buffer);
});

test('refuses inputs the private native clock adapter has not normalized', async () => {
  for (const value of [
    undefined, null, 20260724, new String(requestedAt), { requested_at: requestedAt },
    '2026-07-24T12:11:12+02:00', '2026-07-24T10:11:12.999999999Z',
    '2016-12-31T23:59:60Z', '0000-07-24T10:11:12Z', '2026-07-24t10:11:12z',
    requestedAt + '\n', requestedAt.replace('0', '０'), 'x'.repeat(1025),
  ]) {
    await assert.rejects(encodeDirectV2StatusRequest(value), unavailable);
  }
});

test('refuses impossible civil dates and clock values without echoing input', async () => {
  for (const value of [
    '2026-02-30T10:11:12Z', '2025-02-29T10:11:12Z', '2026-13-01T10:11:12Z',
    '2026-07-24T24:11:12Z', '2026-07-24T10:60:12Z',
  ]) {
    await assert.rejects(encodeDirectV2StatusRequest(value), error => {
      assert.ok(error instanceof DirectV2StatusRequestUnsupported);
      assert.equal(error.message, unavailable.message);
      assert.equal(Object.hasOwn(error, 'cause'), false);
      return true;
    });
  }
});
