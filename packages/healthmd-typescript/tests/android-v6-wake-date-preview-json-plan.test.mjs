import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  AndroidV6WakeDatePreviewJsonFailure,
  planAndroidV6WakeDatePreviewJson,
} from '../dist/operations/android-v6-wake-date-preview-json-plan.js';

const fixtureUrl = new URL('./fixtures/android-v6-wake-date-preview-json-oracle-v1.json', import.meta.url);
const golden = JSON.parse(await readFile(fixtureUrl, 'utf8'));
const encode = value => Buffer.from(JSON.stringify(value));
const sha256 = value => createHash('sha256').update(value).digest('hex');

function nodePort() {
  const live = new Map();
  let serial = 0;
  return {
    live,
    get creates() { return serial; },
    async create() {
      const handle = String(++serial);
      live.set(handle, createHash('sha256'));
      return handle;
    },
    async update(handle, chunk) { live.get(handle).update(chunk); },
    async finish(handle) {
      const result = live.get(handle).digest('hex');
      live.delete(handle);
      return result;
    },
    async discard(handle) { live.delete(handle); },
  };
}

function serializedPlan(plan, artifactBytes) {
  const { artifact_id, relative_path, media_type, write_mode, byte_count, sha256 } = plan.items[0];
  return JSON.stringify({
    ...plan,
    items: [{ artifact_id, relative_path, media_type, write_mode,
      content_base64: Buffer.from(artifactBytes).toString('base64'), byte_count, sha256 }],
  });
}

function summaryV2(values) {
  return {
    ...golden.typed_request,
    interface_version: 2,
    total_sleep_seconds: null,
    deep_sleep_seconds: null,
    rem_sleep_seconds: null,
    light_sleep_seconds: null,
    awake_seconds: null,
    in_bed_seconds: null,
    steps: null,
    ...values,
  };
}

test('matches the exact native preview artifact and complete v2 plan', async () => {
  assert.equal(golden.schema, 'healthmd.migration_android_v6_wake_date_preview_json_oracle');
  assert.equal(golden.native_receipt_sha256, '586f1c25a3946db3b21411f74c49461fe9335ed132b754eb4794e24a3f66c351');
  const port = nodePort();
  const { plan, artifactBytes } = await planAndroidV6WakeDatePreviewJson(encode(golden.typed_request), port);
  const archived = JSON.parse(golden.public_plan_utf8);
  const body = Buffer.from(artifactBytes);
  assert.equal(body.length, 791);
  assert.deepEqual(body, Buffer.from(archived.items[0].content_base64, 'base64'));
  assert.equal(sha256(body), golden.public_document_sha256);
  assert.equal(serializedPlan(plan, artifactBytes), golden.public_plan_utf8);
  assert.equal(sha256(golden.public_plan_utf8), golden.public_plan_sha256);
  assert.equal(golden.public_plan_utf8.length, 1551);
  assert.equal(port.creates, 2);
  assert.equal(port.live.size, 0);
});

test('derives duration lexemes, date, Int32 steps and the owned artifact ID', async () => {
  const request = { ...golden.typed_request, owner_date: '2028-02-29', request_id: 'request-Δ',
    session_id: 'native-check-🛏', total_sleep_seconds: 3600, light_sleep_seconds: 59, steps: 2147483647 };
  const { plan, artifactBytes } = await planAndroidV6WakeDatePreviewJson(encode(request), nodePort());
  const body = Buffer.from(artifactBytes).toString();
  assert.ok(body.includes('"totalDuration": 3600.0,\n        "totalDurationFormatted": "1h"'));
  assert.ok(body.includes('"lightSleep": 59.0,\n        "lightSleepFormatted": "0m"'));
  assert.ok(body.includes('"steps": 2147483647\n'));
  assert.ok(body.endsWith('\n}') && !body.endsWith('\n}\n'));
  const item = plan.items[0];
  assert.equal(item.relative_path, 'health/2028-02-29.json');
  const hash = createHash('sha256').update('healthmd.artifact_id.v1\0');
  for (const field of [request.request_id, request.session_id, 'android_sleep_v6', item.relative_path,
    'application/json', 'overwrite', sha256(artifactBytes)]) {
    const raw = Buffer.from(field);
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(raw.length));
    hash.update(length).update(raw);
  }
  assert.equal(item.artifact_id, hash.digest('hex'));
});

test('refuses empty, incomplete and noncanonical expanded summaries before hashing', async () => {
  const base = summaryV2({ deep_sleep_seconds: 59 });
  const { awake_seconds, ...missing } = base;
  assert.equal(awake_seconds, null);
  for (const value of [
    encode(summaryV2()), encode(missing),
    encode({ ...base, awake_seconds: false }), encode({ ...base, in_bed_seconds: 0 }),
    encode({ ...base, rem_sleep_seconds: 0.5 }), encode({ ...base, steps: -1 }),
    encode({ ...base, steps: '0' }), encode({ ...base, steps: 2147483648 }),
    encode({ ...base, sleep_stages: [] }),
    Buffer.from(JSON.stringify({ ...base, steps: 0 }).replace('"steps":0', '"steps":-0')),
  ]) {
    const port = nodePort();
    await assert.rejects(planAndroidV6WakeDatePreviewJson(value, port), { code: 'invalid_request' });
    assert.equal(port.creates, 0);
  }
});

test('refuses alternate authority, shape and ambiguous scalar syntax before calling SHA', async () => {
  const base = golden.typed_request;
  const raw = JSON.stringify(base);
  const overrides = [
    { profile: 'android_analytical_v5' }, { public_profile: 'android-frozen-v4' }, { interface_version: 2 },
    { registry_version: 1 }, { registry_sha256: '0'.repeat(64) }, { artifact_plan_version: 1 },
    { render_profile_revision: 1 }, { calendar_timezone: 'UTC' }, { timestamp_timezone: 'Etc/UTC' },
    { sleep_day_attribution: 'night_begins' }, { sleep_owner_day_rule: 'session_start_date' },
    { sleep_interval_clipping: 'day_boundary' }, { unit_system: 'imperial' },
    { owner_date: '2026-02-29' }, { owner_date: '0000-01-01' }, { owner_date: '9999-12-31' },
    { owner_date: '2026-11-1' }, { owner_date: '2026-11-01/../x' },
    { total_sleep_seconds: 48 * 3600 + 1 }, { light_sleep_seconds: base.total_sleep_seconds + 1 },
    { total_sleep_seconds: 0 }, { light_sleep_seconds: 1.5 }, { steps: '1234' }, { steps: 2147483648 },
    { request_id: 'a/b' }, { session_id: 'bad\u0000id' }, { request_id: '\ud800' },
    { request_id: 'Δ'.repeat(65) }, { session_id: '' },
    { engine_pin: { engine: 'rust' } }, { rendered_document: '{}' }, { format: 'markdown' },
  ];
  const { steps: _missing, ...withoutSteps } = base;
  const inputs = [...overrides.map(change => encode({ ...base, ...change })), encode(withoutSteps),
    Buffer.from(raw.replace('"steps":1234', '"steps":1e3')),
    Buffer.from(raw.replace('"steps":1234', '"steps":1234.0')),
    Buffer.from(raw.replace('"steps":1234', '"steps":1234,"steps":1234')),
    Buffer.concat([Buffer.from(raw), Buffer.from([0xff])])];
  const port = nodePort();
  for (const input of inputs) {
    await assert.rejects(planAndroidV6WakeDatePreviewJson(input, port),
      { name: 'AndroidV6WakeDatePreviewJsonFailure', code: 'invalid_request' });
  }
  await assert.rejects(planAndroidV6WakeDatePreviewJson(Buffer.alloc(2049), port),
    { name: 'AndroidV6WakeDatePreviewJsonFailure', code: 'request_too_large' });
  assert.equal(port.creates, 0);
});

test('SHA capability failure discards its handle and surfaces only a fixed reason', async () => {
  const port = nodePort();
  port.update = async () => { throw new Error('provider-only diagnostic'); };
  await assert.rejects(planAndroidV6WakeDatePreviewJson(encode(golden.typed_request), port), error =>
    error instanceof AndroidV6WakeDatePreviewJsonFailure && error.code === 'hash_unavailable' &&
    error.message === 'hash_unavailable');
  assert.equal(port.creates, 1);
  assert.equal(port.live.size, 0);

  const malformedDigest = nodePort();
  const finish = malformedDigest.finish;
  malformedDigest.finish = async handle => (await finish(handle)) + '\n';
  await assert.rejects(planAndroidV6WakeDatePreviewJson(encode(golden.typed_request), malformedDigest),
    { name: 'AndroidV6WakeDatePreviewJsonFailure', code: 'hash_unavailable' });
  assert.equal(malformedDigest.live.size, 0);
});
