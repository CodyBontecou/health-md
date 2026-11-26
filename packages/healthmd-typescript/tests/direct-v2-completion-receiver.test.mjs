import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDirectV2CompletionReceiver,
  DirectV2CompletionUnavailable,
} from '../dist/protocol/direct-v2-completion-receiver.js';

const id = '11111111-2222-4333-8444-555555555555';
const other = '12345678-2222-4333-8444-555555555555';
const digest = 'a'.repeat(64);
const control = (type, payload) => Buffer.from(JSON.stringify({ type, protocol_version: 2, payload }));
const identity = { job_id: id, session_id: id };
const session = control('transfer_session', {
  ...identity, request_fingerprint: digest, partition_target_bytes: 67108864, created_at: '2026-07-24T10:11:12Z',
  peer_binding: { source_installation_id: id, destination_installation_id: other },
});
const frontier = { total_partitions: 1, total_bytes: 129, final_partition_sha256: digest };
const finalize = (overrides = {}) => control('transfer_finalize', { ...identity, request_fingerprint: digest, ...frontier, ...overrides });
const ack = (overrides = {}) => control('transfer_final_acknowledgement', {
  ...identity, accepted: true, ...frontier, response_byte_count: 129, response_sha256: digest, ...overrides,
});
const confirmation = control('completion_confirmed', { job_id: id });

async function given(overrides = {}) {
  const calls = [];
  const receiver = await createDirectV2CompletionReceiver(session, {
    yieldToHost: async () => {},
    async finalize(bytes) { calls.push(JSON.parse(Buffer.from(bytes))); return ack(); },
    async confirm(bytes) { calls.push(JSON.parse(Buffer.from(bytes))); },
    ...overrides,
  });
  return { receiver, calls };
}

test('echoes only the admitted native final acknowledgement and accepts confirmation after it', async () => {
  const { receiver, calls } = await given();
  const acknowledgement = JSON.parse(Buffer.from(await receiver.finalize(finalize())));
  assert.deepEqual(acknowledgement, JSON.parse(ack()));
  await receiver.confirm(confirmation);
  assert.deepEqual(calls.map(call => call.type), ['transfer_finalize', 'completion_confirmed']);
  await assert.rejects(receiver.confirm(confirmation), DirectV2CompletionUnavailable);
  assert.equal(calls.length, 2);
});

test('refuses early confirmation and mismatched job, session or request bindings before native calls', async () => {
  for (const input of [
    finalize({ job_id: other }),
    finalize({ session_id: other }),
    finalize({ request_fingerprint: 'b'.repeat(64) }),
  ]) {
    const { receiver, calls } = await given();
    await assert.rejects(receiver.finalize(input), DirectV2CompletionUnavailable);
    assert.deepEqual(calls, []);
  }
  const early = await given();
  await assert.rejects(early.receiver.confirm(confirmation), DirectV2CompletionUnavailable);
  assert.deepEqual(early.calls, []);

  const crossed = await given();
  await crossed.receiver.finalize(finalize());
  await assert.rejects(crossed.receiver.confirm(control('completion_confirmed', { job_id: other })), DirectV2CompletionUnavailable);
  assert.equal(crossed.calls.length, 1);
});

test('rejects negative and inconsistent native acknowledgements without advancing confirmation', async () => {
  for (const changed of [
    { accepted: false }, { job_id: other }, { session_id: other }, { total_partitions: 2 },
    { total_bytes: 130 }, { final_partition_sha256: 'b'.repeat(64) },
  ]) {
    const { receiver, calls } = await given({ finalize: async () => ack(changed) });
    await assert.rejects(receiver.finalize(finalize()), DirectV2CompletionUnavailable);
    await assert.rejects(receiver.confirm(confirmation), DirectV2CompletionUnavailable);
    assert.deepEqual(calls, []);
  }
});

test('binds the exact published response count, digest and skipped-note message', async () => {
  const message = 'Android export processed with skipped notes.';
  const count = '9007199254740993';
  const acknowledgement = Buffer.from(ack({ message }).toString().replace(
    '"response_byte_count":129', `"response_byte_count":${count}`,
  ));
  const published = { job: id, session: id, responseBytes: count, responseSha256: digest, skipped: true };
  const bound = await given({ finalize: async () => ({ acknowledgement, publishedFinalization: published }) });
  assert.match(Buffer.from(await bound.receiver.finalize(finalize())).toString(), /"response_byte_count":9007199254740993/);
  await bound.receiver.confirm(confirmation);

  for (const fact of [
    { ...published, responseBytes: '9007199254740992' },
    { ...published, responseSha256: 'b'.repeat(64) },
    { ...published, skipped: false },
    { ...published, session: other },
    { ...published, responseBytes: 129 },
    null,
  ]) {
    const { receiver, calls } = await given({ finalize: async () => ({ acknowledgement, publishedFinalization: fact }) });
    await assert.rejects(receiver.finalize(finalize()), DirectV2CompletionUnavailable);
    await assert.rejects(receiver.confirm(confirmation), DirectV2CompletionUnavailable);
    assert.deepEqual(calls, []);
  }
});

test('suppresses late native acknowledgements after close and can replay through a fresh receiver', async () => {
  let resolve;
  let entered;
  const pending = new Promise(callback => { resolve = callback; });
  const called = new Promise(callback => { entered = callback; });
  const held = await given({ async finalize() { entered(); return pending; } });
  const receipt = held.receiver.finalize(finalize());
  await called;
  await assert.rejects(held.receiver.confirm(confirmation), DirectV2CompletionUnavailable);
  held.receiver.close();
  resolve(ack());
  await assert.rejects(receipt, DirectV2CompletionUnavailable);

  const reopened = await given();
  assert.deepEqual(JSON.parse(Buffer.from(await reopened.receiver.finalize(finalize()))), JSON.parse(ack()));
  await reopened.receiver.confirm(confirmation);
});
