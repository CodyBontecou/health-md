import assert from 'node:assert/strict';
import test from 'node:test';
import { planDirectRecovery } from '../dist/operations/direct-recovery.js';

test('preserves the native distinction between cache, reconnect, and final reconciliation', () => {
  assert.equal(planDirectRecovery('completed'), 'cached');
  assert.equal(planDirectRecovery('awaiting_peer_acknowledgement'), 'reconcile');
  for (const state of ['queued', 'connecting', 'sent', 'accepted', 'preparing', 'transferring', 'paused']) {
    assert.equal(planDirectRecovery(state), 'connect');
  }
  for (const state of ['failed', 'cancelled', 'cancellation_pending']) {
    assert.equal(planDirectRecovery(state), 'blocked');
  }
});

test('refuses missing and unknown state without guessing a route', () => {
  for (const state of [null, undefined, {}, ['paused'], 'complete', '']) {
    assert.throws(() => planDirectRecovery(state), { message: 'Unknown native Direct job state.' });
  }
});
