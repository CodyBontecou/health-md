import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { append, begin, command, dispose, failure, open, readAll, success, upload } from './helpers/daily-shadow-driver.mjs';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const operation = 'android_v6_aggregate_semantic_preview_shadow';
const finish = command('finishWakeDateV6Aggregate');
const semanticConfiguration = 'semantic_configuration';
const semanticBatch = 'semantic_batch';
const renderConfiguration = 'render_configuration';
const renderBatch = 'render_batch';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture(name, bytes, sha256) {
  const raw = readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url));
  assert.equal(raw.length, bytes);
  assert.equal(digest(raw), sha256);
  return JSON.parse(raw);
}

const semantics = fixture('android-v6-wake-date-preview-semantic-replay-v1', 1086029,
  'c459c5336dd7211447e88a4c9978ba161e5c32952ba801f104b40d5f36d31208');
assert.equal(semantics.schema, 'healthmd.android_v6_wake_date_preview_semantic_replay');
assert.equal(semantics.schema_version, 1);
const pair = fixture('android-v6-wake-date-preview-mixed-rich-sleep-two-day-replay-v1', 660674,
  '8343b37197f030c2455ae94d171639699e968dc5dac63e7eceeb1eb4223a0985').cases.find(row => row.id === 'detailed-true');
const [newer, older] = pair.days;
const currentSemantic = semantics.cases.find(row => row.session_id === newer.session_id);
assert(currentSemantic);
assert.notEqual(newer.owner_date, older.owner_date);

const bundle = readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8');
const context = createContext({ Uint8Array, ArrayBuffer, DataView }, { codeGeneration: { strings: false, wasm: false } });
runInContext(bundle, context);

async function withControl(body) {
  const host = createShadowTestPorts();
  const control = context.HealthMdDailyShadowHost.createControl(host.ports);
  try {
    await body(control);
  } finally {
    await dispose(control, host);
  }
}

function expectReference(value, reference, id) {
  assert.equal(Buffer.byteLength(value), reference.bytes, id);
  assert.equal(digest(value), reference.sha256, id);
}

async function capture(control, row) {
  assert.equal(row.semantic_batches_utf8.length, 1, row.id);
  expectReference(row.semantic_configuration_utf8, row.semantic_configuration_ref, row.id);
  expectReference(row.semantic_batches_utf8[0], row.semantic_batch_refs[0], row.id);
  expectReference(row.semantic_result_utf8, row.semantic_result_ref, row.id);
  assert.equal(await upload(control, semanticConfiguration, row.semantic_configuration_utf8, 0, 257), null);
  assert.deepEqual(await upload(control, semanticBatch, row.semantic_batches_utf8[0], 0, 2047), {
    byteCountDecimal: String(row.semantic_result_ref.bytes),
    sha256: row.semantic_result_ref.sha256,
  }, row.id);
}

test('packaged v6 semantic owner matches all exact native result descriptors', async () => {
  assert.equal(semantics.cases.length, 27);
  for (const row of semantics.cases) {
    await withControl(async control => {
      await open(control, operation);
      await capture(control, row);
    });
  }
});

test('packaged v6 semantic owner preserves the native duplicate stage ID sequence refusal', async () => {
  const [row] = semantics.rejected_semantic_cases;
  assert.equal(semantics.rejected_semantic_cases.length, 1);
  assert.equal(row.semantic_result_utf8, null);
  expectReference(row.semantic_configuration_utf8, row.semantic_configuration_ref, row.id);
  expectReference(row.semantic_batches_utf8[0], row.semantic_batch_refs[0], row.id);
  await withControl(async control => {
    await open(control, operation);
    assert.equal(await upload(control, semanticConfiguration, row.semantic_configuration_utf8), null);
    const bytes = Buffer.from(row.semantic_batches_utf8[0]);
    const token = await begin(control, semanticBatch, bytes);
    await append(control, token, 0, bytes);
    await failure(control, command('commitInput', { upload: token }),
      'semantic_sequence_invalid', 'semantic', row.native_failure_message);
    await failure(control, finish, 'host_sequence_invalid');
  });
});

test('packaged v6 semantic owner enforces setup, upload order, and descriptor-only custody', async () => {
  const bytes = Buffer.from(currentSemantic.semantic_configuration_utf8);
  const input = (kind, ordinalDecimal = '0') => command('beginInput', {
    kind, ordinalDecimal, byteCountDecimal: String(bytes.length), sha256: digest(bytes),
  });
  await withControl(async control => {
    await failure(control, finish, 'host_sequence_invalid');
    await open(control, operation);
    await failure(control, input(semanticBatch), 'host_sequence_invalid');
    await failure(control, input(renderConfiguration), 'host_sequence_invalid');
    await failure(control, input(semanticConfiguration, '1'), 'host_sequence_invalid');
    assert.equal(await upload(control, semanticConfiguration, bytes), null);
    await failure(control, input(semanticConfiguration), 'host_sequence_invalid');
    await failure(control, input(renderConfiguration), 'host_sequence_invalid');
    await failure(control, input(semanticBatch, '1'), 'host_sequence_invalid');
    await upload(control, semanticBatch, currentSemantic.semantic_batches_utf8[0]);
    await failure(control, input(semanticBatch), 'host_sequence_invalid');
    await failure(control, command('semanticDescriptor'), 'host_sequence_invalid');
    await failure(control, command('readSemanticResult', { offsetDecimal: '0', maximumBytes: 1 }), 'host_sequence_invalid');
    await failure(control, input(renderBatch), 'host_sequence_invalid');
    await failure(control, finish, 'host_sequence_invalid');
  });
});

test('packaged v6 semantic owner rejects crossed render sessions, dates, and calendar zones', async () => {
  const crossedDate = JSON.parse(older.render_batches_utf8[0]);
  crossedDate.session_id = newer.session_id;
  assert.equal(crossedDate.days[0].owner_date, older.owner_date);
  const crossedZone = JSON.parse(newer.render_configuration_utf8);
  crossedZone.calendar_time_zone = 'UTC';
  for (const [configuration, batch] of [
    [older.render_configuration_utf8, older.render_batches_utf8[0]],
    [newer.render_configuration_utf8, JSON.stringify(crossedDate)],
    [JSON.stringify(crossedZone), newer.render_batches_utf8[0]],
  ]) {
    await withControl(async control => {
      await open(control, operation);
      await capture(control, currentSemantic);
      assert.equal(await upload(control, renderConfiguration, configuration), null);
      assert.equal(await upload(control, renderBatch, batch), null);
      await failure(control, finish, 'host_sequence_invalid');
      await failure(control, command('readArtifact', { index: 0, offsetDecimal: '0', maximumBytes: 1 }), 'host_sequence_invalid');
    });
  }
});

test('matching v6 semantic authority allows exact packaged renderer artifact readout', async () => {
  await withControl(async control => {
    await open(control, operation);
    await capture(control, currentSemantic);
    assert.equal(await upload(control, renderConfiguration, newer.render_configuration_utf8), null);
    assert.equal(await upload(control, renderBatch, newer.render_batches_utf8[0]), null);
    const { items, ...header } = JSON.parse(newer.rust_aggregate_plan_utf8);
    assert.deepEqual(await success(control, finish), {
      plan: { ...header, items: items.map(({ content_base64, ...item }) => item) },
    });
    for (const [index, item] of items.entries()) {
      const bytes = await readAll(control, 'readArtifact', {
        byteCountDecimal: String(item.byte_count),
        sha256: item.sha256,
      }, { index }, 223);
      assert.equal(bytes.toString('base64'), item.content_base64);
    }
  });
});
