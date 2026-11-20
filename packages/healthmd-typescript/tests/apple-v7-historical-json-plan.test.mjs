import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AppleV7HistoricalJsonPlanFailure,
  planAppleV7HistoricalJson,
} from '../dist/operations/apple-v7-historical-json-plan.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sha256 = async chunks => hash(Buffer.concat(chunks));
const raw = readFileSync(new URL('../../contracts/render-input/v1/fixtures/historical-pre-v8-c77024b.json', import.meta.url));
assert.equal(hash(raw), '59fee27e488f76da193d8013fba4ff82d76887fe12df45439ea7de286feb4bc3');
const archived = JSON.parse(raw).cases.find(item => item.id === 'apple-health-data-v7');
const { configuration: config, semantic_result: semantic, expected_plan: frozen } = archived;
const [facts] = semantic.days;
const [capture] = archived.batches[0].days;
assert.equal(facts.owner_date, capture.owner_date);
const [steps, body] = facts.values;
assert.deepEqual([steps.output_key, steps.value.number.representation, steps.value.unit.id],
  ['steps', 'unsigned_integer', 'count']);
assert.deepEqual([body.output_key, body.value.number.representation, body.value.unit.id],
  ['body_fat_percent', 'binary64', 'percent_0_100']);
assert.deepEqual(capture.metrics.map(item => [item.json_path, item.unit]), [
  [['activity', 'steps'], 'count'],
  [['body', 'bodyFatPercent'], 'percent'],
]);

const request = {
  schema: 'healthmd.apple_v7_historical_daily_json_comparison',
  interface_version: 1,
  profile: semantic.profile,
  registry_version: config.registry_version,
  registry_sha256: semantic.registry_sha256,
  profile_revision: semantic.profile_revision,
  render_profile_revision: config.render_profile_revision,
  calendar_timezone: config.calendar_time_zone,
  unit_system: config.unit_system,
  raw_capture_status: config.raw_capture_status,
  base_directory: config.paths.base_directory,
  format_directory: config.paths.format_folders.json,
  filename_template: config.paths.filename_template,
  folder_template: config.paths.folder_template,
  requested_write_mode: config.write_mode,
  request_id: config.request_id,
  session_id: config.session_id,
  owner_date: facts.owner_date,
  steps_decimal: steps.value.number.decimal,
  body_fat_percent_bits: body.value.number.bits,
};
const requestBytes = (delta = {}) => Buffer.from(JSON.stringify({ ...request, ...delta }));

function failure(code) {
  return error => {
    assert.ok(error instanceof AppleV7HistoricalJsonPlanFailure);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  };
}

test('one Apple v7 JSON artifact matches the archived native plan exactly', async () => {
  const item = frozen.items.find(output => output.media_type === 'application/json');
  const { content_base64, ...descriptor } = item;
  const expected = Buffer.from(content_base64, 'base64');
  assert.equal(expected.length, 452);
  assert.equal(hash(expected), '590b1db38baba50378aef3c6ea30c2d0038cabfdded74c79fb7d9c3ae88f2872');
  const result = await planAppleV7HistoricalJson(requestBytes(), sha256);
  assert.deepEqual(Buffer.from(result.artifactBytes), expected);
  assert.deepEqual(result.plan, { ...frozen, items: [descriptor], total_byte_count: item.byte_count });
  assert.equal(result.plan.items[0].artifact_id, 'ede3303a2699f62173d15d089b838a13f31e775cd315dca151991d5e825f6c92');
});

test('typed numeric facts and the native path vocabulary determine the bytes and identity', async () => {
  const inputs = [];
  const newId = 'historical-v7-é';
  const result = await planAppleV7HistoricalJson(requestBytes({
    request_id: newId,
    owner_date: '2028-02-29',
    steps_decimal: '9007199254740993',
    body_fat_percent_bits: '403c800000000000',
  }), async chunks => {
    inputs.push(Buffer.concat(chunks));
    return sha256(chunks);
  });
  const bytes = Buffer.from(result.artifactBytes);
  assert.match(bytes.toString(), /"steps" : 9007199254740993\n/u);
  assert.match(bytes.toString(), /"bodyFatPercent" : 28\.5\n/u);
  const [item] = result.plan.items;
  assert.equal(item.relative_path, 'Health/JSON/2028-02-29.json');
  const fields = [newId, request.session_id, request.profile, item.relative_path,
    item.media_type, item.write_mode, item.sha256];
  const expectedIdentity = [Buffer.from('healthmd.artifact_id.v1\0')];
  for (const value of fields) {
    const field = Buffer.from(value);
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(field.length));
    expectedIdentity.push(length, field);
  }
  assert.deepEqual(inputs, [bytes, Buffer.concat(expectedIdentity)]);
  assert.equal(item.artifact_id, hash(inputs[1]));
});

test('foreign authority, unsafe native inputs and non-exact numbers refuse before hashing', async () => {
  let calls = 0;
  const unexpectedHash = async () => { calls++; return 'a'.repeat(64); };
  for (const delta of [
    { engine: 'rust' }, { supplied_pin: { engine: 'rust' } }, { relative_path: 'Health/other.json' },
    { rendered_json: '{}' }, { profile: 'apple_health_data_v8' },
    { registry_sha256: '0'.repeat(64) }, { render_profile_revision: 2 },
    { requested_write_mode: 'append' }, { format_directory: '..' },
    { filename_template: '{profile}' }, { folder_template: '/tmp' },
    { owner_date: '2026-02-29' }, { owner_date: '9999-01-01' },
    { session_id: 'x/../../y' }, { request_id: '\ud800' }, { request_id: 'é'.repeat(65) },
    { steps_decimal: '092' }, { steps_decimal: '-1' }, { steps_decimal: '9223372036854775808' },
    { body_fat_percent_bits: '8000000000000000' }, { body_fat_percent_bits: '7ff0000000000000' },
    { body_fat_percent_bits: '4034800000000001' }, { body_fat_percent_bits: '4059400000000000' },
  ]) {
    await assert.rejects(planAppleV7HistoricalJson(requestBytes(delta), unexpectedHash), failure('invalid_request'));
  }
  const duplicate = Buffer.from(requestBytes().toString().replace('{"schema"', '{"profile":"apple_health_data_v7","schema"'));
  await assert.rejects(planAppleV7HistoricalJson(duplicate, unexpectedHash), failure('invalid_request'));
  await assert.rejects(planAppleV7HistoricalJson(Buffer.alloc(2049), unexpectedHash), failure('request_too_large'));
  assert.equal(calls, 0);
});

test('bad SHA results cannot return a partial plan or provider diagnostics', async () => {
  await assert.rejects(planAppleV7HistoricalJson(requestBytes(), async () => {
    throw new Error('arbitrary native diagnostic');
  }), failure('hash_unavailable'));
  let calls = 0;
  await assert.rejects(planAppleV7HistoricalJson(requestBytes(), async chunks => ++calls === 1
    ? sha256(chunks) : 'A'.repeat(64)), failure('hash_unavailable'));
  assert.equal(calls, 2);
});
