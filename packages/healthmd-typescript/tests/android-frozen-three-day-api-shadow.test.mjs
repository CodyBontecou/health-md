import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createDailyShadowControl } from '../dist/operations/daily-shadow-control.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { append, begin, command, dispose, failure, open, readAll, success, upload } from './helpers/daily-shadow-driver.mjs';

const operation = 'android_frozen_v4_api_v1_shadow';
const fixtureSha = '0f96af3791b1f3f8be956a923ccd1c73ef18092f112afde137908892e59ebbd5';
const fixtureBytes = readFileSync(new URL('./fixtures/android-frozen-manual-api-three-day-native-capture-v1.json', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(fixtureBytes.length, 26456);
assert.equal(digest(fixtureBytes), fixtureSha);
const fixture = JSON.parse(fixtureBytes);
assert.equal(fixture.schema, 'healthmd.migration.android-v4-manual-api-three-day-native');
assert.equal(fixture.schema_version, 1);
assert.equal(fixture.source_checkpoint, '665cb3c62b05421f42fd6e91077c0518f90ee5c5');
assert.equal(fixture.native_qualification_receipt_sha256, '6b218da69be49cd7f2150060303d22b704d7cbfcffa9a5f6c313b2ab3f566209');

const captured = fixture.case;
const [firstDate, failureDate, lastDate] = captured.captured_request.requested_dates;
const resultDates = [firstDate, lastDate];
assert.deepEqual([firstDate, failureDate, lastDate], ['2026-07-10', '2026-07-11', '2026-07-12']);
assert.equal(captured.semantic_batches_utf8.length, 2);
assert.equal(captured.render_batches_utf8.length, 1);

async function withCapture(run, createControl = createDailyShadowControl) {
  const host = createShadowTestPorts();
  const control = createControl(host.ports);
  try {
    await open(control, operation);
    assert.equal(await upload(control, 'semantic_configuration', captured.semantic_configuration_utf8), null);
    for (const [ordinal, batch] of captured.semantic_batches_utf8.entries()) {
      assert.deepEqual(JSON.parse(batch).owner_dates, [resultDates[ordinal]]);
      const result = await upload(control, 'semantic_batch', batch, ordinal);
      assert.equal(result.nextBatchIndex, ordinal + 1);
      assert.equal(result.state, ordinal === 0 ? 'processing' : 'completed');
    }
    const descriptor = await success(control, command('semanticDescriptor'));
    assert.deepEqual(await readAll(control, 'readSemanticResult', descriptor, {}, 71), Buffer.from(captured.semantic_result_utf8));
    await run(control, host);
  } finally {
    await dispose(control, host);
  }
}

async function renderBatch(control) {
  assert.deepEqual(await upload(control, 'render_batch', captured.render_batches_utf8[0]), {
    nextBatchIndex: 1,
    finalBatchAccepted: true,
  });
}

function config(mutate) {
  const value = JSON.parse(captured.render_configuration_utf8);
  mutate(value);
  return Buffer.from(JSON.stringify(value));
}

async function refusedInput(control, kind, bytes, code, stage, message) {
  const token = await begin(control, kind, bytes);
  await append(control, token, 0, bytes);
  await failure(control, command('commitInput', { upload: token }), code, stage, message);
}

async function assertNativePlan(createControl) {
  await withCapture(async control => {
    assert.equal(await upload(control, 'render_configuration', captured.render_configuration_utf8), null);
    await renderBatch(control);
    const header = await success(control, command('finishPlan'));
    assert.equal(header.artifactCount, 3);
    assert.equal(header.totalByteCountDecimal, '1690');
    const items = [];
    for (let index = 0; index < header.artifactCount; index++) {
      const descriptor = await success(control, command('artifactDescriptor', { index }));
      const bytes = await readAll(control, 'readArtifact', descriptor, { index }, 79);
      items.push({
        artifact_id: descriptor.artifactId,
        relative_path: descriptor.relativePath,
        media_type: descriptor.mediaType,
        write_mode: descriptor.writeMode,
        content_base64: bytes.toString('base64'),
        byte_count: bytes.length,
        sha256: descriptor.sha256,
      });
    }
    const plan = JSON.stringify({
      schema: header.schema,
      artifact_plan_version: header.artifactPlanVersion,
      request_id: header.requestId,
      session_id: header.sessionId,
      profile: header.profile,
      items,
      total_byte_count: Number(header.totalByteCountDecimal),
    });
    assert.equal(plan, captured.artifact_plan_utf8);
    assert.deepEqual(items.map(item => [item.relative_path, item.write_mode, item.byte_count]), [
      ['health/2026-07-10.json', 'overwrite', 122],
      ['health/2026-07-12.json', 'overwrite', 122],
      ['api/migration-api-three-day-request-0000.json', 'api_post', 1446],
    ]);
    const body = Buffer.from(items[2].content_base64, 'base64');
    assert.equal(digest(body), '9178a1b486b80d98b8112c848073f86df99eb2f5e6de09844120720c8b35bd26');
    assert.deepEqual(body, Buffer.from(captured.native_api_body_utf8));
    const { items: [native] } = JSON.parse(captured.native_api_plan_utf8);
    assert.deepEqual(items[2], native);
    await failure(control, command('artifactDescriptor', { index: 3 }), 'host_sequence_invalid');
  }, createControl);
}

test('a natural empty middle day preserves the complete Rust plan and the native API body', async () => {
  await assertNativePlan(createDailyShadowControl);
});

test('the restricted packaged host preserves the same three-day plan and native API body', async () => {
  const ambient = ['process', 'require', 'module', 'Buffer', 'Date', 'Intl', 'TextEncoder', 'TextDecoder',
    'crypto', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
  const context = createContext({ ...Object.fromEntries(ambient.map(name => [name, undefined])), Uint8Array, ArrayBuffer, DataView },
    { codeGeneration: { strings: false, wasm: false } });
  runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context, { timeout: 2000 });
  for (const name of ambient) assert.equal(runInContext(`typeof ${name}`, context), 'undefined');
  await assertNativePlan(context.HealthMdDailyShadowHost.createControl);
});

test('three-day API admission rejects malformed dates, non-native failures and nondefault limits', async () => {
  await withCapture(async control => {
    for (const mutate of [
      c => { c.api.failed_date_details[0].reason = 'access_denied'; },
      c => { c.api.failed_date_details[0].error_details = 'not the native no-data outcome'; },
      c => { c.api.failed_date_details[0].timestamp = '2026-07-11T00:00:00+00:00'; },
      c => { c.api.failed_date_details.push(c.api.failed_date_details[0]); },
      c => { c.api.max_days_per_batch = 6; },
      c => { c.api.max_encoded_bytes = 8388607; },
    ]) {
      await refusedInput(control, 'render_configuration', config(mutate), 'host_scope_unsupported', 'host');
    }
    await refusedInput(control, 'render_configuration', config(c => { c.api.failed_date_details[0].owner_date = '2026-07-32'; }),
      'invalid_render_config', 'render', 'render configuration is invalid');
    assert.equal(await upload(control, 'render_configuration', captured.render_configuration_utf8), null);
    const invalidBatch = JSON.parse(captured.render_batches_utf8[0]);
    invalidBatch.days[0].metrics[0].public_value = 9;
    await refusedInput(control, 'render_batch', Buffer.from(JSON.stringify(invalidBatch)),
      'render_presentation_mismatch', 'render', 'render presentation does not match semantic output');
    await renderBatch(control);
    assert.equal((await success(control, command('finishPlan'))).artifactCount, 3);
  });
});

test('missing or displaced failure coverage is refused at finish and leaves no artifact lease', async () => {
  for (const mutate of [
    c => { c.api.date_range_end = '2026-07-13'; },
    c => { c.api.failed_date_details = []; },
    c => { Object.assign(c.api.failed_date_details[0], { owner_date: firstDate, timestamp: firstDate + 'T00:00:00Z' }); },
  ]) {
    await withCapture(async (control, host) => {
      assert.equal(await upload(control, 'render_configuration', config(mutate)), null);
      await failure(control, command('finishPlan'), 'render_sequence_invalid', 'render', 'render input sequence is invalid');
      await renderBatch(control);
      for (let attempt = 0; attempt < 2; attempt++) {
        await failure(control, command('finishPlan'), 'invalid_render_config', 'render', 'render configuration is invalid');
      }
      assert.equal(host.inspection().hashCount, 0);
      assert.ok(host.inspection().spools.every(spool => spool.purpose !== 'artifact' && spool.purpose !== 'api_artifact'));
    });
  }
});
