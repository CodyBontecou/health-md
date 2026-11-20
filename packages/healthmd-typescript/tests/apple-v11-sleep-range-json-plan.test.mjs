import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AppleV11SleepRangeJsonPlanFailure,
  planAppleV11SleepRangeJson,
} from '../dist/operations/apple-v11-sleep-range-json-plan.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = async chunks => sha(Buffer.concat(chunks));
const fixture = name => readFileSync(new URL('../../contracts/' + name, import.meta.url));
const donorBytes = fixture('render-input/v2/fixtures/native-android-v6-handoff.json');
assert.equal(sha(donorBytes), '87bcfe86b503a06b6e03f0d2bafc3bda68ffe98510254f50c1eaebf5ea8f07ed');
const donor = JSON.parse(donorBytes);
const cfg = donor.render_configuration;
const fact = donor.semantic_batches[0].records[0];
assert.deepEqual([fact.output_key, fact.value.value_type, fact.value.number.representation, fact.value.unit.id],
  ['sleep_total_hours', 'number', 'binary64', 'hour']);

// The date, generated_at and profile overrides come from the measured SwiftPM
// replay of the original sleep_range_summary.rs source, not from output JSON.
const request = {
  schema: 'healthmd.apple_v11_sleep_range_json_comparison',
  interface_version: 1,
  profile: 'apple_health_data_v11',
  registry_version: cfg.registry_version,
  registry_sha256: cfg.registry_sha256,
  profile_revision: 2,
  render_profile_revision: cfg.render_profile_revision,
  calendar_timezone: 'America/New_York',
  timestamp_timezone: 'UTC',
  sleep_day_attribution: 'morning_ends',
  sleep_owner_day_rule: 'session_end_date',
  sleep_interval_clipping: 'none',
  unit_system: cfg.unit_system,
  base_directory: cfg.paths.base_directory,
  rollup_directory: cfg.paths.rollup_directory,
  format_directory: cfg.paths.format_folders.json,
  write_mode: cfg.write_mode,
  request_id: cfg.request_id,
  session_id: cfg.session_id,
  start_date: '2026-10-31',
  end_date: '2026-11-03',
  generated_at: '2026-11-04T12:00:00Z',
  source_days: [
    { owner_date: '2026-11-01', sleep_total_hours_bits: fact.value.number.bits },
    { owner_date: '2026-11-02', sleep_total_hours_bits: null },
  ],
};
const requestBytes = (delta = {}) => Buffer.from(JSON.stringify({ ...request, ...delta }));

function failure(code) {
  return error => {
    assert.ok(error instanceof AppleV11SleepRangeJsonPlanFailure);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  };
}

test('Apple v11 range JSON reproduces the independently archived native item', async () => {
  const archived = fixture('rollup-summary/v11/fixtures/range-v11.json');
  assert.equal(archived.length, 2112);
  assert.equal(sha(archived), 'cf6ee5f811c9bebc602c850fe396dda6f4e769a69aa62b8253c416d0a856ddfe');
  const actual = await planAppleV11SleepRangeJson(requestBytes(), hash);
  assert.deepEqual(Buffer.from(actual.artifactBytes), archived);
  // Both actual SwiftPM outputs recorded this exact contained item. Only that
  // item is projected into the private comparison plan.
  assert.deepEqual(actual.plan, {
    schema: 'healthmd.artifact_plan', artifact_plan_version: 2,
    request_id: 'native-android-wake-date-render', session_id: 'native-android-wake-date',
    profile: 'apple_health_data_v11',
    items: [{
      artifact_id: '1e57995a9b0ca24c49b171f0473d4c047ed7dcf4ebd4ed5e87747cdd5ec1daff',
      relative_path: 'health/rollups/Range/2026-10-31_to_2026-11-03.json',
      media_type: 'application/json', write_mode: 'overwrite',
      byte_count: 2112, sha256: sha(archived),
    }],
    total_byte_count: 2112,
  });
});

test('closed quarter-hour changes keep empty-day coverage and exact numeric spelling', async () => {
  const values = [
    ['4020000000000000', '8'],
    ['4021000000000000', '8.5'],
    ['4021800000000000', '8.75'],
  ];
  for (const [bits, value] of values) {
    const result = await planAppleV11SleepRangeJson(requestBytes({
      start_date: '2028-02-28', end_date: '2028-03-02', generated_at: '2028-03-03T05:00:00Z',
      source_days: [
        { owner_date: '2028-02-29', sleep_total_hours_bits: null },
        { owner_date: '2028-03-01', sleep_total_hours_bits: bits },
      ],
    }), hash);
    const text = Buffer.from(result.artifactBytes).toString();
    const body = JSON.parse(text);
    assert.equal(text.at(-1), '\n');
    assert.ok(text.includes('America\\/New_York'));
    assert.deepEqual([body.days_expected, body.days_counted, body.coverage_percent], [4, 2, 50]);
    const [metric] = body.metrics;
    assert.equal(metric.days_counted, 1);
    assert.equal(metric.primary_value, value);
    assert.deepEqual(metric.statistics, ['daily_average', 'minimum', 'maximum'].map(name => ({ name, value })));
    assert.equal(result.plan.items[0].relative_path, 'health/rollups/Range/2028-02-28_to_2028-03-02.json');
  }
});

test('duplicate fields, unsafe settings, other authority and wider reductions refuse before hashing', async () => {
  let hashes = 0;
  const unexpectedHash = async () => { hashes++; return '0'.repeat(64); };
  const [first, empty] = request.source_days;
  for (const delta of [
    { engine: 'rust' }, { engine_pin: { profile: 'apple_health_data_v11' } }, { rendered_json: '{}' },
    { registry_version: 3 }, { registry_sha256: '0'.repeat(64) }, { profile_revision: 1 },
    { profile: 'apple_health_data_v8' }, { sleep_day_attribution: 'night_begins' }, { calendar_timezone: 'UTC' },
    { base_directory: '../health' }, { rollup_directory: '/tmp' }, { format_directory: 'json' }, { write_mode: 'append' },
    { request_id: 'a/b' }, { request_id: 'é'.repeat(65) }, { session_id: 'x\ud800' },
    { start_date: '2026-02-29' }, { end_date: '2026-11-04' }, { generated_at: '2026-11-04T12:00:00.001Z' },
    { source_days: [first, first] }, { source_days: [empty, first] }, { source_days: [first] },
    { source_days: [first, { ...empty, owner_date: '2026-11-09' }] },
    { source_days: [{ ...first, sleep_total_hours_bits: null }, empty] },
    { source_days: [first, { ...empty, sleep_total_hours_bits: fact.value.number.bits }] },
    ...['4020800000000001', '7ff0000000000000', '8000000000000000', '4049000000000000', '8.25'].map(bits =>
      ({ source_days: [{ ...first, sleep_total_hours_bits: bits }, empty] })),
  ]) {
    await assert.rejects(planAppleV11SleepRangeJson(requestBytes(delta), unexpectedHash), failure('invalid_request'));
  }
  const duplicate = Buffer.from(requestBytes().toString().replace('{"schema"', '{"profile":"apple_health_data_v11","schema"'));
  await assert.rejects(planAppleV11SleepRangeJson(duplicate, unexpectedHash), failure('invalid_request'));
  await assert.rejects(planAppleV11SleepRangeJson(Buffer.alloc(2049), unexpectedHash), failure('request_too_large'));
  assert.equal(hashes, 0);
});

test('trusted hashing sees bounded, length-prefixed identity after exact artifact bytes', async () => {
  const observed = [];
  const requestId = 'v11-é';
  const { plan, artifactBytes } = await planAppleV11SleepRangeJson(requestBytes({ request_id: requestId }), async chunks => {
    observed.push(Buffer.concat(chunks));
    return hash(chunks);
  });
  const [item] = plan.items;
  const identity = [Buffer.from('healthmd.artifact_id.v1\0')];
  for (const value of [requestId, plan.session_id, plan.profile, item.relative_path, item.media_type, item.write_mode, item.sha256]) {
    const bytes = Buffer.from(value);
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(bytes.length));
    identity.push(length, bytes);
  }
  assert.deepEqual(observed, [Buffer.from(artifactBytes), Buffer.concat(identity)]);
  assert.equal(item.artifact_id, sha(observed[1]));
  await assert.rejects(planAppleV11SleepRangeJson(requestBytes(), async () => {
    throw Error('private provider diagnostic');
  }), failure('hash_unavailable'));
  let calls = 0;
  await assert.rejects(planAppleV11SleepRangeJson(requestBytes(), async chunks => ++calls === 1
    ? hash(chunks) : 'a'.repeat(64) + '\n'), failure('hash_unavailable'));
  assert.equal(calls, 2);
});
