import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  AndroidV5RichJsonSingletonFailure, planAndroidV5BoundRichJsonCsv, planAndroidV5NativeSizedRichJsonCsv,
} from '../dist/operations/android-v5-rich-json-singleton-plan.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const digest = raw => createHash('sha256').update(raw).digest('hex');
const names = ['renderConfiguration', 'renderBatch', 'semanticResult'];
function readFixture(name, sha) {
  const raw = readFileSync(new URL('./fixtures/' + name, import.meta.url));
  assert.equal(digest(raw), sha);
  return JSON.parse(raw);
}
const original = readFixture('android-v5-bound-rich-json-csv-native-v1.json',
  'dd438eaed3d5ef5d25cd5ef7481b0903e9c5e60174253642f840eb9aeb56a395');
const measured = readFixture('android-v5-native-sized-rich-json-csv-v1.json',
  'a2a8d641d66737e47982b6b400a0e4d29b94421417f09d15a7c6bf3966b2ed08');
assert.equal(measured.schema, 'healthmd.synthetic_android_v5_native_sized_rich_json_csv');
assert.equal(measured.schema_version, 1);
for (const fixture of [original, measured]) assert.deepEqual(Object.keys(fixture.cases), ['first', 'repeat']);

const frameBytes = sample => Object.fromEntries(names.map(name => [name, Buffer.from(sample.frames_utf8[name])]));
const nativeBinding = sample => ({
  ...sample.binding, frameSha256: { ...sample.binding.frameSha256 },
  frameByteLength: sample.binding.frameByteLength === undefined
    ? Object.fromEntries(names.map(name => [name, Buffer.byteLength(sample.frames_utf8[name])]))
    : { ...sample.binding.frameByteLength },
});
const invalid = error => error instanceof AndroidV5RichJsonSingletonFailure &&
  error.code === 'invalid_request' && error.message === 'invalid_request';
const unavailable = error => error instanceof AndroidV5RichJsonSingletonFailure &&
  error.code === 'hash_unavailable' && error.message === 'hash_unavailable';

function exact(result, sample) {
  const expected = Buffer.from(sample.standalone_plan_utf8);
  assert.equal(digest(expected), sample.standalone_plan_sha256);
  const { items, total_byte_count, ...headers } = result.plan;
  const raw = Buffer.from(JSON.stringify({
    ...headers,
    items: items.map((row, index) => {
      const { byte_count, sha256, ...identity } = row;
      const bytes = Buffer.from(result.artifactBytes[index]);
      assert.equal(bytes.length, byte_count);
      assert.equal(digest(bytes), sha256);
      return { ...identity, content_base64: bytes.toString('base64'), byte_count, sha256 };
    }),
    total_byte_count,
  }));
  assert.deepEqual(raw, expected);
  const kotlin = Buffer.from(JSON.stringify({
    ...headers, total_byte_count,
    items: items.map((row, index) => ({ ...row, content_base64: Buffer.from(result.artifactBytes[index]).toString('base64') })),
  }));
  assert.equal(digest(kotlin), sample.kotlin_plan_sha256);
}

function tracedHost({ abortAt, failUpdateAt } = {}) {
  const host = createShadowTestPorts();
  const reason = new Error('synthetic cancellation');
  const trace = { opened: 0, finished: 0, discarded: 0, yields: [], chunks: [] };
  return {
    ...host, trace, reason,
    ports: {
      ...host.ports,
      sha256: {
        async create() {
          trace.opened++;
          trace.chunks.push([]);
          return host.ports.sha256.create();
        },
        async update(handle, bytes) {
          trace.chunks.at(-1).push(bytes.length);
          if (trace.opened === failUpdateAt) throw reason;
          return host.ports.sha256.update(handle, bytes);
        },
        async finish(handle) {
          const sha = await host.ports.sha256.finish(handle);
          trace.finished++;
          return sha;
        },
        async discard(handle) {
          trace.discarded++;
          return host.ports.sha256.discard(handle);
        },
      },
      async yieldToHost() {
        trace.yields.push(trace.finished);
        if (trace.finished === abortAt) throw reason;
        await host.ports.yieldToHost();
      },
    },
  };
}

test('four unmodified native cohorts yield exact Rust wire plans and ordered JSON/CSV bytes', async () => {
  const identities = new Set();
  for (const [fixture, tuple, artifactLengths] of [
    [original, [1215, 89_733, 41_564], [13_635, 11_678]],
    [measured, [1215, 89_729, 41_563], [13_634, 11_677]],
  ]) {
    for (const sample of Object.values(fixture.cases)) {
      const host = tracedHost();
      try {
        const frames = frameBytes(sample);
        const binding = nativeBinding(sample);
        assert.deepEqual(names.map(name => frames[name].length), tuple);
        assert.deepEqual(names.map(name => binding.frameByteLength[name]), tuple);
        for (const name of names) assert.equal(digest(frames[name]), binding.frameSha256[name]);
        const result = await planAndroidV5NativeSizedRichJsonCsv(host.ports, frames, binding);
        exact(result, sample);
        assert.deepEqual(result.artifactBytes.map(bytes => bytes.length), artifactLengths);
        for (const id of [result.plan.request_id, result.plan.session_id, ...result.plan.items.map(row => row.artifact_id)]) {
          assert.equal(identities.has(id), false);
          identities.add(id);
        }
        assert.deepEqual(host.trace.chunks.slice(0, 3), [[tuple[0]], [65_536, tuple[1] - 65_536], [tuple[2]]]);
        assert.deepEqual(host.trace.yields, [3, 5]);
        assert.equal(host.trace.opened, 7);
        assert.equal(host.trace.finished, 7);
        assert.equal(host.trace.discarded, 0);
        assert.equal(host.inspection().hashCount, 0);
      } finally {
        await host.dispose();
      }
    }
  }
});

test('fixed ABI preserves the existing per-frame hash, yield and failure order', async () => {
  const sample = original.cases.first;
  const { frameByteLength: _sizes, ...fixed } = nativeBinding(sample);
  const positive = tracedHost();
  try {
    exact(await planAndroidV5BoundRichJsonCsv(positive.ports, frameBytes(sample), fixed), sample);
    assert.deepEqual(positive.trace.yields, [2, 5]);
    assert.equal(positive.trace.opened, 7);
    assert.equal(positive.inspection().hashCount, 0);
  } finally {
    await positive.dispose();
  }
  const badDigest = tracedHost();
  try {
    await assert.rejects(planAndroidV5BoundRichJsonCsv(badDigest.ports, frameBytes(sample), {
      ...fixed, frameSha256: { ...fixed.frameSha256, semanticResult: '0'.repeat(64) },
    }), invalid);
    assert.deepEqual(badDigest.trace.yields, [2]);
    assert.equal(badDigest.trace.finished, 3);
    assert.equal(badDigest.inspection().hashCount, 0);
  } finally {
    await badDigest.dispose();
  }
});

test('only complete measured byte tuples reach the native SHA capability', async () => {
  const host = tracedHost();
  const sample = measured.cases.first;
  const frames = frameBytes(sample);
  const binding = nativeBinding(sample);
  let getterCalls = 0;
  try {
    for (const sizes of [
      null, {}, { ...binding.frameByteLength, renderConfiguration: 1216 },
      { ...binding.frameByteLength, renderBatch: 89_733 },
      { ...binding.frameByteLength, semanticResult: 41_564 },
      { ...binding.frameByteLength, renderBatch: 0 },
      { ...binding.frameByteLength, renderBatch: 89_729.1 },
      { ...binding.frameByteLength, renderBatch: '89729' },
      { ...binding.frameByteLength, renderBatch: Number.MAX_SAFE_INTEGER + 1 },
      Object.defineProperty({ ...binding.frameByteLength }, 'renderBatch', { get() { getterCalls++; return 89_729; } }),
      Object.defineProperty({ ...binding.frameByteLength }, Symbol(), { value: 0 }),
    ]) {
      await assert.rejects(planAndroidV5NativeSizedRichJsonCsv(host.ports, frames, { ...binding, frameByteLength: sizes }), invalid);
    }
    for (const wrong of [
      { ...binding, requestId: binding.requestId.toUpperCase() },
      { ...binding, sessionId: binding.requestId },
      { ...binding, ownerDate: '2026-02-30' },
      { ...binding, enginePin: 'rust' },
      { ...binding, frameSha256: { ...binding.frameSha256, renderBatch: 'x'.repeat(64) } },
    ]) {
      await assert.rejects(planAndroidV5NativeSizedRichJsonCsv(host.ports, frames, wrong), invalid);
    }
    const oversized = new Uint8Array(89_734);
    Object.defineProperty(oversized, 'byteLength', { get() { getterCalls++; return 89_729; } });
    await assert.rejects(planAndroidV5NativeSizedRichJsonCsv(host.ports, { ...frames, renderBatch: oversized }, binding), invalid);
    const accessor = Object.defineProperty({ ...frames }, 'renderBatch', { get() { getterCalls++; return frames.renderBatch; } });
    await assert.rejects(planAndroidV5NativeSizedRichJsonCsv(host.ports, accessor, binding), invalid);
    const { frameByteLength: _sizes, ...fixed } = binding;
    await assert.rejects(planAndroidV5BoundRichJsonCsv(host.ports, frames, fixed), invalid);
    assert.equal(getterCalls, 0);
    assert.equal(host.trace.opened, 0);
    assert.deepEqual(host.trace.yields, []);
  } finally {
    await host.dispose();
  }
});

test('whole transport custody precedes grammar and cooperative work', async () => {
  const sample = measured.cases.first;
  for (const finalDigestMatches of [false, true]) {
    const host = tracedHost();
    const frames = frameBytes(sample);
    const binding = nativeBinding(sample);
    frames.renderConfiguration[0] = 0; // invalid JSON, with a correct first-frame digest
    binding.frameSha256.renderConfiguration = digest(frames.renderConfiguration);
    if (!finalDigestMatches) binding.frameSha256.semanticResult = '0'.repeat(64);
    try {
      await assert.rejects(planAndroidV5NativeSizedRichJsonCsv(host.ports, frames, binding), invalid);
      assert.equal(host.trace.finished, 3);
      assert.equal(host.trace.opened, 3);
      assert.deepEqual(host.trace.yields, []);
      assert.equal(host.inspection().hashCount, 0);
    } finally {
      await host.dispose();
    }
  }
});

test('correct individual hashes cannot mix cohort IDs, link a foreign date, or replace declared custody', async () => {
  const sample = measured.cases.first;
  const other = measured.cases.repeat;
  for (const changed of [
    ...names.map(name => (frames, binding) => {
      frames[name] = frameBytes(other)[name];
      binding.frameSha256[name] = digest(frames[name]);
    }),
    (_, binding) => { binding.requestId = other.binding.requestId; },
    (_, binding) => { binding.ownerDate = '2026-03-15'; },
  ]) {
    const host = tracedHost();
    const frames = frameBytes(sample);
    const binding = nativeBinding(sample);
    changed(frames, binding);
    try {
      await assert.rejects(planAndroidV5NativeSizedRichJsonCsv(host.ports, frames, binding), invalid);
      assert.equal(host.trace.finished, 3);
      assert.equal(host.trace.opened, 3);
      assert.equal(host.inspection().hashCount, 0);
    } finally {
      await host.dispose();
    }
  }
});

test('frames and binding are copied before the first async SHA call', async () => {
  const sample = measured.cases.first;
  const frames = frameBytes(sample);
  const binding = nativeBinding(sample);
  const host = tracedHost();
  const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
    if (host.trace.opened === 0) {
      for (const name of names) frames[name].fill(0);
      binding.requestId = measured.cases.repeat.binding.requestId;
      binding.ownerDate = '2026-03-15';
      binding.frameSha256.semanticResult = '0'.repeat(64);
      binding.frameByteLength.renderBatch = 89_733;
    }
    return host.ports.sha256.create();
  } } };
  try {
    exact(await planAndroidV5NativeSizedRichJsonCsv(ports, frames, binding), sample);
    assert.deepEqual(host.trace.yields, [3, 5]);
    assert.equal(host.inspection().hashCount, 0);
  } finally {
    await host.dispose();
  }
});

test('first cooperative cancellation, late cancellation, and update failure release every native handle', async () => {
  const sample = measured.cases.repeat;
  for (const abortAt of [3, 5]) {
    const host = tracedHost({ abortAt });
    try {
      await assert.rejects(planAndroidV5NativeSizedRichJsonCsv(host.ports, frameBytes(sample), nativeBinding(sample)),
        error => error === host.reason);
      assert.equal(host.trace.opened, abortAt);
      assert.equal(host.trace.finished, abortAt);
      assert.deepEqual(host.trace.yields, abortAt === 3 ? [3] : [3, 5]);
      assert.equal(host.inspection().hashCount, 0);
    } finally {
      await host.dispose();
    }
  }
  const failing = tracedHost({ failUpdateAt: 3 });
  try {
    await assert.rejects(planAndroidV5NativeSizedRichJsonCsv(failing.ports, frameBytes(sample), nativeBinding(sample)), unavailable);
    assert.equal(failing.trace.opened, 3);
    assert.equal(failing.trace.finished, 2);
    assert.equal(failing.trace.discarded, 1);
    assert.deepEqual(failing.trace.yields, []);
    assert.equal(failing.inspection().hashCount, 0);
  } finally {
    await failing.dispose();
  }
  const retry = tracedHost();
  try {
    exact(await planAndroidV5NativeSizedRichJsonCsv(retry.ports, frameBytes(sample), nativeBinding(sample)), sample);
    assert.equal(retry.inspection().hashCount, 0);
  } finally {
    await retry.dispose();
  }
});
