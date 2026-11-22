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
  const result = receiveDirectV2TransferConnection(id, {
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
    cancellationRequested: async () => false,
    cancelAcknowledged: operation('cancel'),
    recordProgress: operation('progress'),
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

test('polls again after a native idle read and cancels only after the bound acknowledgement', async () => {
  let polls = 0;
  const acknowledgement = control('cancel_acknowledged', { job_id: id });
  const progress = control('export_progress', {
    job_id: id, phase: 'reading', total_units: 2, completed_units: 1, committed_bytes: 0, message: 'Synthetic progress.',
  });
  const sent = [];
  const { calls, result } = given([progress, { kind: 'idle' }, acknowledgement], {
    async cancellationRequested() { return ++polls === 3; },
    async send(bytes) { sent.push(Buffer.from(bytes).toString()); },
  });
  assert.equal(await result, 'cancelled');
  assert.deepEqual(sent, [`{"payload":{"job_id":"${id}"},"protocol_version":2,"type":"cancel"}`]);
  assert.deepEqual(calls, ['progress', 'cancel']);
});

test('rejects unsolicited, crossed and malformed progress or cancellation without a durable transition', async () => {
  for (const [frame, requested] of [
    [control('cancel_acknowledged', { job_id: id }), false],
    [control('cancel_acknowledged', { job_id: '22222222-2222-4333-8444-555555555555' }), true],
    ...[{ completed_units: 2 }, { committed_bytes: 64 * 1024 ** 3 + 1 }, { message: 'x\n' }, { message: '🧪'.repeat(129) }]
      .map(change => [control('export_progress', {
        job_id: id, phase: 'reading', total_units: 1, completed_units: 1, committed_bytes: 0, message: 'Synthetic.',
        ...change,
      }), false]),
  ]) {
    const { calls, result } = given([frame], { cancellationRequested: async () => requested });
    await assert.rejects(result, DirectV2TransferConnectionUnavailable);
    assert.deepEqual(calls, requested ? ['send'] : []);
  }
  const disconnected = given([], { cancellationRequested: async () => true });
  assert.equal(await disconnected.result, 'disconnected');
  assert.deepEqual(disconnected.calls, ['send']);
});
