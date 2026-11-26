import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  planDirectV1Chunk,
  planDirectV1PartitionCompletion,
} from '../dist/protocol/direct-v1-partition-progress.js';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hash = async (bytes) => digest(bytes);
const payload = Uint8Array.of(97, 97, 97);
const sha256 = digest(payload);
const pending = {
  sessionID: 'session', jobID: 'job',
  partition: { index: '0', transferID: 'transfer', sha256, byteCount: '3', chunkCount: '1' },
  nextSequence: '1', receivedBytes: '0',
};
const chunk = { transferID: 'transfer', sequence: '1', sha256, payload };
const complete = {
  sessionID: 'session', jobID: 'job', partitionIndex: '0',
  transferID: 'transfer', partitionSHA256: sha256,
};
const finished = { ...pending, nextSequence: '2', receivedBytes: '3' };

test('binds append bytes and cursor before calling the asynchronous hash adapter', async () => {
  const callerPending = structuredClone(pending);
  const callerChunk = structuredClone(chunk);
  const result = await planDirectV1Chunk(callerPending, callerChunk, async (input) => {
    await Promise.resolve();
    const actual = digest(input);
    input.fill(0);
    callerChunk.payload.fill(0);
    callerChunk.transferID = 'crossed';
    callerPending.receivedBytes = '3';
    return actual;
  });
  assert.deepEqual(result, {
    status: 'append', bytes: payload,
    cursor: { nextSequence: '2', receivedBytes: '3' },
    acknowledgement: { transferID: 'transfer', sequence: '1', sha256, accepted: true },
  });
});

test('accepts an extra empty chunk and then rejects the crossed chunk count before spool inspection', async () => {
  const empty = new Uint8Array();
  const append = await planDirectV1Chunk(finished, { ...chunk, sequence: '2', sha256: digest(empty), payload: empty }, hash);
  assert.equal(append.status, 'append');
  assert.deepEqual(append.cursor, { nextSequence: '3', receivedBytes: '3' });
  let inspections = 0;
  const inspect = async () => {
    inspections++;
    return { byteCount: '3', sha256 };
  };
  assert.deepEqual(await planDirectV1PartitionCompletion({ ...finished, ...append.cursor }, complete, inspect),
    { status: 'invalid_transfer' });
  assert.deepEqual(await planDirectV1PartitionCompletion(finished, { ...complete, jobID: 'crossed' }, inspect),
    { status: 'invalid_transfer' });
  assert.equal(inspections, 0);
});

test('reports adapter failures and skips hashing crossed chunks', async () => {
  let calls = 0;
  const unavailable = async () => {
    calls++;
    throw new Error('synthetic adapter failure');
  };
  assert.deepEqual(await planDirectV1Chunk(pending, { ...chunk, sequence: '01' }, unavailable),
    { status: 'invalid_transfer' });
  assert.equal(calls, 0);
  assert.deepEqual(await planDirectV1Chunk(pending, chunk, unavailable), { status: 'hash_unavailable' });
  assert.deepEqual(await planDirectV1PartitionCompletion(finished, complete, unavailable),
    { status: 'storage_error' });
  assert.equal(calls, 2);
});

const oraclePath = process.env.HEALTHMD_TEST_DIRECT_V1_PARTITION_PROGRESS_ORACLE;
if (oraclePath) {
  for (const row of JSON.parse(readFileSync(oraclePath, 'utf8'))) {
    test(`native Direct v1 partition progress / ${row.name}`, async () => {
      if (row.kind === 'append') {
        const { payloadLength, ...wire } = row.chunk;
        const bytes = new Uint8Array(payloadLength).fill(97);
        const { bytes: owned, ...projection } = await planDirectV1Chunk(row.pending, { ...wire, payload: bytes }, hash);
        assert.deepEqual(projection, row.expected);
        assert.deepEqual(owned, row.expected.status === 'append' ? bytes : undefined);
      } else {
        const result = await planDirectV1PartitionCompletion(row.pending, row.completion, async () => {
          if (!row.spool) throw new Error('synthetic missing spool');
          return row.spool;
        });
        assert.deepEqual(result, row.expected);
      }
    });
  }
}
