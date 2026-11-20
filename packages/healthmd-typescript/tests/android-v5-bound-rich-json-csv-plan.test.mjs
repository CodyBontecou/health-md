import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  AndroidV5RichJsonSingletonFailure, planAndroidV5BoundRichJsonCsv, planAndroidV5RichJsonCsv,
  planAndroidV5RichJsonSingleton,
} from '../dist/operations/android-v5-rich-json-singleton-plan.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const digest = raw => createHash('sha256').update(raw).digest('hex');
const fixture = readFileSync(new URL('./fixtures/android-v5-bound-rich-json-csv-native-v1.json', import.meta.url));
assert.equal(digest(fixture), 'dd438eaed3d5ef5d25cd5ef7481b0903e9c5e60174253642f840eb9aeb56a395');
const { cases } = JSON.parse(fixture);
const inputs = sample => Object.fromEntries(Object.entries(sample.frames_utf8).map(([name, raw]) => [name, Buffer.from(raw)]));
const binding = sample => ({ ...sample.binding, frameSha256: { ...sample.binding.frameSha256 } });
const failure = code => error =>
  error instanceof AndroidV5RichJsonSingletonFailure && error.code === code && error.message === code;

function verifyExact(actual, sample) {
  assert.equal(actual.plan.request_id, sample.binding.requestId);
  assert.equal(actual.plan.session_id, sample.binding.sessionId);
  assert.equal(actual.plan.total_byte_count, 25_313);
  assert.deepEqual(actual.plan.items.map(item => item.relative_path),
    ['health/2026-03-15.json', 'health/2026-03-15.csv']);
  const expected = Buffer.from(sample.standalone_plan_utf8);
  const oracle = JSON.parse(expected);
  assert.equal(digest(expected), sample.standalone_plan_sha256);
  assert.equal(expected.length, 34_584);
  const wire = {
    ...actual.plan,
    items: actual.plan.items.map((row, index) => {
      const bytes = Buffer.from(actual.artifactBytes[index]);
      assert.equal(row.artifact_id, oracle.items[index].artifact_id);
      assert.equal(digest(bytes), row.sha256);
      assert.deepEqual(bytes, Buffer.from(oracle.items[index].content_base64, 'base64'));
      const { byte_count, sha256, ...identity } = row;
      return { ...identity, content_base64: bytes.toString('base64'), byte_count, sha256 };
    }),
  };
  assert.deepEqual(Buffer.from(JSON.stringify(wire)), expected);
  const { items, total_byte_count, ...header } = actual.plan;
  const kotlin = {
    ...header, total_byte_count,
    items: items.map((row, index) => ({ ...row, content_base64: Buffer.from(actual.artifactBytes[index]).toString('base64') })),
  };
  assert.equal(digest(Buffer.from(JSON.stringify(kotlin))), sample.kotlin_plan_sha256);
}

test('visible native UUIDs and custody bind two exact fresh Rust plans and ordered artifact IDs', async () => {
  const host = createShadowTestPorts();
  try {
    const seen = new Set();
    for (const sample of Object.values(cases)) {
      const frames = inputs(sample);
      assert.deepEqual(Object.values(frames).map(frame => frame.length), [1215, 89_733, 41_564]);
      for (const [name, bytes] of Object.entries(frames)) assert.equal(digest(bytes), sample.binding.frameSha256[name]);
      const result = await planAndroidV5BoundRichJsonCsv(host.ports, frames, binding(sample));
      verifyExact(result, sample);
      for (const item of result.plan.items) seen.add(item.artifact_id);
      assert.equal(host.inspection().hashCount, 0);
      await assert.rejects(planAndroidV5RichJsonCsv(host.ports, frames), failure('invalid_request'));
      await assert.rejects(planAndroidV5RichJsonSingleton(host.ports, frames), failure('invalid_request'));
    }
    assert.equal(seen.size, 4);
  } finally {
    await host.dispose();
  }
});

test('binding shape, canonical IDs, SHA and exact measured lengths refuse malformed requests', async () => {
  const host = createShadowTestPorts();
  try {
    const sample = cases.first;
    const frames = inputs(sample);
    const first = binding(sample);
    const mutations = [
      undefined, null, { ...first, enginePin: 'rust' },
      { ...first, requestId: first.requestId.toUpperCase() },
      { ...first, sessionId: first.requestId },
      { ...first, requestId: first.requestId.replace(/(-[0-9a-f]{4}-)4/u, '$15') },
      { ...first, ownerDate: '2026-02-30' },
      { ...first, ownerDate: '2026-03-16' },
      { ...first, frameSha256: null },
      { ...first, frameSha256: { ...first.frameSha256, renderBatch: 'a'.repeat(63) } },
      { ...first, frameSha256: { ...first.frameSha256, renderBatch: 'A'.repeat(64) } },
      { ...first, frameSha256: { ...first.frameSha256, renderBatch: '0'.repeat(64) } },
    ];
    for (const wrong of mutations) {
      await assert.rejects(planAndroidV5BoundRichJsonCsv(host.ports, frames, wrong), failure('invalid_request'));
      assert.equal(host.inspection().hashCount, 0);
    }
    await assert.rejects(planAndroidV5BoundRichJsonCsv(host.ports,
      { ...frames, semanticResult: new Uint8Array(41_565) }, first), failure('invalid_request'));
  } finally {
    await host.dispose();
  }
});

test('native binding only reads required own data properties and refuses hidden fields', async () => {
  const host = createShadowTestPorts();
  const sample = cases.first;
  const first = binding(sample);
  let getters = 0;
  let handles = 0;
  const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
    handles++;
    return host.ports.sha256.create();
  } } };
  const hidden = Object.defineProperty(binding(sample), 'enginePin', { value: 'rust' });
  const nestedHidden = binding(sample);
  Object.defineProperty(nestedHidden.frameSha256, Symbol('unexpected'), { value: 'unexpected' });
  const topAccessor = Object.defineProperty(binding(sample), 'requestId', { get() {
    getters++;
    return first.requestId;
  } });
  const nestedAccessor = binding(sample);
  Object.defineProperty(nestedAccessor.frameSha256, 'renderBatch', { get() {
    getters++;
    return first.frameSha256.renderBatch;
  } });
  const inherited = { ...first };
  delete inherited.ownerDate;
  Object.setPrototypeOf(inherited, { ownerDate: first.ownerDate });
  Object.defineProperty(inherited, 'differentField', { value: 0 });
  try {
    for (const wrong of [hidden, nestedHidden, topAccessor, nestedAccessor, inherited]) {
      await assert.rejects(planAndroidV5BoundRichJsonCsv(ports, inputs(sample), wrong), failure('invalid_request'));
    }
    assert.equal(getters, 0);
    assert.equal(handles, 0);
  } finally {
    await host.dispose();
  }
});

test('mixing actual cohorts rejects even when every offered frame hash is correct', async () => {
  const host = createShadowTestPorts();
  try {
    const first = inputs(cases.first);
    const repeat = inputs(cases.repeat);
    for (const key of ['renderBatch', 'semanticResult', 'renderConfiguration']) {
      const frames = { ...first, [key]: repeat[key] };
      const bound = binding(cases.first);
      bound.frameSha256[key] = cases.repeat.binding.frameSha256[key];
      await assert.rejects(planAndroidV5BoundRichJsonCsv(host.ports, frames, bound), failure('invalid_request'));
      assert.equal(host.inspection().hashCount, 0);
    }
    const wrong = binding(cases.first);
    wrong.requestId = cases.repeat.binding.requestId;
    await assert.rejects(planAndroidV5BoundRichJsonCsv(host.ports, first, wrong), failure('invalid_request'));
  } finally {
    await host.dispose();
  }
});

test('live input and native custody metadata are snapshotted before the first port yield', async () => {
  const host = createShadowTestPorts();
  const sample = cases.first;
  const frames = inputs(sample);
  const bound = binding(sample);
  let calls = 0;
  const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
    if (++calls === 1) {
      Object.values(frames).forEach(frame => frame.fill(0));
      bound.requestId = cases.repeat.binding.requestId;
      bound.ownerDate = '2026-03-16';
      bound.frameSha256.semanticResult = 'a'.repeat(64);
    }
    return host.ports.sha256.create();
  } } };
  try {
    verifyExact(await planAndroidV5BoundRichJsonCsv(ports, frames, bound), sample);
    assert.equal(calls, 7);
  } finally {
    await host.dispose();
  }
});

test('bound cooperative cancellation after JSON returns no partial pair and leaves no open digests', async () => {
  const host = createShadowTestPorts();
  const sample = cases.repeat;
  const reason = new Error('synthetic native cancellation');
  let finished = 0;
  const ports = { ...host.ports, sha256: { ...host.ports.sha256, async finish(handle) {
    const result = await host.ports.sha256.finish(handle);
    finished++;
    return result;
  } }, async yieldToHost() {
    if (finished === 5) throw reason;
    await host.ports.yieldToHost();
  } };
  try {
    await assert.rejects(planAndroidV5BoundRichJsonCsv(ports, inputs(sample), binding(sample)), error => error === reason);
    assert.equal(finished, 5);
    assert.equal(host.inspection().hashCount, 0);
    verifyExact(await planAndroidV5BoundRichJsonCsv(host.ports, inputs(sample), binding(sample)), sample);
  } finally {
    await host.dispose();
  }
});
