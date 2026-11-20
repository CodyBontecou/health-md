import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AndroidV5SparseStepsJsonFailure, MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES, planAndroidV5SparseStepsJson,
} from '../dist/operations/android-v5-sparse-steps-json-plan.js';
import { planAndroidV5SparseStepsJsonCsv } from '../dist/operations/android-v5-sparse-steps-json-csv-plan.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const bytes = text => Buffer.from(text, 'utf8');
const digest = value => createHash('sha256').update(value).digest('hex');
const raw = readFileSync(new URL('./fixtures/android-v5-sparse-steps-json-csv-plan-oracle-v1.json', import.meta.url));
assert.equal(digest(raw), '2753f4ecfe1198cff9dc3ea4feb5bf8bdbe6a5d5c79a4ffe275ed457163de850');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, 'dbdbb50c4e7dbbba8911fcba6dcf7841fe25280099eaf95580e4d82a29946443');
const request = JSON.parse(fixture.typed_request_utf8);
const input = bytes(fixture.typed_request_utf8);
const failure = code => error => error instanceof AndroidV5SparseStepsJsonFailure &&
  error.code === code && error.message === code;

test('both independently derived ordered artifacts and the portable plan hash match the native oracle', async () => {
  const host = createShadowTestPorts();
  try {
    const { plan, artifactBytes } = await planAndroidV5SparseStepsJsonCsv(input, host.ports.sha256);
    assert.deepEqual(plan.items, fixture.ordered_artifacts);
    assert.deepEqual(artifactBytes.map(body => body.length), [197, 139]);
    assert.deepEqual(artifactBytes.map(digest), fixture.ordered_artifacts.map(item => item.sha256));
    assert.equal(plan.total_byte_count, 336);
    const wire = bytes(JSON.stringify({
      ...plan,
      items: plan.items.map(({ byte_count, sha256, ...metadata }, index) => ({
        ...metadata, content_base64: bytes(artifactBytes[index]).toString('base64'), byte_count, sha256,
      })),
    }));
    assert.equal(wire.length, fixture.expected_plan_bytes);
    assert.equal(digest(wire), fixture.expected_plan_sha256);
    assert.equal(host.inspection().hashCount, 0);
  } finally { await host.dispose(); }
});

test('native date and signed Int32 count fill only the qualified typed CSV cells', async () => {
  const host = createShadowTestPorts();
  try {
    for (const steps of [1, 2147483647]) {
      const owner_date = '2024-02-29';
      const candidate = { ...request, owner_date, steps_decimal: String(steps), request_id: 'é' };
      const result = await planAndroidV5SparseStepsJsonCsv(bytes(JSON.stringify(candidate)), host.ports.sha256);
      assert.equal(JSON.parse(bytes(result.artifactBytes[0])).activity.steps, steps);
      const csv = bytes(result.artifactBytes[1]).toString('utf8');
      assert.deepEqual(csv.split('\n').map(line => line.split(',')), [
        ['Date', 'Category', 'Metric', 'Value', 'Unit', 'Timestamp'],
        [owner_date, 'Metadata', 'Schema Profile', 'android-analytical-v5', '', ''],
        [owner_date, 'Activity', 'Steps', String(steps), 'count', ''],
        [''],
      ]);
      assert.equal(result.plan.items[1].relative_path, 'health/2024-02-29.csv');
    }
    assert.equal(host.inspection().hashCount, 0);
  } finally { await host.dispose(); }
});

test('other masks, schemas, profile pins and untyped render data refuse before hashing', async () => {
  let hashCalls = 0;
  const port = { async create() { hashCalls += 1; throw Error('unreachable'); } };
  const jsonOnlySchema = 'healthmd.android_v5_sparse_steps_json_shadow';
  for (const edit of [
    { formats: ['csv', 'json'] }, { formats: ['json'] }, { formats: ['json', 'csv', 'markdown'] },
    { formats: ['json', 'json'] }, { formats: ['json', null] }, { formats: 'json,csv' }, { formats: undefined },
    { schema: jsonOnlySchema }, { profile: 'android_sleep_v6' }, { sleep_attribution: 'MORNING_ENDS' },
    { engine_pin: null }, { profile_documents: [] }, { csv_utf8: '' }, { display_units: 'metric' },
    { steps_decimal: '2147483648' }, { owner_date: '../unadmitted' },
  ]) {
    await assert.rejects(planAndroidV5SparseStepsJsonCsv(bytes(JSON.stringify({ ...request, ...edit })), port),
      failure('invalid_request'));
  }
  await assert.rejects(planAndroidV5SparseStepsJsonCsv(bytes('{"formats":[],' + fixture.typed_request_utf8.slice(1)), port),
    failure('invalid_request'));
  await assert.rejects(planAndroidV5SparseStepsJson(input, port), failure('invalid_request'));
  await assert.rejects(planAndroidV5SparseStepsJsonCsv(new Uint8Array(MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES + 1), port),
    failure('request_too_large'));
  assert.equal(hashCalls, 0);
});

test('failure during CSV hashing surfaces no partial plan and releases the outstanding handle', async () => {
  const host = createShadowTestPorts();
  try {
    const native = host.ports.sha256;
    let allocations = 0;
    await assert.rejects(planAndroidV5SparseStepsJsonCsv(input, {
      ...native,
      async create() { allocations += 1; return native.create(); },
      async update(handle, part) {
        if (allocations === 3) throw Error('private provider detail');
        await native.update(handle, part);
      },
    }), failure('hash_unavailable'));
    assert.equal(allocations, 3);
    assert.equal(host.inspection().hashCount, 0);
  } finally { await host.dispose(); }
});
