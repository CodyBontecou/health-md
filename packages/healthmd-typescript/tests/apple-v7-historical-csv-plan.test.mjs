import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { planAppleV7HistoricalCsv } from '../dist/operations/apple-v7-historical-csv-plan.js';
import { AppleV7HistoricalJsonPlanFailure } from '../dist/operations/apple-v7-historical-json-plan.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = async chunks => sha(Buffer.concat(chunks));
const frozen = readFileSync(new URL('../../contracts/render-input/v1/fixtures/historical-pre-v8-c77024b.json', import.meta.url));
assert.equal(sha(frozen), '59fee27e488f76da193d8013fba4ff82d76887fe12df45439ea7de286feb4bc3');
const archive = JSON.parse(frozen).cases.find(item => item.id === 'apple-health-data-v7');
const { configuration: cfg, semantic_result: semantic, expected_plan: plan } = archive;
const [owner] = semantic.days;
const [day] = archive.batches[0].days;
const [steps, bodyFat] = owner.values;
const [expected] = plan.items;
assert.equal(owner.owner_date, day.owner_date);
assert.deepEqual([steps.output_key, steps.value.number.representation, steps.value.unit.id],
  ['steps', 'unsigned_integer', 'count']);
assert.deepEqual([bodyFat.output_key, bodyFat.value.number.representation, bodyFat.value.unit.id],
  ['body_fat_percent', 'binary64', 'percent_0_100']);
assert.deepEqual(day.metrics.map(metric => [metric.output_key, metric.ordinal]),
  [['steps', 0], ['body_fat_percent', 1]]);
assert.equal(expected.media_type, 'text/csv; charset=utf-8');

const presentation = {
  format_directory: cfg.paths.format_folders.csv,
  locale: cfg.locale,
  include_platform_extensions: cfg.include_platform_extensions,
  extensions: day.extensions,
  native_details: day.native_details ?? null,
  csv_rows: day.profile_documents?.csv_rows ?? null,
  metrics: day.metrics.map(metric => [metric.category_label, metric.label, metric.display_value, metric.unit, metric.timestamp ?? '']),
};
const request = {
  schema: 'healthmd.apple_v7_historical_daily_csv_comparison',
  interface_version: 1,
  profile: semantic.profile,
  registry_version: cfg.registry_version,
  registry_sha256: semantic.registry_sha256,
  profile_revision: semantic.profile_revision,
  render_profile_revision: cfg.render_profile_revision,
  calendar_timezone: cfg.calendar_time_zone,
  unit_system: cfg.unit_system,
  raw_capture_status: cfg.raw_capture_status,
  base_directory: cfg.paths.base_directory,
  format_directory: cfg.paths.format_folders.json,
  filename_template: cfg.paths.filename_template,
  folder_template: cfg.paths.folder_template,
  requested_write_mode: cfg.write_mode,
  request_id: cfg.request_id,
  session_id: cfg.session_id,
  owner_date: owner.owner_date,
  steps_decimal: steps.value.number.decimal,
  body_fat_percent_bits: bodyFat.value.number.bits,
  csv_presentation: presentation,
};
const bytes = (delta = {}) => Buffer.from(JSON.stringify({ ...request, ...delta }));

function failure(code) {
  return error => {
    assert.ok(error instanceof AppleV7HistoricalJsonPlanFailure);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  };
}

test('v7 CSV comparison preserves the exact archived native fallback artifact and hash authority', async () => {
  const offered = [];
  const actual = await planAppleV7HistoricalCsv(bytes(), chunks => {
    offered.push(Buffer.concat(chunks));
    return hash(chunks);
  });
  const { content_base64, ...descriptor } = expected;
  const body = Buffer.from(content_base64, 'base64');
  assert.deepEqual(Buffer.from(actual.artifactBytes), body);
  assert.deepEqual(actual.plan, { ...plan, items: [descriptor], total_byte_count: 452 });
  assert.equal(descriptor.artifact_id, 'e466315b805897924f58422aab3be48ec6eb72b315606887deb9b9c228c859ac');
  assert.equal(descriptor.sha256, '0ed212f909c79ce3a36486a3bed05a3c24846ed3e4ca5d6cd71af6f282243312');
  assert.equal(offered.length, 2);

  const preimage = [Buffer.from('healthmd.artifact_id.v1\0')];
  for (const field of [plan.request_id, plan.session_id, plan.profile, descriptor.relative_path,
    descriptor.media_type, descriptor.write_mode, descriptor.sha256]) {
    const text = Buffer.from(field);
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(text.length));
    preimage.push(length, text);
  }
  assert.deepEqual(offered, [body, Buffer.concat(preimage)]);
  assert.equal(sha(offered[1]), descriptor.artifact_id);
  assert.equal(body.toString().split('\n').slice(0, -1).every(line => line.split(',').length === 6), true);
  assert.ok(body.toString().endsWith(',\n'));
});

test('historical CSV admission refuses unsupported authority, typed rows and presentations before hashing', async () => {
  let hashes = 0;
  const shouldNotHash = async () => { hashes++; return '0'.repeat(64); };
  for (const delta of [
    { profile: 'apple_health_data_v8' }, { profile: 'apple_health_data_v11' },
    { registry_sha256: '0'.repeat(64) }, { render_profile_revision: 2 },
    { owner_date: '2026-07-26' }, { steps_decimal: '1235' }, { body_fat_percent_bits: '4034800000000001' },
    { requested_write_mode: 'overwrite' }, { base_directory: '../Health' },
    { calendar_timezone: 'UTC' }, { engine: 'rust' }, { pin: { engine: 'rust' } },
  ]) {
    await assert.rejects(planAppleV7HistoricalCsv(bytes(delta), shouldNotHash), failure('invalid_request'));
  }
  for (const delta of [
    { csv_rows: [] }, { native_details: {} }, { extensions: [{ csv_rows: [] }] },
    { include_platform_extensions: true }, { format_directory: '../CSV' }, { locale: 'de-DE' },
    { metrics: [...presentation.metrics].reverse() },
    { metrics: [[...presentation.metrics[0].slice(0, -1), '2026-07-25'], presentation.metrics[1]] },
    { metrics: [['Activity', 'Steps\nInjected', '1234', 'count', ''], presentation.metrics[1]] },
  ]) {
    await assert.rejects(
      planAppleV7HistoricalCsv(bytes({ csv_presentation: { ...presentation, ...delta } }), shouldNotHash),
      failure('invalid_request'),
    );
  }
  const duplicate = Buffer.from(bytes().toString().replace('"locale":"en-US"', '"locale":"en-US","locale":"en-US"'));
  await assert.rejects(planAppleV7HistoricalCsv(duplicate, shouldNotHash), failure('invalid_request'));
  await assert.rejects(planAppleV7HistoricalCsv(Buffer.from([0xff]), shouldNotHash), failure('invalid_request'));
  await assert.rejects(planAppleV7HistoricalCsv(Buffer.alloc(2049), shouldNotHash), failure('request_too_large'));
  assert.equal(hashes, 0);
});

test('malformed native digest fails without returning an artifact and the next call recovers', async () => {
  for (const corruptAt of [1, 2]) {
    let count = 0;
    await assert.rejects(planAppleV7HistoricalCsv(bytes(), chunks =>
      ++count === corruptAt ? Promise.resolve('A'.repeat(64)) : hash(chunks)), failure('hash_unavailable'));
    assert.equal(count, corruptAt);
  }
  const recovered = await planAppleV7HistoricalCsv(bytes(), hash);
  assert.equal(recovered.plan.items[0].sha256, expected.sha256);
});
