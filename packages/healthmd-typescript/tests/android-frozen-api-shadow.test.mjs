import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import { createDailyShadowControl } from '../dist/operations/daily-shadow-control.js';
import { createAndroidFrozenApiShadowSession, createAndroidFrozenDailyShadowSession } from '../dist/operations/android-frozen-daily-shadow.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { assertCapturedControlCase } from './helpers/daily-shadow-driver.mjs';

const operation = 'android_frozen_v4_api_v1_shadow';
const fixtureBytes = readFileSync(new URL('./fixtures/android-frozen-api-native-capture-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'), '421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e');
const fixture = JSON.parse(fixtureBytes);
const berlinBytes = readFileSync(new URL('./fixtures/android-frozen-berlin-api-native-capture-v1.json', import.meta.url));
assert.equal(berlinBytes.length, 58663);
assert.equal(createHash('sha256').update(berlinBytes).digest('hex'), 'f65f4e8f65b3b30d3c71174730102c4e42504de527fde04d5a6847611579c4a0');
const berlinCases = JSON.parse(berlinBytes).cases;
function item(capture, variant, original = false) {
  return {
    capture_count: capture.capture_count,
    semantic_configuration_utf8: variant.semantic_configuration_utf8,
    semantic_batches_utf8: variant.semantic_batches_utf8,
    semantic_result_utf8: variant.semantic_result_utf8,
    render_configuration_utf8: original ? variant.original_default_false_render_configuration_utf8 : variant.render_configuration_utf8,
    render_batches_utf8: original ? variant.original_default_false_render_batches_utf8 : variant.render_batches_utf8,
    artifact_plan_utf8: original ? variant.original_default_false_rust_plan_utf8 : variant.full_rust_artifact_plan_utf8,
  };
}
const first = item(fixture.cases[0], fixture.cases[0].variants[0]);
async function semantic(session, input) {
  await session.acceptSemanticConfiguration(Buffer.from(input.semantic_configuration_utf8));
  for (const batch of input.semantic_batches_utf8) await session.processSemanticBatch(Buffer.from(batch));
}
async function rendered(session, input, configuration = input.render_configuration_utf8) {
  await session.acceptRenderConfiguration(Buffer.from(configuration));
  for (const batch of input.render_batches_utf8) await session.processRenderBatch(Buffer.from(batch));
}
async function exactPlan(session, expected) {
  assert.deepEqual(await session.finish(), {
    schema: expected.schema, artifactPlanVersion: expected.artifact_plan_version,
    requestId: expected.request_id, sessionId: expected.session_id, profile: expected.profile,
    artifactCount: expected.items.length, totalByteCountDecimal: String(expected.total_byte_count),
  });
  for (const [index, artifact] of expected.items.entries()) {
    assert.deepEqual(await session.artifactDescriptor(index), {
      artifactId: artifact.artifact_id, relativePath: artifact.relative_path, mediaType: artifact.media_type,
      writeMode: artifact.write_mode, byteCountDecimal: String(artifact.byte_count), sha256: artifact.sha256,
    });
    const chunks = [];
    for (let offset = 0; offset < artifact.byte_count;) {
      const bytes = await session.readArtifact(index, String(offset), 163);
      assert.equal(bytes.length, Math.min(163, artifact.byte_count - offset));
      chunks.push(Buffer.from(bytes)); offset += bytes.length;
    }
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(artifact.content_base64, 'base64'));
  }
}

test('closed API operation consumes its own semantics and reproduces both immutable unit input families', async () => {
  for (const capture of fixture.cases) for (const variant of capture.variants) {
    for (const original of [false, true]) {
      await assertCapturedControlCase(createDailyShadowControl, item(capture, variant, original), operation);
    }
  }
});

test('historical Berlin API records preserve incumbent UTC sleep timestamps in summary and detail', async () => {
  assert.deepEqual(berlinCases.map(c => c.id), ['berlin-sleep-summary', 'berlin-sleep-detail']);
  for (const capture of berlinCases) {
    const plan = JSON.parse(capture.artifact_plan_utf8);
    assert.equal(plan.items.length, 2);
    assert.deepEqual(plan.items[1], capture.native_api_plan.items[0]);
    await assertCapturedControlCase(createDailyShadowControl, capture, operation);
  }
});

test('static packaged API operation retains complete two/five-artifact plans without ambient host authority', async () => {
  const ambient = ['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder', 'TextDecoder',
    'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
  const context = createContext({ ...Object.fromEntries(ambient.map(name => [name, undefined])), Uint8Array, ArrayBuffer, DataView },
    { codeGeneration: { strings: false, wasm: false } });
  runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context, { timeout: 2000 });
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined');
  const create = context.HealthMdDailyShadowHost.createControl;
  for (const capture of fixture.cases) {
    await assertCapturedControlCase(create, item(capture, capture.variants[0]), operation);
  }
  for (const derived of fixture.derived_combined_five) {
    assert.equal(derived.first_four_items_exact_unchanged, true);
    // The derived API configuration reuses the original single capture without recapturing data.
    await assertCapturedControlCase(create, { ...derived, capture_count: 1 }, operation);
  }
  for (const capture of berlinCases) {
    await assertCapturedControlCase(create, capture, operation);
  }
});

test('API and local factories keep separate transactional admission and sanitized native failure cleanup', async () => {
  const localHost = createShadowTestPorts(), local = createAndroidFrozenDailyShadowSession(localHost.ports);
  try {
    await semantic(local, first);
    await assert.rejects(local.acceptRenderConfiguration(Buffer.from(first.render_configuration_utf8)), { code: 'host_scope_unsupported' });
    const configuration = JSON.parse(first.render_configuration_utf8); configuration.api = null;
    await rendered(local, first, JSON.stringify(configuration));
    assert.equal((await local.finish()).artifactCount, 1);
  } finally { await local.dispose(); await localHost.dispose(); }
  const host = createShadowTestPorts(), api = createAndroidFrozenApiShadowSession(host.ports);
  try {
    await semantic(api, first);
    const configuration = JSON.parse(first.render_configuration_utf8);
    const mutations = [
      [c => { c.api = null; }, 'host_scope_unsupported'],
      [c => { c.api.enabled = false; }, 'invalid_render_config'],
      [c => { c.api.max_encoded_bytes = 0; }, 'invalid_render_config'],
      [c => { c.api.max_days_per_batch = 8; }, 'invalid_render_config'],
      [c => { c.api.envelope_version = 2; }, 'unsupported_render_operation'],
      [c => { c.api.source = 'other'; }, 'unsupported_render_operation'],
      [c => { c.api.date_range_end = '2026-03-16'; }, 'host_scope_unsupported'],
      [c => { c.formats = ['csv']; }, 'host_scope_unsupported'],
    ];
    for (const [mutate, code] of mutations) {
      const changed = structuredClone(configuration); mutate(changed);
      await assert.rejects(api.acceptRenderConfiguration(Buffer.from(JSON.stringify(changed))), { code });
    }
    await rendered(api, first);
    await exactPlan(api, JSON.parse(first.artifact_plan_utf8));
  } finally { await api.dispose(); await host.dispose(); }
  const failedHost = createShadowTestPorts();
  const failed = createAndroidFrozenApiShadowSession({ ...failedHost.ports, spool: { ...failedHost.ports.spool,
    async begin(purpose, maximum) {
      if (purpose === 'api_artifact') throw new Error('synthetic-private-diagnostic');
      return failedHost.ports.spool.begin(purpose, maximum);
    },
  } });
  try {
    await semantic(failed, first); await rendered(failed, first);
    await assert.rejects(failed.finish(), { code: 'host_unavailable', message: 'shadow host is unavailable' });
    assert.equal(failedHost.inspection().hashCount, 0);
    assert.deepEqual(failedHost.inspection().spools, []);
  } finally { await failed.dispose(); await failedHost.dispose(); }
});

test('API clock validation and exact complete output match all frozen Chrono vectors without clock normalization', async () => {
  const bytes = readFileSync(new URL('./fixtures/android-frozen-api-timestamps-v1.json', import.meta.url));
  assert.equal(bytes.length, 48460);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '3dc5a1b3576bfd72889a9de44341daf899b00dedce06746a9d6f4b1bc9ec73b5');
  const vectors = JSON.parse(bytes); assert.equal(vectors.cases.length, 35);
  const capture = fixture.cases.find(c => c.case_id === 'steps-body-bmi');
  const input = item(capture, capture.variants.find(v => v.max_encoded_bytes === '8388608'), true);
  for (const vector of vectors.cases) {
    const host = createShadowTestPorts(), session = createAndroidFrozenApiShadowSession(host.ports);
    try {
      await semantic(session, input);
      const configuration = JSON.parse(input.render_configuration_utf8); configuration.api.exported_at = vector.exported_at;
      if (!vector.result.ok) {
        await assert.rejects(session.acceptRenderConfiguration(Buffer.from(JSON.stringify(configuration))), vector.result.error);
      } else {
        await rendered(session, input, JSON.stringify(configuration));
        await exactPlan(session, JSON.parse(vector.artifact_plan_utf8));
      }
    } finally { await session.dispose(); await host.dispose(); }
  }
});

test('API envelope work preserves the incumbent final cancellation probe boundary', async () => {
  // Source-built Rust cancel_after_probe=1/2 cancels finish; 3 returns the exact complete plan.
  // Envelope formatting has no further cancellation probe after the single admitted day.
  const host = createShadowTestPorts(); let apiSpool; let cancelled = false; let session;
  session = createAndroidFrozenApiShadowSession({ ...host.ports, spool: { ...host.ports.spool,
    async begin(purpose, maximum) {
      const handle = await host.ports.spool.begin(purpose, maximum);
      if (purpose === 'api_artifact') apiSpool = handle;
      return handle;
    },
    async append(handle, offset, bytes) {
      if (handle === apiSpool && !cancelled) { cancelled = true; session.cancel(); }
      return host.ports.spool.append(handle, offset, bytes);
    },
  } });
  try {
    await semantic(session, first); await rendered(session, first);
    await exactPlan(session, JSON.parse(first.artifact_plan_utf8));
    assert.equal(cancelled, true);
  } finally { await session.dispose(); await host.dispose(); }
  const earlyHost = createShadowTestPorts(), early = createAndroidFrozenApiShadowSession(earlyHost.ports);
  try {
    await semantic(early, first); await rendered(early, first); early.cancel();
    await assert.rejects(early.finish(), { code: 'render_cancelled', message: 'render operation was cancelled' });
  } finally { await early.dispose(); await earlyHost.dispose(); }
});

test('Unicode offset signs follow frozen Chrono grammar without Unicode normalization', async () => {
  const bytes = readFileSync(new URL('./fixtures/android-frozen-api-offsets-v1.json', import.meta.url));
  assert.equal(bytes.length, 9455);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '74b75373988769b13e4727f883c9319591bd22c6338c2b119df9611e0261ad6a');
  const vectors = JSON.parse(bytes); assert.equal(vectors.cases.length, 9);
  const capture = fixture.cases.find(c => c.case_id === 'steps-body-bmi');
  const input = item(capture, capture.variants.find(v => v.max_encoded_bytes === '8388608'), true);
  for (const vector of vectors.cases) {
    const host = createShadowTestPorts(), session = createAndroidFrozenApiShadowSession(host.ports);
    try {
      await semantic(session, input);
      const configuration = JSON.parse(input.render_configuration_utf8); configuration.api.exported_at = vector.exported_at;
      if (!vector.result.ok) {
        await assert.rejects(session.acceptRenderConfiguration(Buffer.from(JSON.stringify(configuration))), vector.result.error);
      } else {
        await rendered(session, input, JSON.stringify(configuration));
        await exactPlan(session, JSON.parse(vector.artifact_plan_utf8));
      }
    } finally { await session.dispose(); await host.dispose(); }
  }
});
