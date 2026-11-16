import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const built = process.env.HEALTHMD_API_FORMAT_OUT_DIR
  ? pathToFileURL(process.env.HEALTHMD_API_FORMAT_OUT_DIR.replace(/\/$/, '') + '/') : new URL('../dist/', import.meta.url);
const { losslessJson } = await import(new URL('encoding/json.js', built));
const { exactScalars } = await import(new URL('encoding/numbers.js', built));
const { decodeConfig, decodeBatch, a } = await import(new URL('render/android-frozen-v4-model.js', built));
const { renderApiFragments } = await import(new URL('render/android-frozen-v4-format.js', built));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture(name, length, hash) {
  const bytes = readFileSync(new URL('./fixtures/' + name, import.meta.url));
  assert.equal(bytes.length, length);
  assert.equal(sha(bytes), hash, 'Immutable native producer evidence must not change');
  return JSON.parse(bytes);
}
const failures = fixture('android-frozen-api-failure-native-capture-v1.json', 106240,
  '2631568d3c3b8d01bcb49c38b09b4c8fae408318dc44d3ec127235ccc930a572');
const successes = fixture('android-frozen-api-native-capture-v1.json', 138816,
  '421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e');
async function parse(raw, maximumBytes) {
  const parsed = await losslessJson.parse(Buffer.from(raw), { maximumBytes, yieldToHost: async () => {} });
  assert.equal(parsed.ok, true); return parsed.value;
}
function compareBytes(actual, expected) {
  assert.equal(actual.length, expected.byte_count);
  assert.equal(sha(actual), expected.sha256);
  assert.deepEqual(actual, Buffer.from(expected.content_base64, 'base64'));
  assert.notEqual(actual.at(-1), 10, 'Frozen API JSON has no trailing newline');
}

test('all eight actual Kotlin failure outcomes format exact native and Rust bytes without inventing records', async () => {
  assert.equal(failures.cases.length, 8);
  const targets = new Map();
  for (const capture of failures.cases) {
    assert.equal(capture.comparison_status, 'passed');
    assert.equal(capture.native_api_units, false);
    assert.equal(capture.successful_capture_count, 0);
    assert.equal(capture.calendar_time_zone, 'UTC');
    const config = decodeConfig(await parse(capture.render_configuration_utf8, 262144));
    let days = 0;
    for (const raw of capture.render_batches_utf8) days += a(decodeBatch(await parse(raw, 2097152)), 'days').length;
    assert.equal(days, 0, 'Actual native handoff contains no fabricated RenderDay');
    const semantic = JSON.parse(capture.semantic_result_utf8);
    assert.equal(semantic.state, 'completed');
    assert.deepEqual(semantic.days, []);
    assert.equal(semantic.records_accepted, 0);
    const rust = JSON.parse(capture.full_rust_artifact_plan_utf8);
    assert.equal(rust.items.length, 1, 'Failure-only has no local JSON helper');
    assert.equal(capture.native_api_plan.items.length, 1);
    const expected = rust.items[0];
    assert.deepEqual(expected, capture.native_api_plan.items[0], 'Both independent producer expectations remain exact');
    assert.equal(expected.write_mode, 'api_post');
    assert.equal(expected.media_type, 'application/json');
    const actual = Buffer.from([...renderApiFragments(config, null, exactScalars)].join(''));
    compareBytes(actual, expected);
    compareBytes(actual, capture.native_api_plan.items[0]);
    const envelope = JSON.parse(actual);
    assert.equal(envelope.record_count, 0);
    assert.deepEqual(envelope.records, []);
    assert.equal(envelope.failed_date_details.length, 1);
    const failure = JSON.parse(capture.render_configuration_utf8).api.failed_date_details[0];
    const emitted = envelope.failed_date_details[0];
    assert.equal(emitted.date, failure.timestamp);
    assert.equal(emitted.reason, 'no_health_data');
    assert.ok(failure.error_details === null || /^[\x20-\x7e]*$/.test(failure.error_details));
    if (failure.error_details === null || /^ *$/.test(failure.error_details)) {
      assert.equal(Object.hasOwn(emitted, 'errorDetails'), false);
    } else assert.equal(emitted.errorDetails, failure.error_details, 'Visible padding is preserved verbatim');
    const prior = targets.get(capture.case_id);
    if (prior) assert.deepEqual(actual, prior, 'The one-byte target retains the same indivisible failure envelope');
    else targets.set(capture.case_id, actual);
    if (capture.max_encoded_bytes === '1') assert.ok(actual.length > 1);
  }
  assert.equal(targets.size, 4);
});

test('nullable record seam retains all eight existing successful API projections including historical unitless BMI', async () => {
  let compared = 0;
  for (const capture of successes.cases) for (const variant of capture.variants) {
    for (const original of [false, true]) {
      const configuration = original ? variant.original_default_false_render_configuration_utf8 : variant.render_configuration_utf8;
      const batches = original ? variant.original_default_false_render_batches_utf8 : variant.render_batches_utf8;
      const expected = JSON.parse(original ? variant.original_default_false_rust_plan_utf8 : variant.full_rust_artifact_plan_utf8)
        .items.filter(item => item.write_mode === 'api_post');
      assert.equal(expected.length, 1);
      const config = decodeConfig(await parse(configuration, 262144));
      const days = [];
      for (const batch of batches) days.push(...a(decodeBatch(await parse(batch, 2097152)), 'days'));
      assert.equal(days.length, 1);
      const actual = Buffer.from([...renderApiFragments(config, days[0], exactScalars)].join(''));
      compareBytes(actual, expected[0]);
      assert.equal(JSON.parse(actual).record_count, 1);
      if (capture.case_id === 'steps-body-bmi') assert.equal(actual.length, original ? 1096 : 1061);
      compared++;
    }
  }
  assert.equal(compared, 8);
});
