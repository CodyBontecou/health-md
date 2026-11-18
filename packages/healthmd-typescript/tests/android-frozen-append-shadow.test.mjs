import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createDailyShadowControl } from '../dist/operations/daily-shadow-control.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { assertCapturedControlCase, open, upload, failure, dispose } from './helpers/daily-shadow-driver.mjs';
const bytes = readFileSync(new URL('./fixtures/android-frozen-direct-append-native-capture-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'), 'e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f');
const fixture = JSON.parse(bytes);
const original = JSON.parse(readFileSync(new URL('./fixtures/android-frozen-native-capture-v1.json', import.meta.url)));
const operation = 'android_frozen_v4_daily_append_shadow';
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
test('actual Rust append plans corroborate both native Direct captures without replacing native UUID identity', () => {
  assert.equal(fixture.cases.length, 2);
  for (const [index, item] of fixture.cases.entries()) {
    const plan = JSON.parse(item.artifact_plan_utf8);
    const prior = JSON.parse(original.cases[index].artifact_plan_utf8);
    assert.equal(item.native_append_corroboration.capture_calls, 1);
    assert.equal(plan.items.length, 4);
    for (const [ordinal, artifact] of plan.items.entries()) {
      const native = item.native_append_corroboration.items[ordinal];
      assert.equal(artifact.write_mode, 'append');
      assert.equal(native.write_mode, 'APPEND');
      assert.notEqual(artifact.artifact_id, native.artifact_id);
      assert.notEqual(artifact.artifact_id, prior.items[ordinal].artifact_id);
      assert.equal(artifact.relative_path, native.relative_path);
      assert.equal(String(artifact.byte_count), native.byte_count);
      assert.equal(artifact.sha256, native.sha256);
      assert.equal(artifact.content_base64, native.content_base64);
      assert.equal(artifact.content_base64, prior.items[ordinal].content_base64);
    }
  }
});
test('append framed control computes own semantics and exact two-by-four Rust plans', async () => {
  for (const item of fixture.cases) await assertCapturedControlCase(createDailyShadowControl, item, operation);
});
test('append restricted static bundle computes own semantics and exact two-by-four Rust plans', async () => {
  for (const item of fixture.cases) await assertCapturedControlCase(restrictedControlFactory(), item, operation);
});
test('single detailed step APPEND preserves the incumbent JSON and uses its own Rust plan identity', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-step-detail-append-capture-v1.json', import.meta.url));
  const source = readFileSync(new URL('./fixtures/android-frozen-step-detail-native-capture-v1.json', import.meta.url));
  const digest = input => createHash('sha256').update(input).digest('hex');
  assert.equal(digest(raw), 'c5ea61a2b2a0e36c68f560e99fa4ada871bdcd48f5c2847129ad026271b11812');
  const detailed = JSON.parse(raw);
  assert.equal(digest(source), detailed.source_sha256);
  assert.equal(detailed.cases.length, 1);
  const item = detailed.cases[0], donor = JSON.parse(source).cases.find(row => row.id === item.id);
  assert.equal(item.render_configuration_utf8, donor.render_configuration_utf8.replace('"write_mode":"overwrite"',
    '"write_mode":"append"'));
  for (const key of ['capture_utf8', 'semantic_configuration_utf8', 'semantic_batches_utf8',
    'semantic_result_utf8', 'render_batches_utf8']) assert.deepEqual(item[key], donor[key]);
  const [expected] = JSON.parse(item.artifact_plan_utf8).items;
  const [previous] = JSON.parse(donor.artifact_plan_utf8).items;
  assert.equal(expected.write_mode, 'append');
  assert.notEqual(expected.artifact_id, previous.artifact_id);
  for (const key of ['relative_path', 'media_type', 'byte_count', 'sha256', 'content_base64']) {
    assert.equal(expected[key], previous[key]);
  }
  await assertCapturedControlCase(createDailyShadowControl, item, operation);
  await assertCapturedControlCase(restrictedControlFactory(), item, operation);
});
test('closed append mode admission rejects mismatched local modes and leaves accepted semantic frontier retryable', async () => {
  const item = fixture.cases[0];
  for (const [selectedOperation, invalidMode, acceptedMode] of [
    [operation, 'overwrite', 'append'], [operation, 'update', 'append'],
    ['android_frozen_v4_daily_overwrite_shadow', 'append', 'overwrite'],
    ['android_frozen_v4_api_v1_shadow', 'append', null],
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
test('append remains one semantic day and local-only even for otherwise valid API input', async () => {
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
      const config = JSON.parse(input.render_configuration_utf8); config.write_mode = 'append'; configure(config);
      await uploadFailure(control, config);
    } finally { await dispose(control, host); }
  }
});
