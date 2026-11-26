import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DirectV1ExportRequestUnsupported, encodeDirectV1ExportRequest } from '../dist/protocol/direct-v1-export-request.js';

const fixtures = new URL('../../../packages/contracts/direct-protocol/v1/fixtures/', import.meta.url);
const reference = JSON.parse(readFileSync(process.env.HEALTHMD_TEST_DIRECT_V1_SWIFT_FIXTURE ??
  new URL('swift-reference.json', fixtures)));
const profiles = JSON.parse(readFileSync(process.env.HEALTHMD_TEST_DIRECT_V1_PROFILE_FIXTURE ??
  new URL('profile-policy-swift-reference.json', fixtures)));
const decode = text => Buffer.from(text, 'base64');
const sha256 = async bytes => createHash('sha256').update(bytes).digest('hex');
const pause = async () => {};
const encode = bytes => encodeDirectV1ExportRequest(bytes, sha256, pause);
const swiftBody = decode(reference.request_json_base64);

test('v1 export wraps the exact frozen Swift body and fingerprints only that body', async () => {
  const result = await encode(swiftBody);
  assert.deepEqual(Buffer.from(result.envelope), decode(reference.request_message_json_base64));
  assert.equal(result.fingerprint, reference.request_fingerprint);
  assert.notEqual(result.fingerprint, await sha256(result.envelope));
});

test('v1 export preserves the named and omitted-name Swift profile bytes', async () => {
  const named = await encode(decode(profiles.profile_request_json_base64));
  assert.deepEqual(Buffer.from(named.envelope), decode(profiles.profile_request_message_json_base64));
  assert.equal(named.fingerprint, profiles.profile_request_fingerprint);
  const unnamed = decode(profiles.profile_request_unnamed_reference_json_base64);
  const output = await encode(unnamed);
  assert.deepEqual(Buffer.from(output.envelope),
    Buffer.concat([Buffer.from('{"exportRequest":{"_0":'), unnamed, Buffer.from('}}')]));
  assert.equal(output.fingerprint, await sha256(unnamed));
});

test('v1 export rejects noncanonical and wrong-shape bodies before hashing', async () => {
  const input = swiftBody.toString();
  for (const body of [Buffer.alloc(0), Buffer.from([0xff]), ...[
    ' ' + input, input.replace('"protocolVersion":1', '"protocolVersion":1.0'),
    input.replace('"responseMode":"raw_json"', '"responseMode":"write_files","rawProfile":null'),
    input.replace('"jobID":"', '"jobID":"wrong-'), input.replace('22:13:20Z', '22:13:20+00:00'),
    '{"exportRequest":{"_0":' + input + '}}',
  ].map(text => Buffer.from(text))]) {
    let hashCalls = 0;
    await assert.rejects(encodeDirectV1ExportRequest(body, async bytes => {
      hashCalls++;
      return sha256(bytes);
    }, pause), DirectV1ExportRequestUnsupported);
    assert.equal(hashCalls, 0);
  }
  for (const hash of [async () => 'A'.repeat(64), async () => { throw Error('private detail'); }]) {
    await assert.rejects(encodeDirectV1ExportRequest(swiftBody, hash, pause), {
      message: 'Private Direct v1 export request is unavailable.',
    });
  }
});

test('v1 export accepts a complete 2 MiB control, refuses one byte more, and owns yielding input', async () => {
  const base = '{"createdAt":"2023-11-14T22:13:20Z","dateSelection":{"allAvailable":{}},"destination":{"rootPath":"/synthetic/"},"jobID":"00000000-0000-4000-8000-000000000001","protocolVersion":1,"responseMode":"write_files","settingsPolicy":"requested_dates_only"}';
  const prefix = '{"exportRequest":{"_0":';
  const maximum = 2 * 1024 * 1024;
  const populate = excess => Buffer.from(base.replace('/synthetic/', '/synthetic/' +
    'x'.repeat(maximum - Buffer.byteLength(base + prefix + '}}') + excess)));
  const input = populate(0);
  const fingerprint = await sha256(input);
  let yielded = false;
  const result = await encodeDirectV1ExportRequest(input, sha256, async () => {
    if (!yielded) input.fill(0);
    yielded = true;
  });
  assert.ok(yielded);
  assert.equal(result.envelope.length, maximum);
  assert.equal(result.fingerprint, fingerprint);
  assert.deepEqual(Buffer.from(result.envelope.subarray(prefix.length, -2)), populate(0));
  await assert.rejects(encode(populate(1)), DirectV1ExportRequestUnsupported);
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_EXPORT_WIRE_ORACLE;
if (oracle) {
  for (const { name, body, expected } of JSON.parse(readFileSync(oracle))) {
    test('Rust Direct v1 export request oracle ' + name, async () => {
      if (expected === null) {
        await assert.rejects(encode(decode(body)), DirectV1ExportRequestUnsupported);
      } else {
        const result = await encode(decode(body));
        assert.equal(result.fingerprint, expected.fingerprint);
        assert.deepEqual(Buffer.from(result.envelope), decode(expected.wire));
      }
    });
  }
}
