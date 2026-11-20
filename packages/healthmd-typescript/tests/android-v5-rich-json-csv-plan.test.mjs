import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  AndroidV5RichJsonSingletonFailure, planAndroidV5RichJsonCsv, planAndroidV5RichJsonSingleton,
} from '../dist/operations/android-v5-rich-json-singleton-plan.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fixtureBytes = readFileSync(new URL('./fixtures/android-v5-rich-json-csv-render-custody-v1.json', import.meta.url));
assert.equal(digest(fixtureBytes), '0c014fdc9dce74204bd2668ff83fdfb43b3207f3a752443cefc46ceddf81a856');
const fixture = JSON.parse(fixtureBytes);
const expectedPlan = Buffer.from(fixture.standalone_expected_plan_utf8);
const newFrames = () => Object.fromEntries(Object.entries(fixture.frames_utf8).map(([name, text]) => [name, Buffer.from(text)]));
const failure = code => error =>
  error instanceof AndroidV5RichJsonSingletonFailure && error.code === code && error.message === code;

function verifyPair(actual) {
  const oracle = JSON.parse(expectedPlan);
  const paths = ['health/2026-03-15.json', 'health/2026-03-15.csv'];
  assert.deepEqual(actual.plan.items.map(item => item.relative_path), paths);
  assert.deepEqual(actual.artifactBytes.map(body => body.length), [13_635, 11_678]);
  assert.equal(actual.plan.total_byte_count, 25_313);
  const standalone = {
    ...actual.plan,
    items: actual.plan.items.map((row, i) => {
      const body = Buffer.from(actual.artifactBytes[i]);
      assert.equal(digest(body), row.sha256);
      assert.deepEqual(body, Buffer.from(oracle.items[i].content_base64, 'base64'));
      return {
        artifact_id: row.artifact_id, relative_path: row.relative_path, media_type: row.media_type, write_mode: row.write_mode,
        content_base64: body.toString('base64'), byte_count: row.byte_count, sha256: row.sha256,
      };
    }),
  };
  assert.deepEqual(Buffer.from(JSON.stringify(standalone)), expectedPlan);
  const native = {
    schema: actual.plan.schema, artifact_plan_version: actual.plan.artifact_plan_version,
    request_id: actual.plan.request_id, session_id: actual.plan.session_id, profile: actual.plan.profile,
    total_byte_count: actual.plan.total_byte_count,
    items: actual.plan.items.map((row, i) => ({ ...row, content_base64: Buffer.from(actual.artifactBytes[i]).toString('base64') })),
  };
  assert.equal(digest(Buffer.from(JSON.stringify(native))), fixture.kotlin_jni_expected_sha256);
}

test('sealed rich v5 pair produces both exact ordered artifacts before exposing a plan', async () => {
  const host = createShadowTestPorts();
  try {
    const frames = newFrames();
    for (const [name, bytes] of Object.entries(frames)) assert.equal(digest(bytes), fixture.frame_sha256[name]);
    assert.equal(digest(expectedPlan), fixture.standalone_expected_sha256);
    const updates = [];
    let current;
    const ports = { ...host.ports, sha256: { ...host.ports.sha256,
      async create() {
        current = [];
        updates.push(current);
        return host.ports.sha256.create();
      },
      async update(handle, bytes) {
        current.push(bytes.length);
        await host.ports.sha256.update(handle, bytes);
      },
    } };
    verifyPair(await planAndroidV5RichJsonCsv(ports, frames));
    assert.equal(updates.length, 7);
    assert.deepEqual(updates.slice(0, 4), [[1205], [65_536, 24_196], [41_563], [13_635]]);
    assert.deepEqual(updates[5], [11_678]);
    assert.equal(host.inspection().hashCount, 0);
  } finally {
    await host.dispose();
  }
});

function mutate(key, from, to) {
  const frames = newFrames();
  const original = frames[key].toString('utf8');
  assert.ok(original.includes(from), from);
  return { ...frames, [key]: Buffer.from(original.replace(from, to)) };
}

test('pair rejects configuration, custody and CSV row mutations plus cross-operation substitution', async () => {
  const host = createShadowTestPorts();
  const single = JSON.parse(readFileSync(new URL('./fixtures/android-v5-rich-json-singleton-render-custody-v1.json', import.meta.url)));
  const singleFrames = Object.fromEntries(Object.entries(single.frames_utf8).map(([key, value]) => [key, Buffer.from(value)]));
  const malformed = newFrames();
  malformed.renderBatch[0] = 0x80;
  const mutations = [
    mutate('renderConfiguration', '"formats":["json","csv"]', '"formats":["csv","json"]'),
    mutate('renderConfiguration', '"formats":["json","csv"]', '"formats":["json","obsidian_bases"]'),
    mutate('renderConfiguration', 'android_analytical_v5', 'android_analytical_v7'),
    mutate('renderConfiguration', '56def644', '76def644'),
    mutate('renderConfiguration', '"calendar_time_zone":"UTC"', '"calendar_time_zone":"CET"'),
    mutate('renderConfiguration', '"base_directory":"health"', '"base_directory":"../tmp"'),
    mutate('renderConfiguration', '"write_mode":"overwrite"', '"write_mode":"api_post"'),
    mutate('renderConfiguration', '"rollups":null', '"engine_pin":"rust"'),
    mutate('renderBatch', '"csv_rows":[', '"csv_rows":{'),
    mutate('renderBatch', '1.7805399999999998', '1.7805399999999999'),
    mutate('semanticResult', '"3ffc7d1782d38476"', '"3ffc7d1782d38477"'),
    { ...newFrames(), renderBatch: new Uint8Array(89_733) },
    malformed,
    singleFrames,
  ];
  try {
    let created = 0;
    const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
      created++;
      return host.ports.sha256.create();
    } } };
    for (const frames of mutations) {
      created = 0;
      await assert.rejects(planAndroidV5RichJsonCsv(ports, frames), failure('invalid_request'));
      assert.ok(created <= 3);
      assert.equal(host.inspection().hashCount, 0);
    }
    await assert.rejects(planAndroidV5RichJsonSingleton(ports, newFrames()), failure('invalid_request'));
  } finally {
    await host.dispose();
  }
});

test('pair snapshots all frames before asynchronous custody can mutate caller storage', async () => {
  const host = createShadowTestPorts();
  const frames = newFrames();
  let creates = 0;
  const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
    if (++creates === 1) for (const source of Object.values(frames)) source.fill(0);
    return host.ports.sha256.create();
  } } };
  try {
    verifyPair(await planAndroidV5RichJsonCsv(ports, frames));
    assert.equal(creates, 7);
  } finally {
    await host.dispose();
  }
});

test('CSV identity failure after JSON keeps the pair private, releases handles and permits exact retry', async () => {
  const host = createShadowTestPorts();
  let creates = 0;
  let discarded = 0;
  const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
    creates++;
    return host.ports.sha256.create();
  }, async update(handle, bytes) {
    if (creates === 7) throw new Error('synthetic host detail');
    await host.ports.sha256.update(handle, bytes);
  }, async discard(handle) {
    discarded++;
    await host.ports.sha256.discard(handle);
  } } };
  try {
    await assert.rejects(planAndroidV5RichJsonCsv(ports, newFrames()), failure('hash_unavailable'));
    assert.equal(discarded, 1);
    assert.equal(host.inspection().hashCount, 0);
    verifyPair(await planAndroidV5RichJsonCsv(host.ports, newFrames()));
  } finally {
    await host.dispose();
  }
});

test('cooperative cancellation between artifacts exposes no partial plan and disposes cleanly', async () => {
  const host = createShadowTestPorts();
  const cancelled = new Error('synthetic cancellation');
  let completed = 0;
  const ports = { ...host.ports, sha256: { ...host.ports.sha256, async finish(handle) {
    const sha = await host.ports.sha256.finish(handle);
    completed++;
    return sha;
  } }, async yieldToHost() {
    if (completed === 5) {
      await host.dispose();
      throw cancelled;
    }
    await host.ports.yieldToHost();
  } };
  try {
    await assert.rejects(planAndroidV5RichJsonCsv(ports, newFrames()), error => error === cancelled);
    assert.equal(completed, 5);
    assert.equal(host.inspection().hashCount, 0);
    await assert.rejects(planAndroidV5RichJsonCsv(host.ports, newFrames()), failure('hash_unavailable'));
  } finally {
    await host.dispose();
  }
});
