import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { append, begin, command, dispose, failure, open, readAll, success, upload } from './helpers/daily-shadow-driver.mjs';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const operation = 'android_v6_aggregate_semantic_preview_shadow';
const candidateOperation = 'android_v6_aggregate_preview_candidate';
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
const pairs = fixture('android-v6-wake-date-preview-mixed-rich-sleep-two-day-replay-v1', 660674,
  '8343b37197f030c2455ae94d171639699e968dc5dac63e7eceeb1eb4223a0985').cases;
const pair = pairs.find(row => row.id === 'detailed-true');
const [newer, older] = pair.days;
const semanticFor = sample => semantics.cases.find(row => row.session_id === sample.session_id);
const currentSemantic = semanticFor(newer);
assert.notEqual(newer.owner_date, older.owner_date);
const zero = fixture('android-v6-wake-date-preview-broad-aggregate-replay-v1', 364747,
  '8d98e3828c8ee5daed1c733f37f55a41e3c684c079106f23d531e25e805701a1').cases.find(row => row.id === 'zero-and-absent');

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
  const descriptor = await upload(control, semanticBatch, row.semantic_batches_utf8[0], 0, 2047);
  assert.deepEqual(descriptor, {
    byteCountDecimal: String(row.semantic_result_ref.bytes),
    sha256: row.semantic_result_ref.sha256,
  }, row.id);
  return descriptor;
}

// Edit only the targeted tokens in the exact Kotlin frame. A general JSON
// parse/serialize round trip would also rewrite signed zero and numeric lexemes.
function editMetrics(frame, edit) {
  const marker = '"metrics":[';
  const arrayStart = frame.indexOf(marker);
  assert.notEqual(arrayStart, -1);
  const start = arrayStart + marker.length;
  const end = frame.indexOf('],"extensions":', start);
  assert.notEqual(end, -1);
  const metrics = frame.slice(start, end).split(/,(?=\{"output_key":)/u);
  assert.equal(metrics.length, JSON.parse(frame).days[0].metrics.length);
  return frame.slice(0, start) + edit(metrics).join(',') + frame.slice(end);
}

function editMetric(frame, key, rewrite) {
  return editMetrics(frame, metrics => {
    const marker = `{"output_key":"${key}",`;
    const index = metrics.findIndex(metric => metric.startsWith(marker));
    assert.notEqual(index, -1, key);
    const updated = rewrite(metrics[index]);
    assert.notEqual(updated, metrics[index], key);
    metrics[index] = updated;
    return metrics;
  });
}

function changeNumber(frame, key, before, after) {
  return editMetric(frame, key, metric => {
    assert(metric.includes(`"public_value":${before},`));
    assert(metric.includes(`"display_value":"${before}",`));
    return metric.replace(`"public_value":${before},`, `"public_value":${after},`)
      .replace(`"display_value":"${before}",`, `"display_value":"${after}",`);
  });
}

async function rejectRenderFrame(sample, frame) {
  await withControl(async control => {
    await open(control, operation);
    await capture(control, semanticFor(sample));
    assert.equal(await upload(control, renderConfiguration, sample.render_configuration_utf8), null);
    assert.equal(await upload(control, renderBatch, frame), null);
    await failure(control, finish, 'host_sequence_invalid');
    await failure(control, command('readArtifact', { index: 0, offsetDecimal: '0', maximumBytes: 1 }), 'host_sequence_invalid');
  });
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

test('isolated v6 candidate hands exact semantic bytes to the render adapter once', async () => {
  for (const row of [newer, older]) {
    await withControl(async control => {
      const read = (offset, maximumBytes = 257) => command('readSemanticResult', { offsetDecimal: String(offset), maximumBytes });
      const render = Buffer.from(row.render_configuration_utf8);
      const beginRender = command('beginInput', { kind: renderConfiguration, ordinalDecimal: '0',
        byteCountDecimal: String(render.length), sha256: digest(render) });
      await open(control, candidateOperation);
      await failure(control, read(0), 'host_sequence_invalid');
      const native = semanticFor(row);
      const descriptor = await capture(control, native);
      await failure(control, read(1), 'host_sequence_invalid');
      await failure(control, read(0, 65537), 'host_sequence_invalid');
      await failure(control, beginRender, 'host_sequence_invalid');
      const chunks = [];
      const length = Number(descriptor.byteCountDecimal);
      for (let offset = 0; offset < length;) {
        const response = await success(control, read(offset));
        assert.equal(response.offsetDecimal, String(offset));
        const chunk = Buffer.from(response.chunkBase64, 'base64');
        assert.equal(chunk.length, Math.min(257, length - offset));
        chunks.push(chunk);
        offset += chunk.length;
      }
      const bytes = Buffer.concat(chunks);
      assert.deepEqual(bytes, Buffer.from(native.semantic_result_utf8));
      assert.equal(digest(bytes), descriptor.sha256);
      await failure(control, read(0), 'host_sequence_invalid');
      await failure(control, read(length), 'host_sequence_invalid');
      assert.equal(await upload(control, renderConfiguration, render), null);
      await failure(control, read(0), 'host_sequence_invalid');
      assert.equal(await upload(control, renderBatch, row.render_batches_utf8[0]), null);
      const { items, ...header } = JSON.parse(row.rust_aggregate_plan_utf8);
      assert.deepEqual(await success(control, finish), {
        plan: { ...header, items: items.map(({ content_base64, ...item }) => item) },
      });
      for (const [index, item] of items.entries()) {
        const artifact = await readAll(control, 'readArtifact', { byteCountDecimal: String(item.byte_count), sha256: item.sha256 }, { index });
        assert.equal(artifact.toString('base64'), item.content_base64);
      }
    });
  }
});

test('isolated v6 candidate drops its unread semantic bytes on cancellation', async () => {
  await withControl(async control => {
    await open(control, candidateOperation);
    await capture(control, currentSemantic);
    assert.equal(await success(control, command('cancelSession')), null);
    await failure(control, command('readSemanticResult', { offsetDecimal: '0', maximumBytes: 1 }), 'host_cancelled');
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

async function expectExactRender(sample, semantic, chunkSize) {
  await withControl(async control => {
    await open(control, operation);
    await capture(control, semantic);
    assert.equal(await upload(control, renderConfiguration, sample.render_configuration_utf8), null);
    assert.equal(await upload(control, renderBatch, sample.render_batches_utf8[0]), null);
    assert.equal(digest(sample.rust_aggregate_plan_utf8), sample.rust_aggregate_plan_sha256, sample.id);
    const { items, ...header } = JSON.parse(sample.rust_aggregate_plan_utf8);
    assert.deepEqual(await success(control, finish), {
      plan: { ...header, items: items.map(({ content_base64, ...item }) => item) },
    }, sample.id);
    for (const [index, item] of items.entries()) {
      const bytes = await readAll(control, 'readArtifact', {
        byteCountDecimal: String(item.byte_count),
        sha256: item.sha256,
      }, { index }, chunkSize);
      assert.equal(bytes.toString('base64'), item.content_base64, `${sample.id} artifact ${index}`);
    }
  });
}

test('matching v6 semantic authority allows exact packaged renderer artifact readout', async () => {
  await expectExactRender(newer, currentSemantic, 223);
});

test('matching v6 semantic authority renders mixed custom Markdown against exact native plans', async () => {
  const custom = fixture('android-v6-wake-date-preview-broad-custom-markdown-replay-v1', 710682,
    '00865405e8015cccfcbf0176c34e18519f54b4efb0d556224fb87e5208080422');
  const boundary = fixture('android-v6-wake-date-preview-broad-custom-markdown-boundary-replay-v1', 469370,
    'e4d846485694aa23927a786396a2fa39438acc9efe12a333e454674b9273c86a');
  assert.deepEqual(custom.cases.map(row => row.id), [
    'broad-metric-false', 'broad-imperial-true', 'mixed-rich-metric-false', 'mixed-rich-imperial-true',
    'known-unclosed-without-markdown',
  ]);
  const exact = boundary.exact_control;
  assert.equal(Buffer.byteLength(exact.markdown_template), 65536);
  assert(Buffer.byteLength(exact.render_configuration_utf8) > 65536);
  assert.deepEqual(exact.native_planned_raw_stream_chunk_lengths, [65536, 271]);
  const reference = value => ({ bytes: Buffer.byteLength(value), sha256: digest(value) });
  for (const row of [...custom.cases, exact]) {
    await expectExactRender(row, {
      ...row,
      semantic_configuration_ref: reference(row.semantic_configuration_utf8),
      semantic_batch_refs: row.semantic_batches_utf8.map(reference),
      semantic_result_ref: reference(row.semantic_result_utf8),
    }, 65536);
  }
  assert.equal(boundary.above_control.template_utf8_bytes, 65537);
  for (const row of [...custom.refusal_cases, boundary.above_control]) {
    assert.equal(row.native_failure, 'HealthMdRenderServiceException');
    assert.equal(row.native_failure_message, 'invalid_config');
    assert.equal(row.native_files, 0);
    await withControl(async control => {
      await open(control, 'android_v6_aggregate_preview_shadow');
      assert.equal(await upload(control, renderConfiguration, row.render_configuration_utf8), null);
      assert.equal(await upload(control, renderBatch, row.render_batches_utf8[0]), null);
      await failure(control, finish, 'host_sequence_invalid');
      await failure(control, command('readArtifact', { index: 0, offsetDecimal: '0', maximumBytes: 1 }), 'host_sequence_invalid');
    });
  }
});

test('same-owner renderer frames cannot change semantic number representations or machine displays', async () => {
  await rejectRenderFrame(zero, changeNumber(zero.render_batches_utf8[0], 'skin_temperature_delta', '-0.0', '0.0'));
  await rejectRenderFrame(newer, changeNumber(newer.render_batches_utf8[0], 'steps', '456', '456.0'));
  await rejectRenderFrame(newer, editMetric(newer.render_batches_utf8[0], 'walking_running_km',
    metric => metric.replace('"display_value":"1.234125",', '"display_value":"1.234126",')));
});

test('same-owner renderer frames cannot omit or reorder the completed semantic metrics', async () => {
  const frame = newer.render_batches_utf8[0];
  const missingKey = JSON.parse(frame).days[0].metrics[0].output_key;
  // Keep native ordinals and the retained document's declared keys internally
  // consistent so the negative case reaches semantic authority validation.
  const ordinals = metrics => metrics.map((metric, ordinal) =>
    metric.replace(/"ordinal":[0-9]+\}$/u, `"ordinal":${ordinal}}`));
  const absent = editMetrics(frame, metrics => ordinals(metrics.slice(1)))
    .replace(/"semantic_output_keys":(\[[^\]]*\])/u, (_, keys) =>
      `"semantic_output_keys":${JSON.stringify(JSON.parse(keys).filter(key => key !== missingKey))}`);
  const reordered = editMetrics(frame, ([first, second, ...rest]) => ordinals([second, first, ...rest]));
  await rejectRenderFrame(newer, absent);
  await rejectRenderFrame(newer, reordered);
});

test('successor render-only mode rounds an adjacent machine-summary token without accepting crossed semantic bits', async () => {
  const sample = pairs.find(row => row.id === 'detailed-false').days[0];
  // The old non-round-trip decimal parser collapses this token onto the
  // captured 10.00024005487 instead of the adjacent IEEE-754 value.
  const adjacent = '10.000240054870001';
  const canonicalAdjacent = '10.000240054870002';
  const batch = changeNumber(sample.render_batches_utf8[0], 'sleep_total_hours', '10.00024005487', adjacent);
  await withControl(async control => {
    await open(control, 'android_v6_aggregate_preview_shadow');
    assert.equal(await upload(control, renderConfiguration, sample.render_configuration_utf8), null);
    assert.equal(await upload(control, renderBatch, batch), null);
    const { plan } = await success(control, finish);
    const markdown = plan.items[0];
    const content = await readAll(control, 'readArtifact', {
      byteCountDecimal: String(markdown.byte_count), sha256: markdown.sha256,
    }, { index: 0 });
    const facts = content.toString().split('\n').find(line => line.startsWith('> Sleep summary facts:'));
    assert(facts?.includes(`"sleep_total_hours":${canonicalAdjacent},`));
  });
  await rejectRenderFrame(sample, batch);
});
