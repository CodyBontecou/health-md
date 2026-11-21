import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import { createDailyShadowControl } from '../dist/operations/daily-shadow-control.js';
import { createAndroidFrozenApiShadowSession, createAndroidFrozenDailyShadowSession } from '../dist/operations/android-frozen-daily-shadow.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { command, open, success, failure, upload, readAll, dispose } from './helpers/daily-shadow-driver.mjs';

const operation = 'android_frozen_v4_api_v1_shadow';
const bytes = readFileSync(new URL('./fixtures/android-frozen-api-failure-native-capture-v1.json', import.meta.url));
assert.equal(bytes.length, 106240);
assert.equal(createHash('sha256').update(bytes).digest('hex'), '2631568d3c3b8d01bcb49c38b09b4c8fae408318dc44d3ec127235ccc930a572');
const cases = JSON.parse(bytes).cases;
assert.equal(cases.length, 8);
const first = cases.find(c => c.case_id === 'none' && c.max_encoded_bytes === '8388608');
const deniedBytes = readFileSync(new URL('./fixtures/android-frozen-api-access-denied-native-capture-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(deniedBytes).digest('hex'), '462fa8deabcbe8ec5b77d5cf5bcd120afd236c83b1688b4dab6989250ccbe8a3');
const deniedCases = JSON.parse(deniedBytes).cases;
assert.deepEqual(deniedCases.map(input => input.max_encoded_bytes), ['1', '8388608']);
const lockedBytes = readFileSync(new URL('./fixtures/android-frozen-api-device-locked-native-capture-v1.json', import.meta.url));
assert.equal(lockedBytes.length, 23770);
assert.equal(createHash('sha256').update(lockedBytes).digest('hex'), '7fd3b19c1c2bd705e543af9e12f46572eec704457b83ed4f46c4277d6b841af7');
const lockedCases = JSON.parse(lockedBytes).cases;
assert.deepEqual(lockedCases.map(input => input.case_id), ['device-locked-null-details']);
const [locked] = lockedCases;

async function exercise(create, input) {
  assert.equal(input.successful_capture_count, 0);
  const host = createShadowTestPorts(), control = create(host.ports);
  try {
    await open(control, operation);
    await upload(control, 'semantic_configuration', input.semantic_configuration_utf8, 0, 7);
    assert.equal(input.semantic_batches_utf8.length, 1);
    for (const [ordinal, batch] of input.semantic_batches_utf8.entries()) {
      assert.deepEqual(JSON.parse(batch).owner_dates, []);
      assert.deepEqual(JSON.parse(batch).records, []);
      const receipt = await upload(control, 'semantic_batch', batch, ordinal, 113);
      assert.equal(receipt.state, 'completed'); assert.equal(receipt.nextBatchIndex, 1);
      const descriptor = await success(control, command('semanticDescriptor'));
      assert.deepEqual(await readAll(control, 'readSemanticResult', descriptor, {}, 71), Buffer.from(input.semantic_result_utf8));
    }
    await upload(control, 'render_configuration', input.render_configuration_utf8, 0, 19);
    for (const [ordinal, batch] of input.render_batches_utf8.entries()) {
      assert.deepEqual(JSON.parse(batch).days, []);
      assert.deepEqual(await upload(control, 'render_batch', batch, ordinal, 227), { nextBatchIndex: 1, finalBatchAccepted: true });
    }
    const expected = input.native_api_plan, item = expected.items[0];
    assert.equal(expected.items.length, 1);
    assert.deepEqual(await success(control, command('finishPlan')), {
      schema: expected.schema, artifactPlanVersion: expected.artifact_plan_version,
      requestId: expected.request_id, sessionId: expected.session_id, profile: expected.profile,
      artifactCount: 1, totalByteCountDecimal: String(expected.total_byte_count),
    });
    const descriptor = await success(control, command('artifactDescriptor', { index: 0 }));
    assert.deepEqual(descriptor, { artifactId: item.artifact_id, relativePath: item.relative_path,
      mediaType: item.media_type, writeMode: 'api_post', byteCountDecimal: String(item.byte_count), sha256: item.sha256 });
    assert.deepEqual(await readAll(control, 'readArtifact', descriptor, { index: 0 }, 79), Buffer.from(item.content_base64, 'base64'));
    await failure(control, command('artifactDescriptor', { index: 1 }), 'host_sequence_invalid');
    assert.equal((await success(control, command('artifactDescriptor', { index: 0 }))).artifactId, item.artifact_id);
  } finally { await dispose(control, host); }
}
async function semantic(session, input = first) {
  await session.acceptSemanticConfiguration(Buffer.from(input.semantic_configuration_utf8));
  for (const batch of input.semantic_batches_utf8) await session.processSemanticBatch(Buffer.from(batch));
}
async function rendered(session, configuration = first.render_configuration_utf8) {
  await session.acceptRenderConfiguration(Buffer.from(configuration));
  for (const batch of first.render_batches_utf8) await session.processRenderBatch(Buffer.from(batch));
}

test('failure-only control consumes its own empty semantics and emits all eight exact one-item plans', async () => {
  for (const input of cases) await exercise(createDailyShadowControl, input);
});

test('access-denied empty captures emit the exact incumbent envelope at both byte targets', async () => {
  for (const input of deniedCases) await exercise(createDailyShadowControl, input);
});

test('before-first-unlock emits the exact retained failure-only plan at the observed default limits', async () => {
  const native = JSON.parse(locked.native_api_plan_utf8);
  assert.deepEqual(native, locked.native_api_plan);
  assert.deepEqual(JSON.parse(locked.full_rust_artifact_plan_utf8), native);
  await exercise(createDailyShadowControl, locked);
});

test('restricted static bundle executes empty-capture plans without ambient authority or local helper files', async () => {
  const ambient = ['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder', 'TextDecoder',
    'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
  const context = createContext({ ...Object.fromEntries(ambient.map(name => [name, undefined])), Uint8Array, ArrayBuffer, DataView },
    { codeGeneration: { strings: false, wasm: false } });
  runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context, { timeout: 2000 });
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined');
  for (const input of [...cases, ...deniedCases, locked]) await exercise(context.HealthMdDailyShadowHost.createControl, input);
});

test('before-first-unlock rejects details and different limits before allocating an artifact', async () => {
  for (const mutate of [
    c => { c.api.failed_date_details[0].error_details = ''; },
    c => { c.api.max_days_per_batch = 1; },
    c => { c.api.max_encoded_bytes = 1; },
  ]) {
    const host = createShadowTestPorts(), session = createAndroidFrozenApiShadowSession(host.ports);
    try {
      await semantic(session, locked);
      const config = JSON.parse(locked.render_configuration_utf8);
      mutate(config);
      await assert.rejects(session.acceptRenderConfiguration(Buffer.from(JSON.stringify(config))), { code: 'host_scope_unsupported' });
      assert.equal(host.inspection().hashCount, 0);
      await session.acceptRenderConfiguration(Buffer.from(locked.render_configuration_utf8));
      await session.processRenderBatch(Buffer.from(locked.render_batches_utf8[0]));
      assert.equal((await session.finish()).totalByteCountDecimal, '487');
    } finally { await session.dispose(); await host.dispose(); }
  }
});

test('closed failure admission remains transactional and does not enable the empty local operation', async () => {
  const base = JSON.parse(first.render_configuration_utf8);
  const changed = mutate => { const c = structuredClone(base); mutate(c); return JSON.stringify(c); };
  const invalid = [
    c => { c.api = null; }, c => { c.api.failed_date_details = []; },
    c => { c.api.failed_date_details.push({ ...c.api.failed_date_details[0] }); },
    c => { c.api.failed_date_details[0].reason = 'no_vault'; },
    c => { Object.assign(c.api.failed_date_details[0], { reason: 'access_denied', error_details: 'unqualified details' }); },
    c => { c.api.failed_date_details[0].timestamp = '2026-03-15T00:00:00+00:00'; },
    c => { c.calendar_time_zone = 'Etc/UTC'; },
    c => { c.api.failed_date_details[0].error_details = '\u0085'; },
    c => { c.api.failed_date_details[0].error_details = '\u001c'; },
    c => { c.api.failed_date_details[0].error_details = 'line\nbreak'; },
    c => { c.formats.push('csv'); },
  ];
  for (const mutate of invalid) {
    const host = createShadowTestPorts(), session = createAndroidFrozenApiShadowSession(host.ports);
    try {
      await semantic(session);
      await assert.rejects(session.acceptRenderConfiguration(Buffer.from(changed(mutate))), { code: 'host_scope_unsupported' });
      await rendered(session);
      assert.equal((await session.finish()).artifactCount, 1);
    } finally { await session.dispose(); await host.dispose(); }
  }
  const host = createShadowTestPorts(), local = createAndroidFrozenDailyShadowSession(host.ports);
  try {
    await semantic(local);
    await assert.rejects(local.acceptRenderConfiguration(Buffer.from(first.render_configuration_utf8)), { code: 'host_scope_unsupported' });
    await assert.rejects(local.acceptRenderConfiguration(Buffer.from(changed(c => { c.api = null; }))), { code: 'host_scope_unsupported' });
  } finally { await local.dispose(); await host.dispose(); }
});

test('failure coverage errors retain the owning finish boundary, precedence and recoverable state', async () => {
  // Source-built actual producer oracle: open/batch pass; repeated finish emits this exact error.
  const c = JSON.parse(first.render_configuration_utf8);
  c.api.date_range_start = c.api.date_range_end = '2026-03-16';
  const host = createShadowTestPorts(), session = createAndroidFrozenApiShadowSession(host.ports);
  try {
    await semantic(session); await session.acceptRenderConfiguration(Buffer.from(JSON.stringify(c)));
    await assert.rejects(session.finish(), { code: 'render_sequence_invalid', message: 'render input sequence is invalid' });
    for (const batch of first.render_batches_utf8) await session.processRenderBatch(Buffer.from(batch));
    for (let i = 0; i < 2; i++) await assert.rejects(session.finish(), {
      code: 'invalid_render_config', message: 'render configuration is invalid',
    });
    assert.equal(host.inspection().hashCount, 0);
  } finally { await session.dispose(); await host.dispose(); }
});

test('empty API formatting has no extra cancellation probe and native faults clean all retained resources', async () => {
  // Actual Rust zero-day finish: probe1 cancels; probe2 returns the complete plan.
  const host = createShadowTestPorts(); let apiSpool, session, cancelled = false;
  session = createAndroidFrozenApiShadowSession({ ...host.ports, spool: { ...host.ports.spool,
    async begin(purpose, maximum) {
      const handle = await host.ports.spool.begin(purpose, maximum);
      if (purpose === 'api_artifact') apiSpool = handle;
      return handle;
    },
    async append(handle, offset, chunk) {
      if (handle === apiSpool && !cancelled) { cancelled = true; session.cancel(); }
      return host.ports.spool.append(handle, offset, chunk);
    },
  } });
  try {
    await semantic(session); await rendered(session);
    assert.equal((await session.finish()).totalByteCountDecimal, '488'); assert.equal(cancelled, true);
  } finally { await session.dispose(); await host.dispose(); }
  const earlyHost = createShadowTestPorts(), early = createAndroidFrozenApiShadowSession(earlyHost.ports);
  try {
    await semantic(early); await rendered(early); early.cancel();
    await assert.rejects(early.finish(), { code: 'render_cancelled', message: 'render operation was cancelled' });
    await assert.rejects(early.finish(), { code: 'render_session_terminal', message: 'render session is terminal' });
  } finally { await early.dispose(); await earlyHost.dispose(); }
  const faultHost = createShadowTestPorts();
  const fault = createAndroidFrozenApiShadowSession({ ...faultHost.ports, spool: { ...faultHost.ports.spool,
    async begin(purpose, maximum) {
      if (purpose === 'api_artifact') throw Error('synthetic-private-detail');
      return faultHost.ports.spool.begin(purpose, maximum);
    },
  } });
  try {
    await semantic(fault); await rendered(fault);
    await assert.rejects(fault.finish(), { code: 'host_unavailable', message: 'shadow host is unavailable' });
    assert.equal(faultHost.inspection().hashCount, 0); assert.deepEqual(faultHost.inspection().spools, []);
  } finally { await fault.dispose(); await faultHost.dispose(); }
});
