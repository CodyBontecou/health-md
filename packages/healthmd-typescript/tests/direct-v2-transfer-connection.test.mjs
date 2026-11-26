import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  DirectV2TransferConnectionUnavailable,
  receiveDirectV2TransferConnection,
} from '../dist/protocol/direct-v2-transfer-connection.js';

const id = '11111111-2222-4333-8444-555555555555';
const request = Buffer.from(JSON.stringify({
  created_at: '2026-07-24T10:11:12Z', date_selection: { type: 'all_available' }, expires_at: '2026-07-31T10:11:12Z',
  job_id: id, product: { product_id: 'generated_files_v1', settings_policy: 'saved_device_settings' }, source_installation_id: id,
}));
const sha256 = async bytes => createHash('sha256').update(bytes).digest('hex');
const digest = await sha256(request);
const identity = { job_id: id, session_id: id };
const control = (type, payload) => ({ kind: 'control', bytes: Buffer.from(JSON.stringify({ type, payload, protocol_version: 2 })) });
const session = control('transfer_session', {
  ...identity, request_fingerprint: digest, partition_target_bytes: 67108864, created_at: '2026-07-24T10:11:12Z',
  peer_binding: { source_installation_id: id, destination_installation_id: id },
});
const accepted = control('export_accepted', {
  job_id: id, accepted_at: '2026-07-24T10:11:12Z', request_fingerprint: digest,
  product_id: 'generated_files_v1', peer_binding: { source_installation_id: id, destination_installation_id: id },
  resolved_range: { start_date: '2026-07-24', end_date: '2026-07-24', time_zone_id: 'UTC' },
});
const finalize = control('transfer_finalize', {
  ...identity, request_fingerprint: digest, total_partitions: 0, total_bytes: 0,
});
const confirmation = control('completion_confirmed', { job_id: id });
const ack = control('transfer_final_acknowledgement', {
  ...identity, accepted: true, total_partitions: 0, total_bytes: 0,
});

function given(frames, overrides = {}, awaitingPeerConfirmation = false) {
  const calls = [];
  const requests = [];
  const operation = name => async () => { calls.push(name); };
  const { send = operation('send'), ...rest } = overrides;
  const result = receiveDirectV2TransferConnection(request, {
    yieldToHost: async () => {},
    async receive() { return frames.shift(); },
    admitSession: operation('admit'),
    async readGeneratedPathPage() { throw Error('unexpected retained path request'); },
    storeManifest: operation('manifest'),
    prepare: operation('prepare'),
    append: operation('append'),
    commit: operation('commit'),
    sha256,
    async finalize() { calls.push('finalize'); return ack.bytes; },
    async send(bytes) {
      if (JSON.parse(Buffer.from(bytes)).type === 'export_request') requests.push(Buffer.from(bytes));
      else await send(bytes);
    },
    acceptExport: operation('accept'),
    recordRejection: operation('reject'),
    cancellationRequested: async () => false,
    cancelAcknowledged: operation('cancel'),
    recordProgress: operation('progress'),
    confirm: operation('confirm'),
    ...rest,
  }, awaitingPeerConfirmation);
  return { calls, result, requests };
}

test('dispatches confirmation only after native finalization and acknowledgement send', async () => {
  const { calls, result } = given([accepted, session, finalize, confirmation]);
  assert.equal(await result, 'confirmed');
  assert.deepEqual(calls, ['accept', 'admit', 'finalize', 'send', 'confirm']);
});

test('binds accepted exports before recording them and keeps repeated acceptance exact', async () => {
  const payload = JSON.parse(accepted.bytes).payload;
  const bound = (changes = {}) => ({
    ...control('export_accepted', { ...payload, settings_snapshot_sha256: digest, ...changes }),
    exportAcceptance: true,
  });
  const facts = {
    destination: id, startDay: 739821, endDay: 739821, zoneKnown: true, acceptedAtNanos: 0,
  };
  const valid = given([bound(), bound(), session, finalize, confirmation], {
    readExportAcceptance: async () => facts,
  });
  assert.equal(await valid.result, 'confirmed');
  assert.deepEqual(valid.calls, ['accept', 'accept', 'admit', 'finalize', 'send', 'confirm']);
  for (const [frame, observation] of [
    [bound(), { ...facts, destination: '22222222-2222-4333-8444-555555555555' }],
    [bound(), { ...facts, startDay: null }],
    [bound(), { ...facts, endDay: facts.startDay - 1 }],
    [bound(), { ...facts, zoneKnown: false }],
    [bound({ provider_id: 'health_connect' }), facts],
    [bound({ settings_snapshot_sha256: undefined }), facts],
  ]) {
    const refused = given([frame], { readExportAcceptance: async () => observation });
    await assert.rejects(refused.result, DirectV2TransferConnectionUnavailable);
    assert.deepEqual(refused.calls, []);
  }
  let reads = 0;
  const crossedReplay = given([bound(), bound()], {
    readExportAcceptance: async () => ({ ...facts, acceptedAtNanos: reads++ }),
  });
  await assert.rejects(crossedReplay.result, DirectV2TransferConnectionUnavailable);
  assert.deepEqual(crossedReplay.calls, ['accept']);
});

test('replays finalization through native before sending a second acknowledgement', async () => {
  const { calls, result } = given([accepted, session, finalize, finalize, confirmation]);
  assert.equal(await result, 'confirmed');
  assert.deepEqual(calls, ['accept', 'admit', 'finalize', 'send', 'finalize', 'send', 'confirm']);
});

test('compares the held inventory before every native publication or finalization replay', async () => {
  const held = { ...finalize, finalizationInventory: true };
  const inventory = {
    job: id, session: id, offset: 0, partitionCount: 0, manifestCount: 1,
    partitions: [], manifests: [[id, '0']],
  };
  for (const matches of [true, false]) {
    const { calls, result } = given([accepted, session, held, held, confirmation], {
      async readFinalizationInventoryPage(offset) {
        calls.push('inventory');
        assert.equal(offset, 0);
        return matches || calls.filter(call => call === 'inventory').length === 1
          ? inventory : { ...inventory, manifests: [[id, '1']] };
      },
    });
    const first = ['accept', 'admit', 'inventory', 'finalize', 'send', 'inventory'];
    if (matches) {
      assert.equal(await result, 'confirmed');
      assert.deepEqual(calls, [...first, 'finalize', 'send', 'confirm']);
    } else {
      await assert.rejects(result, DirectV2TransferConnectionUnavailable);
      assert.deepEqual(calls, first);
    }
  }
});

test('reconciles a retained native commit with confirmation only', async () => {
  const resumed = given([confirmation], {}, true);
  assert.equal(await resumed.result, 'confirmed');
  assert.deepEqual(resumed.calls, ['confirm']);
  for (const [frame, retained] of [
    [confirmation, false],
    [control('completion_confirmed', { job_id: '22222222-2222-4333-8444-555555555555' }), true],
    [control('cancel_acknowledged', { job_id: id }), true],
  ]) {
    const refused = given([frame], {}, retained);
    await assert.rejects(refused.result, DirectV2TransferConnectionUnavailable);
    assert.deepEqual(refused.calls, []);
  }
});

test('a retained commit can be cancelled by a bound acknowledgement after sending cancel', async () => {
  const { calls, result } = given([control('cancel_acknowledged', { job_id: id })], {
    cancellationRequested: async () => true,
  }, true);
  assert.equal(await result, 'cancelled');
  assert.deepEqual(calls, ['send', 'cancel']);
});

test('requires terminal state, stable counters and the verified receipt before reporting completion', async () => {
  const receipt = { bytes: '11', sha256: digest };
  const observation = {
    job: id, before: ['awaiting_peer_acknowledgement', '0', '0'], after: ['completed', '0', '0'],
    receiptPreserved: true, outcome: 'confirmed', receipt, verified: receipt,
  };
  const reply = exportTerminal => ({ exportTerminal });
  const confirmWith = exportTerminal => ({ confirm: async () => reply(exportTerminal) });
  const reopened = given([confirmation], confirmWith(observation), true);
  assert.equal(await reopened.result, 'confirmed');
  for (const change of [
    { verified: { ...receipt, bytes: '12' } }, { after: ['completed', '1', '0'] },
    { outcome: 'failed' }, { receiptPreserved: false }, { before: ['preparing', '0', '0'] },
  ]) {
    const crossed = given([confirmation], confirmWith({ ...observation, ...change }), true);
    await assert.rejects(crossed.result, DirectV2TransferConnectionUnavailable);
  }

  const sentAck = control('transfer_final_acknowledgement', {
    ...identity, accepted: true, total_partitions: 0, total_bytes: 0, response_byte_count: 12, response_sha256: digest,
  });
  const changedReceipt = given([accepted, session, finalize, confirmation], {
    ...confirmWith(observation), finalize: async () => sentAck.bytes,
  });
  await assert.rejects(changedReceipt.result, DirectV2TransferConnectionUnavailable);
});

test('reports a native confirmed cancel without clearing an already published receipt', async () => {
  const receipt = { bytes: '11', sha256: digest };
  const observation = {
    job: id, before: ['awaiting_peer_acknowledgement', '1', '10'], after: ['cancelled', '1', '10'],
    receiptPreserved: true, outcome: 'cancelled', receipt, verified: null,
  };
  const cancelled = given([control('cancel_acknowledged', { job_id: id })], {
    cancellationRequested: async () => true,
    cancelAcknowledged: async () => ({ exportTerminal: observation }),
  }, true);
  assert.equal(await cancelled.result, 'cancelled');
  const crossed = given([control('cancel_acknowledged', { job_id: id })], {
    cancellationRequested: async () => true,
    cancelAcknowledged: async () => ({ exportTerminal: { ...observation, receiptPreserved: false } }),
  }, true);
  await assert.rejects(crossed.result, DirectV2TransferConnectionUnavailable);
});

test('generated declarations refuse unsafe paths, aliases and changed replays before the native callback', async () => {
  const second = '22222222-2222-4333-8444-555555555555';
  const manifest = (artifact_id, relative_path) => control('artifact_manifest', {
    job_id: id, artifact_id, kind: 'generated_file', schema: { id: 'healthmd.generated-files', major: 1 },
    media_type: 'text/markdown', byte_count: 1, sha256: 'a'.repeat(64), relative_path, write_mode: 'append',
  });
  const first = manifest(id, 'Café.md');
  const acceptedPaths = given([accepted, session, first, first, manifest(second, 'other.md')]);
  assert.equal(await acceptedPaths.result, 'disconnected');
  assert.deepEqual(acceptedPaths.calls, ['accept', 'admit', 'manifest', 'manifest', 'manifest']);
  for (const [initial, denied] of [
    [first, manifest(second, 'CAFE\u0301.md')],
    [manifest(id, 'folder'), manifest(second, 'FOLDER/nested.md')],
    [manifest(id, 'folder/nested.md'), manifest(second, 'FOLDER')],
    [first, manifest(id, 'other.md')],
    [first, manifest(second, '../private.md')],
    [first, manifest(second, 'COM¹.json')],
  ]) {
    const rejected = given([accepted, session, initial, denied]);
    await assert.rejects(rejected.result, DirectV2TransferConnectionUnavailable);
    assert.deepEqual(rejected.calls, ['accept', 'admit', 'manifest']);
  }
});

test('reconnect checks a new declaration against all retained generated paths', async () => {
  const makeId = value => `12345678-1234-4234-8234-${value.toString(16).padStart(12, '0')}`;
  const original = [makeId(40), 'Café.md'];
  const offsets = [];
  const ports = {
    async admitSession() { return true; },
    async readGeneratedPathPage(offset) {
      offsets.push(offset);
      if (offset === 0) return Array.from({ length: 32 }, (_, i) => [makeId(i), `retained/${i}.md`]);
      assert.equal(offset, 32);
      return [original];
    },
  };
  const manifest = (artifact_id, relative_path) => control('artifact_manifest', {
    job_id: id, artifact_id, kind: 'generated_file', schema: { id: 'healthmd.generated-files', major: 1 },
    media_type: 'text/markdown', byte_count: 1, sha256: 'a'.repeat(64), relative_path, write_mode: 'append',
  });
  const crossed = given([accepted, session, manifest(makeId(41), 'CAFE\u0301.MD')], ports);
  await assert.rejects(crossed.result, DirectV2TransferConnectionUnavailable);
  assert.deepEqual(crossed.calls, ['accept']);
  assert.deepEqual(offsets.splice(0), [0, 32]);

  const replay = given([accepted, session, manifest(...original), manifest(makeId(41), 'new.md')], ports);
  assert.equal(await replay.result, 'disconnected');
  assert.deepEqual(replay.calls, ['accept', 'manifest', 'manifest']);
  assert.deepEqual(offsets.splice(0), [0, 32]);

  for (const paths of [null, [original, original], [[makeId(41), '../bad.md']], Array(33).fill(original)]) {
    const invalid = given([accepted, session, manifest(...original)], {
      ...ports, async readGeneratedPathPage() { return paths; },
    });
    await assert.rejects(invalid.result, DirectV2TransferConnectionUnavailable);
    assert.deepEqual(invalid.calls, ['accept']);
  }
});

test('EOF after a final acknowledgement leaves peer confirmation to the next connection', async () => {
  const { calls, result } = given([accepted, session, finalize]);
  assert.equal(await result, 'disconnected');
  assert.deepEqual(calls, ['accept', 'admit', 'finalize', 'send']);
});

test('refuses crossed frame order and never confirms after a send failure', async () => {
  for (const frames of [[finalize], [session, session], [session, confirmation], [session, { kind: 'chunk', bytes: new Uint8Array() }]]) {
    const { calls, result } = given(frames);
    await assert.rejects(result, DirectV2TransferConnectionUnavailable);
    assert.ok(calls.length <= 1);
  }
  const failed = given([accepted, session, finalize, confirmation], {
    async send() { throw Error('private transport diagnostic'); },
  });
  await assert.rejects(failed.result, { message: 'Private Direct v2 transfer connection is unavailable.' });
  assert.deepEqual(failed.calls, ['accept', 'admit', 'finalize']);
});

test('sends the exact request, answers keepalive and handles an unbound native rejection', async () => {
  const sent = [];
  const rejection = { code: 'unsupported_provider', phase: 'preparing', retryable: false,
    public_message: 'Synthetic unavailable.', details: {} };
  const { calls, result, requests } = given([control('ping', {}), control('export_rejected', rejection)], {
    async send(bytes) { sent.push(Buffer.from(bytes).toString()); },
  });
  assert.equal(await result, 'rejected');
  assert.deepEqual(calls, ['reject']);
  assert.deepEqual(sent, ['{"payload":{},"protocol_version":2,"type":"pong"}']);
  assert.equal(requests[0].toString(), `{"payload":${request},"protocol_version":2,"type":"export_request"}`);

  const crossed = given([control('export_rejected', { ...rejection, job_id: '22222222-2222-4333-8444-555555555555' })]);
  await assert.rejects(crossed.result, DirectV2TransferConnectionUnavailable);
  assert.deepEqual(crossed.calls, []);
  const wrongFingerprint = given([control('export_accepted', {
    ...JSON.parse(accepted.bytes).payload, request_fingerprint: 'b'.repeat(64),
  })]);
  await assert.rejects(wrongFingerprint.result, DirectV2TransferConnectionUnavailable);
  assert.deepEqual(wrongFingerprint.calls, []);
  const late = given([accepted, session, finalize, control('export_rejected', rejection)]);
  await assert.rejects(late.result, DirectV2TransferConnectionUnavailable);
  assert.deepEqual(late.calls, ['accept', 'admit', 'finalize', 'send']);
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

test('checks native progress without advancing partition count and checks sanitized rejection', async () => {
  const progress = control('export_progress', {
    job_id: id, phase: 'transferring', total_units: 2, completed_units: 1, committed_bytes: 13, message: 'Synthetic.',
  });
  const before = ['transferring', '1', '10'];
  const after = ['transferring', '1', '13'];
  const native = (next = after) => async () => ({ exportControl: { job: id, before, after: next } });
  const valid = given([progress], { recordProgress: native() });
  assert.equal(await valid.result, 'disconnected');
  for (const wrong of [['completed', '1', '13'], ['transferring', '2', '13'], ['transferring', '1', '10']]) {
    await assert.rejects(given([progress], { recordProgress: native(wrong) }).result, DirectV2TransferConnectionUnavailable);
  }

  for (const code of ['cancelled', 'internal_failure']) {
    const rejected = control('export_rejected', {
      job_id: id, code, phase: 'transferring', retryable: true, public_message: 'Synthetic.', details: {},
    });
    const failure = { job: id, code, phase: 'transferring', retryable: true, sanitized: true };
    const rejectedAfter = [code === 'cancelled' ? 'cancelled' : 'failed', '1', '10'];
    const observation = { job: id, before, after: rejectedAfter, failure };
    const call = (exportControl) => ({ recordRejection: async () => ({ exportControl }) });
    assert.equal(await given([rejected], call(observation)).result, code === 'cancelled' ? 'cancelled' : 'rejected');
    for (const wrong of [
      { before: ['completed', '1', '10'] },
      { after: [rejectedAfter[0], '1', '9'] },
      { failure: { ...failure, sanitized: false } },
      { failure: { ...failure, retryable: false } },
    ]) {
      await assert.rejects(given([rejected], call({ ...observation, ...wrong })).result, DirectV2TransferConnectionUnavailable);
    }
  }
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
