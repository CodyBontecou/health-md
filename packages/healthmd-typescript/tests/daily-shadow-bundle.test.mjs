import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { assertCapturedControlCase } from './helpers/daily-shadow-driver.mjs';

const fixtureBytes = readFileSync(new URL('./fixtures/android-frozen-native-capture-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'), '43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92');
const fixture = JSON.parse(fixtureBytes);
const bundle = readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8');
const ambient = ['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder', 'TextDecoder',
  'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
function hostFactory() {
  const globals = Object.fromEntries(ambient.map(name => [name, undefined]));
  // Match the typed-array identity used by the injected synthetic native adapter. This grants
  // only ECMAScript data constructors, not any Node/OS authority or ambient async scheduler.
  Object.assign(globals, { Uint8Array, ArrayBuffer, DataView });
  const context = createContext(globals, { codeGeneration: { strings: false, wasm: false } });
  runInContext(bundle, context, { timeout: 2000, filename: 'daily-shadow-host.js' });
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined', name);
  assert.equal(typeof context.HealthMdDailyShadowHost?.create, 'function');
  assert.deepEqual(Object.keys(context.HealthMdDailyShadowHost), ['create', 'createControl']);
  return { context, create: context.HealthMdDailyShadowHost.create, createControl: context.HealthMdDailyShadowHost.createControl };
}
async function readExact(read, descriptor, expected) {
  const chunks = []; const length = Number(descriptor.byteCountDecimal);
  for (let at = 0; at < length;) {
    const bytes = await read(String(at), Math.min(65536, length - at));
    assert.ok(bytes.length > 0 && bytes.length <= 65536);
    chunks.push(Buffer.from(bytes)); at += bytes.length;
  }
  const actual = Buffer.concat(chunks);
  assert.equal(actual.length, length);
  assert.equal(createHash('sha256').update(actual).digest('hex'), descriptor.sha256);
  assert.deepEqual(actual, expected);
}

test('static bundled factory runs unchanged native captures with no Node/date/locale/encoding/network/timer ambient', async () => {
  const { context, create } = hostFactory();
  for (const item of fixture.cases) {
    const native = createShadowTestPorts(); const session = create(native.ports);
    try {
      await session.acceptSemanticConfiguration(Buffer.from(item.semantic_configuration_utf8));
      for (const batch of item.semantic_batches_utf8) await session.processSemanticBatch(Buffer.from(batch));
      const semantic = await session.semanticResultDescriptor();
      await readExact((...args) => session.readSemanticResult(...args), semantic, Buffer.from(item.semantic_result_utf8));
      await session.acceptRenderConfiguration(Buffer.from(item.render_configuration_utf8));
      for (const batch of item.render_batches_utf8) await session.processRenderBatch(Buffer.from(batch));
      const header = await session.finish(); const expected = JSON.parse(item.artifact_plan_utf8);
      assert.deepEqual({ ...header }, { schema: expected.schema, artifactPlanVersion: expected.artifact_plan_version,
        requestId: expected.request_id, sessionId: expected.session_id, profile: expected.profile,
        artifactCount: expected.items.length, totalByteCountDecimal: String(expected.items.reduce((sum, artifact) => sum + artifact.byte_count, 0)) });
      assert.equal(header.artifactCount, 4);
      for (const [index, artifact] of expected.items.entries()) {
        const descriptor = await session.artifactDescriptor(index);
        assert.deepEqual({ ...descriptor }, { artifactId: artifact.artifact_id, relativePath: artifact.relative_path,
          mediaType: artifact.media_type, writeMode: artifact.write_mode, byteCountDecimal: String(artifact.byte_count), sha256: artifact.sha256 });
        await readExact((...args) => session.readArtifact(index, ...args), descriptor, Buffer.from(artifact.content_base64, 'base64'));
      }
    } finally {
      await session.dispose(); assert.equal(native.inspection().spools.length, 0);
      assert.equal(native.inspection().hashCount, 0); await native.dispose();
    }
  }
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined', name);
});


test('restricted packaged VM drives framed uploads and exact native captures through its control factory', async () => {
  const { createControl } = hostFactory();
  for (const item of fixture.cases) await assertCapturedControlCase(createControl, item);
});

test('coarse Android SDK sleep summaries produce exact semantic bytes and four ordered artifacts', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-coarse-sleep-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '036dd01c92b36bdf6370e1ab6b02ae5a73fe3444d75872314901bac984baced4');
  const item = JSON.parse(raw);
  assert.equal(item.capture_count, 1);
  assert.equal(JSON.parse(item.artifact_plan_utf8).items.length, 4);
  await assertCapturedControlCase(hostFactory().createControl, item);
});

test('Android SDK workout summaries produce exact semantic bytes and four ordered artifacts', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-workout-summary-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '5ab63924947bb21c35616f97c68b70273a84552f572b2bfe5697997057b82ba2');
  const item = JSON.parse(raw);
  assert.equal(item.capture_count, 1);
  assert.equal(JSON.parse(item.artifact_plan_utf8).items.length, 4);
  await assertCapturedControlCase(hostFactory().createControl, item);
});

test('frozen Android local summaries preserve the native UTC and Los Angeles capture authorities', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-nonautc-local-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '11190b0c18dde231e9b57eb1f2c032c6a906588ec62cdcd3b993650e1b338381');
  const { cases } = JSON.parse(raw);
  assert.deepEqual(cases.map(item => item.calendar_time_zone), ['UTC', 'America/Los_Angeles']);
  for (const item of cases) {
    assert.equal(item.capture_count, 1);
    const context = JSON.parse(item.capture_context_utf8);
    assert.equal(context.calendarTimeZoneIdentifier, item.calendar_time_zone);
    assert.equal(context.sleepDayAttribution, 'night_begins');
    assert.equal(JSON.parse(item.semantic_configuration_utf8).calendar_time_zone, item.calendar_time_zone);
    assert.equal(JSON.parse(item.render_configuration_utf8).calendar_time_zone, item.calendar_time_zone);
    assert.equal(JSON.parse(item.artifact_plan_utf8).items.length, 4);
    await assertCapturedControlCase(hostFactory().createControl, item);
  }
});

test('historical Android JSON keeps the exact native summary and legacy step sample', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-step-detail-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '8184ed6e9b5a4dafa9bfbbc0f5ff2acf23ddc4b90b10230d1e158b2bd94ecce1');
  const { cases } = JSON.parse(raw);
  assert.deepEqual(cases.map(item => item.id), ['steps-summary-control', 'steps-granular']);
  for (const item of cases) {
    assert.equal(item.all_incumbent_artifact_bytes_match, true);
    const artifacts = JSON.parse(item.artifact_plan_utf8).items;
    assert.equal(artifacts.length, 1);
    const [artifact] = artifacts;
    assert.equal(artifact.media_type, 'application/json');
    const rendered = JSON.parse(Buffer.from(artifact.content_base64, 'base64'));
    assert.equal('stepSamples' in rendered.activity, item.id === 'steps-granular');
    await assertCapturedControlCase(hostFactory().createControl, item);
  }
});

test('historical Android grouped detail preserves all four native artifact formats', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-grouped-detail-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), 'a7af6e5fd367776f99ae7d3e3b579babbc7c3fb60d9c97a1cb9c7ffe34f7966a');
  const { cases } = JSON.parse(raw);
  assert.deepEqual(cases.map(item => item.id), ['full-day-summary-control', 'full-day-granular']);
  for (const item of cases) {
    assert.equal(item.all_incumbent_artifact_bytes_match, true);
    const plan = JSON.parse(item.artifact_plan_utf8);
    assert.deepEqual(plan.items.map(artifact => artifact.relative_path.split('.').at(-1)), ['md', 'md', 'json', 'csv']);
    await assertCapturedControlCase(hostFactory().createControl, item);
  }
});

test('historical Android fidelity variants and rich workouts preserve all four native formats', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-rich-detail-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), '9eb66f60df9826c594ae2db2565abd920366a66c81226af9086b27f8501560d1');
  const { cases } = JSON.parse(raw);
  assert.deepEqual(cases.map(item => item.id), ['fidelity-default', 'fidelity-android-aliases', 'workout-summary', 'workout-granular']);
  for (const item of cases) {
    assert.equal(item.all_incumbent_artifact_bytes_match, true);
    const plan = JSON.parse(item.artifact_plan_utf8);
    assert.deepEqual(plan.items.map(artifact => artifact.relative_path.split('.').at(-1)), ['md', 'md', 'json', 'csv']);
    await assertCapturedControlCase(hostFactory().createControl, item);
  }
});

test('Berlin frozen-v4 mixed sleep detail preserves exact local formats and native clock', async () => {
  const raw = readFileSync(new URL('./fixtures/android-frozen-mixed-policy-native-capture-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'), 'd8adcd2693ce8b3acf6100840665ed69460ec933f02afbbe598dde413d7ab507');
  const { cases } = JSON.parse(raw);
  const formats = {
    'sleep-detailed-all-formats': ['md', 'md', 'json', 'csv'],
    'heart-summary-json-csv': ['json', 'csv'],
    'sleep-sessions-markdown-bases': ['md', 'md'],
    'berlin-global-detail-json-control': ['json'],
  };
  assert.deepEqual(cases.map(item => item.id), Object.keys(formats));
  for (const item of cases) {
    assert.equal(item.all_incumbent_artifact_bytes_match, true);
    const plan = JSON.parse(item.artifact_plan_utf8);
    assert.deepEqual(plan.items.map(artifact => artifact.relative_path.split('.').at(-1)), formats[item.id]);
    assert.equal(JSON.parse(item.semantic_configuration_utf8).calendar_time_zone, 'Europe/Berlin');
    assert.equal(JSON.parse(item.render_configuration_utf8).calendar_time_zone, 'Europe/Berlin');
    await assertCapturedControlCase(hostFactory().createControl, item);
  }
});
