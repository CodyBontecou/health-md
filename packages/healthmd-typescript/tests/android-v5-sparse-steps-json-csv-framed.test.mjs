import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { command, failure, open } from './helpers/daily-shadow-driver.mjs';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fixtureRaw = readFileSync(new URL('./fixtures/android-v5-sparse-steps-json-csv-plan-oracle-v1.json', import.meta.url));
assert.equal(digest(fixtureRaw), '2753f4ecfe1198cff9dc3ea4feb5bf8bdbe6a5d5c79a4ffe275ed457163de850');
const fixture = JSON.parse(fixtureRaw);
const input = Buffer.from(fixture.typed_request_utf8);
const chunk = input.toString('base64');
const jsonOnlyRaw = readFileSync(new URL('./fixtures/android-v5-sparse-steps-json-plan-oracle-v1.json', import.meta.url));
assert.equal(digest(jsonOnlyRaw), 'af7a8ef6331fb059b91f4a5f33726c64dd1fd69c35a51e0e8b96e0a6643ac5bc');
const jsonOnlyChunk = Buffer.from(JSON.parse(jsonOnlyRaw).typed_request_utf8).toString('base64');
const op = command('planSparseV5JsonCsv');
const encoded = JSON.stringify(op);
const bundle = readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8');

function factory() {
  const ambient = Object.fromEntries(['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder',
    'TextDecoder', 'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval',
    'setImmediate', 'queueMicrotask'].map(name => [name, undefined]));
  const context = createContext({ ...ambient, Uint8Array, ArrayBuffer, DataView },
    { codeGeneration: { strings: false, wasm: false } });
  runInContext(bundle, context, { timeout: 2000, filename: 'daily-shadow-host.js' });
  assert.deepEqual(Object.keys(context.HealthMdDailyShadowHost), ['create', 'createControl']);
  return context.HealthMdDailyShadowHost.createControl;
}

function unopenedSpool() { throw Error('the private typed plan cannot open a spool'); }

function zeroResources(host) {
  assert.equal(host.inspection().hashCount, 0);
  assert.deepEqual(host.inspection().spools, []);
}

async function dispose(control, host) {
  for (let count = 0; count < 2; count++) {
    assert.equal(await control.execute(JSON.stringify(command('disposeSession')), ''), '{"ok":true,"result":null}');
    zeroResources(host);
  }
  await host.dispose();
}

function compare(response) {
  const envelope = JSON.parse(response);
  assert.deepEqual(Object.keys(envelope), ['ok', 'result']);
  assert.equal(envelope.ok, true);
  const { plan, chunksBase64 } = envelope.result;
  assert.deepEqual(Object.keys(envelope.result), ['plan', 'chunksBase64']);
  assert.deepEqual(plan.items, fixture.ordered_artifacts);
  assert.equal(chunksBase64.length, 2);
  for (const [index, chunk] of chunksBase64.entries()) {
    const bytes = Buffer.from(chunk, 'base64');
    assert.equal(bytes.toString('base64'), chunk);
    assert.equal(bytes.length, fixture.ordered_artifacts[index].byte_count);
    assert.equal(digest(bytes), fixture.ordered_artifacts[index].sha256);
  }
  const wire = Buffer.from(JSON.stringify({
    ...plan,
    items: plan.items.map(({ byte_count, sha256, ...metadata }, index) => ({
      ...metadata, content_base64: chunksBase64[index], byte_count, sha256,
    })),
  }));
  assert.equal(wire.length, fixture.expected_plan_bytes);
  assert.equal(digest(wire), fixture.expected_plan_sha256);
  assert.ok(Buffer.byteLength(response) <= 2048);
}

test('private one-shot frame returns exact two-artifact native wire without spool or ambient capabilities', async () => {
  const create = factory();
  const host = createShadowTestPorts();
  let allocations = 0;
  const control = create({
    ...host.ports,
    sha256: { ...host.ports.sha256, async create() { allocations += 1; return host.ports.sha256.create(); } },
    spool: { begin: unopenedSpool },
  });
  try {
    compare(await control.execute(encoded, chunk));
    assert.equal(allocations, 4);
    zeroResources(host);
    await failure(control, op, 'host_sequence_invalid', undefined, undefined, chunk);
    await failure(control, command('planSparseV5'), 'host_sequence_invalid', undefined, undefined, jsonOnlyChunk);
    await failure(control, command('readArtifact', { index: 1, offsetDecimal: '0', maximumBytes: 139 }),
      'host_sequence_invalid');
    assert.equal(allocations, 4);
  } finally { await dispose(control, host); }
  await failure(control, op, 'host_disposed', undefined, undefined, chunk);
});

test('separate schema, exact control keys, canonical chunk and decoded 2048 byte bound are enforced', async () => {
  const create = factory();
  const atCap = Buffer.concat([input, Buffer.alloc(2048 - input.length, 32)]).toString('base64');
  const tooLarge = Buffer.alloc(2049, 32).toString('base64');
  assert.equal(atCap.length, tooLarge.length);
  const denied = [
    [op, 'YR==', 'host_sequence_invalid'],
    [op, chunk + '\n', 'host_sequence_invalid'],
    [op, tooLarge, 'host_limit_exceeded'],
    [op, jsonOnlyChunk, 'host_sequence_invalid'],
    [command('planSparseV5'), chunk, 'host_sequence_invalid'],
    [command('planSparseV5JsonCsv', { operation: 'unexpected' }), chunk, 'host_sequence_invalid'],
    ['{"version":1,"op":"planSparseV5JsonCsv","\u006fp":"planSparseV5JsonCsv"}', chunk, 'host_sequence_invalid'],
  ];
  for (const [frame, raw, reason] of denied) {
    const host = createShadowTestPorts();
    let called = false;
    const control = create({ ...host.ports, sha256: { async create() { called = true; throw Error('unexpected'); } } });
    try {
      await failure(control, frame, reason, undefined, undefined, raw);
      assert.equal(called, false);
    } finally { await dispose(control, host); }
  }
  for (const mode of ['new', 'v4-open']) {
    const host = createShadowTestPorts();
    const control = create(host.ports);
    try {
      if (mode === 'new') compare(await control.execute(encoded, atCap));
      else {
        await open(control);
        await failure(control, op, 'host_sequence_invalid', undefined, undefined, chunk);
      }
    } finally { await dispose(control, host); }
  }
});

test('cancellation during CSV hashing drains native custody and never exposes the already computed JSON', async () => {
  const host = createShadowTestPorts();
  let arrived;
  let release;
  const started = new Promise(resolve => { arrived = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  let allocations = 0;
  let discards = 0;
  const control = factory()({
    ...host.ports, spool: { begin: unopenedSpool },
    sha256: {
      ...host.ports.sha256,
      async create() { allocations += 1; return host.ports.sha256.create(); },
      async update(...args) {
        if (allocations === 3) { arrived(); await barrier; }
        return host.ports.sha256.update(...args);
      },
      async discard(handle) { discards += 1; await host.ports.sha256.discard(handle); },
    },
  });
  const exchange = control.execute(encoded, chunk);
  try {
    await Promise.race([started, exchange.then(() => assert.fail('CSV hash callback unavailable'))]);
    assert.equal(host.inspection().hashCount, 1);
    await failure(control, op, 'host_busy', undefined, undefined, chunk);
    await failure(control, command('disposeSession'), 'host_busy');
    control.cancel();
    release();
    assert.equal(await exchange,
      '{"ok":false,"error":{"stage":"host","code":"host_cancelled","message":"shadow operation is cancelled"}}');
    assert.equal(discards, 1);
    zeroResources(host);
    await failure(control, op, 'host_disposed', undefined, undefined, chunk);
  } finally {
    release();
    await exchange;
    await dispose(control, host);
  }
});

test('explicit pre-cancel and final hash cancellation both return no chunks', async () => {
  for (const mode of ['pre-cancel', 'final-hash']) {
    const host = createShadowTestPorts();
    let finishes = 0;
    const control = factory()({
      ...host.ports,
      sha256: { ...host.ports.sha256, async finish(handle) {
        const result = await host.ports.sha256.finish(handle);
        if (++finishes === 4) control.cancel();
        return result;
      } },
    });
    try {
      if (mode === 'pre-cancel') {
        assert.equal(await control.execute(JSON.stringify(command('cancelSession')), ''), '{"ok":true,"result":null}');
      }
      await failure(control, op, 'host_cancelled', undefined, undefined, chunk);
      assert.equal(finishes, mode === 'pre-cancel' ? 0 : 4);
      zeroResources(host);
    } finally { await dispose(control, host); }
  }
});
