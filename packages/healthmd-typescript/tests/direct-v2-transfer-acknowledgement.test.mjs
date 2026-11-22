import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalizeDirectV2TransferAcknowledgement,
  DirectV2TransferAcknowledgementUnsupported,
} from '../dist/protocol/direct-v2-transfer-acknowledgement.js';

const id = '11111111-2222-4333-8444-555555555555';
const digest = 'a'.repeat(64);
const bind = `"session_id":"${id}","job_id":"${id}"`;
const frame = (type, body) => Buffer.from(`{"type":"${type}","protocol_version":2,"payload":{${body}}}\n`);
const run = input => canonicalizeDirectV2TransferAcknowledgement(input, async () => {});
const finalFrame = frame('transfer_final_acknowledgement',
  `${bind},"total_bytes":9223372036854775807,"accepted":true,"total_partitions":9007199254740993`);

test('canonicalizes key order and whitespace without rounding Kotlin Long values', async () => {
  assert.deepEqual(Buffer.from(await run(finalFrame)), Buffer.from(
    `{"payload":{"accepted":true,"job_id":"${id}","session_id":"${id}","total_bytes":9223372036854775807,"total_partitions":9007199254740993},"protocol_version":2,"type":"transfer_final_acknowledgement"}`,
  ));
});

test('refuses signed ranges, duplicate and unknown fields, explicit null and other envelope types', async () => {
  for (const value of [
    finalFrame.toString().replace('9223372036854775807', '9223372036854775808'),
    finalFrame.toString().replace('9223372036854775807', '-1'),
    finalFrame.toString().replace('9223372036854775807', '1.0'),
    finalFrame.toString().replace('"protocol_version":2', '"protocol_version":3'),
    finalFrame.toString().replace('"accepted":true', '"accepted":true,"accepted":false'),
    frame('transfer_disposition', `${bind},"disposition":"needed","partition_index":1,"partition_sha256":"${digest}","message":null`),
    frame('transfer_disposition', `${bind},"disposition":"complete","partition_index":1,"partition_sha256":"${digest}"`),
    frame('transfer_chunk_acknowledgement', `"transfer_id":"${id}","accepted":true,"sequence":2147483648,"sha256":"${digest}"`),
    frame('transfer_chunk_acknowledgement', `"transfer_id":"${id}","accepted":true,"sequence":1,"sha256":"${digest}","extra":0`),
    frame('transfer_chunk_acknowledgement', `"transfer_id":"${id}","accepted":true,"sequence":1,"sha256":"${digest.toUpperCase()}"`),
    frame('transfer_partition_complete', `${bind},"partition_index":1,"partition_sha256":"${digest}","transfer_id":"${id}"`),
    new Uint8Array(2 * 1024 * 1024 + 1),
  ]) {
    await assert.rejects(run(Buffer.from(value)), DirectV2TransferAcknowledgementUnsupported);
  }
});

test('snapshots input before invoking the host and contains interrupted writes', async () => {
  const source = Buffer.concat([finalFrame, Buffer.alloc(70_000, 0x20)]);
  const expected = await run(finalFrame);
  let yields = 0;
  const output = await canonicalizeDirectV2TransferAcknowledgement(source, async () => {
    yields++;
    source.fill(0);
  });
  assert.ok(yields > 0);
  assert.deepEqual(output, expected);
  await assert.rejects(canonicalizeDirectV2TransferAcknowledgement(
    Buffer.concat([finalFrame, Buffer.alloc(70_000, 0x20)]),
    async () => { throw Error('private interruption'); },
  ), DirectV2TransferAcknowledgementUnsupported);
});
