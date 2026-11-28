import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runLockedRustOracle } from './helpers/locked-rust-oracle.mjs';
import {
  AppleV11SleepRangeCombinedCancellation,
  AppleV11SleepRangeJsonPlanFailure,
  planAppleV11SleepRangeBases,
  planAppleV11SleepRangeCsv,
  planAppleV11SleepRangeCombined,
  planAppleV11SleepRangeJson,
  planAppleV11SleepRangeMarkdown,
  planAppleV11SleepDailyJson,
  planAppleV11SleepDailyCsv,
  planAppleV11SleepDailyMarkdown,
  planAppleV11SleepDailyBases,
  planAppleV11SleepFull,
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
const csvRequestBytes = (delta = {}) => requestBytes({
  schema: 'healthmd.apple_v11_sleep_range_csv_comparison',
  format_directory: cfg.paths.format_folders.csv,
  ...delta,
});
const markdownRequestBytes = (delta = {}) => requestBytes({
  schema: 'healthmd.apple_v11_sleep_range_markdown_comparison',
  format_directory: cfg.paths.format_folders.markdown,
  ...delta,
});
const basesRequestBytes = (delta = {}) => requestBytes({
  schema: 'healthmd.apple_v11_sleep_range_bases_comparison',
  format_directory: cfg.paths.format_folders.obsidian_bases,
  ...delta,
});
const combinedRequestBytes = (delta = {}) => requestBytes({
  schema: 'healthmd.apple_v11_sleep_range_combined_comparison',
  ...delta,
});
const active = { isCancelled: () => false };
const workoutRegistry = {
  registry_version: 3, registry_sha256: '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337',
};

function dailyRequestBytes(index, delta = {}) {
  const { rollup_directory: _rollups, start_date: _start, end_date: _end, generated_at: _generated,
    source_days, ...authority } = request;
  return Buffer.from(JSON.stringify({
    ...authority,
    schema: 'healthmd.apple_v11_sleep_daily_json_comparison',
    filename_template: cfg.paths.filename_template,
    folder_template: cfg.paths.folder_template,
    raw_capture_status: cfg.raw_capture_status,
    render_source: 'core_fallback',
    metric_unit: fact.value.unit.id,
    ...source_days[index],
    ...delta,
  }));
}

function dailyCsvRequestBytes(index, delta = {}) {
  return dailyRequestBytes(index, {
    schema: 'healthmd.apple_v11_sleep_daily_csv_comparison',
    display_value: index === 0 ? donor.render_batches[0].days[0].metrics[0].display_value : null,
    ...delta,
  });
}

function dailyMarkdownRequestBytes(index, delta = {}) {
  return dailyCsvRequestBytes(index, {
    schema: 'healthmd.apple_v11_sleep_daily_markdown_comparison',
    include_metadata: cfg.include_metadata,
    group_by_category: cfg.group_by_category,
    ...cfg.markdown,
    ...delta,
  });
}

function dailyBasesRequestBytes(index, delta = {}) {
  return dailyCsvRequestBytes(index, {
    schema: 'healthmd.apple_v11_sleep_daily_bases_comparison',
    format_directory: cfg.paths.format_folders.obsidian_bases,
    ...cfg.frontmatter,
    archive_diagnostics: donor.render_batches[0].days[0].archive_diagnostics,
    markdown_format_directory: cfg.paths.format_folders.markdown,
    bases_suffix: cfg.paths.bases_suffix,
    ...delta,
  });
}

const fullOwners = request.source_days.map((day, index) => ({
  ...day,
  display_value: index === 0 ? donor.render_batches[0].days[0].metrics[0].display_value : null,
}));

function fullPlanRequestBytes(delta = {}) {
  return requestBytes({
    schema: 'healthmd.apple_v11_sleep_full_plan_comparison',
    filename_template: cfg.paths.filename_template,
    folder_template: cfg.paths.folder_template,
    raw_capture_status: cfg.raw_capture_status,
    render_source: 'core_fallback',
    metric_unit: fact.value.unit.id,
    include_metadata: cfg.include_metadata,
    group_by_category: cfg.group_by_category,
    ...cfg.markdown,
    ...cfg.frontmatter,
    archive_diagnostics: donor.render_batches[0].days[0].archive_diagnostics,
    markdown_format_directory: cfg.paths.format_folders.markdown,
    bases_suffix: cfg.paths.bases_suffix,
    source_days: fullOwners,
    ...delta,
  });
}

function nativeFullPlanBytes({ plan, artifactBytes }) {
  // The original SwiftPM witness uses sorted object keys and no escaped slashes.
  return Buffer.from(JSON.stringify({
    artifact_plan_version: plan.artifact_plan_version,
    items: plan.items.map((item, index) => ({
      artifact_id: item.artifact_id,
      byte_count: item.byte_count,
      content_base64: Buffer.from(artifactBytes[index]).toString('base64'),
      media_type: item.media_type,
      relative_path: item.relative_path,
      sha256: item.sha256,
      write_mode: item.write_mode,
    })),
    profile: plan.profile,
    request_id: plan.request_id,
    schema: plan.schema,
    session_id: plan.session_id,
    total_byte_count: plan.total_byte_count,
  }));
}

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

test('Apple v11 range CSV reproduces retained item 8 with ordered rows and exact identity offers', async () => {
  const archived = fixture('rollup-summary/v11/fixtures/range-v11.csv');
  assert.equal(archived.length, 1545);
  assert.equal(sha(archived), 'a5a1857e0b0b13f0b2d6005c3b1cab18f10b180071c76c1c681d032311367d0d');
  const observed = [];
  const actual = await planAppleV11SleepRangeCsv(csvRequestBytes(), async chunks => {
    observed.push(Buffer.concat(chunks));
    return hash(chunks);
  });
  assert.deepEqual(Buffer.from(actual.artifactBytes), archived);
  // Both actual SwiftPM plans (the same exchange as JSON) recorded this item
  // immediately before the range JSON item.
  assert.deepEqual(actual.plan, {
    schema: 'healthmd.artifact_plan', artifact_plan_version: 2,
    request_id: 'native-android-wake-date-render', session_id: 'native-android-wake-date',
    profile: 'apple_health_data_v11',
    items: [{
      artifact_id: '4699dbc4f8a7e6deed87a8db523076c038ee6404f6302e3c0c49fa33089fe240',
      relative_path: 'health/rollups/Range/2026-10-31_to_2026-11-03.csv',
      media_type: 'text/csv; charset=utf-8', write_mode: 'overwrite',
      byte_count: 1545, sha256: sha(archived),
    }],
    total_byte_count: 1545,
  });
  assert.equal(observed.length, 2);
  assert.deepEqual(observed[0], archived);
  assert.equal(sha(observed[1]), actual.plan.items[0].artifact_id);
});

test('CSV preserves closed quarter-hour values, leap-day coverage, and original hash-only identity', async () => {
  const requestId = 'v11,é"';
  const data = csvRequestBytes({
    request_id: requestId,
    start_date: '2028-02-28', end_date: '2028-03-02', generated_at: '2028-03-03T05:00:00Z',
    source_days: [
      { owner_date: '2028-02-29', sleep_total_hours_bits: null },
      { owner_date: '2028-03-01', sleep_total_hours_bits: '4021800000000000' },
    ],
  });
  const observed = [];
  const result = await planAppleV11SleepRangeCsv(data, async chunks => {
    observed.push(Buffer.concat(chunks));
    // Neither caller-owned input nor provider-owned byte copies modify the result.
    data.fill(0);
    for (const chunk of chunks) chunk.fill(0);
    return sha(observed.at(-1));
  });
  const [item] = result.plan.items;
  const body = Buffer.from(result.artifactBytes);
  assert.deepEqual(body, observed[0]);
  assert.equal(item.relative_path, 'health/rollups/Range/2028-02-28_to_2028-03-02.csv');
  assert.equal(result.plan.request_id, requestId);
  assert.ok(observed[1].includes(Buffer.from(requestId)));
  assert.equal(body.includes(Buffer.from(requestId)), false);
  const [header, ...rows] = body.toString().trimEnd().split('\n').map(line => line.split(','));
  assert.equal(header.length, 30);
  assert.deepEqual(rows.map(row => [row.length, ...row.slice(8, 13), ...row.slice(17)]),
    ['primary', 'daily_average', 'minimum', 'maximum'].map(name => [
      30, '2028-02-28', '2028-03-02', '4', '2', '50',
      '8.75', 'hours', '1', 'sum', name, '8.75', '',
      'apple-rollup-v11', 'apple-v11', 'UTC', 'morning_ends', 'session_end_date', 'none',
    ]));
});

test('CSV validation and hash failure return no artifact and make no extra offers', async () => {
  let attempts = 0;
  const rejectedHash = async () => { attempts++; throw Error('private provider diagnostic'); };
  const [first, empty] = request.source_days;
  const invalidRequests = [
    requestBytes(), // JSON schema may only enter the JSON operation.
    csvRequestBytes({ raw_csv: 'existing bytes' }),
    csvRequestBytes({ notes: 'field,with"quotes\n' }),
    csvRequestBytes({ profile_revision: 1 }),
    csvRequestBytes({ registry_version: 3 }),
    csvRequestBytes({ sleep_interval_clipping: 'day_boundary' }),
    csvRequestBytes({ write_mode: 'append' }),
    csvRequestBytes({ format_directory: '..\\other' }),
    csvRequestBytes({ request_id: 'private/escape' }),
    csvRequestBytes({ session_id: 'private\r\n' }),
    csvRequestBytes({ end_date: '2026-11-04' }),
    csvRequestBytes({ source_days: [empty, first] }),
    csvRequestBytes({ source_days: [{ ...first, sleep_total_hours_bits: '4020800000000001' }, empty] }),
    Buffer.from(csvRequestBytes().toString().replace('{"schema"', '{"registry_version":2,"schema"')),
  ];
  for (const input of invalidRequests) {
    await assert.rejects(planAppleV11SleepRangeCsv(input, rejectedHash), failure('invalid_request'));
  }
  await assert.rejects(planAppleV11SleepRangeJson(csvRequestBytes(), rejectedHash), failure('invalid_request'));
  await assert.rejects(planAppleV11SleepRangeCsv(Buffer.alloc(2049), rejectedHash), failure('request_too_large'));
  assert.equal(attempts, 0);
  await assert.rejects(planAppleV11SleepRangeCsv(csvRequestBytes(), rejectedHash), failure('hash_unavailable'));
  assert.equal(attempts, 1);
  attempts = 0;
  await assert.rejects(planAppleV11SleepRangeCsv(csvRequestBytes(), async chunks => ++attempts === 1
    ? hash(chunks) : 'a'.repeat(64) + '\n'), failure('hash_unavailable'));
  assert.equal(attempts, 2);
});

test('Apple v11 range Markdown matches the archived native range item and both identity offers', async () => {
  const archived = fixture('rollup-summary/v11/fixtures/range-v11.md');
  assert.equal(archived.length, 1849);
  assert.equal(sha(archived), '48bc6d302a2aefcdf1c9956ec1fcc5db3b2f0b15f1b05ed0d39f1e2223f6b9e3');
  const offers = [];
  const actual = await planAppleV11SleepRangeMarkdown(markdownRequestBytes(), async chunks => {
    offers.push(Buffer.concat(chunks));
    return sha(offers.at(-1));
  });
  assert.deepEqual(Buffer.from(actual.artifactBytes), archived);
  // Item 10 in both original full plans follows the exact CSV and JSON items.
  assert.deepEqual(actual.plan, {
    schema: 'healthmd.artifact_plan', artifact_plan_version: 2,
    request_id: 'native-android-wake-date-render', session_id: 'native-android-wake-date',
    profile: 'apple_health_data_v11',
    items: [{
      artifact_id: '247a0cd4d9954d1560fefa6068443650ea2bb5d32225be56b82f91dd2bb5baca',
      relative_path: 'health/rollups/Range/2026-10-31_to_2026-11-03.md',
      media_type: 'text/markdown; charset=utf-8', write_mode: 'overwrite',
      byte_count: 1849, sha256: sha(archived),
    }],
    total_byte_count: 1849,
  });
  assert.deepEqual(offers.map(bytes => bytes.length), [1849, 305]);
  assert.deepEqual(offers[0], archived);
  assert.equal(sha(offers[1]), actual.plan.items[0].artifact_id);
});

test('Markdown derives civil bounds, coverage, UTC instant and metric tables from the typed request', async () => {
  const requestId = 'v11<|>é';
  const input = markdownRequestBytes({
    request_id: requestId,
    start_date: '2028-02-28', end_date: '2028-03-02', generated_at: '2028-03-03T05:00:00Z',
    source_days: [
      { owner_date: '2028-02-29', sleep_total_hours_bits: null },
      { owner_date: '2028-03-01', sleep_total_hours_bits: '4021800000000000' },
    ],
  });
  const offers = [];
  const { plan, artifactBytes } = await planAppleV11SleepRangeMarkdown(input, async chunks => {
    offers.push(Buffer.concat(chunks));
    input.fill(0);
    for (const chunk of chunks) chunk.fill(0);
    return sha(offers.at(-1));
  });
  const body = Buffer.from(artifactBytes);
  assert.deepEqual(body, offers[0]);
  assert.equal(plan.items[0].relative_path, 'health/rollups/Range/2028-02-28_to_2028-03-02.md');
  assert.equal(plan.request_id, requestId);
  assert.equal(body.includes(Buffer.from(requestId)), false);
  assert.equal(offers[1].includes(Buffer.from(requestId)), true);
  const lines = body.toString().split('\n');
  assert.ok(lines.includes('generated_at: 2028-03-03T05:00:00Z'));
  assert.deepEqual(lines.slice(lines.indexOf('source_dates:'), lines.indexOf('units:')), [
    'source_dates:', '  - 2028-02-29', '  - 2028-03-01',
  ]);
  assert.ok(lines.includes('# Range Health Summary — 2028-02-28_to_2028-03-02'));
  assert.ok(lines.includes('- **Days counted:** 2 / 4 (50%)'));
  assert.ok(lines.includes('- **Rule source:** `_healthmd_data_dictionary.json` schema v8'));
  assert.deepEqual(lines.filter(line => line.includes('`sleep_total_hours`')), [
    '| Total Sleep | `sleep_total_hours` | 8.75 | hours | 1/4 | sum |',
    '| `sleep_total_hours` | daily_average | 8.75 |',
    '| `sleep_total_hours` | minimum | 8.75 |',
    '| `sleep_total_hours` | maximum | 8.75 |',
  ]);
  assert.equal(lines.at(-1), '');
});

test('Markdown rejects extra presentation inputs, distinct formats and malformed authority before hashing', async () => {
  let attempts = 0;
  const rejectedHash = async () => { attempts++; throw Error('private provider diagnostic'); };
  const [first, empty] = request.source_days;
  for (const input of [
    requestBytes(), csvRequestBytes(),
    markdownRequestBytes({ locale: 'en-US' }),
    markdownRequestBytes({ include_metadata: false }),
    markdownRequestBytes({ notes: '| arbitrary note |\n---' }),
    markdownRequestBytes({ raw_markdown: 'existing body' }),
    markdownRequestBytes({ engine: 'rust' }),
    markdownRequestBytes({ profile_revision: 1 }),
    markdownRequestBytes({ registry_version: 3 }),
    markdownRequestBytes({ sleep_day_attribution: 'night_begins' }),
    markdownRequestBytes({ format_directory: '../notes' }),
    markdownRequestBytes({ write_mode: 'append' }),
    markdownRequestBytes({ start_date: '2026-10-31\n---' }),
    markdownRequestBytes({ generated_at: '2026-11-04T07:00:00-05:00' }),
    markdownRequestBytes({ source_days: [empty, first] }),
    markdownRequestBytes({ source_days: [{ ...first, sleep_total_hours_bits: '7ff8000000000000' }, empty] }),
    Buffer.from(markdownRequestBytes().toString().replace('{"schema"', '{"registry_version":2,"schema"')),
  ]) {
    await assert.rejects(planAppleV11SleepRangeMarkdown(input, rejectedHash), failure('invalid_request'));
  }
  await assert.rejects(planAppleV11SleepRangeJson(markdownRequestBytes(), rejectedHash), failure('invalid_request'));
  await assert.rejects(planAppleV11SleepRangeCsv(markdownRequestBytes(), rejectedHash), failure('invalid_request'));
  await assert.rejects(planAppleV11SleepRangeMarkdown(Buffer.alloc(2049), rejectedHash), failure('request_too_large'));
  assert.equal(attempts, 0);
  await assert.rejects(planAppleV11SleepRangeMarkdown(markdownRequestBytes(), rejectedHash), failure('hash_unavailable'));
  assert.equal(attempts, 1);
  attempts = 0;
  await assert.rejects(planAppleV11SleepRangeMarkdown(markdownRequestBytes(), async chunks => ++attempts === 1
    ? hash(chunks) : 'A'.repeat(64)), failure('hash_unavailable'));
  assert.equal(attempts, 2);
});

test('Apple v11 range Bases matches the archived native item and exact original identity', async () => {
  const archived = fixture('rollup-summary/v11/fixtures/range-v11-bases.md');
  assert.equal(archived.length, 1253);
  assert.equal(sha(archived), '5978d440d427435330ef4b6f4d106f1188e5fb4c1952613db55b5bfe08c2b3e2');
  const offers = [];
  const result = await planAppleV11SleepRangeBases(basesRequestBytes(), async chunks => {
    offers.push(Buffer.concat(chunks));
    return sha(offers.at(-1));
  });
  assert.deepEqual(Buffer.from(result.artifactBytes), archived);
  assert.deepEqual(result.plan, {
    schema: 'healthmd.artifact_plan', artifact_plan_version: 2,
    request_id: 'native-android-wake-date-render', session_id: 'native-android-wake-date',
    profile: 'apple_health_data_v11',
    items: [{
      artifact_id: 'd11ffffeeb704d5fa2fdcccceed028ee9742905e86bd89501f18e54492a181be',
      relative_path: 'health/rollups/Range/2026-10-31_to_2026-11-03-bases.md',
      media_type: 'text/markdown; charset=utf-8', write_mode: 'overwrite',
      byte_count: 1253, sha256: sha(archived),
    }],
    total_byte_count: 1253,
  });
  assert.deepEqual(offers.map(bytes => bytes.length), [1253, 311]);
  assert.deepEqual(offers[0], archived);
  assert.equal(sha(offers[1]), result.plan.items[0].artifact_id);
});

test('Bases derives quoted period, units and metric fields from the typed range without admitting caller text', async () => {
  const requestId = 'quoted-id—"é';
  const input = basesRequestBytes({
    request_id: requestId,
    start_date: '2028-02-28', end_date: '2028-03-02', generated_at: '2028-03-03T05:00:00Z',
    source_days: [
      { owner_date: '2028-02-29', sleep_total_hours_bits: null },
      { owner_date: '2028-03-01', sleep_total_hours_bits: '4021800000000000' },
    ],
  });
  const offers = [];
  const { plan, artifactBytes } = await planAppleV11SleepRangeBases(input, async chunks => {
    offers.push(Buffer.concat(chunks));
    input.fill(0);
    for (const chunk of chunks) chunk.fill(0);
    return sha(offers.at(-1));
  });
  const body = Buffer.from(artifactBytes);
  assert.deepEqual(body, offers[0]);
  assert.equal(plan.items[0].relative_path, 'health/rollups/Range/2028-02-28_to_2028-03-02-bases.md');
  assert.equal(plan.request_id, requestId);
  assert.equal(body.includes(Buffer.from(requestId)), false);
  assert.equal(offers[1].includes(Buffer.from(requestId)), true);
  const lines = body.toString().split('\n');
  assert.deepEqual(lines.slice(lines.indexOf('rollup_period: range'), lines.indexOf('calendar_timezone: America/New_York')), [
    'rollup_period: range', 'period_id: "2028-02-28_to_2028-03-02"',
    'title: "Range Health Summary — 2028-02-28_to_2028-03-02"',
    'start_date: 2028-02-28', 'end_date: 2028-03-02',
  ]);
  assert.ok(lines.includes('generated_at: 2028-03-03T05:00:00Z'));
  assert.ok(lines.includes('coverage_percent: 50'));
  const firstFrontmatterEnd = lines.indexOf('---', 1);
  assert.deepEqual(lines.slice(lines.indexOf('source_dates:'), firstFrontmatterEnd), [
    'source_dates:', '  - 2028-02-29', '  - 2028-03-01',
    'units:', '  sleep_total_hours: "hours"',
    'rollup_metrics:', '  sleep_total_hours:',
    '    value: "8.75"', '    unit: "hours"', '    category: "Sleep"', '    display_name: "Total Sleep"',
    '    canonical_key: sleep_total_hours', '    rule: sum', '    days_counted: 1', '    statistics:',
    '      daily_average: "8.75"', '      minimum: "8.75"', '      maximum: "8.75"',
  ]);
  assert.ok(lines.includes('# Range Health Summary — 2028-02-28_to_2028-03-02'));
  assert.equal(lines.at(-1), '');
});

test('Bases refuses alternate authority, path suffix, YAML inputs and malformed frames before hashing', async () => {
  let attempts = 0;
  const rejectedHash = async () => { attempts++; throw Error('private provider diagnostic'); };
  const [first, empty] = request.source_days;
  for (const input of [
    requestBytes(), csvRequestBytes(), markdownRequestBytes(),
    basesRequestBytes({ bases_suffix: '../../escape' }),
    basesRequestBytes({ format_directory: 'distinct-bases-folder' }),
    basesRequestBytes({ title: '"\nforged: value' }),
    basesRequestBytes({ notes: '"\n---\n' }),
    basesRequestBytes({ rollup_metrics: {} }),
    basesRequestBytes({ engine: 'rust' }),
    basesRequestBytes({ profile_revision: 1 }),
    basesRequestBytes({ registry_version: 3 }),
    basesRequestBytes({ sleep_interval_clipping: 'day_boundary' }),
    basesRequestBytes({ write_mode: 'update' }),
    basesRequestBytes({ end_date: '2026-11-03\n---' }),
    basesRequestBytes({ source_days: [empty, first] }),
    basesRequestBytes({ source_days: [{ ...first, sleep_total_hours_bits: '7ff0000000000000' }, empty] }),
    Buffer.from(basesRequestBytes().toString().replace('{"schema"', '{"format_directory":"","schema"')),
  ]) {
    await assert.rejects(planAppleV11SleepRangeBases(input, rejectedHash), failure('invalid_request'));
  }
  for (const format of [planAppleV11SleepRangeJson, planAppleV11SleepRangeCsv, planAppleV11SleepRangeMarkdown]) {
    await assert.rejects(format(basesRequestBytes(), rejectedHash), failure('invalid_request'));
  }
  await assert.rejects(planAppleV11SleepRangeBases(Buffer.alloc(2049), rejectedHash), failure('request_too_large'));
  assert.equal(attempts, 0);
  await assert.rejects(planAppleV11SleepRangeBases(basesRequestBytes(), rejectedHash), failure('hash_unavailable'));
  assert.equal(attempts, 1);
  attempts = 0;
  await assert.rejects(planAppleV11SleepRangeBases(basesRequestBytes(), async chunks => ++attempts === 1
    ? hash(chunks) : 'a'.repeat(64) + '\n'), failure('hash_unavailable'));
  assert.equal(attempts, 2);
});

test('the combined range returns the four original native items in order after the eight exact offers', async () => {
  const nativeItems = [
    ['.csv', 1545, 'text/csv; charset=utf-8',
      'a5a1857e0b0b13f0b2d6005c3b1cab18f10b180071c76c1c681d032311367d0d',
      '4699dbc4f8a7e6deed87a8db523076c038ee6404f6302e3c0c49fa33089fe240'],
    ['.json', 2112, 'application/json',
      'cf6ee5f811c9bebc602c850fe396dda6f4e769a69aa62b8253c416d0a856ddfe',
      '1e57995a9b0ca24c49b171f0473d4c047ed7dcf4ebd4ed5e87747cdd5ec1daff'],
    ['.md', 1849, 'text/markdown; charset=utf-8',
      '48bc6d302a2aefcdf1c9956ec1fcc5db3b2f0b15f1b05ed0d39f1e2223f6b9e3',
      '247a0cd4d9954d1560fefa6068443650ea2bb5d32225be56b82f91dd2bb5baca'],
    ['-bases.md', 1253, 'text/markdown; charset=utf-8',
      '5978d440d427435330ef4b6f4d106f1188e5fb4c1952613db55b5bfe08c2b3e2',
      'd11ffffeeb704d5fa2fdcccceed028ee9742905e86bd89501f18e54492a181be'],
  ];
  const nativeRequestId = 'native-android-wake-date-render';
  const nativeSessionId = 'native-android-wake-date';
  const nativeProfile = 'apple_health_data_v11';
  const expectedOffers = [];
  const expectedBodies = [];
  const expectedItems = nativeItems.map(([suffix, bytes, media, bodyDigest, identity]) => {
    const body = fixture('rollup-summary/v11/fixtures/range-v11' + suffix);
    assert.equal(body.length, bytes);
    assert.equal(sha(body), bodyDigest);
    const relativePath = 'health/rollups/Range/2026-10-31_to_2026-11-03' + suffix;
    const preimage = [Buffer.from('healthmd.artifact_id.v1\0')];
    for (const field of [nativeRequestId, nativeSessionId, nativeProfile, relativePath, media, 'overwrite', bodyDigest]) {
      const raw = Buffer.from(field);
      const size = Buffer.alloc(8);
      size.writeBigUInt64BE(BigInt(raw.length));
      preimage.push(size, raw);
    }
    const identityOffer = Buffer.concat(preimage);
    assert.equal(sha(identityOffer), identity);
    expectedOffers.push(body, identityOffer);
    expectedBodies.push(body);
    return {
      artifact_id: identity, relative_path: relativePath, media_type: media, write_mode: 'overwrite',
      byte_count: bytes, sha256: bodyDigest,
    };
  });
  const offers = [];
  const input = combinedRequestBytes();
  const result = await planAppleV11SleepRangeCombined(input, async chunks => {
    offers.push(Buffer.concat(chunks));
    // Native callbacks hold only copies. Mutating a prior identity offer must
    // never corrupt the common request or session ID on subsequent offers.
    input.fill(0);
    for (const chunk of chunks) chunk.fill(0);
    return sha(offers.at(-1));
  }, active);
  assert.deepEqual(offers.map(bytes => bytes.length), [1545, 301, 2112, 295, 1849, 305, 1253, 311]);
  assert.deepEqual(offers, expectedOffers);
  assert.deepEqual(result.artifactBytes.map(bytes => Buffer.from(bytes)), expectedBodies);
  assert.deepEqual(result.plan, {
    schema: 'healthmd.artifact_plan', artifact_plan_version: 2,
    request_id: nativeRequestId, session_id: nativeSessionId, profile: nativeProfile,
    items: expectedItems, total_byte_count: 6759,
  });
});

test('the combined range refuses unknown formats, malformed input and authority before the first offer', async () => {
  let offers = 0;
  const unexpectedHash = async () => { offers++; return '0'.repeat(64); };
  for (const invalidInput of [
    requestBytes(), csvRequestBytes(), markdownRequestBytes(), basesRequestBytes(),
    combinedRequestBytes({ formats: ['json', 'csv', 'markdown', 'obsidian_bases'] }),
    combinedRequestBytes({ output: { formats: ['json'], organize_formats_into_folders: false } }),
    combinedRequestBytes({ format_directories: { obsidian_bases: '' } }),
    combinedRequestBytes({ format_directory: 'csv' }),
    combinedRequestBytes({ bases_suffix: '-unsafe.md' }),
    combinedRequestBytes({ owner_kind: 'daily' }),
    combinedRequestBytes({ engine_pin: 'rust' }),
    combinedRequestBytes({ registry_version: 3 }),
    combinedRequestBytes({ profile_revision: 1 }),
    combinedRequestBytes({ sleep_day_attribution: 'night_begins' }),
    combinedRequestBytes({ write_mode: 'update' }),
    Buffer.from('{"schema":'),
    Buffer.from(combinedRequestBytes().toString().replace('{"schema"', '{"request_id":"override","schema"')),
  ]) {
    await assert.rejects(planAppleV11SleepRangeCombined(invalidInput, unexpectedHash, active), failure('invalid_request'));
  }
  for (const singleton of [planAppleV11SleepRangeCsv, planAppleV11SleepRangeJson,
    planAppleV11SleepRangeMarkdown, planAppleV11SleepRangeBases]) {
    await assert.rejects(singleton(combinedRequestBytes(), unexpectedHash), failure('invalid_request'));
  }
  const paddedV2 = Buffer.from(combinedRequestBytes({ interface_version: 2 }).toString().padEnd(4097, ' '));
  await assert.rejects(planAppleV11SleepRangeCombined(paddedV2, unexpectedHash, active), failure('request_too_large'));
  await assert.rejects(planAppleV11SleepRangeCombined(Buffer.alloc(131073), unexpectedHash, active), failure('request_too_large'));
  const paddedV1 = Buffer.concat([combinedRequestBytes(), Buffer.alloc(1500, ' ')]);
  await assert.rejects(planAppleV11SleepRangeCombined(paddedV1, unexpectedHash, active), failure('request_too_large'));
  assert.equal(offers, 0);
});

function ownerDay(owner_date, hours) {
  const bits = Buffer.alloc(8);
  if (hours !== null) bits.writeDoubleBE(hours);
  return { owner_date, sleep_total_hours_bits: hours === null ? null : bits.toString('hex') };
}

test('version two rejects unsupported windows before handing bytes to the SHA provider', async () => {
  let offers = 0;
  const unexpectedHash = async () => { offers++; return '0'.repeat(64); };
  const [first, empty] = request.source_days;
  for (const delta of [
    { end_date: '2026-10-30' }, { end_date: '2026-12-01' },
    { calendar_timezone: 'Asia/Kathmandu' }, { interface_version: 3 },
    { registry_version: 3 }, { registry_sha256: workoutRegistry.registry_sha256 },
    { ...workoutRegistry, calendar_timezone: 'UTC\nextra' },
    { ...workoutRegistry, calendar_timezone: 'Zone/../Other' },
    { ...workoutRegistry, source_days: [ownerDay(first.owner_date, Number.MIN_VALUE), empty] },
    { ...workoutRegistry, source_days: [ownerDay(first.owner_date, -0.125), empty] },
    { presentation: 'custom' }, { base_directory: '../Health' }, { rollup_directory: 'Other/Rollups' },
    ...['/Health', 'Health//Notes', 'Health/.', 'Health/{folder}', 'Health/Notes/'].map(base_directory =>
      ({ ...workoutRegistry, base_directory })),
    ...[
      { formats: [], organize_formats_into_folders: false },
      { formats: ['csv', 'csv'], organize_formats_into_folders: true },
      { formats: ['markdown', 'md'], organize_formats_into_folders: true },
      { formats: ['../CSV'], organize_formats_into_folders: false },
      { formats: ['json'], organize_formats_into_folders: 'false' },
      { formats: ['json'], organize_formats_into_folders: true, folder: '/tmp' },
    ].map(output => ({ output })),
    { source_days: [] }, { source_days: [empty] }, { source_days: [empty, first] },
    { source_days: [first, { ...first }] },
    { source_days: [first, { ...empty, owner_date: '2026-11-04' }] },
    { source_days: [ownerDay(first.owner_date, 8.125), empty] },
    { source_days: [ownerDay(first.owner_date, 0), empty] },
    { source_days: [ownerDay(first.owner_date, 48.25), empty] },
  ]) {
    const input = combinedRequestBytes({ interface_version: 2, ...delta });
    await assert.rejects(planAppleV11SleepRangeCombined(input, unexpectedHash, active), failure('invalid_request'));
  }
  assert.equal(offers, 0);
});

function rustRangeConfig(window) {
  const nativePresentation = window.presentation === 'native_sleep_total';
  const formatFolders = window.output?.organize_formats_into_folders
    ? { csv: 'CSV', json: 'JSON', markdown: 'Markdown', obsidian_bases: 'Bases' } : cfg.paths.format_folders;
  return {
    ...cfg,
    profile: window.profile, profile_revision: window.profile_revision,
    registry_version: window.registry_version, registry_sha256: window.registry_sha256,
    request_id: window.request_id, session_id: window.session_id, calendar_time_zone: window.calendar_timezone,
    formats: window.output?.formats ?? cfg.formats,
    paths: { ...cfg.paths, base_directory: window.base_directory, rollup_directory: window.rollup_directory,
      format_folders: formatFolders },
    rollups: {
      generated_at: window.generated_at,
      metrics: { sleep_total_hours: {
        key: 'sleep_total_hours', canonical_key: 'sleep_total_hours', display_name: 'Total Sleep',
        category: 'Sleep', unit: 'hours',
        statistic_order: nativePresentation
          ? ['sum', 'daily_average', 'minimum_daily_value', 'maximum_daily_value', 'days_counted']
          : ['daily_average', 'minimum', 'maximum'],
        notes: nativePresentation
          ? 'Sum the daily values in the period. Daily averages divide by days with data, not calendar days.' : null,
      } },
    },
  };
}

function rustRangeSteps(window) {
  const config = {
    ...donor.semantic_configuration,
    profile: window.profile, profile_revision: window.profile_revision, session_id: window.session_id,
    registry_version: window.registry_version, registry_sha256: window.registry_sha256,
    calendar_time_zone: window.calendar_timezone, selected_selection_ids: ['sleep_total'],
    rollup_periods: ['range'], rollup_range: { start_date: window.start_date, end_date: window.end_date },
  };
  const semanticBatch = {
    ...donor.semantic_batches[0],
    session_id: window.session_id,
    owner_dates: window.source_days.map(day => day.owner_date),
    records: window.source_days.flatMap(({ owner_date, sleep_total_hours_bits: bits }, index) =>
      bits === null ? [] : [{
        ...fact, owner_date, source_ordinal: String(index + 1), record_id: 'sleep-' + owner_date,
        value: { ...fact.value, number: { ...fact.value.number, bits } },
      }]),
  };
  const renderConfig = rustRangeConfig(window);
  const template = donor.render_batches[0].days[0];
  const renderBatch = {
    ...donor.render_batches[0],
    session_id: window.session_id,
    days: window.source_days.map(({ owner_date, sleep_total_hours_bits: bits }) => {
      const hours = bits === null ? null : Buffer.from(bits, 'hex').readDoubleBE();
      return {
        ...template, owner_date, title: owner_date,
        metrics: hours === null ? [] : [{ ...template.metrics[0], public_value: hours, display_value: String(hours) }],
      };
    }),
  };
  return [
    ['semantic_open', config], ['semantic_batch', semanticBatch], ['render_open', renderConfig],
    ['render_batch', renderBatch], ['render_finish'],
  ].map(([op, body]) => body === undefined ? { op } : { op, json: JSON.stringify(body) });
}

test('version two matches the locked Rust range renderer across bounded windows and all native format combinations', {
  skip: process.env.HEALTHMD_ENCODING_FROZEN_ONLY === '1' && 'Live Rust oracle runs in the full local gate',
}, async () => {
  const binary = fileURLToPath(new URL(
    '../../healthmd-core-rust/target/debug/examples/migration_daily_shadow_oracle', import.meta.url));
  const cases = [
    { start_date: '2028-02-29', end_date: '2028-02-29', source_days: [ownerDay('2028-02-29', 0.25)] },
    {
      start_date: '2028-02-26', end_date: '2028-03-03',
      source_days: [ownerDay('2028-02-27', 8.25), ownerDay('2028-02-29', null),
        ownerDay('2028-03-01', 7.5), ownerDay('2028-03-03', 9.75)],
    },
    {
      calendar_timezone: 'America/New_York',
      source_days: [ownerDay('2026-11-01', 8.25), ownerDay('2026-11-02', 9.5)],
    },
    {
      source_days: [ownerDay('2026-11-01', 8.25), ownerDay('2026-11-02', 9)],
    },
    {
      start_date: '2029-01-01', end_date: '2029-01-31',
      source_days: Array.from({ length: 31 }, (_, index) =>
        ownerDay('2029-01-' + String(index + 1).padStart(2, '0'), index === 1 ? 47.75 : 48)),
    },
    {
      start_date: '2030-01-01', end_date: '2030-01-31',
      source_days: [ownerDay('2030-01-01', null), ownerDay('2030-01-15', 0.25), ownerDay('2030-01-31', 0.75)],
    },
    {
      presentation: 'native_sleep_total', base_directory: 'Health', rollup_directory: 'Rollups',
      calendar_timezone: 'America/New_York',
      source_days: [ownerDay('2026-11-01', 8.25), ownerDay('2026-11-02', null)],
    },
    {
      presentation: 'native_sleep_total', base_directory: '', rollup_directory: 'Rollups',
      start_date: '2030-01-01', end_date: '2030-01-31',
      source_days: [ownerDay('2030-01-01', null), ownerDay('2030-01-15', 8.25), ownerDay('2030-01-31', 9)],
    },
    {
      ...workoutRegistry,
      presentation: 'native_sleep_total', base_directory: 'Health', rollup_directory: 'Rollups',
      calendar_timezone: 'Asia/Kathmandu',
      source_days: [ownerDay('2026-11-01', 8.25), ownerDay('2026-11-02', 9)],
    },
    {
      ...workoutRegistry,
      presentation: 'native_sleep_total', base_directory: 'Health', rollup_directory: 'Rollups',
      calendar_timezone: 'Australia/Lord_Howe', start_date: '2029-01-01', end_date: '2029-01-31',
      source_days: Array.from({ length: 31 }, (_, index) =>
        ownerDay('2029-01-' + String(index + 1).padStart(2, '0'), index === 1 ? 47.75 : 48)),
    },
    {
      ...workoutRegistry,
      presentation: 'native_sleep_total', base_directory: 'Health', rollup_directory: 'Rollups',
      calendar_timezone: 'America/New_York',
      source_days: [ownerDay('2026-11-01', 28_097.375 / 3_600), ownerDay('2026-11-02', 28_380 / 3_600)],
    },
    {
      ...workoutRegistry,
      presentation: 'native_sleep_total', base_directory: 'Health', rollup_directory: 'Rollups',
      start_date: '2028-02-29', end_date: '2028-02-29',
      // This exact binary64 is halfway between the two shortest decimal spellings.
      source_days: [ownerDay('2028-02-29', 16.463211059570312)],
    },
    {
      ...workoutRegistry,
      presentation: 'native_sleep_total', base_directory: '', rollup_directory: 'Rollups',
      start_date: '2030-01-01', end_date: '2030-01-31',
      source_days: [ownerDay('2030-01-01', 48), ownerDay('2030-01-03', 1 / 3_600_000_000_000),
        ownerDay('2030-01-15', null), ownerDay('2030-01-30', 1.125 / 3_600), ownerDay('2030-01-31', 0.25)],
    },
  ];
  const formats = ['csv', 'json', 'markdown', 'obsidian_bases'];
  for (const organized of [false, true]) {
    for (let mask = 1; mask <= 15; mask++) {
      cases.push({
        ...workoutRegistry, presentation: 'native_sleep_total', base_directory: 'Health', rollup_directory: 'Rollups',
        source_days: [ownerDay('2026-11-01', 28_097.375 / 3_600), ownerDay('2026-11-02', null)],
        output: {
          formats: formats.filter((_, index) => (mask & (1 << index)) !== 0),
          organize_formats_into_folders: organized,
        },
      });
    }
  }
  for (const organize_formats_into_folders of [false, true]) {
    for (const base_directory of ['Records', 'Journal/Willow Notes', 'Journal/Été']) {
      cases.push({
        ...workoutRegistry, presentation: 'native_sleep_total', base_directory, rollup_directory: 'Rollups',
        source_days: [ownerDay('2026-11-01', 28_097.375 / 3_600), ownerDay('2026-11-02', null)],
        output: { formats, organize_formats_into_folders },
      });
    }
  }
  const windows = cases.map((fields, index) => ({
    ...request, interface_version: 2, schema: 'healthmd.apple_v11_sleep_range_combined_comparison',
    calendar_timezone: 'UTC', request_id: 'v11-window-' + index, session_id: 'v11-window-session-' + index,
    generated_at: '2030-02-01T12:00:00Z', ...fields,
  }));
  const run = runLockedRustOracle(binary, { steps: windows.flatMap(rustRangeSteps) }, 8 * 1024 * 1024);
  assert.ifError(run.error);
  assert.equal(run.status, 0);
  assert.equal(run.stderr, '');
  const { results } = JSON.parse(run.stdout);
  assert.equal(results.length, 5 * windows.length);
  for (const [index, window] of windows.entries()) {
    const nativeSteps = results.slice(index * 5, index * 5 + 5);
    assert.ok(nativeSteps.every(step => step.ok), JSON.stringify(nativeSteps.map(step => step.error ?? 'ok')));
    const native = JSON.parse(Buffer.from(nativeSteps[4].bytes_base64, 'base64'));
    const rangePrefix = [window.base_directory, window.rollup_directory].filter(Boolean).join('/') + '/';
    const items = native.items.filter(item => item.relative_path.startsWith(rangePrefix));
    assert.equal(items.length, window.output?.formats.length ?? 4);
    const candidate = await planAppleV11SleepRangeCombined(Buffer.from(JSON.stringify(window)), hash, active);
    assert.deepEqual(candidate.plan, {
      ...native, items: items.map(({ content_base64: _content, ...item }) => item),
      total_byte_count: items.reduce((sum, item) => sum + item.byte_count, 0),
    }, 'artifact identity and order, window ' + index);
    assert.deepEqual(candidate.artifactBytes.map(bytes => Buffer.from(bytes)),
      items.map(item => Buffer.from(item.content_base64, 'base64')), 'artifact bodies, window ' + index);
    const jsonIndex = items.findIndex(item => item.relative_path.endsWith('.json'));
    if (jsonIndex >= 0) {
      const summary = JSON.parse(Buffer.from(candidate.artifactBytes[jsonIndex]));
      assert.equal(summary.rollup_rules_version, window.registry_version === 3 ? 12 : 11);
      if (index === 11) assert.equal(summary.metrics[0].primary_value, '16.463211059570313');
      if (index === 12) {
        assert.equal(summary.metrics[0].statistics.find(stat => stat.name === 'minimum_daily_value').value,
          '0.0000000000002777777777777778');
      }
    }
  }
});

test('unordered format requests hash exactly two frames per artifact in native order', async () => {
  let offers = 0;
  const input = combinedRequestBytes({
    interface_version: 2,
    output: { formats: ['obsidian_bases', 'csv'], organize_formats_into_folders: true },
  });
  const { plan } = await planAppleV11SleepRangeCombined(input, chunks => { offers++; return hash(chunks); }, active);
  assert.equal(offers, 4);
  assert.deepEqual(plan.items.map(item => item.relative_path), [
    'health/rollups/CSV/Range/2026-10-31_to_2026-11-03.csv',
    'health/rollups/Bases/Range/2026-10-31_to_2026-11-03.md',
  ]);
});

test('the combined range refuses publication before start and on cancellation during native hashing', async () => {
  const refusal = error => {
    assert.ok(error instanceof AppleV11SleepRangeCombinedCancellation);
    assert.equal(error.code, 'cancelled');
    assert.equal(error.message, 'cancelled');
    return true;
  };
  let cancelled = true;
  let offers = 0;
  const probe = { isCancelled: () => cancelled };
  await assert.rejects(planAppleV11SleepRangeCombined(combinedRequestBytes(), async chunks => {
    offers++;
    return hash(chunks);
  }, probe), refusal);
  assert.equal(offers, 0);

  for (const at of [2, 7, 8]) {
    offers = 0;
    cancelled = false;
    let release;
    let started;
    const held = new Promise(resolve => { release = resolve; });
    const dispatched = new Promise(resolve => { started = resolve; });
    const denied = assert.rejects(planAppleV11SleepRangeCombined(combinedRequestBytes(), async chunks => {
      if (++offers === at) {
        started();
        await held;
      }
      return hash(chunks);
    }, probe), refusal);
    await dispatched;
    cancelled = true;
    release();
    await denied;
    assert.equal(offers, at);
  }
  cancelled = false;
  assert.equal((await planAppleV11SleepRangeCombined(combinedRequestBytes(), hash, probe)).plan.items.length, 4);
});

test('a failing final artifact hash rejects the whole combined range and a new request succeeds', async () => {
  for (const at of [7, 8]) {
    let offers = 0;
    await assert.rejects(planAppleV11SleepRangeCombined(combinedRequestBytes(), async chunks => {
      if (++offers === at) {
        if (at === 7) throw Error('private provider diagnostic');
        return 'a'.repeat(64) + '\n';
      }
      return hash(chunks);
    }, active), failure('hash_unavailable'));
    assert.equal(offers, at);
  }
  const result = await planAppleV11SleepRangeCombined(combinedRequestBytes(), hash, active);
  assert.equal(result.plan.total_byte_count, 6759);
  assert.equal(result.artifactBytes.length, 4);
});

test('daily v11 fallback JSON reproduces the populated and empty original native owners', async () => {
  // Items 1 and 5 from the two unmodified, actual SwiftPM/Rust full-plan witnesses.
  const measured = [
    ['2026-11-01', 562, '37ba136b146aae22a618a3cb08d847835d5263713b75b0b18f89e25cd9971cd8',
      'c09d64bd849bcd248aea130c938f7f5920f99bc020461a9d5b51bf90617d2871'],
    ['2026-11-02', 478, 'b9a82640407dc4e8b47c55f0241e7c75671b81424e82190bca9ad2ade274ee57',
      'b66981aa21e64f85fafe80a7c13207dba294f1f0437268d2a78fc287fe32f4d2'],
  ];
  for (const [index, [date, count, bodyDigest, id]] of measured.entries()) {
    const input = dailyRequestBytes(index);
    const offers = [];
    const result = await planAppleV11SleepDailyJson(input, async chunks => {
      offers.push(Buffer.concat(chunks));
      input.fill(0);
      for (const chunk of chunks) chunk.fill(0);
      return sha(offers.at(-1));
    });
    const body = Buffer.from(result.artifactBytes);
    assert.equal(body.length, count);
    assert.equal(sha(body), bodyDigest);
    assert.deepEqual(offers.map(bytes => bytes.length), [count, 267]);
    assert.deepEqual(offers[0], body);
    assert.equal(sha(offers[1]), id);
    assert.equal(body.at(-1), 0x7d);
    const document = JSON.parse(body);
    assert.equal(document.date, date);
    assert.equal(document.schema_profile, 'apple-v11');
    assert.equal(document.raw_capture_status, 'not_requested');
    if (index === 0) {
      assert.deepEqual(document.sleep, { sleep_total_hours: 8.25 });
      assert.deepEqual(document.units, { sleep_total_hours: 'hour' });
    } else {
      assert.equal(Object.hasOwn(document, 'sleep'), false);
      assert.ok(body.toString().endsWith('"units" : {\n\n}\n}'));
    }
    assert.deepEqual(result.plan, {
      schema: 'healthmd.artifact_plan', artifact_plan_version: 2, request_id: cfg.request_id,
      session_id: cfg.session_id, profile: 'apple_health_data_v11',
      items: [{
        artifact_id: id, relative_path: 'health/' + date + '.json',
        media_type: 'application/json', write_mode: 'overwrite', byte_count: count, sha256: bodyDigest,
      }],
      total_byte_count: count,
    });
  }
});

test('daily v11 fallback refuses non-fallback, range, path and raw-capture fields before hashing', async () => {
  let hashes = 0;
  const unexpectedHash = async () => { hashes++; return 'a'.repeat(64); };
  for (const input of [
    combinedRequestBytes(), requestBytes(),
    dailyRequestBytes(0, { render_source: 'profile_document' }),
    dailyRequestBytes(1, { json_root: {} }),
    dailyRequestBytes(0, { raw_capture_status: 'complete' }),
    dailyRequestBytes(0, { metric_unit: 'hours' }),
    dailyRequestBytes(0, { registry_version: 3 }),
    dailyRequestBytes(0, { profile_revision: 1 }),
    dailyRequestBytes(0, { sleep_day_attribution: 'night_begins' }),
    dailyRequestBytes(0, { filename_template: '../{date}' }),
    dailyRequestBytes(1, { folder_template: '/outside' }),
    dailyRequestBytes(1, { format_directory: 'JSON' }),
    dailyRequestBytes(1, { write_mode: 'update' }),
    dailyRequestBytes(0, { owner_date: '2026-02-29' }),
    dailyRequestBytes(0, { sleep_total_hours_bits: '4020800000000001' }),
    dailyRequestBytes(1, { sleep_total_hours_bits: '8000000000000000' }),
    Buffer.from(dailyRequestBytes(1).toString().replace('{"schema"', '{"owner_date":"2026-11-01","schema"')),
  ]) {
    await assert.rejects(planAppleV11SleepDailyJson(input, unexpectedHash), failure('invalid_request'));
  }
  await assert.rejects(planAppleV11SleepDailyJson(Buffer.alloc(2049), unexpectedHash), failure('request_too_large'));
  await assert.rejects(planAppleV11SleepRangeCombined(dailyRequestBytes(0), unexpectedHash, active), failure('invalid_request'));
  assert.equal(hashes, 0);
});

test('daily v11 fallback never returns a plan after a native digest fails', async () => {
  let hashes = 0;
  await assert.rejects(planAppleV11SleepDailyJson(dailyRequestBytes(0), async () => {
    hashes++;
    throw Error('private provider diagnostic');
  }), failure('hash_unavailable'));
  assert.equal(hashes, 1);
  hashes = 0;
  await assert.rejects(planAppleV11SleepDailyJson(dailyRequestBytes(1), async chunks => ++hashes === 1
    ? hash(chunks) : 'a'.repeat(64) + '\n'), failure('hash_unavailable'));
  assert.equal(hashes, 2);
  assert.equal((await planAppleV11SleepDailyJson(dailyRequestBytes(1), hash)).plan.total_byte_count, 478);
});

test('daily v11 fallback CSV reproduces ordered rows for both original native owners', async () => {
  // Items 0 and 4 of the two actual recorded SwiftPM/Rust plans.
  const measured = [
    ['2026-11-01', 661, '25f192949f5f2f72eaabfa28fa7d95430490e5a57dbe65f1225ff3fcbd421df4',
      '05d9bf7a48ed38ead740fa7b39ba24cdb07cf851b97579cf0571cfcdbd207508'],
    ['2026-11-02', 621, 'cd2f824bca68949824435325eb2986783328b2b92f4eb52dfb4648ae79eae759',
      'be0ba41063260fde482f1cfc3cdf6b31ab52b40e870b252105f2497aae8ffab8'],
  ];
  for (const [index, [date, count, bodyDigest, id]] of measured.entries()) {
    const input = dailyCsvRequestBytes(index);
    const offers = [];
    const result = await planAppleV11SleepDailyCsv(input, async chunks => {
      offers.push(Buffer.concat(chunks));
      input.fill(0);
      for (const chunk of chunks) chunk.fill(0);
      return sha(offers.at(-1));
    });
    const body = Buffer.from(result.artifactBytes);
    assert.equal(body.length, count);
    assert.equal(sha(body), bodyDigest);
    assert.deepEqual(offers.map(bytes => bytes.length), [count, 273]);
    assert.deepEqual(offers[0], body);
    assert.equal(sha(offers[1]), id);
    assert.equal(body.at(-1), 0x0a);
    const [header, ...lines] = body.toString().split('\n');
    assert.equal(header, 'Date,Category,Metric,Value,Unit,Timestamp');
    assert.deepEqual(lines.slice(0, 9).map(line => line.split(',')[2]), ['schema', 'schema_version',
      'schema_profile', 'unit_system', 'time_context.calendar_timezone', 'time_context.timestamp_timezone',
      'time_context.sleep_day_attribution', 'time_context.sleep_owner_day_rule', 'time_context.sleep_interval_clipping']);
    assert.equal(lines[9], date + ',Raw HealthKit,Raw Capture Status,not_requested,status,');
    assert.deepEqual(lines.slice(10), index === 0 ? [date + ',Sleep,Total Sleep,8.25,hour,', ''] : ['']);
    assert.deepEqual(result.plan, {
      schema: 'healthmd.artifact_plan', artifact_plan_version: 2, request_id: cfg.request_id,
      session_id: cfg.session_id, profile: 'apple_health_data_v11',
      items: [{
        artifact_id: id, relative_path: 'health/' + date + '.csv',
        media_type: 'text/csv; charset=utf-8', write_mode: 'overwrite', byte_count: count, sha256: bodyDigest,
      }],
      total_byte_count: count,
    });
  }
});

test('daily v11 CSV refuses mismatched display values, injected rows and format aliases before hashing', async () => {
  let hashes = 0;
  const unexpectedHash = async () => { hashes++; return '0'.repeat(64); };
  for (const input of [
    dailyRequestBytes(0), combinedRequestBytes(), csvRequestBytes(),
    dailyCsvRequestBytes(0, { display_value: '8.250' }),
    dailyCsvRequestBytes(0, { display_value: '8.25\nforged,row' }),
    dailyCsvRequestBytes(0, { display_value: 8.25 }),
    dailyCsvRequestBytes(0, { display_value: null }),
    dailyCsvRequestBytes(1, { display_value: '' }),
    dailyCsvRequestBytes(1, { display_value: '8.25' }),
    dailyCsvRequestBytes(0, { sleep_total_hours_bits: '4020800000000001' }),
    dailyCsvRequestBytes(1, { csv_rows: [] }),
    dailyCsvRequestBytes(0, { raw_capture_status: 'complete' }),
    dailyCsvRequestBytes(0, { metric_unit: 'hours' }),
    dailyCsvRequestBytes(0, { owner_date: '2026-11-01,unexpected' }),
    dailyCsvRequestBytes(0, { registry_version: 3 }),
    dailyCsvRequestBytes(0, { format_directory: 'CSV' }),
    Buffer.from(dailyCsvRequestBytes(1).toString().replace('{"schema"', '{"display_value":null,"schema"')),
  ]) {
    await assert.rejects(planAppleV11SleepDailyCsv(input, unexpectedHash), failure('invalid_request'));
  }
  await assert.rejects(planAppleV11SleepDailyCsv(Buffer.alloc(2049), unexpectedHash), failure('request_too_large'));
  await assert.rejects(planAppleV11SleepDailyJson(dailyCsvRequestBytes(0), unexpectedHash), failure('invalid_request'));
  await assert.rejects(planAppleV11SleepRangeCsv(dailyCsvRequestBytes(1), unexpectedHash), failure('invalid_request'));
  assert.equal(hashes, 0);
});

test('daily v11 CSV with a refused native identity hash emits no result and can retry', async () => {
  let hashes = 0;
  await assert.rejects(planAppleV11SleepDailyCsv(dailyCsvRequestBytes(0), async chunks => ++hashes === 1
    ? hash(chunks) : 'a'.repeat(64) + '\n'), failure('hash_unavailable'));
  assert.equal(hashes, 2);
  assert.equal((await planAppleV11SleepDailyCsv(dailyCsvRequestBytes(0), hash)).plan.total_byte_count, 661);
});

test('daily v11 metadata-off Markdown reproduces populated and successful-empty native owners', async () => {
  // Items 2 and 6 of the two actual recorded SwiftPM/Rust plans.
  const measured = [
    ['2026-11-01', 361, 'c0b5d7e48a69482da820d4bd49389a812650ccf00c670e17bb980354a57e056d',
      '8c383de73f9a19c616d781f542195a09330f78f048ee6399160fb0a771b78659'],
    ['2026-11-02', 293, '0c678e1d0c2e59c82ee7662a87560f37e62b56c5ffe8e4afb887e2fbf12db333',
      '91c4bee8963664029074e2bf9228e62d0a8a2d05cc28e1f3b722e5aca8837baf'],
  ];
  for (const [index, [date, count, bodyDigest, id]] of measured.entries()) {
    const request = dailyMarkdownRequestBytes(index);
    const offers = [];
    const result = await planAppleV11SleepDailyMarkdown(request, async chunks => {
      offers.push(Buffer.concat(chunks));
      request.fill(0);
      for (const chunk of chunks) chunk.fill(0);
      return sha(offers.at(-1));
    });
    const body = Buffer.from(result.artifactBytes);
    assert.equal(body.length, count);
    assert.equal(sha(body), bodyDigest);
    assert.deepEqual(offers.map(bytes => bytes.length), [count, 277]);
    assert.deepEqual(offers[0], body);
    assert.equal(sha(offers[1]), id);
    const lines = body.toString().split('\n');
    assert.ok(lines[0].startsWith('> Health.md sleep attribution: `morning_ends`'));
    assert.ok(lines[1].includes('calendar timezone: `America/New_York`'));
    const facts = index === 0 ? '{"sleep_total_hours":8.25}' : '{}';
    assert.equal(lines[3], '> Sleep summary facts: `' + facts + '`');
    assert.deepEqual(lines.slice(5), [
      '# Health Data — ' + date,
      ...(index === 0 ? ['', '## 😴 Sleep', '- **Total Sleep:** 8.25 hour'] : []),
      '',
    ]);
    assert.deepEqual(result.plan, {
      schema: 'healthmd.artifact_plan', artifact_plan_version: 2, request_id: cfg.request_id,
      session_id: cfg.session_id, profile: 'apple_health_data_v11',
      items: [{
        artifact_id: id, relative_path: 'health/' + date + '.md', media_type: 'text/markdown; charset=utf-8',
        write_mode: 'overwrite', byte_count: count, sha256: bodyDigest,
      }],
      total_byte_count: count,
    });
  }
});

test('daily v11 Markdown refuses other native settings, human overrides and alternate formats before hashing', async () => {
  let offers = 0;
  const unexpectedHash = async () => { offers++; return '0'.repeat(64); };
  for (const input of [
    dailyRequestBytes(0), dailyCsvRequestBytes(0), markdownRequestBytes(),
    dailyMarkdownRequestBytes(0, { include_metadata: true }),
    dailyMarkdownRequestBytes(0, { include_metadata: 'false' }),
    dailyMarkdownRequestBytes(0, { group_by_category: false }),
    dailyMarkdownRequestBytes(0, { use_emoji: false }),
    dailyMarkdownRequestBytes(1, { section_header_level: 3 }),
    dailyMarkdownRequestBytes(0, { bullet: '*' }),
    dailyMarkdownRequestBytes(0, { include_summary: true }),
    dailyMarkdownRequestBytes(0, { custom_template: '{{metrics}}' }),
    dailyMarkdownRequestBytes(1, { custom_template: undefined }),
    dailyMarkdownRequestBytes(0, { human_presentation: { display_value: '8½', unit: 'hours' } }),
    dailyMarkdownRequestBytes(1, { markdown_body: '' }),
    dailyMarkdownRequestBytes(0, { display_value: '8.25\n# injected' }),
    dailyMarkdownRequestBytes(1, { display_value: '0' }),
    dailyMarkdownRequestBytes(0, { write_mode: 'update' }),
    Buffer.from(dailyMarkdownRequestBytes(1).toString().replace('{"schema"', '{"custom_template":null,"schema"')),
  ]) {
    await assert.rejects(planAppleV11SleepDailyMarkdown(input, unexpectedHash), failure('invalid_request'));
  }
  await assert.rejects(planAppleV11SleepDailyMarkdown(Buffer.alloc(2_049), unexpectedHash), failure('request_too_large'));
  await assert.rejects(planAppleV11SleepDailyCsv(dailyMarkdownRequestBytes(0), unexpectedHash), failure('invalid_request'));
  await assert.rejects(planAppleV11SleepDailyJson(dailyMarkdownRequestBytes(1), unexpectedHash), failure('invalid_request'));
  await assert.rejects(planAppleV11SleepRangeMarkdown(dailyMarkdownRequestBytes(0), unexpectedHash), failure('invalid_request'));
  assert.equal(offers, 0);
});

test('daily v11 Markdown refuses a corrupt native identity hash and recovers exactly', async () => {
  let offers = 0;
  const request = dailyMarkdownRequestBytes(0);
  await assert.rejects(planAppleV11SleepDailyMarkdown(request, async chunks => ++offers === 1
    ? hash(chunks) : 'a'.repeat(64) + '\n'), failure('hash_unavailable'));
  assert.equal(offers, 2);
  assert.equal((await planAppleV11SleepDailyMarkdown(request, hash)).plan.total_byte_count, 361);
});

test('daily v11 Bases reproduces both original native frontmatter owners', async () => {
  // Items 3 and 7 of the two actual recorded SwiftPM/Rust plans.
  const measured = [
    ['2026-11-01', 578, 'c100d0495a670ae4700020bc082cec983a72b91c4b152410a20389d690652630',
      '5805e5f30e3cf6effb86b5fa1fbca888392f8abe11afa7f4def5a400b8afe087'],
    ['2026-11-02', 528, 'd7696c2419fba108ce5c6250c9c5973e9aebe429994843f00214d3422ee6b18f',
      '3aea27e71b564f197dddf4be289aec3e6bbf802e830e9d01e4524f9bf31e866e'],
  ];
  for (const [index, [date, count, bodyDigest, id]] of measured.entries()) {
    const request = dailyBasesRequestBytes(index);
    const offers = [];
    const result = await planAppleV11SleepDailyBases(request, async chunks => {
      offers.push(Buffer.concat(chunks));
      request.fill(0);
      for (const chunk of chunks) chunk.fill(0);
      return sha(offers.at(-1));
    });
    const body = Buffer.from(result.artifactBytes);
    assert.equal(body.length, count);
    assert.equal(sha(body), bodyDigest);
    assert.deepEqual(offers.map(bytes => bytes.length), [count, 283]);
    assert.deepEqual(offers[0], body);
    assert.equal(sha(offers[1]), id);
    const lines = body.toString().split('\n');
    const firstOwnerLine = lines.indexOf('date: ' + date);
    assert.notEqual(firstOwnerLine, -1);
    assert.deepEqual(lines.slice(firstOwnerLine), [
      'date: ' + date,
      'type: health-data',
      'raw_capture_status: not_requested',
      'raw_record_count: 0',
      'raw_query_failure_count: 0',
      'raw_integrity_warning_count: 0',
      ...(index === 0 ? ['sleep_total_hours: 8.25'] : []),
      'units:',
      '  raw_integrity_warning_count: warnings',
      '  raw_query_failure_count: queries',
      '  raw_record_count: records',
      ...(index === 0 ? ['  sleep_total_hours: hour'] : []),
      '---',
      '',
    ]);
    assert.deepEqual(result.plan, {
      schema: 'healthmd.artifact_plan', artifact_plan_version: 2, request_id: cfg.request_id,
      session_id: cfg.session_id, profile: 'apple_health_data_v11',
      items: [{
        artifact_id: id, relative_path: 'health/' + date + '-bases.md', media_type: 'text/markdown; charset=utf-8',
        write_mode: 'overwrite', byte_count: count, sha256: bodyDigest,
      }],
      total_byte_count: count,
    });
  }
});

test('daily v11 Bases rejects alternate frontmatter, folder, suffix and diagnostic authority before hashing', async () => {
  let offers = 0;
  const unexpectedHash = async () => { offers++; return '0'.repeat(64); };
  for (const request of [
    dailyRequestBytes(0), dailyCsvRequestBytes(0), dailyMarkdownRequestBytes(0), basesRequestBytes(),
    dailyBasesRequestBytes(0, { include_date: false }),
    dailyBasesRequestBytes(1, { include_type: false }),
    dailyBasesRequestBytes(1, { type_value: 'health' }),
    dailyBasesRequestBytes(1, { date_key: 'day' }),
    dailyBasesRequestBytes(1, { archive_diagnostics: {} }),
    dailyBasesRequestBytes(0, { raw_capture_status: 'complete' }),
    dailyBasesRequestBytes(0, { bases_frontmatter_fields: [] }),
    dailyBasesRequestBytes(0, { bases_frontmatter_blocks: [] }),
    dailyBasesRequestBytes(0, { custom_frontmatter: { title: 'injected' } }),
    dailyBasesRequestBytes(1, { markdown_format_directory: 'Markdown' }),
    dailyBasesRequestBytes(0, { format_directory: 'Bases' }),
    dailyBasesRequestBytes(0, { bases_suffix: '../alternate' }),
    dailyBasesRequestBytes(0, { display_value: '8.25\n---' }),
    dailyBasesRequestBytes(1, { display_value: '' }),
    dailyBasesRequestBytes(1, { write_mode: 'update' }),
    Buffer.from(dailyBasesRequestBytes(1).toString().replace('{"schema"', '{"archive_diagnostics":null,"schema"')),
  ]) {
    await assert.rejects(planAppleV11SleepDailyBases(request, unexpectedHash), failure('invalid_request'));
  }
  await assert.rejects(planAppleV11SleepDailyBases(Buffer.alloc(2_049), unexpectedHash), failure('request_too_large'));
  await assert.rejects(planAppleV11SleepDailyMarkdown(dailyBasesRequestBytes(0), unexpectedHash), failure('invalid_request'));
  await assert.rejects(planAppleV11SleepRangeBases(dailyBasesRequestBytes(1), unexpectedHash), failure('invalid_request'));
  assert.equal(offers, 0);
});

test('daily v11 Bases late native SHA refusal discards the result and a fresh request recovers', async () => {
  let offers = 0;
  const request = dailyBasesRequestBytes(1);
  await assert.rejects(planAppleV11SleepDailyBases(request, async chunks => ++offers === 1
    ? hash(chunks) : 'a'.repeat(64) + '\n'), failure('hash_unavailable'));
  assert.equal(offers, 2);
  assert.equal((await planAppleV11SleepDailyBases(request, hash)).plan.total_byte_count, 528);
});

test('the full v11 plan matches the original native envelope and 24 ordered native hash inputs', async () => {
  const input = fullPlanRequestBytes();
  const offers = [];
  const result = await planAppleV11SleepFull(input, async chunks => {
    offers.push(Buffer.concat(chunks));
    input.fill(0);
    for (const chunk of chunks) chunk.fill(0);
    return sha(offers.at(-1));
  }, active);
  const envelope = nativeFullPlanBytes(result);
  assert.equal(envelope.length, 18_429);
  assert.equal(sha(envelope), '78a6221d9c07e1be68446ccf19224e05e9215f5b2d9cf71730079da7740d43fb');
  assert.equal(result.plan.total_byte_count, 10_841);
  assert.equal(result.plan.items.length, 12);
  assert.deepEqual(offers.map(bytes => bytes.length), [
    661, 273, 562, 267, 361, 277, 578, 283,
    621, 273, 478, 267, 293, 277, 528, 283,
    1545, 301, 2112, 295, 1849, 305, 1253, 311,
  ]);
  for (const [index, item] of result.plan.items.entries()) {
    const body = Buffer.from(result.artifactBytes[index]);
    assert.equal(body.length, item.byte_count);
    assert.deepEqual(body, offers[index * 2]);
    assert.equal(sha(body), item.sha256);
    const identity = [Buffer.from('healthmd.artifact_id.v1\0')];
    for (const field of [cfg.request_id, cfg.session_id, result.plan.profile, item.relative_path,
      item.media_type, item.write_mode, item.sha256]) {
      const raw = Buffer.from(field);
      const size = Buffer.alloc(8);
      size.writeBigUInt64BE(BigInt(raw.length));
      identity.push(size, raw);
    }
    assert.deepEqual(Buffer.concat(identity), offers[index * 2 + 1]);
    assert.equal(sha(offers[index * 2 + 1]), item.artifact_id);
  }
});

test('the full v11 frame refuses changed authority, owner order and presentation before a native hash', async () => {
  let offers = 0;
  const unexpectedHash = async () => { offers++; return '0'.repeat(64); };
  const [first, second] = fullOwners;
  for (const input of [
    combinedRequestBytes(), dailyBasesRequestBytes(0), dailyMarkdownRequestBytes(1),
    fullPlanRequestBytes({ engine_pin: 'rust' }),
    fullPlanRequestBytes({ formats: ['csv', 'json'] }),
    fullPlanRequestBytes({ archive_diagnostics: { raw_record_count: 0 } }),
    fullPlanRequestBytes({ write_mode: 'update' }),
    fullPlanRequestBytes({ include_metadata: true }),
    fullPlanRequestBytes({ markdown_format_directory: 'Markdown' }),
    fullPlanRequestBytes({ bases_suffix: '../overridden' }),
    fullPlanRequestBytes({ registry_version: 3 }),
    fullPlanRequestBytes({ source_days: [second, first] }),
    fullPlanRequestBytes({ source_days: [{ ...first, owner_date: second.owner_date }, second] }),
    fullPlanRequestBytes({ source_days: [{ ...first, sleep_total_hours_bits: null, display_value: null },
      { ...second, sleep_total_hours_bits: first.sleep_total_hours_bits, display_value: first.display_value }] }),
    fullPlanRequestBytes({ source_days: [{ ...first, display_value: '8.250' }, second] }),
    fullPlanRequestBytes({ source_days: [first, { ...second, display_value: '' }] }),
    fullPlanRequestBytes({ source_days: [first] }),
    Buffer.from(fullPlanRequestBytes().toString().replace('{"schema"', '{"bases_suffix":"-bases","schema"')),
  ]) {
    await assert.rejects(planAppleV11SleepFull(input, unexpectedHash, active), failure('invalid_request'));
  }
  await assert.rejects(planAppleV11SleepFull(Buffer.alloc(2049), unexpectedHash, active), failure('request_too_large'));
  await assert.rejects(planAppleV11SleepRangeCombined(fullPlanRequestBytes(), unexpectedHash, active), failure('invalid_request'));
  await assert.rejects(planAppleV11SleepDailyBases(fullPlanRequestBytes(), unexpectedHash), failure('invalid_request'));
  assert.equal(offers, 0);
});

test('a cancelled full v11 export never resolves a partial plan across either owner or range', async () => {
  let cancelled = true;
  let offers = 0;
  const probe = { isCancelled: () => cancelled };
  const refusal = error => {
    assert.ok(error instanceof AppleV11SleepRangeCombinedCancellation);
    assert.equal(error.code, 'cancelled');
    return true;
  };
  await assert.rejects(planAppleV11SleepFull(fullPlanRequestBytes(), async chunks => {
    offers++;
    return hash(chunks);
  }, probe), refusal);
  assert.equal(offers, 0);
  for (const at of [8, 16, 24]) {
    offers = 0;
    cancelled = false;
    let release, started;
    const held = new Promise(resolve => { release = resolve; });
    const dispatched = new Promise(resolve => { started = resolve; });
    const refused = assert.rejects(planAppleV11SleepFull(fullPlanRequestBytes(), async chunks => {
      if (++offers === at) {
        started();
        await held;
      }
      return hash(chunks);
    }, probe), refusal);
    await dispatched;
    cancelled = true;
    release();
    await refused;
    assert.equal(offers, at);
  }
  cancelled = false;
  assert.equal((await planAppleV11SleepFull(fullPlanRequestBytes(), hash, probe)).plan.items.length, 12);
});

test('refusing the final full v11 identity discards all 12 artifacts and permits recovery', async () => {
  let offers = 0;
  await assert.rejects(planAppleV11SleepFull(fullPlanRequestBytes(), async chunks => ++offers === 24
    ? 'a'.repeat(64) + '\n' : hash(chunks), active), failure('hash_unavailable'));
  assert.equal(offers, 24);
  const retry = await planAppleV11SleepFull(fullPlanRequestBytes(), hash, active);
  assert.equal(retry.plan.total_byte_count, 10_841);
  assert.equal(retry.artifactBytes.length, 12);
});

const sleepRangeCorpora = [
  ['duration-cohort-registry3', 'b1e74748b02833fb538ed0c72b87afe47e932bfc8349850aca58a5909d744dae',
    'duration-range-render', 'de0c4343bac514211da4c1d88ffb946d458fbef2b2e2477f0072f13d66b321d8'],
  ['clock-registry3', '3b399528b93f7e6430011537337937c6467323d01970f744152ebc44000cc1c5',
    'clock-range-render', '8ad196b02eb0f44cedc0e1540b1ba014c02a8673d97567a4f1b4149fb86fbbc8'],
];

test('registry 3 sleep ranges match Rust by format, including the maximum window and sparse output', {
  skip: process.env.HEALTHMD_ENCODING_FROZEN_ONLY === '1' && 'Live Rust oracle runs in the full local gate',
}, async () => {
  const fixtures = new URL(
    '../../../apps/apple/Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/', import.meta.url);
  const sealedCases = (name, pin) => {
    const bytes = readFileSync(new URL('apple-v11-sleep-' + name + '-oracle-v1.json', fixtures));
    assert.equal(sha(bytes), pin);
    return JSON.parse(bytes).cases;
  };
  const corpora = sleepRangeCorpora.map(([semantic, semanticPin, render, renderPin]) => ({
    cases: sealedCases(semantic, semanticPin).filter(({ steps }) => steps.every(step => !step.cancelled)),
    witnesses: sealedCases(render, renderPin),
  }));
  const dictionary = JSON.parse(readFileSync(new URL(
    '../../../apps/apple/docs/reference/generated/core/data-dictionary.json', import.meta.url)));
  const labels = new Map(dictionary.map(metric => [metric.key, metric]));
  const binary = fileURLToPath(new URL(
    '../../healthmd-core-rust/target/debug/examples/migration_daily_shadow_oracle', import.meta.url));
  const decode = frame => JSON.parse(Buffer.from(frame.bytes_base64, 'base64'));
  function run(steps) {
    const output = runLockedRustOracle(binary, { steps }, 8 * 1024 * 1024);
    assert.ifError(output.error);
    assert.equal(output.status, 0, output.stderr);
    const { results } = JSON.parse(output.stdout);
    assert.ok(results.every(step => step.ok), JSON.stringify(results.map(step => step.error ?? 'ok')));
    return results;
  }

  for (const { scenario, witness } of corpora.flatMap(({ cases, witnesses }) => {
    assert.equal(cases.length, witnesses.length);
    return cases.map((scenario, index) => ({ scenario, witness: witnesses[index] }));
  })) {
    const { steps } = scenario;
    const responses = run(steps);
    assert.deepEqual(responses.slice(1).map(reply => reply.sha256),
      scenario.results.slice(1).map(reply => reply.sha256));
    const result = decode(responses.at(-1));
    const range = result.rollups[0];
    const organized = scenario.name.endsWith('-31-days');
    const window = {
      ...request, ...workoutRegistry, schema: 'healthmd.apple_v11_sleep_range_combined_comparison',
      interface_version: 3, presentation: 'native_sleep_durations',
      calendar_timezone: range.calendar_time_zone, session_id: result.session_id, request_id: scenario.name,
      start_date: range.start_date, end_date: range.end_date,
      base_directory: organized ? 'Health/Synthetic Notes' : 'Health',
      rollup_directory: 'Rollups',
      source_days: result.days.map(day => {
        const hours = Object.fromEntries(day.values.filter(value => value.value.unit.id === 'hour')
          .map(value => [value.output_key, value.value.number.bits]));
        const clocks = Object.fromEntries(day.values.filter(value => value.value.unit.id === 'time_of_day_minute')
          .map(value => [value.output_key, value.value.number.bits]));
        return { owner_date: day.owner_date, sleep_hours_bits: hours,
          ...(Object.keys(clocks).length === 0 ? {} : { sleep_minutes_bits: clocks }) };
      }),
      output: { formats: ['obsidian_bases', 'markdown', 'csv', 'json'], organize_formats_into_folders: organized },
    };
    const config = rustRangeConfig(window);
    config.rollups.metrics = Object.fromEntries(result.selected_output_keys.map(key => {
      const def = labels.get(key);
      return [key, {
        key, canonical_key: def.canonicalKey, display_name: def.displayName, category: def.category,
        unit: def.unit, statistic_order: def.rollup.statistics, notes: def.rollup.notes,
      }];
    }));
    const template = donor.render_batches[0].days[0];
    const renderBatch = {
      ...donor.render_batches[0], session_id: window.session_id,
      days: result.days.map(({ owner_date, values }) => ({
        ...template, owner_date, title: owner_date,
        metrics: values.map((value, ordinal) => {
          const key = value.output_key;
          const presentation = labels.get(key);
          const publicValue = Buffer.from(value.value.number.bits, 'hex').readDoubleBE();
          return {
            ...template.metrics[0], output_key: key, label: presentation.displayName,
            frontmatter_key: key, json_path: ['sleep', key], ordinal,
            unit: value.value.unit.id === 'hour' ? 'hour' : 'time',
            public_value: publicValue, display_value: String(publicValue),
          };
        }),
      })),
    };
    const native = decode(run([...steps,
      { op: 'render_open', json: JSON.stringify(config) },
      { op: 'render_batch', json: JSON.stringify(renderBatch) },
      { op: 'render_finish' },
    ]).at(-1));
    const items = native.items.filter(item =>
      item.relative_path.startsWith(window.base_directory + '/' + window.rollup_directory + '/'));
    assert.equal(items.length, 4);
    const input = Buffer.from(JSON.stringify(window));
    assert.deepEqual(witness, {
      request_utf8: input.toString(),
      items: items.map(({ content_base64: body, ...item }) => {
        assert.equal(sha(Buffer.from(body, 'base64')), item.sha256);
        return item;
      }),
    });
    const candidate = await planAppleV11SleepRangeCombined(input, hash, active);
    assert.deepEqual(candidate.plan, {
      ...native, items: items.map(({ content_base64: _content, ...item }) => item),
      total_byte_count: items.reduce((sum, item) => sum + item.byte_count, 0),
    });
    assert.deepEqual(candidate.artifactBytes.map(bytes => Buffer.from(bytes)),
      items.map(item => Buffer.from(item.content_base64, 'base64')));
  }
});

test('sleep range refuses invalid authorities and day projections before hashing', async () => {
  const source_days = [{ owner_date: '2026-11-01', sleep_hours_bits: { sleep_deep_hours: '3ff0000000000000' } }];
  const cohort = { ...workoutRegistry, interface_version: 3, presentation: 'native_sleep_durations', source_days };
  let offers = 0;
  const unexpectedHash = () => { offers++; throw Error('hash should remain unopened'); };
  for (const delta of [
    { registry_sha256: cfg.registry_sha256 },
    { presentation: undefined },
    { ...cohort, interface_version: 2 },
    { source_days: [{ ...source_days[0], sleep_hours_bits: {} }] },
    { source_days: [{ ...source_days[0], sleep_hours_bits: { sleep_light_hours: '3ff0000000000000' } }] },
    { source_days: [{ ...source_days[0], sleep_hours_bits: { sleep_deep_hours: null } }] },
    ...[
      { sleep_bedtime: '3fe0000000000000' }, // Outside the whole-minute input contract.
      { sleep_wake: '4096800000000000' }, // Minute 1440 belongs to the next day.
      { sleep_wake: '8000000000000000' },
      { sleep_total_hours: '0000000000000000' },
    ].map(sleep_minutes_bits => ({ source_days: [{ ...source_days[0], sleep_minutes_bits }] })),
    { source_days: [source_days[0], source_days[0]] },
  ]) {
    await assert.rejects(planAppleV11SleepRangeCombined(combinedRequestBytes({ ...cohort, ...delta }),
      unexpectedHash, active), failure('invalid_request'));
  }
  assert.equal(offers, 0);
});

test('registry 3 workout and mixed rollups preserve all sealed Rust artifact bytes and identities', async () => {
  const oracle = readFileSync(new URL(
    '../../../apps/apple/Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-workout-range-render-oracle-v1.json',
    import.meta.url));
  assert.equal(sha(oracle), '8c96cd673b2a7fa6d90cd542e1aaa71e1340d43ffdf2658971a53f24ab4de46a');
  const { cases } = JSON.parse(oracle);
  assert.equal(cases.length, 2);
  for (const { request_utf8, items } of cases) {
    const request = Buffer.from(request_utf8);
    const { plan, artifactBytes } = await planAppleV11SleepRangeCombined(request, hash, active);
    assert.deepEqual(plan.items, items);
    assert.deepEqual(artifactBytes.map(sha), items.map(item => item.sha256));
    assert.deepEqual(artifactBytes.map(body => body.length), items.map(item => item.byte_count));
  }
  const { request_utf8 } = cases[0];
  const first = JSON.parse(request_utf8);
  const change = modify => {
    const request = structuredClone(first);
    modify(request);
    return request;
  };
  for (const request of [
    change(frame => { frame.registry_sha256 = cfg.registry_sha256; }),
    change(frame => { frame.interface_version = 3; }),
    change(frame => { frame.range_values.push(frame.range_values[0]); }),
    change(frame => { frame.range_values[0].days_counted -= 1; }),
    change(frame => { frame.range_values[0].statistics.sum.unit.id = 'minute'; }),
    change(frame => { frame.range_values.find(row => row.rule === 'weighted_average').primary_value.number.bits = '0000000000000000'; }),
    change(frame => { frame.source_days[0].sleep_hours_bits = {}; }),
  ]) {
    await assert.rejects(planAppleV11SleepRangeCombined(Buffer.from(JSON.stringify(request)),
      () => assert.fail('invalid projection must not open a hash offer'), active), failure('invalid_request'));
  }
});
