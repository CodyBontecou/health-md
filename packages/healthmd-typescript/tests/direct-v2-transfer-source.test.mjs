import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalizeDirectV2SourceTransferControl,
  DirectV2SourceTransferUnsupported,
} from '../dist/protocol/direct-v2-transfer-source.js';

const id = '11111111-2222-4333-8444-555555555555';
const digest = 'a'.repeat(64);
const job = `"job_id":"${id}"`;
const binding = `${job},"session_id":"${id}","request_fingerprint":"${digest}"`;
const session = `${binding},"created_at":"2026-07-24T10:11:12Z","partition_target_bytes":67108864,"peer_binding":{"source_installation_id":"${id}","destination_installation_id":"${id}"}`;
const partition = `"index":1,"transfer_id":"${id}","artifact_id":"${id}","artifact_offset":9007199254740993,"byte_count":15,"chunk_count":1,"sha256":"${digest}"`;
const frame = (type, payload) => Buffer.from(`{"type":"${type}","payload":{${payload}},"protocol_version":2}\n`);
const run = input => canonicalizeDirectV2SourceTransferControl(input, async () => {});

test('sorts nested transfer bindings and holds a wide artifact offset exactly', async () => {
  const output = Buffer.from(await run(frame('transfer_open', `"session":{${session}},"partition":{${partition}}`)));
  assert.equal(output.toString(),
    `{"payload":{"partition":{"artifact_id":"${id}","artifact_offset":9007199254740993,"byte_count":15,"chunk_count":1,"index":1,"sha256":"${digest}","transfer_id":"${id}"},"session":{"created_at":"2026-07-24T10:11:12Z","job_id":"${id}","partition_target_bytes":67108864,"peer_binding":{"destination_installation_id":"${id}","source_installation_id":"${id}"},"request_fingerprint":"${digest}","session_id":"${id}"}},"protocol_version":2,"type":"transfer_open"}`);
  const confirmation = Buffer.from(await run(frame('completion_confirmed', job)));
  assert.equal(confirmation.toString(), `{"payload":{${job}},"protocol_version":2,"type":"completion_confirmed"}`);
});

test('rejects invalid metadata, crossed transfer directions and unsupported frame types', async () => {
  for (const input of [
    frame('transfer_open', `"session":{${session}},"partition":{${partition},"previous_sha256":null}`),
    frame('transfer_open', `"session":{${session}},"partition":{${partition},"chunk_count":1}`),
    frame('transfer_open', `"session":{${session}},"partition":{${partition.replace('9007199254740993', '9223372036854775808')}}`),
    frame('transfer_session', session.replace('2026-07-24', '2026-02-30')),
    frame('transfer_session', session.replace('T10:11:12Z', 'T10:11:12+00:00')),
    frame('artifact_manifest', `${job},"artifact_id":"${id}","byte_count":1,"sha256":"${digest}","kind":"daily_records","schema":{"major":65536,"id":"healthmd.health_data"},"media_type":"application/json"`),
    frame('transfer_final_acknowledgement', ''),
    frame('completion_confirmed', `${job},"extra":true`),
    Buffer.from([0xff]),
  ]) {
    await assert.rejects(run(input), DirectV2SourceTransferUnsupported);
  }
});
