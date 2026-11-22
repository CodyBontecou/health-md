import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DirectV2TransferConnectionUnavailable,
  receiveDirectV2TransferConnection,
} from '../dist/protocol/direct-v2-transfer-connection.js';

const id = '11111111-2222-4333-8444-555555555555';
const digest = 'a'.repeat(64);
const identity = { job_id: id, session_id: id };
const control = (type, payload) => ({ kind: 'control', bytes: Buffer.from(JSON.stringify({ type, payload, protocol_version: 2 })) });
const session = control('transfer_session', {
  ...identity, request_fingerprint: digest, partition_target_bytes: 67108864, created_at: '2026-07-24T10:11:12Z',
  peer_binding: { source_installation_id: id, destination_installation_id: id },
});
const finalize = control('transfer_finalize', {
  ...identity, request_fingerprint: digest, total_partitions: 0, total_bytes: 0,
});
const confirmation = control('completion_confirmed', { job_id: id });
const ack = control('transfer_final_acknowledgement', {
  ...identity, accepted: true, total_partitions: 0, total_bytes: 0,
});

function given(frames, overrides = {}) {
  const calls = [];
  const operation = name => async () => { calls.push(name); };
  const result = receiveDirectV2TransferConnection({
    yieldToHost: async () => {},
    async receive() { return frames.shift(); },
    admitSession: operation('admit'),
    storeManifest: operation('manifest'),
    prepare: operation('prepare'),
    append: operation('append'),
    commit: operation('commit'),
    sha256: operation('hash'),
    async finalize() { calls.push('finalize'); return ack.bytes; },
    send: operation('send'),
    confirm: operation('confirm'),
    ...overrides,
  });
  return { calls, result };
}

test('dispatches confirmation only after native finalization and acknowledgement send', async () => {
  const { calls, result } = given([session, finalize, confirmation]);
  assert.equal(await result, 'confirmed');
  assert.deepEqual(calls, ['admit', 'finalize', 'send', 'confirm']);
});

test('EOF after a final acknowledgement leaves peer confirmation to the next connection', async () => {
  const { calls, result } = given([session, finalize]);
  assert.equal(await result, 'disconnected');
  assert.deepEqual(calls, ['admit', 'finalize', 'send']);
});

test('refuses crossed frame order and never confirms after a send failure', async () => {
  for (const frames of [[finalize], [session, session], [session, confirmation], [session, { kind: 'chunk', bytes: new Uint8Array() }]]) {
    const { calls, result } = given(frames);
    await assert.rejects(result, DirectV2TransferConnectionUnavailable);
    assert.ok(calls.length <= 1);
  }
  const failed = given([session, finalize, confirmation], {
    async send() { throw Error('private transport diagnostic'); },
  });
  await assert.rejects(failed.result, { message: 'Private Direct v2 transfer connection is unavailable.' });
  assert.deepEqual(failed.calls, ['admit', 'finalize']);
});
