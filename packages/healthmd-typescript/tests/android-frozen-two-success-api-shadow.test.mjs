import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createDailyShadowControl } from '../dist/operations/daily-shadow-control.js';
import { assertCapturedControlCase } from './helpers/daily-shadow-driver.mjs';

const operation = 'android_frozen_v4_api_v1_shadow';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const raw = readFileSync(new URL('./fixtures/android-frozen-two-success-api-native-capture-v1.json', import.meta.url));
assert.equal(raw.length, 430604);
assert.equal(sha(raw), 'fbdabbfb52d74bcbd37f21851c7b989a65398f1c15a92b4aca54ad2cda8275d6');
const cases = JSON.parse(raw).cases;
assert.equal(cases.length, 10);
const input = captured => ({ ...captured, artifact_plan_utf8: captured.rust_native_units_full_plan });

function corroborateNativeApi(captured) {
  assert.equal(captured.capture_count, 1);
  assert.equal(captured.successful_model_count, 2);
  assert.equal(captured.failed_outcome_count, 0);
  assert.equal(captured.second_day_provenance, 'synthetic copy(date=first+1), not a second SDK capture');
  assert.equal(captured.native_api_units, true);
  const plan = JSON.parse(captured.rust_native_units_full_plan);
  assert.deepEqual(plan.items.slice(0, 2).map(item => [item.relative_path, item.write_mode]), [
    ['health/2026-03-15.json', 'overwrite'], ['health/2026-03-16.json', 'overwrite'],
  ]);
  assert.ok(plan.items.length === 3 || plan.items.length === 4);
  const api = plan.items.slice(2);
  assert.ok(api.every(item => item.write_mode === 'api_post'));
  // Preserve native decimal-string counts and Rust numeric counts as independently captured;
  // all values here are explicitly bounded and exactly representable, never rounded.
  const nativeCountItems = api.map(item => {
    assert.ok(Number.isSafeInteger(item.byte_count) && item.byte_count >= 0 && item.byte_count <= 33554432);
    return { ...item, byte_count: String(item.byte_count) };
  });
  assert.deepEqual(nativeCountItems, captured.native_api_plan.items);
  assert.equal(api.reduce((sum, item) => sum + BigInt(item.byte_count), 0n).toString(), captured.native_api_plan.total_byte_count);
}

test('ten actual native two-success captures reproduce full ordered Rust plans through the shared control', async () => {
  for (const captured of cases) {
    corroborateNativeApi(captured);
    await assertCapturedControlCase(createDailyShadowControl, input(captured), operation);
  }
});

test('restricted packaged static closure reproduces all ten two-success plans without ambient authority', async () => {
  const ambient = ['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder', 'TextDecoder',
    'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
  const context = createContext({ ...Object.fromEntries(ambient.map(name => [name, undefined])), Uint8Array, ArrayBuffer, DataView },
    { codeGeneration: { strings: false, wasm: false } });
  runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context, { timeout: 2000 });
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined');
  for (const captured of cases) await assertCapturedControlCase(context.HealthMdDailyShadowHost.createControl, input(captured), operation);
});
