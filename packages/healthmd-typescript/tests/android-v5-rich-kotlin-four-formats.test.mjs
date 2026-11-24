import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  AndroidV5RichJsonSingletonFailure, planAndroidV5NativeBoundKotlinFourFormats, planAndroidV5RichJsonCsv,
  planAndroidV5RichKotlinFourFormats,
} from '../dist/operations/android-v5-rich-json-singleton-plan.js';
import { createV5FourFormatShadowControl } from '../dist/operations/android-v5-native-bound-shadow-control.js';
import { createV5CapturedShadowControl } from '../dist/operations/android-v5-captured-shadow-control.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fixtureBytes = readFileSync(new URL('./fixtures/android-v5-rich-kotlin-four-format-native-v1.json', import.meta.url));
assert.equal(digest(fixtureBytes), '7096b36eca7a654eace706cfdf0c30f6d557a19d215a29c4bf8e7aa3c03b9e13');
const fixture = JSON.parse(fixtureBytes);
const expected = JSON.parse(fixture.native_plan_utf8);
const frames = () => Object.fromEntries(Object.entries(fixture.frames_utf8).map(([name, text]) => [name, Buffer.from(text)]));
const invalid = error => error instanceof AndroidV5RichJsonSingletonFailure && error.code === 'invalid_request';

test('the four-format replay matches the Kotlin writer and preserves both original Rust mismatches', async () => {
  const host = createShadowTestPorts();
  try {
    const owned = frames();
    for (const [name, bytes] of Object.entries(owned)) assert.equal(digest(bytes), fixture.frame_sha256[name]);
    assert.equal(digest(fixture.native_plan_utf8), fixture.native_plan_sha256);
    assert.notEqual(fixture.native_plan_sha256, fixture.retained_rust_plan_sha256);
    const { plan, artifactBytes } = await planAndroidV5RichKotlinFourFormats(host.ports, owned);
    assert.deepEqual(artifactBytes.map(body => body.length), [8_239, 4_211, 13_635, 11_678]);
    assert.equal(plan.total_byte_count, 37_763);
    assert.deepEqual({ ...plan, items: plan.items.map((item, index) => ({
      ...item, content_base64: Buffer.from(artifactBytes[index]).toString('base64'),
    })) }, expected);
    assert.deepEqual(plan.items.map((item, index) => item.sha256 === fixture.retained_rust_item_sha256[index]),
      [false, false, true, true]);
    assert.equal(host.inspection().hashCount, 0);
  } finally {
    await host.dispose();
  }
});

test('four-format admission rejects changed presentation and cross-operation custody', async () => {
  const host = createShadowTestPorts();
  const pair = JSON.parse(readFileSync(new URL('./fixtures/android-v5-rich-json-csv-render-custody-v1.json', import.meta.url)));
  let created = 0;
  const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
    created++;
    return host.ports.sha256.create();
  } } };
  try {
    for (const name of ['renderConfiguration', 'renderBatch', 'semanticResult']) {
      const changed = frames();
      changed[name][changed[name].length - 3] ^= 1;
      created = 0;
      await assert.rejects(planAndroidV5RichKotlinFourFormats(ports, changed), invalid);
      assert.ok(created <= 3);
      assert.equal(host.inspection().hashCount, 0);
    }
    const pairFrames = Object.fromEntries(Object.entries(pair.frames_utf8).map(([name, text]) => [name, Buffer.from(text)]));
    await assert.rejects(planAndroidV5RichKotlinFourFormats(ports, pairFrames), invalid);
    await assert.rejects(planAndroidV5RichJsonCsv(ports, frames()), invalid);
  } finally {
    await host.dispose();
  }
});

test('cancellation after Markdown identity leaves no partial plan or open hash', async () => {
  const host = createShadowTestPorts();
  const cancelled = new Error('cancelled after Markdown');
  const inputs = frames();
  let created = 0;
  const ports = {
    ...host.ports,
    sha256: { ...host.ports.sha256, async create() {
      if (++created === 1) for (const source of Object.values(inputs)) source.fill(0);
      return host.ports.sha256.create();
    } },
    async yieldToHost() {
      if (created === 5) throw cancelled;
    },
  };
  try {
    await assert.rejects(planAndroidV5RichKotlinFourFormats(ports, inputs), error => error === cancelled);
    assert.equal(created, 5); // Three input digests and two Markdown hashes.
    assert.equal(host.inspection().hashCount, 0);
    const retry = await planAndroidV5RichKotlinFourFormats(host.ports, frames());
    assert.deepEqual(retry.plan.items.map(item => item.artifact_id), expected.items.map(item => item.artifact_id));
  } finally {
    await host.dispose();
  }
});

function writerBoundInput() {
  const requestId = '23456789-abcd-4def-8901-23456789abcd';
  const sessionId = 'abcdef12-3456-4789-abcd-ef1234567890';
  const rebound = Object.fromEntries(Object.entries(fixture.frames_utf8).map(([name, text]) => [
    name, Buffer.from(text
      .replaceAll(`"request_id":"${expected.request_id}"`, `"request_id":"${requestId}"`)
      .replaceAll(`"session_id":"${expected.session_id}"`, `"session_id":"${sessionId}"`)),
  ]));
  const binding = {
    requestId, sessionId, ownerDate: '2026-03-15',
    frameSha256: Object.fromEntries(Object.entries(rebound).map(([name, bytes]) => [name, digest(bytes)])),
    frameByteLength: Object.fromEntries(Object.entries(rebound).map(([name, bytes]) => [name, bytes.length])),
  };
  assert.deepEqual(Object.values(binding.frameByteLength), [1243, 94_888, 41_564]);
  return { requestId, sessionId, rebound, binding };
}

test('writer-bound replay ties all four identities to one owner and three exact frames', async () => {
  const { requestId, sessionId, rebound, binding } = writerBoundInput();
  const host = createShadowTestPorts();
  try {
    const { plan, artifactBytes } = await planAndroidV5NativeBoundKotlinFourFormats(host.ports, rebound, binding);
    const items = expected.items.map((item, index) => {
      const body = Buffer.from(artifactBytes[index]);
      assert.deepEqual(body, Buffer.from(item.content_base64, 'base64'));
      const hash = createHash('sha256').update('healthmd.artifact_id.v1\0');
      for (const value of [requestId, sessionId, expected.profile, item.relative_path, item.media_type, item.write_mode, item.sha256]) {
        const field = Buffer.from(value);
        const length = Buffer.alloc(8);
        length.writeBigUInt64BE(BigInt(field.length));
        hash.update(length).update(field);
      }
      return { ...item, artifact_id: hash.digest('hex') };
    });
    assert.deepEqual({ ...plan, items: plan.items.map((item, index) =>
      ({ ...item, content_base64: Buffer.from(artifactBytes[index]).toString('base64') })) },
    { ...expected, request_id: requestId, session_id: sessionId, items });
    await assert.rejects(planAndroidV5NativeBoundKotlinFourFormats(host.ports, rebound, { ...binding, ownerDate: '2026-03-16' }), invalid);
    await assert.rejects(planAndroidV5NativeBoundKotlinFourFormats(host.ports, rebound, { ...binding, requestId: sessionId }), invalid);
    await assert.rejects(planAndroidV5NativeBoundKotlinFourFormats(host.ports, frames(), binding), invalid);
    const changed = Buffer.from(rebound.semanticResult);
    changed[changed.length - 3] ^= 1;
    await assert.rejects(planAndroidV5NativeBoundKotlinFourFormats(host.ports, { ...rebound, semanticResult: changed }, binding), invalid);
    assert.equal(host.inspection().hashCount, 0);
  } finally {
    await host.dispose();
  }
});

test('maintained debug control accepts one bounded plan and cancels between artifact identities', async () => {
  const { binding, rebound } = writerBoundInput();
  const uplink = [Buffer.from(JSON.stringify(binding)), rebound.renderConfiguration,
    rebound.renderBatch.subarray(0, 65_536), rebound.renderBatch.subarray(65_536), rebound.semanticResult];
  for (const cancelled of [false, true]) {
    const host = createShadowTestPorts();
    let finishes = 0;
    const control = createV5FourFormatShadowControl({
      ...host.ports,
      sha256: { ...host.ports.sha256, async finish(handle) {
        finishes++;
        return host.ports.sha256.finish(handle);
      } },
      async yieldToHost() {
        if (cancelled && finishes === 5) control.cancel();
      },
    });
    const send = async (op, chunk = '', fields = {}) =>
      JSON.parse(await control.execute(JSON.stringify({ version: 1, op, ...fields }), chunk));
    try {
      const accept = 'acceptBoundV5FourFormatsPart';
      assert.equal((await send(accept, uplink[0].toString('base64'), { index: 1 })).ok, false);
      for (const [index, bytes] of uplink.entries()) {
        assert.deepEqual(await send(accept, bytes.toString('base64'), { index }),
          { ok: true, result: { nextPart: index + 1 } });
      }
      const response = await send('planBoundV5FourFormats');
      if (cancelled) {
        assert.deepEqual(response, { ok: false, error: { stage: 'host', code: 'host_cancelled', message: 'host_cancelled' } });
        assert.equal(finishes, 5);
      } else {
        assert.equal(response.ok, true);
        assert.equal(response.result.plan.request_id, binding.requestId);
        assert.equal(response.result.plan.session_id, binding.sessionId);
        assert.deepEqual(response.result.chunksBase64, expected.items.map(item => item.content_base64));
        assert.equal(finishes, 11);
      }
      assert.equal((await send('planBoundV5FourFormats')).ok, false);
      assert.deepEqual(await send('disposeSession'), { ok: true, result: null });
      assert.equal(host.inspection().hashCount, 0);
    } finally {
      await host.dispose();
    }
  }
});

async function verifyCapturedFourFormats({ binding, rebound, sessionId }, source, expectedPlan) {
  const oldSession = JSON.parse(source.configurationUtf8).session_id;
  const configuration = Buffer.from(source.configurationUtf8.replaceAll(oldSession, sessionId));
  const batch = Buffer.from(source.batchUtf8.replaceAll(oldSession, sessionId));
  const capture = [Buffer.from(JSON.stringify({ configuration: digest(configuration), batch: digest(batch) })),
    configuration, batch.subarray(0, 65_536), batch.subarray(65_536)];

  for (const crossed of [false, true]) {
    const host = createShadowTestPorts();
    const control = createV5CapturedShadowControl(host.ports);
    const send = async (op, bytes = Buffer.alloc(0), index) =>
      JSON.parse(await control.execute(JSON.stringify({ version: 1, op, index }), bytes.toString('base64')));
    const frameSha256 = crossed ? { ...binding.frameSha256, semanticResult: '0'.repeat(64) } : binding.frameSha256;
    const render = [Buffer.from(JSON.stringify({ ...binding, frameSha256 })), rebound.renderConfiguration,
      rebound.renderBatch.subarray(0, 65_536), rebound.renderBatch.subarray(65_536)];
    try {
      for (const [index, bytes] of capture.entries()) {
        assert.deepEqual(await send('acceptV5CapturedSemanticPart', bytes, index),
          { ok: true, result: { nextPart: index + 1 } });
      }
      assert.deepEqual(await send('produceV5CapturedSemantic'), { ok: true, result: null });
      for (const [index, bytes] of render.entries()) {
        assert.deepEqual(await send('acceptBoundV5FourFormatsPart', bytes, index),
          { ok: true, result: { nextPart: index + 1 } });
      }
      const reply = await send('planBoundV5FourFormats');
      if (crossed) {
        assert.deepEqual(reply, { ok: false, error: { stage: 'render', code: 'invalid_request', message: 'invalid_request' } });
      } else {
        assert.deepEqual(reply, { ok: true, result: {
          plan: { ...expectedPlan, items: expectedPlan.items.map(({ content_base64, ...item }) => item) },
          chunksBase64: expectedPlan.items.map(item => item.content_base64),
        } });
      }
      assert.deepEqual(await send('disposeSession'), { ok: true, result: null });
      assert.equal(host.inspection().hashCount, 0);
    } finally {
      await host.dispose();
    }
  }
}

const source = readFileSync(new URL('./fixtures/android-v5-rich-native-semantic-input-v1.json', import.meta.url));
assert.equal(digest(source), 'c004cc7780d81e7ee604d09f7536c0a1275090f9f87a031fbc2eb5d41844c66c');
const [originalCapture, followingCapture] = JSON.parse(source).cases;

test('the four-format control reduces the original capture and validates the retained semantic digest', async () => {
  const input = writerBoundInput();
  const host = createShadowTestPorts();
  try {
    const native = await planAndroidV5NativeBoundKotlinFourFormats(host.ports, input.rebound, input.binding);
    await verifyCapturedFourFormats(input, originalCapture, { ...native.plan, items: native.plan.items.map(
      (item, index) => ({ ...item, content_base64: expected.items[index].content_base64 }),
    ) });
  } finally {
    await host.dispose();
  }
});

test('the four-format control returns the second exact plan and refuses crossed native frame lengths', async () => {
  const fixture = readFileSync(new URL('./fixtures/android-v5-rich-kotlin-four-format-second-native-v1.json', import.meta.url));
  assert.equal(digest(fixture), '86284ce5afd7e155a6dbf8e7513f6e6cdce31903e8ebf0873e26a0ff52b1597d');
  const following = JSON.parse(fixture);
  assert.equal(following.semantic_donor, followingCapture.nativePairFixture);
  const donor = readFileSync(new URL(`./fixtures/${following.semantic_donor}`, import.meta.url));
  assert.equal(digest(donor), followingCapture.nativePairSha256);
  const { semanticResult } = JSON.parse(donor).cases.first.frames_utf8;
  const rebound = Object.fromEntries(Object.entries({ ...following.frames_utf8, semanticResult })
    .map(([name, value]) => [name, Buffer.from(value)]));
  const expectedPlan = JSON.parse(following.native_plan_utf8);
  assert.equal(digest(following.native_plan_utf8), following.native_plan_sha256);
  assert.notEqual(following.native_plan_sha256, following.retained_rust_plan_sha256);
  assert.deepEqual(expectedPlan.items.map((item, index) => item.sha256 === following.retained_rust_item_sha256[index]),
    [false, false, true, true]);
  for (const [name, bytes] of Object.entries(rebound)) assert.equal(digest(bytes), following.frame_sha256[name]);
  const binding = {
    requestId: expectedPlan.request_id, sessionId: expectedPlan.session_id, ownerDate: '2026-03-16',
    frameSha256: following.frame_sha256,
    frameByteLength: Object.fromEntries(Object.entries(rebound).map(([name, bytes]) => [name, bytes.length])),
  };
  await verifyCapturedFourFormats({ binding, rebound, sessionId: binding.sessionId }, followingCapture, expectedPlan);
  const host = createShadowTestPorts();
  try {
    const mixedLengths = { ...binding.frameByteLength, semanticResult: 41_564 };
    await assert.rejects(planAndroidV5NativeBoundKotlinFourFormats(host.ports, rebound,
      { ...binding, frameByteLength: mixedLengths }), invalid);
  } finally {
    await host.dispose();
  }
});
