import assert from 'node:assert/strict';
import test from 'node:test';
import { planAndroidV2Recovery } from '../dist/operations/android-v2-recovery.js';

test('preserves the native distinction between cache, reconnect, and final reconciliation', () => {
  assert.equal(planAndroidV2Recovery('completed'), 'cached');
  assert.equal(planAndroidV2Recovery('awaiting_peer_acknowledgement'), 'reconcile');
  for (const state of ['queued', 'connecting', 'sent', 'accepted', 'preparing', 'transferring', 'paused']) {
    assert.equal(planAndroidV2Recovery(state), 'connect');
  }
  for (const state of ['failed', 'cancelled', 'cancellation_pending']) {
    assert.equal(planAndroidV2Recovery(state), 'blocked');
  }
});

test('refuses missing and unknown state without guessing a route', () => {
  for (const state of [null, undefined, {}, ['paused'], 'complete', '']) {
    assert.throws(() => planAndroidV2Recovery(state), { message: 'Unknown native Android v2 job state.' });
  }
});
