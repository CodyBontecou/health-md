import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  APPLE_V8_DAILY_JSON_MAX_REQUEST_BYTES,
  AppleV8DailyJsonShadowFailure,
  renderAppleV8DailyJsonShadow,
} from '../dist/render/apple-v8-daily-json-shadow.js';

const rawFixture = readFileSync(new URL('./fixtures/apple-v8-daily-json-shadow-oracle-v1.json', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha256(rawFixture), 'cb84d4acda340af867787fa93436fb29afae989705108a4b7100579dbb587ec3');
const fixture = JSON.parse(rawFixture);
const encode = request => Buffer.from(JSON.stringify(request), 'utf8');
const expected = Buffer.from(fixture.expected.content_base64, 'base64');

function withRequest(change) {
  const request = structuredClone(fixture.request);
  change(request);
  return encode(request);
}

function member(object, key) {
  return object.entries.find(member => member.key === key).value;
}

async function reject(request, code = 'invalid_request') {
  await assert.rejects(renderAppleV8DailyJsonShadow(request), error => {
    assert.ok(error instanceof AppleV8DailyJsonShadowFailure);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  });
}

test('Apple v8 steps JSON matches the immutable dual native and Rust witness', async () => {
  const request = encode(fixture.request);
  assert.equal(request.length, fixture.request_bytes);
  assert.equal(sha256(request), fixture.request_sha256);
  const result = await renderAppleV8DailyJsonShadow(request);
  assert.ok(result instanceof Uint8Array);
  assert.deepEqual(Buffer.from(result), expected);
  assert.equal(result.length, fixture.expected.byte_count);
  assert.equal(sha256(result), fixture.expected.sha256);
});

test('Apple v8 ordered result does not depend on transport member order', async () => {
  const request = withRequest(({ document }) => {
    document.entries.reverse();
    member(document, 'time_context').entries.reverse();
  });
  assert.deepEqual(Buffer.from(await renderAppleV8DailyJsonShadow(request)), expected);
});

test('step decimal tokens are not rounded through JS binary64', async () => {
  const decimal = '9007199254740993';
  const request = withRequest(({ document }) => {
    member(member(document, 'activity'), 'steps').decimal = decimal;
  });
  const result = Buffer.from(await renderAppleV8DailyJsonShadow(request)).toString('utf8');
  assert.match(result, /"steps" : 9007199254740993\n/);
});

test('only explicit historical Apple v8 and its accepted semantic key are admitted', async () => {
  for (const profile of ['apple_health_data_v9', 'apple_health_data_v10', 'apple_health_data_v11',
                        'apple_health_data_v12', 'android_frozen_v4']) {
    await reject(withRequest(request => { request.profile = profile; }), 'unsupported_profile');
  }
  for (const keys of [[], ['distance'], ['steps', 'steps']]) {
    await reject(withRequest(request => { request.semantic_output_keys = keys; }));
  }
});

test('ambiguous or changed presentation is refused', async () => {
  await reject(withRequest(({ document }) => { document.entries[0] = document.entries[1]; }));
  await reject(withRequest(({ document }) => { document.entries[0].key = '__proto__'; }));
  await reject(withRequest(({ document }) => { member(document, 'schema_version').decimal = '11'; }));
  await reject(withRequest(({ document }) => { member(document, 'date').value = '2026-03-16'; }));
  await reject(withRequest(({ document }) => {
    member(member(document, 'time_context'), 'calendar_timezone').value = 'Asia/Kathmandu';
  }));
  const duplicate = '{"profile":"apple_health_data_v8",' + encode(fixture.request).toString('utf8').slice(1);
  await reject(Buffer.from(duplicate, 'utf8'));
});

test('steps require canonical nonnegative signed-64 decimal digits', async () => {
  for (const decimal of ['-1', '00', '8e3', 'NaN', '8500\n', '9223372036854775808', 8500]) {
    await reject(withRequest(({ document }) => { member(member(document, 'activity'), 'steps').decimal = decimal; }));
  }
});

test('opaque input obeys the byte bound and requires strict UTF-8 JSON', async () => {
  const request = encode(fixture.request);
  const padded = Buffer.concat([
    request,
    Buffer.alloc(APPLE_V8_DAILY_JSON_MAX_REQUEST_BYTES - request.length, 32),
  ]);
  assert.deepEqual(Buffer.from(await renderAppleV8DailyJsonShadow(padded)), expected);
  await reject(Buffer.concat([padded, Buffer.from(' ')]), 'request_too_large');
  await reject(Buffer.concat([Buffer.from([0xff]), request]));
  await reject(request.subarray(0, request.length - 1));
});
