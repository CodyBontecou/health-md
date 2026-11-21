import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AndroidV5RichJsonSingletonFailure, planAndroidV5MeasuredStepsBodyJson, planAndroidV5RichJsonSingleton,
} from '../dist/operations/android-v5-rich-json-singleton-plan.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fixtureBytes = readFileSync(new URL('./fixtures/android-v5-measured-steps-body-json-custody-v1.json', import.meta.url));
assert.equal(digest(fixtureBytes), '9fe618a6d857c2d3f841e876cd69dccf7e0d67ea66e139a1baa590494c236a00');
const fixture = JSON.parse(fixtureBytes);
assert.equal(fixture.native_checkpoint, 'c57f45267c7d17f8fe9ecaa3aa4d5fd0b01a9e0e');
assert.equal(fixture.native_receipt_sha256, 'd8006d790ccc5ebb961ec692b609681e863fbd47cfa1fead10450498c0cfcac6');

function inputs() {
  return Object.fromEntries(Object.entries(fixture.frames_utf8).map(([key, value]) => [key, Buffer.from(value)]));
}

function verifyPlan({ plan, artifactBytes }) {
  const expected = Buffer.from(fixture.standalone_expected_plan_utf8);
  assert.equal(digest(expected), fixture.standalone_expected_sha256);
  const [item] = plan.items;
  assert.equal(item.artifact_id, 'cfe2e0b4085f41a0bbbcfccd6a8f3749068e65599b09d100fb3098ad8388a748');
  assert.equal(item.relative_path, 'health/2026-03-15.json');
  assert.equal(item.media_type, 'application/json');
  assert.equal(item.write_mode, 'overwrite');
  assert.equal(item.byte_count, 285);
  assert.equal(item.sha256, 'f656fc14d9fd1170a8cb31d6ce0789a9803b30580b4cbdc9cd5e71ac16581f70');
  const artifact = Buffer.from(artifactBytes);
  assert.deepEqual(artifact, Buffer.from(JSON.parse(expected).items[0].content_base64, 'base64'));
  const content = artifact.toString('base64');
  const standalonePlan = {
    ...plan,
    items: [{ artifact_id: item.artifact_id, relative_path: item.relative_path, media_type: item.media_type,
      write_mode: item.write_mode, content_base64: content, byte_count: item.byte_count, sha256: item.sha256 }],
  };
  assert.deepEqual(Buffer.from(JSON.stringify(standalonePlan)), expected);
  const nativePlan = {
    schema: plan.schema, artifact_plan_version: plan.artifact_plan_version,
    request_id: plan.request_id, session_id: plan.session_id, profile: plan.profile,
    total_byte_count: plan.total_byte_count, items: [{ ...item, content_base64: content }],
  };
  assert.equal(digest(Buffer.from(JSON.stringify(nativePlan))), fixture.kotlin_jni_expected_sha256);
}

const refusal = error => error instanceof AndroidV5RichJsonSingletonFailure &&
  error.code === 'invalid_request' && error.message === 'invalid_request';

test('qualified v5 Steps/body frame custody produces the exact historical JSON and plan', async () => {
  const host = createShadowTestPorts();
  const frames = inputs();
  let hashes = 0;
  const ports = {
    ...host.ports,
    sha256: { ...host.ports.sha256, async create() {
      // The operation must snapshot all three source buffers before awaiting the first port.
      if (++hashes === 1) for (const frame of Object.values(frames)) frame.fill(0);
      return host.ports.sha256.create();
    } },
  };
  try {
    verifyPlan(await planAndroidV5MeasuredStepsBodyJson(ports, frames));
    assert.equal(hashes, 5);
    assert.equal(host.inspection().hashCount, 0);
  } finally { await host.dispose(); }
});

function change(frames, frame, oldText, newText) {
  const original = frames[frame].toString('utf8');
  assert.ok(original.includes(oldText));
  return { ...frames, [frame]: Buffer.from(original.replace(oldText, newText)) };
}

test('original and one-ULP-lower native refusals and crossed authority fail before artifact identity', async () => {
  const host = createShadowTestPorts();
  const frames = inputs();
  const malformed = Buffer.from(frames.renderBatch);
  malformed[0] = 0x80;
  const controls = [
    { ...frames, renderBatch: Buffer.from(fixture.refused_render_batches_utf8.original) },
    { ...frames, renderBatch: Buffer.from(fixture.refused_render_batches_utf8.oneUlpLower) },
    { ...frames, renderBatch: malformed },
    { ...frames, enginePin: 'rust' },
    { ...frames, renderBatch: frames.renderBatch.toString('utf8') },
    { ...frames, renderBatch: new Uint8Array(frames.renderBatch.length + 1) },
    change(frames, 'renderConfiguration', 'android_analytical_v5', 'android_analytical_v7'),
    change(frames, 'renderConfiguration', '"rollups":null', '"engine_pin":"rust"'),
    change(frames, 'renderConfiguration', '56def644', '66def644'),
    change(frames, 'renderConfiguration', '"render_profile_revision":2', '"render_profile_revision":3'),
    change(frames, 'renderConfiguration', '"formats":["json"]', '"formats":["json","csv"]'),
    change(frames, 'semanticResult', '3ffcd052934acb00', '3ffcd052934acaff'),
    change(frames, 'renderBatch', '"decimal":"1.8"', '"decimal":"1.9"'),
  ];
  let hashes = 0;
  const ports = {
    ...host.ports,
    sha256: { ...host.ports.sha256, async create() {
      hashes++;
      return host.ports.sha256.create();
    } },
  };
  try {
    for (const control of controls) {
      hashes = 0;
      await assert.rejects(planAndroidV5MeasuredStepsBodyJson(ports, control), refusal);
      assert.ok(hashes <= 3);
      assert.equal(host.inspection().hashCount, 0);
    }
    // The former rich route retains its own immutable frame scope.
    await assert.rejects(planAndroidV5RichJsonSingleton(ports, frames), refusal);
  } finally { await host.dispose(); }
});
