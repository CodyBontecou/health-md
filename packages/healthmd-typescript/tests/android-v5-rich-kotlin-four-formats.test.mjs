import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  AndroidV5RichJsonSingletonFailure, planAndroidV5RichJsonCsv, planAndroidV5RichKotlinFourFormats,
} from '../dist/operations/android-v5-rich-json-singleton-plan.js';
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
