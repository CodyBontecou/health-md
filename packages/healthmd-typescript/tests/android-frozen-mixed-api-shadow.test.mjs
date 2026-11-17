import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createDailyShadowControl } from '../dist/operations/daily-shadow-control.js';
import { createAndroidFrozenApiShadowSession } from '../dist/operations/android-frozen-daily-shadow.js';
import { createAndroidFrozenV4Renderer } from '../dist/render/android-frozen-v4.js';
import { losslessJson } from '../dist/encoding/json.js';
import { exactScalars } from '../dist/encoding/numbers.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { assertCapturedControlCase } from './helpers/daily-shadow-driver.mjs';

const operation = 'android_frozen_v4_api_v1_shadow';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const raw = readFileSync(new URL('./fixtures/android-frozen-mixed-api-native-capture-v1.json', import.meta.url));
assert.equal(raw.length, 657297);
assert.equal(sha(raw), '683b9c82a49a569c2b260b564faa0b656a6d7f102de1fc3d2e73403daa9df53b');
const cases = JSON.parse(raw).cases;
assert.equal(cases.length, 20);
const first = cases[0];
const expected = input => typeof input.rust_native_units_full_plan === 'string'
  ? JSON.parse(input.rust_native_units_full_plan) : input.rust_native_units_full_plan;
const driverInput = input => ({ ...input, artifact_plan_utf8: JSON.stringify(expected(input)) });
const config = (input, mutate) => {
  const value = JSON.parse(input.render_configuration_utf8);
  mutate(value);
  return Buffer.from(JSON.stringify(value));
};
async function semantic(session, input = first) {
  await session.acceptSemanticConfiguration(Buffer.from(input.semantic_configuration_utf8));
  for (const batch of input.semantic_batches_utf8) await session.processSemanticBatch(Buffer.from(batch));
}
async function rendered(session, input = first, bytes = Buffer.from(input.render_configuration_utf8)) {
  await session.acceptRenderConfiguration(bytes);
  for (const batch of input.render_batches_utf8) await session.processRenderBatch(Buffer.from(batch));
}

test('all twenty actual Kotlin mixed outcomes reproduce own semantics and complete ordered Rust plans through control', async () => {
  for (const input of cases) {
    assert.equal(input.capture_count, 1);
    assert.equal(input.successful_capture_count, 1);
    assert.equal(input.failed_outcome_count, 1);
    assert.equal(input.native_api_units, true);
    // Original producer label predates the independently appended Rust qualification;
    // preserve it and compare the two immutable plans directly below.
    const full = expected(input);
    assert.ok(full.items.length === 2 || full.items.length === 3);
    const rustApiItems = full.items.filter(item => item.write_mode === 'api_post');
    assert.equal(rustApiItems.length, input.native_api_plan.items.length);
    // The independently captured DTOs encode only this u64 count differently:
    // Rust plan JSON uses a number; the native capture uses a decimal string.
    // Keep every other item field, including bytes and identity, exact.
    const decimalCountItems = rustApiItems.map((item, index) => {
      assert.ok(Number.isSafeInteger(item.byte_count) && item.byte_count >= 0 && item.byte_count <= 33554432);
      const nativeCount = input.native_api_plan.items[index].byte_count;
      assert.equal(typeof nativeCount, 'string');
      assert.match(nativeCount, /^(0|[1-9][0-9]*)$/);
      assert.equal(String(item.byte_count), nativeCount);
      return { ...item, byte_count: String(item.byte_count) };
    });
    assert.deepEqual(decimalCountItems, input.native_api_plan.items);
    await assertCapturedControlCase(createDailyShadowControl, driverInput(input), operation);
  }
});

test('restricted packaged static closure reproduces all twenty mixed plans without ambient authority', async () => {
  const ambient = ['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder', 'TextDecoder',
    'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
  const context = createContext({ ...Object.fromEntries(ambient.map(name => [name, undefined])), Uint8Array, ArrayBuffer, DataView },
    { codeGeneration: { strings: false, wasm: false } });
  runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context, { timeout: 2000 });
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined');
  for (const input of cases) await assertCapturedControlCase(context.HealthMdDailyShadowHost.createControl, driverInput(input), operation);
});

test('exact above-binary64 and maximum u64 byte targets preserve the complete ample-target plan', async () => {
  // Source-pinned Rust precision-receipt.json proves these two raw JSON lexemes
  // produce exactly the existing first case's complete full-plan bytes.
  for (const literal of ['9007199254740993', '18446744073709551615']) {
    let replacements = 0;
    const configuration = first.render_configuration_utf8.replace(/("max_encoded_bytes"\s*:\s*)[0-9]+/g, (_match, prefix) => {
      replacements++;
      return prefix + literal;
    });
    assert.equal(replacements, 1);
    assert.ok(configuration.includes('"max_encoded_bytes":' + literal));
    // Upload the raw numeric text; JSON.parse/stringify would round these u64s.
    await assertCapturedControlCase(createDailyShadowControl, {
      ...driverInput(first), render_configuration_utf8: configuration,
    }, operation);
  }
});

test('mixed open admission remains transactional and does not enable additional profiles, clocks, formats or failure reasons', async () => {
  for (const mutate of [
    c => { c.calendar_time_zone = 'Etc/UTC'; },
    c => { c.formats.push('csv'); },
    c => { c.api.failed_date_details[0].reason = 'no_vault'; },
    c => { c.api.failed_date_details[0].timestamp = c.api.failed_date_details[0].owner_date + 'T00:00:00+00:00'; },
    c => { c.api.failed_date_details[0].error_details = 'line\nbreak'; },
  ]) {
    const host = createShadowTestPorts(), session = createAndroidFrozenApiShadowSession(host.ports);
    try {
      await semantic(session);
      await assert.rejects(session.acceptRenderConfiguration(config(first, mutate)), { code: 'host_scope_unsupported' });
      await rendered(session);
      assert.equal((await session.finish()).artifactCount, expected(first).items.length);
    } finally { await session.dispose(); await host.dispose(); }
  }
});

const mutations = {
  gap(c) { c.api.date_range_end = '2026-03-17'; },
  duplicate(c) { c.api.failed_date_details.push({ ...c.api.failed_date_details[0] }); },
  outside(c) { c.api.failed_date_details[0].owner_date = '2026-03-17'; c.api.failed_date_details[0].timestamp = '2026-03-17T00:00:00Z'; },
  overlap(c) { c.api.failed_date_details[0].owner_date = '2026-03-15'; c.api.failed_date_details[0].timestamp = '2026-03-15T00:00:00Z'; },
};
test('Rust-owned mixed coverage failures occur at finish after sequence and remain repeatable until disposal', async () => {
  // Derived source-pinned Rust oracle: mixed-api-oracle/receipt.json, all four
  // configurations open/batch successfully and fail each finish identically.
  for (const mutate of Object.values(mutations)) {
    const host = createShadowTestPorts(), session = createAndroidFrozenApiShadowSession(host.ports);
    try {
      await semantic(session);
      await session.acceptRenderConfiguration(config(first, mutate));
      await assert.rejects(session.finish(), { code: 'render_sequence_invalid' });
      for (const batch of first.render_batches_utf8) await session.processRenderBatch(Buffer.from(batch));
      for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(session.finish(), { code: 'invalid_render_config', message: 'render configuration is invalid' });
        assert.equal(host.inspection().hashCount, 0);
        // Only the session-owned semantic result survives the renderer's cleanup.
        assert.ok(host.inspection().spools.every(spool => spool.purpose === 'semantic_result'));
      }
    } finally { await session.dispose(); await session.dispose(); await host.dispose(); }
  }
});

async function isolatedRenderer(input, mutate = () => {}, wrapPorts = ports => ports) {
  const host = createShadowTestPorts();
  const parsed = await losslessJson.parse(Buffer.from(input.semantic_result_utf8), { maximumBytes: 33554432, yieldToHost: async () => {} });
  assert.equal(parsed.ok, true);
  const bytes = Buffer.from(input.semantic_result_utf8);
  const renderer = await createAndroidFrozenV4Renderer(config(input, mutate), {
    value: parsed.value, calendarTimeZone: 'UTC', descriptor: { byteCountDecimal: String(bytes.length), sha256: sha(bytes) },
  }, { json: losslessJson, scalars: exactScalars, ports: wrapPorts(host.ports), operation: 'api_v1' });
  for (const batch of input.render_batches_utf8) await renderer.processBatch(Buffer.from(batch), { isCancelled: () => false });
  return { host, renderer };
}

test('mixed finish retains the exact Rust entry/day cancellation checkpoints even when API output splits', async () => {
  for (const input of [first, cases.find(c => String(c.max_encoded_bytes) === '1')]) {
    assert.ok(input);
    for (const threshold of [1, 2, 3]) {
      const { host, renderer } = await isolatedRenderer(input);
      let probes = 0;
      try {
        const finishing = renderer.finish({ isCancelled: () => ++probes >= threshold });
        if (threshold < 3) {
          await assert.rejects(finishing, { code: 'render_cancelled' });
        } else {
          assert.equal((await finishing).header.artifactCount, expected(input).items.length);
          assert.equal(probes, 2, 'No probe inside API candidate counting or artifact formatting');
        }
        await assert.rejects(renderer.finish({ isCancelled: () => false }), { code: 'render_session_terminal' });
      } finally { await renderer.dispose(); await host.dispose(); }
    }
  }
});

test('helper path error precedes mixed coverage while day cancellation precedes both', async () => {
  for (const threshold of [2, 3]) {
    const { host, renderer } = await isolatedRenderer(first, c => { mutations.gap(c); c.paths.base_directory = 'x'.repeat(4090); });
    let probes = 0;
    try {
      await assert.rejects(renderer.finish({ isCancelled: () => ++probes >= threshold }), {
        code: threshold === 2 ? 'render_cancelled' : 'invalid_artifact_path',
      });
      await assert.rejects(renderer.finish({ isCancelled: () => false }), {
        code: threshold === 2 ? 'render_session_terminal' : 'invalid_artifact_path',
      });
      assert.equal(host.inspection().hashCount, 0);
      assert.deepEqual(host.inspection().spools, []);
    } finally { await renderer.dispose(); await host.dispose(); }
  }
});

test('native callback failure during speculative API counting propagates and releases helpers on disposal', async () => {
  const sentinel = Error('synthetic-private-port-fault');
  let helperSealed = false;
  const { host, renderer } = await isolatedRenderer(first, () => {}, ports => ({ ...ports,
    spool: { ...ports.spool, async seal(handle, descriptor) {
      await ports.spool.seal(handle, descriptor);
      if (descriptor.writeMode === 'overwrite') helperSealed = true;
    } },
    async yieldToHost() {
      if (helperSealed) throw sentinel;
      await ports.yieldToHost();
    },
  }));
  try {
    await assert.rejects(renderer.finish({ isCancelled: () => false }), error => error === sentinel);
    assert.equal(host.inspection().hashCount, 0);
    assert.deepEqual(host.inspection().spools, []);
  } finally { await renderer.dispose(); await renderer.dispose(); await host.dispose(); }
});
