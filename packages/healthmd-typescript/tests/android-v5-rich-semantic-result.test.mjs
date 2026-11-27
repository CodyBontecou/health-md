import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { computeAndroidV5RichSemanticResult } from '../dist/operations/android-v5-rich-semantic-result.js';
import { createV5CapturedShadowControl } from '../dist/operations/android-v5-captured-shadow-control.js';
import { planAndroidV5NativeSizedRichJsonCsv } from '../dist/operations/android-v5-rich-json-singleton-plan.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const neverCancelled = { isCancelled: () => false };
const idle = async () => {};

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readFixture(name, sha256) {
  const bytes = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  assert.equal(digest(bytes), sha256);
  return JSON.parse(bytes);
}

const inputs = readFixture('android-v5-rich-native-semantic-input-v1.json',
  'c004cc7780d81e7ee604d09f7536c0a1275090f9f87a031fbc2eb5d41844c66c');
assert.equal(inputs.version, 1);
const cases = inputs.cases.map(input => {
  const configuration = Buffer.from(input.configurationUtf8);
  const batch = Buffer.from(input.batchUtf8);
  assert.equal(digest(configuration), input.configurationSha256);
  assert.equal(digest(batch), input.batchSha256);
  const native = readFixture(input.nativePairFixture, input.nativePairSha256).cases.first;
  return { configuration, batch, native };
});
assert.equal(cases.length, 2);

const previewPart = 'acceptV5PreviewSemanticPart';
async function command(host, op, fields = {}, bytes = Buffer.alloc(0)) {
  return JSON.parse(await host.execute(JSON.stringify({ version: 1, op, ...fields }), bytes.toString('base64')));
}

async function uploadPreview(host, { configuration, batch }, identity = digest(batch)) {
  const descriptor = Buffer.from(JSON.stringify({
    zone: 'UTC',
    configuration: { byteLength: configuration.length, sha256: digest(configuration) },
    batch: { byteLength: batch.length, sha256: identity },
  }));
  const frames = [descriptor, configuration, batch.subarray(0, 65_536), batch.subarray(65_536)];
  for (const [index, bytes] of frames.entries()) {
    assert.deepEqual(await command(host, previewPart, { index }, bytes),
      { ok: true, result: { nextPart: index + 1 } });
  }
}

test('preview transport publishes one canonical result from each frozen capture', async () => {
  for (const entry of cases) {
    const host = createV5CapturedShadowControl(createShadowTestPorts().ports);
    await uploadPreview(host, entry);
    const expected = Buffer.from(entry.native.frames_utf8.semanticResult);
    assert.deepEqual(await command(host, 'produceV5PreviewSemantic'), { ok: true, result: {
      byteLength: expected.length, sha256: digest(expected), contentBase64: expected.toString('base64'),
    } });
    const replay = await command(host, 'produceV5PreviewSemantic');
    assert.equal(replay.error.code, 'invalid_request');
    assert.deepEqual(await command(host, 'disposeSession'), { ok: true, result: null });
    assert.equal((await command(host, 'disposeSession')).error.code, 'invalid_request');
  }
});

test('preview transport refuses crossed and cancelled captures without publishing bytes', async () => {
  const crossed = createV5CapturedShadowControl(createShadowTestPorts().ports);
  await uploadPreview(crossed, cases[0], digest(cases[1].batch));
  assert.deepEqual(await command(crossed, 'produceV5PreviewSemantic'), { ok: false, error: {
    stage: 'render', code: 'invalid_request', message: 'invalid_request',
  } });
  assert.deepEqual(await command(crossed, 'disposeSession'), { ok: true, result: null });
  const cancel = createV5CapturedShadowControl({
    ...createShadowTestPorts().ports,
    async yieldToHost() { cancel.cancel(); },
  });
  await uploadPreview(cancel, cases[0]);
  assert.deepEqual(await command(cancel, 'produceV5PreviewSemantic'), { ok: false, error: {
    stage: 'host', code: 'host_cancelled', message: 'host_cancelled',
  } });
  assert.deepEqual(await command(cancel, 'disposeSession'), { ok: true, result: null });
});

test('TypeScript independently produces both canonical Rust results and feeds the existing ordered renderer', async () => {
  for (const { configuration, batch, native } of cases) {
    const semantic = await computeAndroidV5RichSemanticResult(configuration, batch, neverCancelled, idle);
    assert.deepEqual(Buffer.from(semantic), Buffer.from(native.frames_utf8.semanticResult));
    const renderConfiguration = Buffer.from(native.frames_utf8.renderConfiguration);
    const renderBatch = Buffer.from(native.frames_utf8.renderBatch);
    const frames = { renderConfiguration, renderBatch, semanticResult: semantic };
    const { plan, artifactBytes } = await planAndroidV5NativeSizedRichJsonCsv(createShadowTestPorts().ports, frames, {
      ...native.binding,
      frameByteLength: Object.fromEntries(Object.entries(frames).map(([name, bytes]) => [name, bytes.length])),
    });
    const expected = JSON.parse(native.standalone_plan_utf8);
    const descriptors = expected.items.map(({ content_base64, ...descriptor }, index) => {
      assert.deepEqual(Buffer.from(artifactBytes[index]), Buffer.from(content_base64, 'base64'));
      return descriptor;
    });
    assert.deepEqual(plan, { ...expected, items: descriptors });
  }
});

test('unsupported shape and cancellation expose no partial semantic result', async () => {
  const { configuration, batch } = cases[0];
  await assert.rejects(computeAndroidV5RichSemanticResult(configuration, batch.subarray(2), neverCancelled, idle),
    { code: 'host_scope_unsupported' });
  await assert.rejects(computeAndroidV5RichSemanticResult(configuration, batch.subarray(1), neverCancelled, idle),
    { code: 'invalid_semantic_batch' });
  await assert.equal(await computeAndroidV5RichSemanticResult(configuration, batch,
    { isCancelled: () => true }, async () => assert.fail('cancelled input must not yield')), null);
  let yields = 0;
  assert.equal(await computeAndroidV5RichSemanticResult(configuration, batch,
    { isCancelled: () => yields >= 5 }, async () => { yields++; }), null);
  assert.equal(yields, 5);
});

test('a host yielding during parsing cannot change either admitted snapshot', async () => {
  const { configuration, batch, native } = cases[0];
  const mutableConfiguration = Buffer.from(configuration);
  const mutableBatch = Buffer.from(batch);
  const result = await computeAndroidV5RichSemanticResult(mutableConfiguration, mutableBatch, neverCancelled, async () => {
    mutableConfiguration.fill(0);
    mutableBatch.fill(0);
  });
  assert.equal(digest(result), native.binding.frameSha256.semanticResult);
});
