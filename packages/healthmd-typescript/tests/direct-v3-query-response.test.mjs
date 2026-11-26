import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { inspectDirectV3QueryReply } from '../dist/protocol/direct-v3-query-response.js';

const path = process.env.HEALTHMD_TEST_DIRECT_V3_SWIFT_FIXTURE ??
  new URL('../../../packages/contracts/direct-protocol/v3/fixtures/swift-reference.json', import.meta.url);
const fixture = JSON.parse(readFileSync(path, 'utf8'));
const base = fixture.query_response.queryResponse._0.response;
const rejected = fixture.query_rejected.queryRejected._0;
const requestId = 'ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF';
const source = { schema: 'synthetic', schema_version: 1, digest: 'a'.repeat(64) };
const reference = { evidence_id: 'synthetic', locator: { type: 'summary_key', owner_date: '2026-01-01', key: 'key' },
  source, source_id: 'sample' };
const missing = { range: { start_date: '2026-01-01', end_date: '2026-01-02' }, status: 'partial' };
const limitation = { code: 'partial', message: 'Synthetic control.' };
const value = { type: 'count', value: 5 };
const metric = { metric_id: 'synthetic', display_name: 'Synthetic', owner_date: '2026-01-01', status: 'available',
  value, evidence: [reference], limitations: [] };
const packet = { schema: 'healthmd.evidence_packet', schema_version: 1, packet_id: 'synthetic', kind: 'training',
  coverage: base.coverage, facts: [{ fact_id: 'synthetic', label: 'Synthetic', value, evidence: [] }], sources: [source],
  limitations: [], metadata: { generated_at: '2026-01-01T00:00:00Z', producer: 'synthetic' } };
const response = (page, id = requestId) => JSON.stringify({ queryResponse: { _0: { requestID: id, response: page } } });
const rejection = (change = {}) => JSON.stringify({ queryRejected: { _0: { ...rejected, requestID: requestId, ...change } } });
const cases = [];
function add(name, wire, status, limits) {
  cases.push({ name, wire, requestId, maximumItems: 50, maximumBytes: 1_048_576, status, ...limits });
}
const page = (name, value, status = 'bounded_page', limits) => add(name, response(value), status, limits);
const reject = (name, changes, status = 'malformed') => add(name, rejection(changes), status);
const countMetrics = items => items.map(value => ({ type: 'metric', metric: value }));

page('complete empty', base);
page('exact canonical byte bound', base, 'bounded_page', { maximumBytes: Buffer.byteLength(JSON.stringify(base)) });
page('one byte over bound', base, 'malformed', { maximumBytes: Buffer.byteLength(JSON.stringify(base)) - 1 });
add('wire whitespace does not count against page', response(base).replace('{', '{      '), 'bounded_page');
add('lowercase UUID', response(base, requestId.toLowerCase()), 'bounded_page');
add('compact UUID', response(base, requestId.replaceAll('-', '')), 'bounded_page');
add('URN UUID', response(base, 'urn:uuid:' + requestId), 'bounded_page');
add('braced UUID', response(base, '{' + requestId + '}'), 'bounded_page');
add('wrong UUID', response(base, '00000000-0000-4000-8000-000000000003'), 'malformed');
add('duplicate request field', response(base).replace('"requestID"', '"requestID":"' + requestId + '","requestID"'), 'malformed');
add('extra serde struct field', response(base).replace('"_0":{', '"_0":{"ignored":1,'), 'bounded_page');
add('duplicate root variant', response(base).slice(0, -1) + ',' + response(base).slice(1), 'malformed');
add('native positional outer struct', JSON.stringify({ queryResponse: [{ requestID: requestId, response: base }] }), 'bounded_page');
add('native positional inner struct', JSON.stringify({ queryResponse: { _0: [requestId, base] } }), 'bounded_page');
add('native positional structs combined', JSON.stringify({ queryResponse: [[requestId, base]] }), 'bounded_page');
add('extra positional member', JSON.stringify({ queryResponse: { _0: [requestId, base, 1] } }), 'malformed');
add('last duplicate body field wins', response(base).replace('"schema_version":1', '"schema_version":2,"schema_version":1'), 'bounded_page');
page('partial with exact missing bound', { ...base, coverage: { ...base.coverage, status: 'partial',
  missing: Array(64).fill(missing), missing_interval_count: 70, missing_truncated: true } });
page('missing limit', { ...base, coverage: { ...base.coverage, missing: Array(65).fill(missing) } }, 'malformed');
page('coverage count order', { ...base, coverage: { ...base.coverage, days_with_values: 1 } }, 'malformed');
page('wrong coverage range', { ...base, coverage: { ...base.coverage, requested_range: { start_date: '2026-01-01' } } }, 'malformed');
page('unknown coverage state', { ...base, coverage: { ...base.coverage, status: 'unknown' } }, 'malformed');
page('exact source bound', { ...base, sources: Array(64).fill(source) });
page('over source bound', { ...base, sources: Array(65).fill(source) }, 'malformed');
page('malformed digest', { ...base, sources: [{ ...source, digest: 'x'.repeat(64) }] }, 'malformed');
page('evidence and limitation bounds', { ...base, evidence: [reference], limitations: Array(64).fill(limitation) });
page('evidence locator payload conflicts', { ...base, evidence: [{ ...reference, locator: { ...reference.locator, code: 'extra' } }] }, 'malformed');
page('over limitation bound', { ...base, limitations: Array(65).fill(limitation) }, 'malformed');
page('exact item bound', { ...base, items: countMetrics([metric]) }, 'bounded_page', { maximumItems: 1 });
page('over item bound', { ...base, items: countMetrics([metric, metric]) }, 'malformed', { maximumItems: 1 });
page('unknown item tag', { ...base, items: [{ type: 'unknown', unknown: {} }] }, 'malformed');
page('noninteger count', { ...base, items: countMetrics([{ ...metric, value: { type: 'count', value: 1.5 } }]) }, 'malformed');
add('exact signed wide metric', response({ ...base, items: countMetrics([metric]) }).replace('"value":5', '"value":9223372036854775807'), 'bounded_page');
add('signed metric overflow', response({ ...base, items: countMetrics([metric]) }).replace('"value":5', '"value":9223372036854775808'), 'malformed');
page('packet at fact bound', { ...base, packet }, 'bounded_page', { maximumItems: 1 });
page('packet over fact bound', { ...base, packet: { ...packet, facts: [...packet.facts, ...packet.facts] } }, 'malformed', { maximumItems: 1 });
page('packet and metric mixed', { ...base, packet, items: countMetrics([metric]) }, 'malformed');
page('packet metadata missing', { ...base, packet: { ...packet, metadata: {} } }, 'malformed');
page('packet invalid value', { ...base, packet: { ...packet, facts: [{ ...packet.facts[0], value: null }] } }, 'malformed');
page('nullable controls and no packet', { ...base, next_cursor: null, metadata: null });
page('unknown response key', { ...base, extra: {} }, 'malformed');
page('wrong cursor shape', { ...base, next_cursor: {} }, 'malformed');
reject('ordinary rejection', {}, 'rejected');
add('native positional rejection', JSON.stringify({
  queryRejected: [[requestId, rejected.code, rejected.message, rejected.retryable]],
}), 'rejected');
reject('exact message byte bound', { message: 'é'.repeat(256), retryable: false }, 'rejected');
reject('multibyte message overflow', { message: 'é'.repeat(257) });
reject('invalid machine code', { code: 'invalid code' });
reject('empty message', { message: '' });
reject('oversized machine code', { code: 'a'.repeat(129) });
reject('nonboolean retry', { retryable: 1 });
reject('rejected wrong UUID', { requestID: rejected.requestID });

const day = '2026-01-01';
const start = day + 'T01:00:00Z';
const end = day + 'T05:00:00Z';
const range = { start_date: day, end_date: day };
const workout = { workout_id: 'workout', activity: 'synthetic', start, end, details: { amount: value }, evidence_ids: ['synthetic'] };
const physiology = { metric_id: 'synthetic', status: 'available', sample_count: 3,
  first_sample_at: null, last_sample_at: end, observed_owner_dates: [day], evidence: [reference] };
const sleep = { session_id: 'sleep', owner_date: day, calendar_dates: [day], classification: 'nap', completeness: 'partial',
  start, end, local_start: start.slice(0, -1), local_end: end.slice(0, -1), calendar_timezone: 'UTC',
  analysis_start: start, analysis_end: end, requested_window: { start_offset_seconds: -3, duration_seconds: 20 },
  elapsed_duration_seconds: 30, observed_duration_seconds: 24, untracked_duration_seconds: 6,
  asleep_duration_seconds: 20, awake_duration_seconds: 4, stage_durations_seconds: { awake: 4, light: 20 },
  physiology: [physiology], evidence: [], limitations: [] };
const alignment = { alignment_id: 'alignment', workout, preceding_sleep: sleep, following_sleep: null,
  seconds_from_preceding_sleep: 12.25, seconds_until_following_sleep: null,
  physiology_sample_count: 3, status: 'partial', evidence: [], limitations: [] };
const aggregation = { metric_id: 'synthetic', kind: 'duration_sum', expected_unit: 's' };
const comparison = { metric_id: 'synthetic', aggregation, first_range: range, second_range: range,
  first_value: null, second_value: value, absolute_change: value, percent_change: 0.25, direction: 'increased',
  coverage: base.coverage, evidence: [], limitations: [] };
const context = { reference, metric_ids: ['synthetic'], value: null, note: '' };
const item = (kind, value) => ({ type: kind, [kind]: value });

function without(row, key) {
  const result = { ...row };
  delete result[key];
  return result;
}

for (const [kind, sample, optional] of [
  ['comparison', comparison, ['first_value', 'second_value', 'absolute_change', 'percent_change']],
  ['workout', workout, []],
  ['sleep_session', sleep, ['requested_window']],
  ['workout_sleep_alignment', alignment, ['preceding_sleep', 'following_sleep', 'seconds_from_preceding_sleep', 'seconds_until_following_sleep']],
  ['evidence', context, ['value', 'note']],
]) {
  const itemPage = (label, row, status) => page(kind + ' ' + label, { ...base, items: [item(kind, row)] }, status);
  itemPage('complete', sample, 'bounded_page');
  itemPage('unknown field', { ...sample, unexpected: 'synthetic' }, 'malformed');
  for (const key of Object.keys(sample)) {
    itemPage('missing ' + key, without(sample, key), optional.includes(key) ? 'bounded_page' : 'malformed');
  }
}

page('mixed typed page', { ...base, items: [
  item('comparison', comparison), item('workout', workout), item('sleep_session', sleep),
  item('workout_sleep_alignment', alignment), item('evidence', context), item('metric', metric),
] });

function checkItems(kind, values) {
  for (const [name, row, accepted = false] of values) {
    page(kind + ' ' + name, { ...base, items: [item(kind, row)] }, accepted ? 'bounded_page' : 'malformed');
  }
}

checkItems('comparison', [
  ['unknown aggregation', { ...comparison, aggregation: { ...aggregation, kind: 'median' } }],
  ['missing aggregation id', { ...comparison, aggregation: without(aggregation, 'metric_id') }],
  ['nullable expected unit rejected', { ...comparison, aggregation: { ...aggregation, expected_unit: null } }],
  ['invalid range', { ...comparison, second_range: { start_date: '' } }],
  ['invalid direction', { ...comparison, direction: 'lower' }],
  ['nullable percent', { ...comparison, percent_change: null }, true],
  ['string percent', { ...comparison, percent_change: '0.5' }],
  ['wrong typed change', { ...comparison, absolute_change: { type: 'quantity', value: 5 } }],
]);
checkItems('workout', [
  ['blank evidence id', { ...workout, evidence_ids: [''] }],
  ['details array', { ...workout, details: [] }],
  ['details invalid typed scalar', { ...workout, details: { amount: { type: 'boolean', value: 1 } } }],
  ['details nullable rejected', { ...workout, details: { amount: null } }],
  ['preserves future value tag', { ...workout, details: { amount: { type: 'future', value: { opaque: [0, 'synthetic'] } } } }, true],
  ['typed arrays retain exact values', { ...workout, details: { amount: { type: 'array', value: [
    { type: 'category', identifier: 'synthetic', raw_value: -3 }, { type: 'duration', seconds: 1.25 },
  ] } } }, true],
]);
checkItems('sleep_session', [
  ['invalid classification', { ...sleep, classification: 'unknown' }],
  ['invalid completeness', { ...sleep, completeness: 'complete_empty' }],
  ['out-of-session completeness', { ...sleep, completeness: 'outside_session' }, true],
  ['invalid stage duration', { ...sleep, stage_durations_seconds: { awake: '4' } }],
  ['signed duration allowed structurally', { ...sleep, asleep_duration_seconds: -3 }, true],
  ['null requested window', { ...sleep, requested_window: null }, true],
  ['missing window duration', { ...sleep, requested_window: { start_offset_seconds: 1 } }],
  ['nullable window offset rejected', { ...sleep, requested_window: { start_offset_seconds: null, duration_seconds: 2 } }],
  ['negative sample count', { ...sleep, physiology: [{ ...physiology, sample_count: -1 }] }],
  ['fractional sample count', { ...sleep, physiology: [{ ...physiology, sample_count: 2.5 }] }],
  ['object sample time', { ...sleep, physiology: [{ ...physiology, first_sample_at: {} }] }],
  ['blank observed date', { ...sleep, physiology: [{ ...physiology, observed_owner_dates: [''] }] }],
  ['physiology malformed evidence', { ...sleep, physiology: [{ ...physiology, evidence: [{ ...reference, provider_id: null }] }] }],
]);
checkItems('workout_sleep_alignment', [
  ['null previous and next sleep', { ...alignment, preceding_sleep: null, following_sleep: null }, true],
  ['invalid nested workout', { ...alignment, workout: { ...workout, details: null } }],
  ['invalid preceding sleep', { ...alignment, preceding_sleep: { ...sleep, classification: 'other' } }],
  ['invalid following sleep', { ...alignment, following_sleep: { ...sleep, physiology: null } }],
  ['invalid offset', { ...alignment, seconds_until_following_sleep: '0' }],
  ['invalid status', { ...alignment, status: 'available' }],
  ['invalid count', { ...alignment, physiology_sample_count: -1 }],
]);
checkItems('evidence', [
  ['malformed source digest', { ...context, reference: { ...reference, source: { ...source, digest: 'short' } } }],
  ['null note rejected', { ...context, note: null }],
  ['blank metric id', { ...context, metric_ids: [''] }],
  ['empty metric array', { ...context, metric_ids: [] }, true],
  ['unexpected typed fields', { ...context, value: { type: 'date', value: '', unit: 'day' } }],
]);
add('wide exact unsigned physiology', response({ ...base, items: [item('sleep_session', sleep)] })
  .replace('"sample_count":3', '"sample_count":18446744073709551615'), 'bounded_page');
add('unsigned physiology overflow', response({ ...base, items: [item('sleep_session', sleep)] })
  .replace('"sample_count":3', '"sample_count":18446744073709551616'), 'malformed');

const output = process.env.HEALTHMD_TEST_DIRECT_V3_REPLY_CASES_WRITE;
if (output) writeFileSync(output, JSON.stringify(cases) + '\n', { flag: 'wx' });
const nativePath = process.env.HEALTHMD_TEST_DIRECT_V3_REPLY_ORACLE;
const native = nativePath ? new Map(JSON.parse(readFileSync(nativePath, 'utf8')).map(row => [row.name, row.verdict])) : undefined;
if (native) assert.equal(native.size, cases.length);
const pause = async () => {};
for (const { name, wire, requestId, maximumItems, maximumBytes, status } of cases) {
  test('v3 reply ' + name, async () => {
    const actual = await inspectDirectV3QueryReply(Buffer.from(wire), requestId, maximumItems, maximumBytes, pause);
    assert.equal(actual.status, status);
    if (native) assert.deepEqual(actual, native.get(name));
    if (actual.status === 'rejected') assert.deepEqual(Object.keys(actual), ['status', 'code', 'retryable']);
  });
}

test('v3 reply validates the frozen Swift reference and bounds malformed input', async () => {
  const swift = fixture.query_response.queryResponse._0;
  const received = await inspectDirectV3QueryReply(Buffer.from(JSON.stringify(fixture.query_response)), swift.requestID, 1, 1000, pause);
  assert.deepEqual(received, { status: 'bounded_page', items: 0, responseBytes: Buffer.byteLength(JSON.stringify(swift.response)) });
  for (const input of [Buffer.alloc(2_097_153), Buffer.from([0xff]), Buffer.from('{')]) {
    assert.deepEqual(await inspectDirectV3QueryReply(input, swift.requestID, 1, 1000, pause), { status: 'malformed' });
  }
});
