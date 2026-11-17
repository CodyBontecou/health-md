import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createDailyShadowControl } from '../dist/operations/daily-shadow-control.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { assertCapturedControlCase, open, upload, failure, dispose } from './helpers/daily-shadow-driver.mjs';
const bytes = readFileSync(new URL('./fixtures/android-frozen-direct-update-native-capture-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'), 'c6cf17252a5e92df301e11c1ccbda251b7c73c321630e08b3a4c9fa44faf9588');
const fixture = JSON.parse(bytes);
const original = JSON.parse(readFileSync(new URL('./fixtures/android-frozen-native-capture-v1.json', import.meta.url)));
const operation = 'android_frozen_v4_daily_direct_update_shadow';
function restrictedControlFactory() {
  const ambient = ['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder', 'TextDecoder',
    'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
  const globals = Object.fromEntries(ambient.map(name => [name, undefined]));
  Object.assign(globals, { Uint8Array, ArrayBuffer, DataView });
  const context = createContext(globals, { codeGeneration: { strings: false, wasm: false } });
  runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context,
    { timeout: 2000, filename: 'daily-shadow-host.js' });
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined', name);
  assert.deepEqual(Object.keys(context.HealthMdDailyShadowHost), ['create', 'createControl']);
  return context.HealthMdDailyShadowHost.createControl;
}
test('actual Rust Direct UPDATE plans corroborate both native Direct captures without replacing native UUID identity', () => {
  assert.equal(fixture.cases.length, 2);
  for (const [index, item] of fixture.cases.entries()) {
    const plan = JSON.parse(item.artifact_plan_utf8);
    const prior = JSON.parse(original.cases[index].artifact_plan_utf8);
    assert.equal(item.native_update_corroboration.capture_calls, 1);
    assert.equal(plan.items.length, 4);
    for (const [ordinal, artifact] of plan.items.entries()) {
      const native = item.native_update_corroboration.items[ordinal];
      assert.equal(artifact.write_mode, ordinal === 0 ? 'markdown_merge' : 'overwrite');
      assert.equal(native.write_mode, ordinal === 0 ? 'MERGE_MARKDOWN' : 'OVERWRITE');
      assert.notEqual(artifact.artifact_id, native.artifact_id);
      if (ordinal === 0) assert.notEqual(artifact.artifact_id, prior.items[ordinal].artifact_id);
      else assert.equal(artifact.artifact_id, prior.items[ordinal].artifact_id);
      assert.equal(artifact.relative_path, native.relative_path);
      assert.equal(String(artifact.byte_count), native.byte_count);
      assert.equal(artifact.sha256, native.sha256);
      assert.equal(artifact.content_base64, native.content_base64);
      assert.equal(artifact.content_base64, prior.items[ordinal].content_base64);
    }
  }
});
test('Direct UPDATE framed control computes own semantics and exact two-by-four Rust plans', async () => {
  for (const item of fixture.cases) await assertCapturedControlCase(createDailyShadowControl, item, operation);
});
test('Direct UPDATE restricted static bundle computes own semantics and exact two-by-four Rust plans', async () => {
  for (const item of fixture.cases) await assertCapturedControlCase(restrictedControlFactory(), item, operation);
});
test('closed Direct UPDATE mode admission rejects mismatched local modes and leaves accepted semantic frontier retryable', async () => {
  const item = fixture.cases[0];
  for (const [selectedOperation, invalidMode, acceptedMode] of [
    [operation, 'overwrite', 'update'], [operation, 'append', 'update'],
    ['android_frozen_v4_daily_overwrite_shadow', 'update', 'overwrite'],
    ['android_frozen_v4_daily_append_shadow', 'update', 'append'],
    ['android_frozen_v4_api_v1_shadow', 'update', null],
  ]) {
    const host = createShadowTestPorts(), control = createDailyShadowControl(host.ports);
    try {
      await open(control, selectedOperation);
      await upload(control, 'semantic_configuration', item.semantic_configuration_utf8);
      for (const [ordinal, batch] of item.semantic_batches_utf8.entries()) await upload(control, 'semantic_batch', batch, ordinal);
      const config = JSON.parse(item.render_configuration_utf8); config.write_mode = invalidMode;
      const envelope = await uploadFailure(control, config);
      assert.equal(envelope.code, 'host_scope_unsupported');
      if (acceptedMode !== null) {
        config.write_mode = acceptedMode;
        assert.equal(await upload(control, 'render_configuration', JSON.stringify(config)), null);
      }
    } finally { await dispose(control, host); }
  }
});
// Use the same bounded upload protocol and inspect the owning render rejection.
async function uploadFailure(control, config) {
  const { begin, append, command } = await import('./helpers/daily-shadow-driver.mjs');
  const content = Buffer.from(JSON.stringify(config));
  const token = await begin(control, 'render_configuration', content);
  await append(control, token, 0, content);
  return failure(control, command('commitInput', { upload: token }), 'host_scope_unsupported', 'host');
}
test('Direct UPDATE remains one semantic day and local-only even for otherwise valid API input', async () => {
  const apiRaw = readFileSync(new URL('./fixtures/android-frozen-api-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(apiRaw).digest('hex'), '421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e');
  const api = JSON.parse(JSON.parse(apiRaw).cases[0].variants[0].render_configuration_utf8).api;
  const twoDayRaw = readFileSync(new URL('./fixtures/android-frozen-two-success-api-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(twoDayRaw).digest('hex'), 'fbdabbfb52d74bcbd37f21851c7b989a65398f1c15a92b4aca54ad2cda8275d6');
  const twoDay = JSON.parse(twoDayRaw).cases[0];
  for (const [input, configure] of [
    [fixture.cases[0], config => { config.api = api; }],
    [twoDay, config => { config.api = null; }],
  ]) {
    const host = createShadowTestPorts(), control = createDailyShadowControl(host.ports);
    try {
      await open(control, operation);
      await upload(control, 'semantic_configuration', input.semantic_configuration_utf8);
      for (const [ordinal, batch] of input.semantic_batches_utf8.entries()) await upload(control, 'semantic_batch', batch, ordinal);
      const config = JSON.parse(input.render_configuration_utf8); config.write_mode = 'update'; configure(config);
      await uploadFailure(control, config);
    } finally { await dispose(control, host); }
  }
});
