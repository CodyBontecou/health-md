import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DirectV2ExportRequestUnsupported,
  encodeDirectV2ExportRequest,
} from '../dist/protocol/direct-v2-export-request.js';

const fixtures = new URL('../../contracts/direct-protocol/v2/fixtures/', import.meta.url);
const interop = JSON.parse(readFileSync(new URL('interop.json', fixtures)));
const profile = JSON.parse(readFileSync(new URL('profile-policy-reference.json', fixtures)));
const rawPayload = Buffer.from(interop.request_json_base64, 'base64');
const profilePayload = Buffer.from(profile.request_json_base64, 'base64');
const digest = async bytes => createHash('sha256').update(bytes).digest('hex');
const yieldToHost = async () => {};
const encode = input => encodeDirectV2ExportRequest(input, digest, yieldToHost);
const expectedEnvelope = payload =>
  Buffer.concat([Buffer.from('{"payload":'), payload, Buffer.from(',"protocol_version":2,"type":"export_request"}')]);

test('matches both frozen native fingerprints, the profile envelope and optional-name omission', async () => {
  for (const [payload, fingerprint, envelope] of [
    [rawPayload, interop.request_fingerprint, expectedEnvelope(rawPayload)],
    [profilePayload, profile.request_fingerprint, Buffer.from(profile.envelope_json_base64, 'base64')],
    [Buffer.from(profile.request_unnamed_reference_json_base64, 'base64')],
  ]) {
    const encoded = await encode(payload);
    assert.equal(encoded.fingerprint, fingerprint ?? await digest(payload));
    assert.deepEqual(Buffer.from(encoded.envelope), envelope ?? expectedEnvelope(payload));
  }
});

test('preserves all-available scope and ordered metadata arrays across the remaining wire variants', async () => {
  const original = JSON.parse(rawPayload);
  for (const product of [
    { format: 'json', include_exercise_routes: false, product_id: 'android_provider_native_snapshot_v1',
      provider_id: 'health_connect', scope: { type: 'all_authorized_supported_data' } },
    { product_id: 'generated_files_v1', settings_policy: 'saved_device_settings' },
    { field_pointers: ['/steps', '/sleep'], metric_ids: ['steps', 'sleep'], product_id: 'android_daily_records_v1' },
  ]) {
    const bytes = Buffer.from(JSON.stringify({ ...original, date_selection: { type: 'all_available' }, product }));
    const encoded = await encode(bytes);
    assert.deepEqual(Buffer.from(encoded.envelope), expectedEnvelope(bytes));
    assert.equal(encoded.fingerprint, await digest(bytes));
  }
});

test('refuses noncanonical bytes, crossed or unknown fields and invalid types before invoking the hash port', async () => {
  const request = rawPayload.toString();
  const named = profilePayload.toString();
  let hashes = 0;
  for (const input of [
    '', 'null', '['.repeat(150), request + '\n', '{"unused":1,' + request.slice(1),
    request.replace('"job_id"', '"jobID"'), request.replace('aaaaaaaa-', 'AAAAAAAA-'),
    request.replace('2026-07-24T10:11:12Z', '2026-02-30T10:11:12Z'),
    request.replace('T10:11:12Z', 'T10:11:12.000Z'),
    request.replace('"scope":{', '"scope":null,"scope":{'),
    request.replace('false', '"false"'), request.replace('"steps"', '3'),
    named.replace('"name":"Weekly Sleep"', '"name":null'),
    named.replace('"profile_id":', '"__proto__":{}, "profile_id":'),
    request.replace('"health_connect"', '"health\\u005fconnect"'),
    request.replace(/\{"created_at":("[^"]+"),"date_selection":(\{[^}]+\}),/, '{"date_selection":$2,"created_at":$1,'),
  ]) {
    await assert.rejects(encodeDirectV2ExportRequest(Buffer.from(input), async () => {
      hashes++;
      return '0'.repeat(64);
    }, yieldToHost), DirectV2ExportRequestUnsupported);
  }
  assert.equal(hashes, 0);
  await assert.rejects(encode(new Uint8Array(2 * 1024 * 1024 + 1)), DirectV2ExportRequestUnsupported);
});

test('uses one owned snapshot and contains hash port failures', async () => {
  const caller = Buffer.from(rawPayload);
  const encoded = await encodeDirectV2ExportRequest(caller, async owned => {
    caller.fill(0);
    const fingerprint = await digest(owned);
    owned.fill(0);
    return fingerprint;
  }, yieldToHost);
  assert.deepEqual(Buffer.from(encoded.envelope), expectedEnvelope(rawPayload));
  assert.equal(encoded.fingerprint, interop.request_fingerprint);

  for (const hash of [async () => 'F'.repeat(64), async () => { throw Error('private host details'); }]) {
    await assert.rejects(encodeDirectV2ExportRequest(rawPayload, hash, yieldToHost), {
      message: 'Private Direct v2 export request is unavailable.',
    });
  }
});

test('bounds the complete envelope and rejects an interrupted large request before hashing', async () => {
  const remaining = 2 * 1024 * 1024 - expectedEnvelope(rawPayload).length;
  const boundary = Buffer.from(rawPayload.toString().replace('health_connect', 'health_connect' + 'x'.repeat(remaining)));
  assert.equal((await encode(boundary)).envelope.length, 2 * 1024 * 1024);
  await assert.rejects(encode(Buffer.concat([boundary, Buffer.from(' ')])), DirectV2ExportRequestUnsupported);
  let hashed = false;
  await assert.rejects(encodeDirectV2ExportRequest(boundary, async () => {
    hashed = true;
    return '0'.repeat(64);
  }, async () => { throw Error('private host interruption'); }), DirectV2ExportRequestUnsupported);
  assert.equal(hashed, false);
});
