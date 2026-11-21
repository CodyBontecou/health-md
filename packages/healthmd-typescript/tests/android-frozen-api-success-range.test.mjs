import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createDailyShadowControl } from '../dist/operations/daily-shadow-control.js';
import { createAndroidFrozenV4Renderer } from '../dist/render/android-frozen-v4.js';
import { losslessJson } from '../dist/encoding/json.js';
import { exactScalars } from '../dist/encoding/numbers.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { command, dispose, failure, open, readAll, success, upload } from './helpers/daily-shadow-driver.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function readFixture(name, sha256) {
  const bytes = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  assert.equal(digest(bytes), sha256);
  return JSON.parse(bytes);
}
const corpus = readFixture('android-frozen-api-success-range-rust-v1.json',
  'bc494736b78f153cd4a0230630b6a1b663b1ec94f42953209bbf2f954bb32cc5');
const donor = readFixture('android-frozen-manual-api-eight-day-native-capture-v1.json', corpus.donor_sha256).case;
const dates = donor.captured_request.dates;
const active = { isCancelled: () => false };

function inputs({ count, gap, cancel_after_probe: cancel, request_sha256: requestHash }) {
  const semantic = donor.semantic_batches_utf8.slice(0, count);
  semantic[count - 1] = JSON.stringify({ ...JSON.parse(semantic[count - 1]), final_batch: true });
  const configuration = JSON.parse(donor.render_configuration_utf8);
  configuration.api.date_range_end = dates[count - 1];
  const batch = JSON.parse(donor.render_batches_utf8[0]);
  batch.days = batch.days.slice(0, count);
  let render = JSON.stringify(batch);
  if (gap) {
    semantic[count - 1] = semantic[count - 1].replaceAll(dates[count - 1], dates[count]);
    render = render.replaceAll(dates[count - 1], dates[count]);
  }
  const renderConfiguration = JSON.stringify(configuration);
  const steps = [
    { op: 'semantic_open', json: donor.semantic_configuration_utf8 },
    ...semantic.map(json => ({ op: 'semantic_batch', json })),
    { op: 'render_open', json: renderConfiguration },
    { op: 'render_batch', json: render },
    cancel === null ? { op: 'render_finish' } : { op: 'render_finish', cancel_after_probe: cancel },
    { op: 'render_finish' },
  ];
  assert.equal(digest(JSON.stringify({ steps })), requestHash);
  return { semantic, renderConfiguration, render };
}

async function capture(control, vector, data) {
  await open(control, 'android_frozen_v4_api_v1_shadow');
  await upload(control, 'semantic_configuration', donor.semantic_configuration_utf8);
  for (const [index, batch] of data.semantic.entries()) await upload(control, 'semantic_batch', batch, index);
  const descriptor = await success(control, command('semanticDescriptor'));
  const semantic = await readAll(control, 'readSemanticResult', descriptor, {}, 137);
  assert.equal(digest(semantic), vector.semantic_result_sha256);
  return semantic;
}

function assertPlan(header, items, expected) {
  const plan = JSON.stringify({
    schema: header.schema, artifact_plan_version: header.artifactPlanVersion,
    request_id: header.requestId, session_id: header.sessionId, profile: header.profile,
    items, total_byte_count: Number(header.totalByteCountDecimal),
  });
  assert.deepEqual(Buffer.from(plan), Buffer.from(expected.bytes_base64, 'base64'));
  assert.equal(Buffer.byteLength(plan), expected.byte_count);
  assert.equal(digest(plan), expected.sha256);
}

function item(descriptor, bytes) {
  assert.equal(String(bytes.length), descriptor.byteCountDecimal);
  return {
    artifact_id: descriptor.artifactId, relative_path: descriptor.relativePath,
    media_type: descriptor.mediaType, write_mode: descriptor.writeMode,
    content_base64: Buffer.from(bytes).toString('base64'), byte_count: bytes.length, sha256: descriptor.sha256,
  };
}

test('contiguous frozen Steps ranges fill each missing length through the restricted packaged host', async () => {
  const ambient = ['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder', 'TextDecoder',
    'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
  const context = createContext({ ...Object.fromEntries(ambient.map(name => [name, undefined])), Uint8Array, ArrayBuffer, DataView },
    { codeGeneration: { strings: false, wasm: false } });
  runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context, { timeout: 2000 });
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined');
  for (const vector of corpus.cases.filter(row => row.cancel_after_probe === null)) {
    const data = inputs(vector);
    const host = createShadowTestPorts(), control = context.HealthMdDailyShadowHost.createControl(host.ports);
    try {
      await capture(control, vector, data);
      await upload(control, 'render_configuration', data.renderConfiguration);
      await upload(control, 'render_batch', data.render);
      const [first, repeat] = vector.finish;
      if (first.ok) {
        const header = await success(control, command('finishPlan'));
        assert.equal(header.artifactCount, vector.count + 1);
        const items = [];
        for (let index = 0; index < header.artifactCount; index++) {
          const descriptor = await success(control, command('artifactDescriptor', { index }));
          items.push(item(descriptor, await readAll(control, 'readArtifact', descriptor, { index }, 137)));
        }
        assertPlan(header, items, first);
        assert.equal(items.at(-1).write_mode, 'api_post');
        assert.deepEqual(JSON.parse(Buffer.from(items.at(-1).content_base64, 'base64')).records.map(row => row.date),
          dates.slice(0, vector.count));
      } else {
        await failure(control, command('finishPlan'), first.error.code, 'render', first.error.message);
        await failure(control, command('finishPlan'), repeat.error.code, 'render', repeat.error.message);
        assert.equal(host.inspection().hashCount, 0);
        assert.ok(host.inspection().spools.every(row => row.purpose !== 'artifact' && row.purpose !== 'api_artifact'));
      }
    } finally {
      await dispose(control, host);
    }
  }
});

test('range cancellation uses the same final probe and terminal retry as retained Rust', async () => {
  for (const vector of corpus.cases.filter(row => row.cancel_after_probe !== null)) {
    const data = inputs(vector);
    const host = createShadowTestPorts(), control = createDailyShadowControl(host.ports);
    try {
      const semantic = await capture(control, vector, data);
      const parsed = await losslessJson.parse(semantic, { maximumBytes: semantic.length, yieldToHost: async () => {} });
      assert.ok(parsed.ok);
      const renderer = await createAndroidFrozenV4Renderer(Buffer.from(data.renderConfiguration), {
        value: parsed.value, calendarTimeZone: 'UTC',
        descriptor: { byteCountDecimal: String(semantic.length), sha256: digest(semantic) },
      }, { json: losslessJson, scalars: exactScalars, ports: host.ports, operation: 'api_v1' });
      try {
        await renderer.processBatch(Buffer.from(data.render), active);
        let probes = 0;
        const result = renderer.finish({ isCancelled: () => ++probes >= vector.cancel_after_probe });
        const [first, repeat] = vector.finish;
        if (first.ok) {
          const plan = await result;
          const items = [];
          for (const { descriptor, storage } of plan.artifacts) {
            items.push(item(descriptor, await host.ports.spool.read(storage, '0', Number(descriptor.byteCountDecimal))));
          }
          assertPlan(plan.header, items, first);
        } else {
          await assert.rejects(result, first.error);
          assert.equal(host.inspection().hashCount, 0);
          assert.ok(host.inspection().spools.every(row => row.purpose !== 'artifact' && row.purpose !== 'api_artifact'));
        }
        assert.equal(probes, vector.count + 1);
        await assert.rejects(renderer.finish(active), repeat.error);
      } finally {
        await renderer.dispose();
      }
    } finally {
      await dispose(control, host);
    }
  }
});
