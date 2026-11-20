import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { assertCapturedControlCase, command, failure, open, operation } from './helpers/daily-shadow-driver.mjs';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

function fixture(name, sha256) {
  const bytes = readFileSync(new URL('./fixtures/' + name, import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
  return JSON.parse(bytes);
}

const native = fixture('android-v5-sparse-steps-json-plan-oracle-v1.json',
  'af7a8ef6331fb059b91f4a5f33726c64dd1fd69c35a51e0e8b96e0a6643ac5bc');
const request = Buffer.from(native.typed_request_utf8);
const chunk = request.toString('base64');
const rawPlan = Buffer.from(native.expected_plan_utf8);
const op = command('planSparseV5');
const encodedOp = JSON.stringify(op);
const bundle = readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8');

function factory() {
  // No Node, timers, network, locale, UTF-8 or crypto ambient inside the static bundle.
  const globals = Object.fromEntries(['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder',
    'TextDecoder', 'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval',
    'setImmediate', 'queueMicrotask'].map(name => [name, undefined]));
  const context = createContext({ ...globals, Uint8Array, ArrayBuffer, DataView },
    { codeGeneration: { strings: false, wasm: false } });
  runInContext(bundle, context, { timeout: 2000, filename: 'daily-shadow-host.js' });
  assert.deepEqual(Object.keys(context.HealthMdDailyShadowHost), ['create', 'createControl']);
  return context.HealthMdDailyShadowHost.createControl;
}
function noResources(host) {
  assert.deepEqual(host.inspection().spools, []);
  assert.equal(host.inspection().hashCount, 0);
}
async function close(control, host) {
  for (let count = 0; count < 2; count++) {
    assert.equal(await control.execute(JSON.stringify(command('disposeSession')), ''), '{"ok":true,"result":null}');
    noResources(host);
  }
  await host.dispose();
}
function noSpool() {
  throw Error('v5 must not ask for a spool');
}

test('restricted package executes one v5 frame with exact native metadata and raw artifact', async () => {
  const host = createShadowTestPorts();
  let hashCreations = 0;
  const control = factory()({
    ...host.ports,
    sha256: { ...host.ports.sha256, async create() { hashCreations++; return host.ports.sha256.create(); } },
    spool: { begin: noSpool },
  });
  try {
    const expectedPlan = JSON.parse(rawPlan);
    const [{ content_base64, ...metadata }] = expectedPlan.items;
    const rawArtifact = Buffer.from(content_base64, 'base64');
    assert.equal(rawArtifact.length, 197);
    assert.equal(rawPlan.length, 792);
    const expectedResult = { plan: { ...expectedPlan, items: [metadata] }, chunkBase64: content_base64 };
    const response = await control.execute(encodedOp, chunk);
    assert.equal(response, JSON.stringify({ ok: true, result: expectedResult }));
    const { result } = JSON.parse(response);
    const [{ byte_count, sha256, ...item }] = result.plan.items;
    assert.deepEqual(Buffer.from(result.chunkBase64, 'base64'), rawArtifact);
    assert.deepEqual(Buffer.from(JSON.stringify({ ...result.plan, items: [
      { ...item, content_base64: result.chunkBase64, byte_count, sha256 },
    ] })), rawPlan);
    assert.equal(hashCreations, 2);
    noResources(host);
    await failure(control, op, 'host_sequence_invalid', undefined, undefined, chunk);
    await failure(control, command('open', { operation }), 'host_sequence_invalid');
    await failure(control, command('readArtifact', { index: 0, offsetDecimal: '0', maximumBytes: 197 }),
      'host_sequence_invalid');
    assert.equal(hashCreations, 2);
  } finally { await close(control, host); }
  await failure(control, op, 'host_disposed', undefined, undefined, chunk);
});

test('packaged v4 operations remain closed to v5 and replay the existing exact native v4 fixture', async () => {
  const create = factory();
  const v4 = fixture('android-frozen-native-capture-v1.json',
    '43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92');
  await assertCapturedControlCase(create, v4.cases[0]);
  const host = createShadowTestPorts();
  const control = create(host.ports);
  try {
    await failure(control, command('open', {
      operation: 'android_analytical_v5_sparse_steps_json_shadow',
    }), 'host_sequence_invalid');
    await open(control);
    await failure(control, op, 'host_sequence_invalid', undefined, undefined, chunk);
    await failure(control, command('open', { operation }), 'host_sequence_invalid');
  } finally { await close(control, host); }
});

test('sparse frame enforces exact control keys, canonical base64, decoded cap and private typed scope', async () => {
  const create = factory();
  const oversized = Buffer.alloc(2049, 32).toString('base64');
  assert.equal(oversized.length, Buffer.alloc(2048).toString('base64').length);
  for (const [controlJSON, badChunk, reason] of [
    [command('planSparseV5', { operation }), chunk, 'host_sequence_invalid'],
    ['{"version":1,"op":"planSparseV5","\\u006fp":"planSparseV5"}', chunk, 'host_sequence_invalid'],
    ['{"version":1e0,"op":"planSparseV5"}', chunk, 'host_sequence_invalid'],
    [op, '', 'host_sequence_invalid'],
    [op, 'YR==', 'host_sequence_invalid'],
    [op, 'YQ', 'host_sequence_invalid'],
    [op, chunk + '\n', 'host_sequence_invalid'],
    [op, Buffer.alloc(2049, 32).toString('base64'), 'host_limit_exceeded'],
    [op, Buffer.alloc(2050, 32).toString('base64'), 'host_limit_exceeded'],
    [op, Buffer.from(native.typed_request_utf8.replace('android_analytical_v5', 'android_frozen_v4')).toString('base64'),
      'host_sequence_invalid'],
  ]) {
    const host = createShadowTestPorts();
    let called = false;
    const control = create({ ...host.ports, sha256: { async create() { called = true; throw Error('unreachable'); } } });
    try {
      await failure(control, controlJSON, reason, undefined, undefined, badChunk);
      assert.equal(called, false);
    } finally { await close(control, host); }
  }
  const host = createShadowTestPorts();
  const control = create(host.ports);
  try {
    const atCap = Buffer.concat([request, Buffer.alloc(2048 - request.length, 32)]).toString('base64');
    assert.equal(atCap.length, oversized.length);
    assert.equal(JSON.parse(await control.execute(encodedOp, atCap)).ok, true);
  } finally { await close(control, host); }
});

test('latched cancellation releases the live hash and rejects concurrent or late exchanges', async () => {
  const host = createShadowTestPorts();
  let arrived, unblock;
  const started = new Promise(resolve => { arrived = resolve; });
  const barrier = new Promise(resolve => { unblock = resolve; });
  let discards = 0;
  const control = factory()({
    ...host.ports, spool: { begin: noSpool },
    sha256: {
      ...host.ports.sha256,
      async update(...args) { arrived(); await barrier; return host.ports.sha256.update(...args); },
      async discard(handle) { discards++; await host.ports.sha256.discard(handle); },
    },
  });
  const exchange = control.execute(encodedOp, chunk);
  try {
    await started;
    assert.equal(host.inspection().hashCount, 1);
    await failure(control, op, 'host_busy', undefined, undefined, chunk);
    await failure(control, command('disposeSession'), 'host_busy');
    control.cancel();
    unblock();
    assert.equal(await exchange, '{"ok":false,"error":{"stage":"host","code":"host_cancelled","message":"shadow operation is cancelled"}}');
    assert.equal(discards, 1);
    noResources(host);
    await failure(control, op, 'host_disposed', undefined, undefined, chunk);
  } finally {
    unblock();
    await exchange;
    await close(control, host);
  }
});

test('cancellation before first frame and cancellation on the last hash emit no artifact', async () => {
  const create = factory();
  for (const when of ['before', 'last hash']) {
    const host = createShadowTestPorts();
    let finishes = 0;
    const control = create({
      ...host.ports,
      sha256: { ...host.ports.sha256, async finish(handle) {
        const result = await host.ports.sha256.finish(handle);
        if (++finishes === 2) control.cancel();
        return result;
      } },
    });
    try {
      if (when === 'before') control.cancel();
      await failure(control, op, 'host_cancelled', undefined, undefined, chunk);
      assert.equal(finishes, when === 'before' ? 0 : 2);
      noResources(host);
    } finally { await close(control, host); }
  }
});

test('hash capability failure is sanitized and cleanup retries its owned release', async () => {
  const host = createShadowTestPorts();
  let discards = 0;
  const control = factory()({
    ...host.ports,
    sha256: { ...host.ports.sha256,
      async update() { throw Error('native adapter diagnostics must stay private'); },
      async discard(handle) {
        if (++discards === 1) throw Error('temporary discard failure');
        await host.ports.sha256.discard(handle);
      },
    },
  });
  try {
    await failure(control, op, 'host_unavailable', undefined, undefined, chunk);
    assert.equal(discards, 2);
    noResources(host);
    await failure(control, op, 'host_disposed', undefined, undefined, chunk);
  } finally { await close(control, host); }
});
