import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AndroidV5RichJsonSingletonFailure, planAndroidV5RichJsonSingleton,
} from '../dist/operations/android-v5-rich-json-singleton-plan.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fixtureBytes = readFileSync(new URL('./fixtures/android-v5-rich-json-singleton-render-custody-v1.json', import.meta.url));
assert.equal(digest(fixtureBytes), '61ddb07c9e92598542f4a85dd86123f710f03cc899879414f32437c4ea7cd9bb');
const fixture = JSON.parse(fixtureBytes);
const admittedNames = ['renderConfiguration', 'renderBatch', 'semanticResult'];
const fixtureInputs = () => Object.fromEntries(admittedNames.map(name => [name, Buffer.from(fixture.frames_utf8[name])]));
const fixtureExpected = Buffer.from(fixture.standalone_expected_plan_utf8);
const failure = code => error =>
  error instanceof AndroidV5RichJsonSingletonFailure && error.code === code && error.message === code;

function verifyPlan(actual) {
  const oracle = JSON.parse(fixtureExpected);
  const [row] = actual.plan.items;
  assert.equal(row.byte_count, 13_635);
  assert.equal(row.sha256, '6906032643a6f4c681b9177dc962ea5741fd065a1ebc24d131f221cc9a14ff7a');
  assert.equal(row.artifact_id, '8820e6ebf39e26014b0ae13f486d82f6214c2c342a32c0494c2cf574c592f63f');
  assert.deepEqual(Buffer.from(actual.artifactBytes), Buffer.from(oracle.items[0].content_base64, 'base64'));
  const content = Buffer.from(actual.artifactBytes).toString('base64');
  const standalone = {
    ...actual.plan,
    items: [{
      artifact_id: row.artifact_id, relative_path: row.relative_path, media_type: row.media_type, write_mode: row.write_mode,
      content_base64: content, byte_count: row.byte_count, sha256: row.sha256,
    }],
  };
  assert.deepEqual(Buffer.from(JSON.stringify(standalone)), fixtureExpected);
  // Distinct observed Kotlin/JNI adapter order, with the same descriptor and artifact bytes.
  const native = {
    schema: actual.plan.schema, artifact_plan_version: actual.plan.artifact_plan_version,
    request_id: actual.plan.request_id, session_id: actual.plan.session_id, profile: actual.plan.profile,
    total_byte_count: actual.plan.total_byte_count, items: [{ ...row, content_base64: content }],
  };
  assert.equal(digest(Buffer.from(JSON.stringify(native))), fixture.kotlin_jni_expected_sha256);
}

test('sealed actual rich v5 render and semantic inputs emit one exact JSON document and ordered plan', async () => {
  const host = createShadowTestPorts();
  try {
    const frames = fixtureInputs();
    for (const key of admittedNames) assert.equal(digest(frames[key]), fixture.frame_sha256[key]);
    assert.equal(digest(fixtureExpected), fixture.standalone_expected_sha256);
    const actual = await planAndroidV5RichJsonSingleton(host.ports, frames);
    verifyPlan(actual);
    assert.equal(host.inspection().hashCount, 0);
  } finally { await host.dispose(); }
});

function changed(frames, key, oldToken, newToken) {
  const original = frames[key].toString('utf8');
  assert.ok(original.includes(oldToken));
  return { ...frames, [key]: Buffer.from(original.replace(oldToken, newToken)) };
}

test('scope, route and verbatim lexeme mutations fail before artifact normalization', async () => {
  const host = createShadowTestPorts();
  const frames = fixtureInputs();
  const config = 'renderConfiguration';
  const batch = 'renderBatch';
  const semantic = 'semanticResult';
  const wrongUtf8 = Buffer.from(frames[batch]);
  wrongUtf8[0] = 0x80;
  const mutations = [
    changed(frames, config, 'android_analytical_v5', 'android_analytical_v7'),
    changed(frames, config, '56def644', '76def644'),
    changed(frames, config, '"formats":["json"]', '"formats":["csv"]'),
    changed(frames, config, '"write_mode":"overwrite"', '"write_mode":"api_post"'),
    changed(frames, config, '"base_directory":"health"', '"base_directory":"../tmp"'),
    changed(frames, config, '"rollups":null', '"engine_pin":"rust"'),
    changed(frames, config, '"locale":"en-US"', '"locale":"en-US","locale":"en-US"'),
    changed(frames, batch, '"csv_rows":null', '"csv_rows":[]'),
    changed(frames, batch, '1.7805399999999998', '1.7805399999999999'),
    changed(frames, batch, '"decimal":"1.78"', '"decimal":"1.79"'),
    changed(frames, batch, '"2026-03-15"', '"2026-03-16"'),
    changed(frames, semantic, '"completed"', '"processing"'),
    changed(frames, semantic, '"3ffc7d1782d38476"', '"3ffc7d1782d38477"'),
    { ...frames, [batch]: wrongUtf8 },
    { ...frames, [batch]: frames[semantic] },
    { ...frames, [semantic]: new Uint8Array(41_564) },
  ];
  try {
    let created = 0;
    const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
      created++;
      return host.ports.sha256.create();
    } } };
    for (const mutation of mutations) {
      created = 0;
      await assert.rejects(planAndroidV5RichJsonSingleton(ports, mutation), failure('invalid_request'));
      assert.ok(created <= 3);
      assert.equal(host.inspection().hashCount, 0);
    }
  } finally { await host.dispose(); }
});

test('caller mutations after operation start cannot replace any of the three captured frames', async () => {
  const host = createShadowTestPorts();
  const frames = fixtureInputs();
  let calls = 0;
  const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
    if (++calls === 1) for (const source of Object.values(frames)) source.fill(0);
    return host.ports.sha256.create();
  } } };
  try {
    verifyPlan(await planAndroidV5RichJsonSingleton(ports, frames));
    assert.equal(calls, 5);
    assert.equal(host.inspection().hashCount, 0);
  } finally { await host.dispose(); }
});

test('late host failure releases the unfinished identity handle and retry renders exact bytes', async () => {
  const host = createShadowTestPorts();
  try {
    let creates = 0;
    let discarded = 0;
    const ports = { ...host.ports, sha256: { ...host.ports.sha256, async create() {
      creates++;
      return host.ports.sha256.create();
    }, async update(handle, bytes) {
      if (creates === 5) throw new Error('synthetic private host detail');
      await host.ports.sha256.update(handle, bytes);
    }, async discard(handle) {
      discarded++;
      await host.ports.sha256.discard(handle);
    } } };
    await assert.rejects(planAndroidV5RichJsonSingleton(ports, fixtureInputs()), failure('hash_unavailable'));
    assert.equal(discarded, 1);
    assert.equal(host.inspection().hashCount, 0);
    verifyPlan(await planAndroidV5RichJsonSingleton(host.ports, fixtureInputs()));
  } finally { await host.dispose(); }
});
