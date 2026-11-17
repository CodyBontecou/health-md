import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { assertCapturedControlCase, begin, append, command, dispose, failure, open, upload } from './helpers/daily-shadow-driver.mjs';

const fixture = readFileSync(new URL('./fixtures/android-frozen-weight-entry-native-capture-v1.json', import.meta.url));
assert.equal(fixture.length, 56_131);
assert.equal(createHash('sha256').update(fixture).digest('hex'), 'b2c97d47349b2f9017b3e7a4ec2ee5ad0c6a78b653e4511885a174578bbc2160');
const { cases } = JSON.parse(fixture);
const operation = 'android_frozen_v4_weight_entry_overwrite_shadow';
const context = createContext({ Uint8Array, ArrayBuffer, DataView }, { codeGeneration: { strings: false, wasm: false } });
runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context, { timeout: 2000 });
const { createControl } = context.HealthMdDailyShadowHost;

test('packaged weight-entry shadow compares own semantic result and every Rust artifact to the native capture', async () => {
  assert.deepEqual(cases.map(item => item.case_id), ['steps-only', 'steps-body-bmi']);
  for (const item of cases) {
    const input = item.frozen_input;
    const plan = JSON.parse(item.attested_full_plan_utf8);
    assert.equal(plan.items.length, item.case_id === 'steps-only' ? 1 : 2);
    for (const [ordinal, artifact] of plan.items.entries()) {
      const native = input.native_direct_artifacts[ordinal];
      assert.notEqual(artifact.artifact_id, native.native_protocol_artifact_uuid);
      assert.equal(artifact.relative_path, native.relative_path);
      assert.equal(artifact.media_type, ordinal === 0 ? 'application/json' : 'text/markdown; charset=utf-8');
      assert.equal(artifact.write_mode, 'overwrite');
      assert.equal(native.write_mode, 'OVERWRITE');
      assert.equal(String(artifact.byte_count), native.byte_count_decimal);
      assert.equal(artifact.sha256, native.sha256);
      assert.equal(artifact.content_base64, native.content_base64);
    }
    await assertCapturedControlCase(createControl, {
      ...input, artifact_plan_utf8: item.attested_full_plan_utf8,
    }, operation);
  }
});

test('the existing daily overwrite operation cannot ingest an attested weight entry', async () => {
  const input = cases[1].frozen_input;
  const host = createShadowTestPorts();
  const control = createControl(host.ports);
  try {
    await open(control);
    await upload(control, 'semantic_configuration', input.semantic_configuration_utf8);
    for (const [index, batch] of input.semantic_batches_utf8.entries()) {
      await upload(control, 'semantic_batch', batch, index);
    }
    await upload(control, 'render_configuration', input.render_configuration_utf8);
    const bytes = Buffer.from(input.render_batches_utf8[0]);
    const token = await begin(control, 'render_batch', bytes);
    await append(control, token, 0, bytes);
    await failure(control, command('commitInput', { upload: token }), 'host_scope_unsupported');
    await failure(control, command('artifactDescriptor', { index: 0 }), 'host_sequence_invalid');
  } finally {
    await dispose(control, host);
  }
});
