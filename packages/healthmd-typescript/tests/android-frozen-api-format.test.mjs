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
const { renderApiFragments, renderFragments } = await import(new URL('render/android-frozen-v4-format.js', built));
const bytes = readFileSync(new URL('./fixtures/android-frozen-api-native-capture-v1.json', import.meta.url));
const sha = value => createHash('sha256').update(value).digest('hex');
assert.equal(bytes.length, 138816);
assert.equal(sha(bytes), '421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e');
const fixture = JSON.parse(bytes);
async function decode(configuration, batches) {
  async function parse(raw, maximumBytes) {
    const result = await losslessJson.parse(Buffer.from(raw), { maximumBytes, yieldToHost: async () => {} });
    assert.ok(result.ok); return result.value;
  }
  const config = decodeConfig(await parse(configuration, 262144));
  const days = [];
  for (const batch of batches) days.push(...a(decodeBatch(await parse(batch, 2097152)), 'days'));
  assert.equal(days.length, 1); return { config, day: days[0] };
}
function compare(actual, item) {
  assert.equal(actual.length, item.byte_count);
  assert.equal(sha(actual), item.sha256);
  assert.deepEqual(actual, Buffer.from(item.content_base64, 'base64'));
  assert.notEqual(actual.at(-1), 10, 'Frozen JSON has no trailing newline');
}

test('frozen API formatter preserves both original unitless BMI and explicit candidate empty-unit projections', async () => {
  let compared = 0;
  for (const capture of fixture.cases) for (const variant of capture.variants) {
    for (const original of [false, true]) {
      const configuration = original ? variant.original_default_false_render_configuration_utf8 : variant.render_configuration_utf8;
      const batches = original ? variant.original_default_false_render_batches_utf8 : variant.render_batches_utf8;
      const plan = JSON.parse(original ? variant.original_default_false_rust_plan_utf8 : variant.full_rust_artifact_plan_utf8);
      const { config, day } = await decode(configuration, batches);
      const api = plan.items.filter(item => item.write_mode === 'api_post'); assert.equal(api.length, 1);
      const actual = Buffer.from([...renderApiFragments(config, day, exactScalars)].join(''));
      compare(actual, api[0]); compared++;
      if (capture.case_id === 'steps-body-bmi') {
        assert.equal(actual.length, original ? 1096 : 1061);
        const units = JSON.parse(actual).records[0].units;
        assert.equal(Object.hasOwn(units, 'bmi'), original);
        if (original) assert.equal(units.bmi, 'unitless');
      }
      // Factoring shared JSON helpers must retain each unchanged local helper item as well.
      const local = plan.items.filter(item => item.write_mode === 'overwrite'); assert.equal(local.length, 1);
      compare(Buffer.from([...renderFragments(config, day, 'json', exactScalars)].join('')), local[0]);
    }
  }
  assert.equal(compared, 8);
});

test('derived combined-five fixtures retain the exact API artifact and every existing local format byte', async () => {
  assert.equal(fixture.derived_combined_five.length, 2);
  for (const capture of fixture.derived_combined_five) {
    const { config, day } = await decode(capture.render_configuration_utf8, capture.render_batches_utf8);
    const plan = JSON.parse(capture.artifact_plan_utf8); assert.equal(plan.items.length, 5);
    compare(Buffer.from([...renderApiFragments(config, day, exactScalars)].join('')), plan.items[4]);
    for (const [index, format] of ['markdown', 'obsidian_bases', 'json', 'csv'].entries()) {
      const actual = Buffer.from([...renderFragments(config, day, format, exactScalars)].join(''));
      const item = plan.items[index];
      assert.equal(actual.length, item.byte_count); assert.equal(sha(actual), item.sha256);
      assert.deepEqual(actual, Buffer.from(item.content_base64, 'base64'));
    }
  }
});
