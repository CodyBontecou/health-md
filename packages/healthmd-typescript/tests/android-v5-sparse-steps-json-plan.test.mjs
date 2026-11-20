import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AndroidV5SparseStepsJsonFailure,
  MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES,
  planAndroidV5SparseStepsJson,
} from '../dist/operations/android-v5-sparse-steps-json-plan.js';
import { executeRegistryRequest } from '../dist/domain/registry.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const bytes = (text) => Buffer.from(text, 'utf8');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const raw = readFileSync(new URL('./fixtures/android-v5-sparse-steps-json-plan-oracle-v1.json', import.meta.url));
assert.equal(hash(raw), 'af7a8ef6331fb059b91f4a5f33726c64dd1fd69c35a51e0e8b96e0a6643ac5bc');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, '25e63efacff50fbdbf1addf582db0d6fe40c2cd93bec15af9345ef1bb3d05d0c');
const request = JSON.parse(fixture.typed_request_utf8);
const expectedPlan = bytes(fixture.expected_plan_utf8);
const expectedItem = JSON.parse(expectedPlan).items[0];
const expectedArtifact = Buffer.from(expectedItem.content_base64, 'base64');

function failure(code) {
  return error => error instanceof AndroidV5SparseStepsJsonFailure && error.code === code && error.message === code;
}

test('fresh v5 typed input independently derives exact native artifact bytes, identity and ordered plan', async () => {
  const registry = JSON.parse(executeRegistryRequest(JSON.stringify({
    profile_id: request.profile,
    registry_version: request.registry_version,
    registry_sha256: request.registry_sha256,
  })));
  assert.equal(registry.ok, true);
  assert.equal(registry.snapshot.profile_revision, request.profile_revision);

  const host = createShadowTestPorts();
  try {
    assert.equal(hash(expectedPlan), '68502ed15aed6fe94e8f99eaf66033765eff63310d893f44b829e8b46314b840');
    assert.equal(hash(expectedPlan), fixture.expected_plan_sha256);
    assert.equal(expectedArtifact.length, 197);
    assert.equal(hash(expectedArtifact), 'b897a7c5da257a84d0baecaa338e3cda19bf31e501437983f8b2c5ec85a53615');
    const actual = await planAndroidV5SparseStepsJson(bytes(fixture.typed_request_utf8), host.ports.sha256);
    assert.deepEqual(Buffer.from(actual.artifactBytes), expectedArtifact);
    const [item] = actual.plan.items;
    assert.equal(item.artifact_id, '077c14bcaeca6b0933caa6cff4f0adf7641bb7184d95768a4c3659fbbf2b6bb3');
    const transported = {
      schema: actual.plan.schema,
      artifact_plan_version: actual.plan.artifact_plan_version,
      request_id: actual.plan.request_id,
      session_id: actual.plan.session_id,
      profile: actual.plan.profile,
      items: [{
        artifact_id: item.artifact_id,
        relative_path: item.relative_path,
        media_type: item.media_type,
        write_mode: item.write_mode,
        content_base64: Buffer.from(actual.artifactBytes).toString('base64'),
        byte_count: item.byte_count,
        sha256: item.sha256,
      }],
      total_byte_count: actual.plan.total_byte_count,
    };
    assert.deepEqual(bytes(JSON.stringify(transported)), expectedPlan);
    assert.equal(host.inspection().hashCount, 0);
  } finally { await host.dispose(); }
});

test('positive Int32 and bounded owner dates derive typed values with UTF-8 identity lengths', async () => {
  const host = createShadowTestPorts();
  try {
    for (const steps of [1, 2147483647]) {
      const input = { ...request, steps_decimal: String(steps), owner_date: '2024-02-29', request_id: 'r-é' };
      const result = await planAndroidV5SparseStepsJson(bytes(JSON.stringify(input)), host.ports.sha256);
      assert.equal(JSON.parse(Buffer.from(result.artifactBytes).toString('utf8')).activity.steps, steps);
      const [item] = result.plan.items;
      assert.equal(item.relative_path, 'health/2024-02-29.json');
      const identity = createHash('sha256').update(bytes('healthmd.artifact_id.v1\0'));
      for (const value of [input.request_id, input.session_id, input.profile, item.relative_path,
        item.media_type, item.write_mode, item.sha256]) {
        const encoded = bytes(value);
        const length = Buffer.alloc(8);
        length.writeBigUInt64BE(BigInt(encoded.length));
        identity.update(length).update(encoded);
      }
      assert.equal(item.artifact_id, identity.digest('hex'));
    }
    assert.equal(host.inspection().hashCount, 0);
  } finally { await host.dispose(); }
});

test('closed authority and malformed captures fail before hashing', async () => {
  let calls = 0;
  const port = { async create() { calls++; throw Error('unreachable'); } };
  const rejected = [
    ...['0', '-1', '01', '2147483648', '1e3', '1.0', '1234\n', ' 1234', '\u0661', 1234]
      .map(steps_decimal => ({ steps_decimal })),
    ...['2023-02-29', '0000-01-01', '9999-01-01', '2026-3-15', '../path']
      .map(owner_date => ({ owner_date })),
    ...['android_frozen_v4', 'android_sleep_v6', 'android_analytical_v7'].map(profile => ({ profile })),
    { registry_version: 2 }, { registry_sha256: '0'.repeat(64) }, { profile_revision: 2 }, { render_profile_revision: 1 },
    { interface_version: 2 }, { calendar_timezone: 'America/Los_Angeles' }, { sleep_attribution: 'MORNING_ENDS' },
    { display_units: 'metric' }, { folder: '../private' }, { format: 'markdown' }, { engine_pin: null },
    { profile_documents: {} }, { weight_kg_bits: '4054400000000000' },
    { request_id: 'bad/name' }, { request_id: 'x\ud800' }, { request_id: 'é'.repeat(65) },
    { session_id: 'x\u0085' }, { steps_decimal: undefined },
  ];
  for (const edit of rejected) {
    await assert.rejects(planAndroidV5SparseStepsJson(bytes(JSON.stringify({ ...request, ...edit })), port),
      failure('invalid_request'));
  }
  const text = fixture.typed_request_utf8;
  for (const malformed of [
    '{"request_id":"duplicate",' + text.slice(1),
    '{"\\u0072equest_id":"duplicate",' + text.slice(1),
    text.replace('"registry_version":1', '"registry_version":1e0'),
    text + '\u0000', '[]',
  ]) {
    await assert.rejects(planAndroidV5SparseStepsJson(bytes(malformed), port), failure('invalid_request'));
  }
  await assert.rejects(planAndroidV5SparseStepsJson(Uint8Array.of(0xc0, 0xbf), port), failure('invalid_request'));
  await assert.rejects(planAndroidV5SparseStepsJson(new Uint8Array(MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES + 1), port),
    failure('request_too_large'));
  assert.equal(calls, 0);
});

test('platform hash errors are sanitized and unfinalized handles are discarded', async () => {
  const host = createShadowTestPorts();
  try {
    const probe = host.ports.sha256;
    const input = bytes(fixture.typed_request_utf8);
    await assert.rejects(planAndroidV5SparseStepsJson(input, {
      ...probe,
      async update() { throw Error('native provider details'); },
    }), failure('hash_unavailable'));
    assert.equal(host.inspection().hashCount, 0);
    let finals = 0;
    await assert.rejects(planAndroidV5SparseStepsJson(input, {
      ...probe,
      async finish(handle) {
        const value = await probe.finish(handle);
        return ++finals === 2 ? value.toUpperCase() + '\n' : value;
      },
    }), failure('hash_unavailable'));
    assert.equal(finals, 2);
    assert.equal(host.inspection().hashCount, 0);
  } finally { await host.dispose(); }
});

test('standalone Node probe emits exact native plan over stdio and bounded refusal', () => {
  const entry = fileURLToPath(new URL('./helpers/android-v5-sparse-steps-json-stdio.mjs', import.meta.url));
  const cli = (input) => spawnSync(process.execPath, [entry], { input, timeout: 5000, maxBuffer: 4096 });
  const good = cli(bytes(fixture.typed_request_utf8));
  assert.equal(good.error, undefined);
  assert.equal(good.status, 0);
  assert.deepEqual(good.stdout, expectedPlan);
  assert.equal(good.stderr.length, 0);
  for (const [bad, code] of [[bytes('{}'), 'invalid_request'], [
    Buffer.alloc(MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES + 1, 32), 'request_too_large',
  ]]) {
    const result = cli(bad);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.length, 0);
    assert.deepEqual(JSON.parse(result.stdout), { ok: false, error: { code } });
  }
});
