import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { encodeDirectBinaryChunk } from '../dist/protocol/direct-transfer-binary-frame.js';
import { createDirectV2PartitionReceiver, DirectV2PartitionUnavailable } from '../dist/protocol/direct-v2-partition-receiver.js';

const id = '11111111-2222-4333-8444-555555555555';
const otherId = '12345678-2222-4333-8444-555555555555';
const data = Buffer.from('synthetic opaque partition');
const sha256 = async bytes => createHash('sha256').update(bytes).digest('hex');
const hash = await sha256(data);
const index = '9007199254740993';
const identity = { job_id: id, session_id: id, transfer_id: id, partition_sha256: hash };
const session = { job_id: id, session_id: id, request_fingerprint: hash, created_at: '2026-07-24T10:11:12Z',
  partition_target_bytes: 67108864, peer_binding: { source_installation_id: id, destination_installation_id: otherId } };
const descriptor = { artifact_id: id, artifact_offset: 0, byte_count: data.length, chunk_count: 1, sha256: hash, transfer_id: id };
const control = (type, payload) => Buffer.from(`{"type":"${type}","protocol_version":2,"payload":${payload}}`);
const offer = (overrides = {}) => control('transfer_open', `{"partition":{"index":${index},${JSON.stringify({ ...descriptor, ...overrides }).slice(1)},"session":${JSON.stringify(session)}}`);
const open = offer();
const complete = (overrides = {}) => control('transfer_partition_complete', `{"partition_index":${index},${JSON.stringify({ ...identity, ...overrides }).slice(1)}`);
const binary = (overrides = {}) => encodeDirectBinaryChunk({ transferId: id, sequence: 1, sha256: hash, payload: data, ...overrides }, sha256);
const given = (overrides = {}) => {
  const calls = [];
  const receiver = createDirectV2PartitionReceiver({
    sha256, yieldToHost: async () => {},
    async prepare(bytes) { calls.push(['prepare', Buffer.from(bytes)]); return 'needed'; },
    async append(bytes) { calls.push(['append', Buffer.from(bytes)]); },
    async commit(bytes) { calls.push(['commit', Buffer.from(bytes)]); },
    ...overrides,
  });
  return { receiver, calls };
};
const reply = bytes => JSON.parse(Buffer.from(bytes));

test('composes an open, verified binary chunk and native commit with exact acknowledgements', async () => {
  const { receiver, calls } = given();
  const disposition = Buffer.from(await receiver.open(open));
  assert.match(disposition.toString(), new RegExp(`"partition_index":${index}`));
  assert.equal(reply(disposition).payload.disposition, 'needed');
  const frame = await binary();
  const acknowledged = reply(await receiver.chunk(frame));
  assert.deepEqual(acknowledged, { protocol_version: 2, type: 'transfer_chunk_acknowledgement',
    payload: { accepted: true, sequence: 1, sha256: hash, transfer_id: id } });
  const result = Buffer.from(await receiver.complete(complete()));
  assert.match(result.toString(), new RegExp(`"partition_index":${index}`));
  assert.equal(reply(result).type, 'transfer_partition_acknowledgement');
  assert.equal(reply(result).payload.accepted, true);
  assert.deepEqual(calls.map(([name]) => name), ['prepare', 'append', 'commit']);
  assert.deepEqual(calls[1][1], Buffer.from(frame));
  await assert.rejects(receiver.complete(complete()), DirectV2PartitionUnavailable);
  assert.equal(calls.length, 3);
});

test('uses the native replay disposition without appending or replacing a committed partition', async () => {
  const { receiver, calls } = given({ prepare: async () => 'already_committed' });
  assert.equal(reply(await receiver.open(open)).payload.disposition, 'already_committed');
  await assert.rejects(receiver.chunk(await binary()), DirectV2PartitionUnavailable);
  assert.deepEqual(calls, []);
});

test('checks native chunk progress before emitting the acknowledgement or advancing the sequence', async () => {
  const progress = {
    job: id, session: id, index, transfer: id, accepted: true, sha256: hash,
    sequence: 1, received: String(data.length), nextSequence: 2,
  };
  const exact = given({ async append() { return { chunkAppend: progress }; } });
  await exact.receiver.open(open);
  assert.equal(reply(await exact.receiver.chunk(await binary())).payload.sequence, 1);
  assert.equal(reply(await exact.receiver.complete(complete())).payload.accepted, true);

  for (const change of [
    { received: '0' }, { nextSequence: 1 }, { sequence: '1' }, { index: '0' },
    { accepted: false }, { session: otherId }, { sha256: '0'.repeat(64) },
  ]) {
    const refused = given({ async append() { return { chunkAppend: { ...progress, ...change } }; } });
    await refused.receiver.open(open);
    await assert.rejects(refused.receiver.chunk(await binary()), DirectV2PartitionUnavailable);
    await assert.rejects(refused.receiver.complete(complete()), DirectV2PartitionUnavailable);
    assert.deepEqual(refused.calls.map(([name]) => name), ['prepare']);
  }
});

test('binds the measured spool and committed frontier before acknowledging completion', async () => {
  const committed = {
    job: id, session: id, index: '0', transfer: id, bytes: String(data.length), sha256: hash,
    committedPartitions: '1', committedBytes: String(data.length),
  };
  const realOpen = Buffer.from(open.toString().replace(index, '0'));
  const realComplete = Buffer.from(complete().toString().replace(index, '0'));
  const matched = given({ async commit() { return { partitionCommit: committed }; } });
  await matched.receiver.open(realOpen);
  await matched.receiver.chunk(await binary());
  assert.equal(reply(await matched.receiver.complete(realComplete)).payload.accepted, true);

  for (const change of [
    { sha256: '0'.repeat(64) }, { transfer: otherId }, { bytes: String(data.length + 1) },
    { committedPartitions: '0' }, { committedBytes: '0' }, { committedBytes: '68719476737' },
  ]) {
    const refused = given({ async commit() { return { partitionCommit: { ...committed, ...change } }; } });
    await refused.receiver.open(realOpen);
    await refused.receiver.chunk(await binary());
    await assert.rejects(refused.receiver.complete(realComplete), DirectV2PartitionUnavailable);
  }
});

test('requires a complete multi-chunk partition and refuses bytes beyond its declared length', async () => {
  const first = Buffer.alloc(512 * 1024, 0xab);
  const last = Buffer.from([0xff, 0x00]);
  const digest = await sha256(Buffer.concat([first, last]));
  const opens = offer({ byte_count: first.length + last.length, chunk_count: 2, sha256: digest });
  const firstFrame = await binary({ payload: first, sha256: await sha256(first) });
  const lastFrame = await binary({ payload: last, sha256: await sha256(last), sequence: 2 });
  const { receiver, calls } = given();
  await receiver.open(opens);
  assert.equal(reply(await receiver.chunk(firstFrame)).payload.sequence, 1);
  assert.equal(reply(await receiver.chunk(lastFrame)).payload.sequence, 2);
  await receiver.complete(complete({ partition_sha256: digest }));
  assert.deepEqual(calls.map(([name]) => name), ['prepare', 'append', 'append', 'commit']);

  const rejected = given();
  await rejected.receiver.open(offer({ byte_count: 1 }));
  await assert.rejects(rejected.receiver.chunk(await binary()), DirectV2PartitionUnavailable);
  assert.deepEqual(rejected.calls.map(([name]) => name), ['prepare']);
});

test('refuses a crossed binding, invalid sequence or incomplete partition before a native write', async () => {
  for (const operation of [
    async receiver => receiver.chunk(await binary({ transferId: otherId })),
    async receiver => receiver.chunk(await binary({ sequence: 2 })),
    async receiver => receiver.complete(complete()),
  ]) {
    const { receiver, calls } = given();
    await receiver.open(open);
    await assert.rejects(operation(receiver), DirectV2PartitionUnavailable);
    assert.deepEqual(calls.map(([name]) => name), ['prepare']);
  }
  const { receiver, calls } = given();
  await receiver.open(open);
  await receiver.chunk(await binary());
  await assert.rejects(receiver.complete(complete({ job_id: otherId })), DirectV2PartitionUnavailable);
  assert.deepEqual(calls.map(([name]) => name), ['prepare', 'append']);
});

test('never acknowledges failed native operations and suppresses a late result on close', async () => {
  const failure = async () => { throw Error('synthetic native diagnostic'); };
  for (const stage of ['prepare', 'append', 'commit']) {
    const { receiver } = given({ [stage]: failure });
    await assert.rejects(async () => {
      await receiver.open(open);
      await receiver.chunk(await binary());
      await receiver.complete(complete());
    }, { message: 'Private Direct v2 partition receiver is unavailable.' });
    await assert.rejects(receiver.open(open), DirectV2PartitionUnavailable);
  }

  let release;
  let entered;
  const pending = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const { receiver, calls } = given({ async append() { entered(); await pending; } });
  await receiver.open(open);
  const result = receiver.chunk(await binary());
  await started;
  await assert.rejects(receiver.complete(complete()), DirectV2PartitionUnavailable);
  receiver.close();
  release();
  await assert.rejects(result, DirectV2PartitionUnavailable);
  assert.deepEqual(calls.map(([name]) => name), ['prepare']);
});

test('acknowledges an extra empty chunk and refuses completion before native commit', async () => {
  const { receiver, calls } = given();
  const empty = new Uint8Array();
  await receiver.open(open);
  await receiver.chunk(await binary());
  const ack = reply(await receiver.chunk(await binary({ sequence: 2, payload: empty, sha256: await sha256(empty) })));
  assert.equal(ack.payload.sequence, 2);
  await assert.rejects(receiver.complete(complete()), DirectV2PartitionUnavailable);
  assert.deepEqual(calls.map(([name]) => name), ['prepare', 'append', 'append']);
});
