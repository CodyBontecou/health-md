import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  AppleV11SleepRangeJsonPlanFailure,
  planAppleV11SleepRangeBases,
  planAppleV11SleepRangeCsv,
  planAppleV11SleepRangeJson,
  planAppleV11SleepRangeMarkdown,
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
