import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createDailyShadowControl } from '../dist/operations/daily-shadow-control.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { append, begin, command, dispose, failure, open, readAll, success, upload } from './helpers/daily-shadow-driver.mjs';

const operation = 'android_frozen_v4_api_v1_shadow';
const data = readFileSync(new URL('./fixtures/android-frozen-manual-api-eight-day-native-capture-v1.json', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(data.length, 46371);
assert.equal(digest(data), 'f0f2dea27360dce566ecdd2fe90e0f67579deafec922a39eaf6eb6d6f080f6c2');
const fixture = JSON.parse(data);
assert.equal(fixture.schema, 'healthmd.migration.android-v4-manual-api-eight-day-native');
assert.equal(fixture.schema_version, 1);
assert.equal(fixture.source_checkpoint, 'e41dfa4b300c65ab72103d0299a71861e68456e8');
assert.equal(fixture.native_verification_receipt_sha256, '964bc584b133bd1440df54dce5b83a415bc282ba3f306c07c963afd1c67c9def');
const captured = fixture.case;
const dates = captured.captured_request.dates;
assert.equal(captured.id, 'eight-utc-days-default-seven-plus-one');
assert.deepEqual(dates, ['2026-07-27', '2026-07-28', '2026-07-29', '2026-07-30', '2026-07-31', '2026-08-01', '2026-08-02', '2026-08-03']);
assert.equal(captured.semantic_batches_utf8.length, 8);
assert.equal(captured.render_batches_utf8.length, 1);

async function withCapture(run, create = createDailyShadowControl, batches = captured.semantic_batches_utf8) {
  const host = createShadowTestPorts(), control = create(host.ports);
  try {
    await open(control, operation);
    assert.equal(await upload(control, 'semantic_configuration', captured.semantic_configuration_utf8), null);
    for (const [ordinal, batch] of batches.entries()) {
      const receipt = await upload(control, 'semantic_batch', batch, ordinal);
      assert.equal(receipt.nextBatchIndex, ordinal + 1);
      assert.equal(receipt.state, ordinal === batches.length - 1 ? 'completed' : 'processing');
    }
    const descriptor = await success(control, command('semanticDescriptor'));
    const semantic = await readAll(control, 'readSemanticResult', descriptor, {}, 123);
    if (batches === captured.semantic_batches_utf8) {
      assert.equal(semantic.length, 2682);
      assert.equal(digest(semantic), '5398800d509e6e6e4b683293da0f8ceb4afd903ff16287d4d7fccaaee4249372');
      assert.deepEqual(semantic, Buffer.from(captured.semantic_result_utf8));
    }
    await run(control, host, semantic);
  } finally {
    await dispose(control, host);
  }
}

async function comparePlan(create) {
  await withCapture(async control => {
    assert.equal(await upload(control, 'render_configuration', captured.render_configuration_utf8), null);
    assert.deepEqual(await upload(control, 'render_batch', captured.render_batches_utf8[0]), {
      nextBatchIndex: 1, finalBatchAccepted: true,
    });
    const header = await success(control, command('finishPlan'));
    assert.equal(header.artifactCount, 10);
    assert.equal(header.totalByteCountDecimal, '5576');
    const items = [];
    for (let index = 0; index < header.artifactCount; index++) {
      const descriptor = await success(control, command('artifactDescriptor', { index }));
      const bytes = await readAll(control, 'readArtifact', descriptor, { index }, 137);
      items.push({
        artifact_id: descriptor.artifactId, relative_path: descriptor.relativePath, media_type: descriptor.mediaType,
        write_mode: descriptor.writeMode, content_base64: bytes.toString('base64'),
        byte_count: bytes.length, sha256: descriptor.sha256,
      });
    }
    const plan = JSON.stringify({
      schema: header.schema, artifact_plan_version: header.artifactPlanVersion,
      request_id: header.requestId, session_id: header.sessionId, profile: header.profile,
      items, total_byte_count: Number(header.totalByteCountDecimal),
    });
    assert.equal(plan, captured.artifact_plan_utf8);
    assert.equal(digest(plan), 'bc26074606fcea4e6cf66bd8c80fbc8fb8ec4aefe7c6246a9966e9d13c4a7275');
    assert.deepEqual(items.slice(0, 8).map(row => [row.relative_path, row.byte_count, row.write_mode]),
      dates.map(day => [`health/${day}.json`, 123, 'overwrite']));
    const api = items.slice(8);
    assert.deepEqual(api, JSON.parse(captured.native_api_plan_utf8).items);
    assert.deepEqual(api.map(row => [row.relative_path, row.byte_count, row.write_mode]), [
      ['api/migration-api-eight-day-request-0000.json', 3730, 'api_post'],
      ['api/migration-api-eight-day-request-0001.json', 862, 'api_post'],
    ]);
    for (const [index, artifact] of api.entries()) {
      const body = Buffer.from(artifact.content_base64, 'base64');
      assert.deepEqual(body, Buffer.from(captured.native_api_bodies_utf8[index]));
      assert.deepEqual(JSON.parse(body).records.map(row => row.date), index === 0 ? dates.slice(0, 7) : dates.slice(-1));
    }
    await failure(control, command('artifactDescriptor', { index: 10 }), 'host_sequence_invalid');
  }, create);
}

test('the eight native dates reproduce both default API batches and every exact Rust plan artifact', async () => {
  await comparePlan(createDailyShadowControl);
});

test('the restricted static host reproduces the same eight-day bytes without ambient authority', async () => {
  const ambient = ['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder', 'TextDecoder',
    'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
  const context = createContext({ ...Object.fromEntries(ambient.map(name => [name, undefined])), Uint8Array, ArrayBuffer, DataView },
    { codeGeneration: { strings: false, wasm: false } });
  runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context, { timeout: 2000 });
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined');
  await comparePlan(context.HealthMdDailyShadowHost.createControl);
});

async function refuseInput(control, kind, value, code = 'host_scope_unsupported', stage = 'host', message) {
  const bytes = Buffer.from(JSON.stringify(value));
  const token = await begin(control, kind, bytes);
  await append(control, token, 0, bytes);
  await failure(control, command('commitInput', { upload: token }), code, stage, message);
}

test('the eight-day entry admits only native default steps semantics and authoritative JSON', async () => {
  const configuration = () => JSON.parse(captured.render_configuration_utf8);
  await withCapture(async control => {
    for (const mutate of [
      c => { c.api.max_days_per_batch = 6; },
      c => { c.api.max_encoded_bytes = 8388607; },
      c => { c.api.failed_date_details = [{ owner_date: dates[1], timestamp: dates[1] + 'T00:00:00Z', reason: 'no_health_data', error_details: null }]; },
      c => { c.calendar_time_zone = 'Etc/UTC'; },
      c => { c.formats.push('markdown'); },
      c => { c.unit_system = 'imperial'; },
      c => { c.paths.filename_template = 'journal-{date}'; },
      c => { c.custom_frontmatter = { test: 'extra' }; },
    ]) {
      const value = configuration();
      mutate(value);
      await refuseInput(control, 'render_configuration', value);
    }
    await upload(control, 'render_configuration', captured.render_configuration_utf8);
    const render = JSON.parse(captured.render_batches_utf8[0]);
    render.days[0].profile_documents.json_root.entries[3].value.entries[0].value.decimal = '12';
    await refuseInput(control, 'render_batch', render, 'render_presentation_mismatch', 'render', 'render presentation does not match semantic output');
    await upload(control, 'render_batch', captured.render_batches_utf8[0]);
    assert.equal((await success(control, command('finishPlan'))).artifactCount, 10);
  });

  const short = captured.semantic_batches_utf8.slice(0, 7);
  short[6] = JSON.stringify({ ...JSON.parse(short[6]), final_batch: true });
  await withCapture(async control => {
    await refuseInput(control, 'render_configuration', configuration());
  }, createDailyShadowControl, short);

  const zero = captured.semantic_batches_utf8.slice();
  const batch = JSON.parse(zero[0]);
  batch.records[0].value.number.decimal = '0';
  zero[0] = JSON.stringify(batch);
  await withCapture(async (control, _host, semantic) => {
    assert.equal(JSON.parse(semantic).days.length, 8);
    await refuseInput(control, 'render_configuration', configuration());
  }, createDailyShadowControl, zero);
});

test('the existing finish frontier rejects a real calendar gap and releases helper leases', async () => {
  const replaceLast = value => value.replaceAll(dates[7], '2026-08-04');
  const batches = captured.semantic_batches_utf8.slice();
  batches[7] = replaceLast(batches[7]);
  await withCapture(async (control, host, semantic) => {
    assert.equal(JSON.parse(semantic).days[7].owner_date, '2026-08-04');
    await upload(control, 'render_configuration', replaceLast(captured.render_configuration_utf8));
    await failure(control, command('finishPlan'), 'render_sequence_invalid', 'render', 'render input sequence is invalid');
    await upload(control, 'render_batch', replaceLast(captured.render_batches_utf8[0]));
    for (let retry = 0; retry < 2; retry++) {
      await failure(control, command('finishPlan'), 'invalid_render_config', 'render', 'render configuration is invalid');
    }
    assert.equal(host.inspection().hashCount, 0);
    assert.ok(host.inspection().spools.every(row => row.purpose !== 'artifact' && row.purpose !== 'api_artifact'));
  }, createDailyShadowControl, batches);
});
