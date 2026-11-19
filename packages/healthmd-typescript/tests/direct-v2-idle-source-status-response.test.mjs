import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  DirectV2IdleSourceStatusResponseUnsupported,
  encodeDirectV2IdleSourceStatusResponse as encode,
} from '../dist/protocol/direct-v2-idle-source-status-response.js';

const unavailable = {
  name: 'DirectV2IdleSourceStatusResponseUnsupported',
  message: 'Private Direct v2 idle source status response is unavailable.',
};

const captures = [
  [true, 'available', 354, '0b702cdad0c68b732523a92ada44ecd797f5511099dae02449f5832042af17d9'],
  [false, 'locked', 355, '3096f54fd3dab6e2c55680076eed2f5555b0119baa6aee47126ff5a9ee7ace26'],
];

for (const [available, label, size, digest] of captures) {
  test(`encodes every byte of the frozen native idle ${label} frame`, async () => {
    const golden = readFileSync(new URL(`./fixtures/direct-v2-idle-source-status-${label}-native-v1.json`, import.meta.url));
    assert.equal(golden.length, size);
    assert.equal(createHash('sha256').update(golden).digest('hex'), digest);

    const [first, second] = await Promise.all([encode(available), encode(available)]);
    assert.deepEqual(Buffer.from(first), golden);
    assert.deepEqual(Buffer.from(second), golden);
    assert.notEqual(first.buffer, second.buffer);
    const { payload } = JSON.parse(Buffer.from(first));
    assert.equal(payload.protected_data_available, available);
    assert.equal(payload.export_in_progress, false);
    assert.equal(Object.hasOwn(payload, 'active_job_id'), false);
    assert.equal(Object.hasOwn(payload, 'message'), false);
  });
}

test('refuses non-boolean values and wrong arity without reading or coercing objects', async () => {
  let reads = 0;
  const trap = () => { reads += 1; throw new Error('foreign status'); };
  const rejected = [
    [], [undefined], [true, undefined], [false, {}], [null], [0], [1], ['true'], ['false'],
    [new Boolean(false)], [Symbol('status')], [() => true], [[false]], [{}],
    [{ get protected_data_available() { return trap(); }, valueOf: trap }],
    [new Proxy({}, { get: trap, getPrototypeOf: trap, ownKeys: trap })],
  ];
  for (const args of rejected) {
    await assert.rejects(encode(...args), error => {
      assert.ok(error instanceof DirectV2IdleSourceStatusResponseUnsupported);
      assert.equal(error.name, unavailable.name);
      assert.equal(error.message, unavailable.message);
      assert.equal(Object.hasOwn(error, 'cause'), false);
      return true;
    });
  }
  assert.equal(reads, 0);
});
