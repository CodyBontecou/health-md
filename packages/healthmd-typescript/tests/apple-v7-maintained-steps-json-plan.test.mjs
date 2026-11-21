import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AppleV7HistoricalJsonPlanFailure } from '../dist/operations/apple-v7-historical-json-plan.js';
import { planAppleV7MaintainedStepsJson } from '../dist/operations/apple-v7-maintained-steps-json-plan.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = async chunks => sha(Buffer.concat(chunks));
const fixture = readFileSync(new URL('./fixtures/apple-v7-maintained-steps-json-plan-oracle-v1.json', import.meta.url));
assert.equal(sha(fixture), '9e0524f58240170d5472b39bcfdeb2ae21c0286c161dde24f4cc2e55dbb074ca');
const oracle = JSON.parse(fixture);
const request = Buffer.from(oracle.request_utf8);
const expected = Buffer.from(oracle.expected_plan_utf8);

function wire(result) {
  const [item] = result.plan.items;
  const { byte_count, sha256, ...identity } = item;
  return Buffer.from(JSON.stringify({
    ...result.plan,
    items: [{ ...identity, content_base64: Buffer.from(result.artifactBytes).toString('base64'), byte_count, sha256 }],
  }));
}

function failure(code) {
  return error => {
    assert.ok(error instanceof AppleV7HistoricalJsonPlanFailure);
    assert.equal(error.message, code);
    assert.equal(error.code, code);
    return true;
  };
}

function tamper(key, mutate) {
  const outer = JSON.parse(request);
  const inner = JSON.parse(outer[key]);
  mutate(inner);
  outer[key] = JSON.stringify(inner);
  return Buffer.from(JSON.stringify(outer));
}

test('saved-v7 Native Steps frames match both retained Rust plans and offer two exact hashes', async () => {
  assert.equal(sha(request), oracle.source.request_sha256);
  assert.equal(sha(expected), oracle.source.expected_plan_sha256);
  assert.equal(expected.length, 953);
  assert.equal(oracle.source.saved_pin.engine, 'shadow');
  assert.equal(oracle.source.saved_pin.public_schema_version, 7);
  assert.equal(oracle.source.historical_update_core_calls, 0);
  const outer = JSON.parse(request);
  for (const [key, frame] of Object.entries(oracle.source.frame_bytes_and_sha256)) {
    assert.equal(Buffer.byteLength(outer[key]), frame.bytes);
    assert.equal(sha(outer[key]), frame.sha256);
  }

  const offers = [];
  const result = await planAppleV7MaintainedStepsJson(request, async chunks => {
    const input = Buffer.concat(chunks);
    offers.push(input);
    return sha(input);
  });
  assert.deepEqual(wire(result), expected);
  assert.equal(result.artifactBytes.length, 358);
  assert.equal(JSON.parse(Buffer.from(result.artifactBytes)).activity.steps, 8500);
  assert.equal(result.plan.items[0].relative_path, 'Health/2026-03-15.json');
  assert.deepEqual(offers.map(input => input.length), oracle.source.hash_offer_byte_counts);
  assert.deepEqual(offers.map(sha), oracle.source.hash_offer_sha256);
  assert.deepEqual(offers[0], Buffer.from(result.artifactBytes));

  const [item] = result.plan.items;
  const { request_id, session_id, profile } = result.plan;
  const preimage = [Buffer.from('healthmd.artifact_id.v1\0')];
  for (const text of [request_id, session_id, profile, item.relative_path, item.media_type, item.write_mode, item.sha256]) {
    const field = Buffer.from(text);
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(field.length));
    preimage.push(length, field);
  }
  assert.deepEqual(offers[1], Buffer.concat(preimage));
});

test('rejects crossed native frames, historical UPDATE, and malformed metadata before hashing', async () => {
  const malformed = [
    Buffer.from([0xff]), Buffer.from('{'),
    Buffer.from('{"version":1,' + oracle.request_utf8.slice(1)),
    Buffer.from(oracle.request_utf8.replace('"version":1', '"version":1e0')),
    Buffer.from(oracle.request_utf8.replace('"version":1', '"version":2')),
    Buffer.from(oracle.request_utf8.replace('"version":1', '"version":1,"engine":"rust"')),
    Buffer.from(oracle.request_utf8.replace('healthmd.private_apple_v7_maintained_steps_json', 'healthmd.apple_v7_historical_daily_json_comparison')),
    tamper('semantic_result', frame => { frame.profile = 'apple_health_data_v8'; }),
    tamper('semantic_result', frame => { frame.session_id = 'different-session'; }),
    tamper('semantic_result', frame => { frame.registry_sha256 = '0'.repeat(64); }),
    tamper('semantic_result', frame => { frame.retained_extensions.push({ key: 'native-only' }); }),
    tamper('semantic_result', frame => { frame.days[0].values[0].value.number.decimal = '9223372036854775808'; }),
    tamper('semantic_result', frame => { frame.days[0].values[0].value.number.decimal = '08500'; }),
    tamper('semantic_result', frame => { frame.days[0].values[0].value.number.decimal = '-1'; }),
    tamper('semantic_result', frame => { frame.days[0].values[0].value.number.decimal = '8501'; }),
    tamper('render_configuration', frame => { frame.write_mode = 'update'; }),
    tamper('render_configuration', frame => { frame.paths.base_directory = '../Health'; }),
    tamper('render_configuration', frame => { frame.paths.format_folders.json = 'JSON'; }),
    tamper('render_configuration', frame => { frame.include_platform_extensions = true; }),
    tamper('render_configuration', frame => { frame.render_profile_revision = 2; }),
    tamper('render_configuration', frame => { frame.session_id = 'different-session'; }),
    tamper('render_configuration', frame => { frame.request_id = 'different-request'; }),
    tamper('render_batch', frame => { frame.days[0].owner_date = '2026-03-16'; }),
    tamper('render_batch', frame => { frame.days[0].metrics[0].public_value = 8501; }),
    tamper('render_batch', frame => { frame.days[0].archive_diagnostics.record_count = 1; }),
    tamper('render_batch', frame => { frame.days[0].profile_documents.markdown_body = 'unadmitted'; }),
    tamper('render_batch', frame => { frame.days[0].profile_documents.json_root.entries.reverse(); }),
    tamper('render_batch', frame => {
      frame.days[0].profile_documents.json_root.entries[0].value.entries[0].value.decimal = '8501';
    }),
  ];
  let offers = 0;
  const noHash = async () => { offers++; return '0'.repeat(64); };
  for (const input of malformed) {
    await assert.rejects(planAppleV7MaintainedStepsJson(input, noHash), failure('invalid_request'));
  }
  const oversized = JSON.parse(request);
  oversized.render_batch = ' '.repeat(2049);
  for (const input of [Buffer.alloc(8193), Buffer.from(JSON.stringify(oversized))]) {
    await assert.rejects(planAppleV7MaintainedStepsJson(input, noHash), failure('request_too_large'));
  }
  assert.equal(offers, 0);
});

test('sanitizes digest failures at either exchange and recovers without a partial plan', async () => {
  for (let corruptAt = 1; corruptAt <= 2; corruptAt++) {
    let offers = 0;
    await assert.rejects(planAppleV7MaintainedStepsJson(request, chunks =>
      ++offers === corruptAt ? Promise.resolve('A'.repeat(64)) : hash(chunks)), failure('hash_unavailable'));
    assert.equal(offers, corruptAt);
  }
  await assert.rejects(planAppleV7MaintainedStepsJson(request, async () => {
    throw new Error('host detail');
  }), failure('hash_unavailable'));
  assert.deepEqual(wire(await planAppleV7MaintainedStepsJson(request, hash)), expected);
});

test('saved-v7 Steps values at zero and both native integer precision boundaries match locked Rust bytes', async () => {
  const variants = readFileSync(new URL('./fixtures/apple-v7-maintained-steps-json-variants-v1.json', import.meta.url));
  assert.equal(sha(variants), '0e03c7c67acbd7fbd55dbce3fa2d88d81e4fcf68616812176c7d2f4191c84b94');
  const { cases } = JSON.parse(variants);
  assert.deepEqual(cases.map(row => row.steps_decimal), ['0', '9007199254740992', '9223372036854775807']);
  for (const row of cases) {
    const input = Buffer.from(row.request_utf8);
    const output = Buffer.from(row.expected_plan_utf8);
    assert.equal(sha(input), row.request_sha256);
    assert.equal(sha(output), row.expected_plan_sha256);
    const offers = [];
    const result = await planAppleV7MaintainedStepsJson(input, async chunks => {
      const bytes = Buffer.concat(chunks);
      offers.push(bytes);
      return sha(bytes);
    });
    assert.deepEqual(wire(result), output, row.id);
    assert.deepEqual(offers.map(bytes => bytes.length), row.hash_offer_byte_counts);
    assert.deepEqual(offers.map(sha), row.hash_offer_sha256);
    assert.match(Buffer.from(result.artifactBytes).toString(), new RegExp('"steps" : ' + row.steps_decimal + '(?=\\n)'));
  }
});
