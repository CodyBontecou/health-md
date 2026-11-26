import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { losslessJson } from '../dist/encoding/json.js';
import { validateDirectV3QueryHistory } from '../dist/protocol/direct-v3-query-history.js';

const fixture = JSON.parse(readFileSync(process.env.HEALTHMD_TEST_DIRECT_V3_HISTORY_FIXTURE ??
  new URL('../../../packages/contracts/query-history/v1/synthetic-response.json', import.meta.url), 'utf8'));
const receipt = fixture.metadata.history_assessment;
const query = { metrics: receipt.logical_metrics, sources: receipt.logical_sources, dates: receipt.logical_dates };
const peer = receipt.trusted_peer_installation_id, source = receipt.source_installation_id;
const cases = [];
function add(name, valid, { response = fixture, request = query, owner = peer, sender = source } = {}) {
  cases.push({ name, valid, response: typeof response === 'string' ? response : JSON.stringify(response),
    query: JSON.stringify(request), peer: owner, source: sender });
}

function history(name, valid, mutate, request = query) {
  const response = structuredClone(fixture);
  mutate(response.metadata.history_assessment);
  add(name, valid, { response, request });
}

const change = (name, valid, updates, request) => history(name, valid, row => Object.assign(row, updates), request);
const without = (row, key) => Object.fromEntries(Object.entries(row).filter(([name]) => name !== key));
const firstType = receipt.types[0];
const limited = { ...firstType, outcome: 'limited', intersection: 'potential', sample_end_boundary: receipt.observed_at };
const unassessed = { ...firstType, outcome: 'unassessed', unassessed_reason: 'not_assessed' };
const exactDates = { type: 'exact', range: { start_date: '2026-01-01', end_date: '2026-01-02' } };

add('immutable recognized fixture', true);
add('legacy without history', true, { response: without(fixture, 'metadata') });
add('legacy other metadata', true, { response: { ...fixture, metadata: { receipt: true } } });
add('history null is malformed', false, { response: { ...fixture, metadata: { history_assessment: null } } });
add('history scalar is malformed', false, { response: { ...fixture, metadata: { history_assessment: 0 } } });
change('other schema stays opaque', true, { schema: 'future' });
change('unknown version stays opaque', true, { schema_version: 2, unexpected: true });
change('recognized schema requires unsigned version', false, { schema_version: '1' });
history('recognized schema requires version', false, row => { delete row.schema_version; });
change('negative version', false, { schema_version: -1 });
change('recognized unknown root field', false, { unexpected: true });
add('wrong authenticated peer', false, { owner: source });
add('wrong authenticated source', false, { sender: peer });
change('wire UUID requires hyphens', false, { capture_id: receipt.capture_id.replaceAll('-', '') });
change('receipt owner UUID case normalization', true, {
  trusted_peer_installation_id: 'abcdefab-cdef-4abc-8def-abcdefabcdef',
}, query);
cases.at(-1).peer = 'ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF';
change('fixed timezone grammar', false, { time_zone_identifier: 'UTC\n' });
change('nine fractional digits required', false, { observed_at: '2026-01-01T00:00:00Z' });
change('invalid observation day', false, { observed_at: '2026-02-30T00:00:00.000000000Z' });
change('RFC3339 lowercase separator', true, { observed_at: '2026-01-01t00:00:00.000000000Z' });
change('RFC3339 space separator', true, { observed_at: '2026-01-01 00:00:00.000000000Z' });
change('sample end equality remains unverified', false, { boundary_equality_physically_verified: true });
change('boundary semantics binding', false, { boundary_semantics: 'sample_start_instant' });
change('unsupported method', false, { evidence_method: 'synthetic_other' });
change('lowercase digest required', false, { dataset_digest: 'A'.repeat(64) });
change('account-independent producer grammar', false, { producer: 'synthetic' });
change('native method permitted', true, { evidence_method: 'HKHealthStore.earliestAuthorizedSampleDate(for:)' });
add('query defaults absent sources', true, { request: without(query, 'sources') });
add('query sources null is not default', false, { request: { ...query, sources: null } });
add('metrics crossed', false, { request: { ...query, metrics: { type: 'explicit', metric_ids: ['other'] } } });
add('dates crossed', false, { request: { ...query, dates: exactDates } });
change('explicit source omission normalizes empty providers', true, {
  logical_sources: { type: 'explicit', source_ids: ['apple_health'] }, resolved_source_ids: ['apple_health'],
}, { ...query, sources: { type: 'explicit', source_ids: ['apple_health'], provider_ids: [] } });
change('providers cannot invent assessed authority', false, {
  logical_sources: { type: 'explicit', source_ids: ['apple_health'], provider_ids: ['provider'] },
  resolved_source_ids: ['apple_health'], resolved_provider_ids: ['provider'],
}, { ...query, sources: { type: 'explicit', source_ids: ['apple_health'], provider_ids: ['provider'] } });
change('all source resolution requires both native sources', false, { resolved_source_ids: ['apple_health'] });
change('explicit metric sets normalize order', true, {
  logical_metrics: { type: 'explicit', metric_ids: ['steps', 'weight'] },
  resolved_metric_ids: ['weight', 'steps'],
  types: [firstType, { ...firstType, type_id: 'weight', direct_metric_ids: ['weight'] }],
}, { ...query, metrics: { type: 'explicit', metric_ids: ['weight', 'steps'] } });
change('duplicate metrics refused', false, { resolved_metric_ids: ['steps', 'steps'] });
change('unattributed metric refused', false, { types: [{ ...firstType, direct_metric_ids: [], dependency_metric_ids: ['steps'] }] });
change('out of scope dependency refused', false, { types: [{ ...firstType, dependency_metric_ids: ['other'] }] });
change('duplicate native type refused', false, { types: [firstType, firstType] });
change('duplicate dependency reason refused', false, { types: [{ ...firstType, dependency_reasons: ['same', 'same'] }] });
change('inconsistent resolved date range', false, { resolved_owner_dates: { ...receipt.resolved_owner_dates, last: '2025-01-01' } });
change('date count maximum', true, { resolved_owner_dates: { ...receipt.resolved_owner_dates, count: 366_000 } });
change('date count overflow', false, { resolved_owner_dates: { ...receipt.resolved_owner_dates, count: 366_001 } });
change('exact range permits no intersection', true, { logical_dates: exactDates,
  types: [{ ...limited, intersection: 'no_known_intersection' }],
}, { ...query, dates: exactDates });
change('all dates requires potential intersection', false, { types: [{ ...limited, intersection: 'no_known_intersection' }] });
change('exact range rejects outside resolved dates', false, { logical_dates: exactDates,
  resolved_owner_dates: { ...receipt.resolved_owner_dates, last: '2026-01-03' },
}, { ...query, dates: exactDates });
change('limited boundary retains nanoseconds', true, { types: [limited] });
change('limited boundary requires instant', false, { types: [without(limited, 'sample_end_boundary')] });
change('unassessed reason recognized', true, { types: [unassessed] });
change('unassessed reason missing', false, { types: [without(unassessed, 'unassessed_reason')] });
change('unknown cannot carry a boundary', false, { types: [{ ...firstType, sample_end_boundary: null }] });
change('other outcomes cannot carry an unassessed reason', false, { types: [{ ...unassessed, outcome: 'api_unavailable' }] });
change('failed assessment allowed', true, { types: [{ ...firstType, outcome: 'assessment_failed' }] });
change('row ceiling', true, {
  types: Array.from({ length: 512 }, (_, index) => ({ ...firstType, type_id: 'type' + index })),
});
change('row ceiling overflow', false, {
  types: Array.from({ length: 513 }, (_, index) => ({ ...firstType, type_id: 'type' + index })),
});
for (const key of Object.keys(receipt).filter(key => key !== 'schema')) {
  history('missing root field ' + key, false, row => { delete row[key]; });
}

function sizedReceipt() {
  const row = structuredClone(receipt);
  row.types = Array.from({ length: 5 }, (_, index) => ({ ...firstType, type_id: 'type' + index, dependency_reasons: [] }));
  let remaining = 262_144 - Buffer.byteLength(JSON.stringify(row));
  for (const type of row.types) {
    for (let index = 0; index < 512 && remaining > 140; index++) {
      type.dependency_reasons.push(('id' + index).padEnd(128, 'a'));
      remaining -= index ? 131 : 130;
    }
    if (remaining <= 140) {
      const old = type.dependency_reasons.pop();
      remaining += old.length + 3;
      const first = ('id' + (type.dependency_reasons.length)).padEnd(128, 'a');
      type.dependency_reasons.push(first.slice(0, 120), 'last'.padEnd(remaining - 126, 'b'));
      break;
    }
  }
  assert.equal(Buffer.byteLength(JSON.stringify(row)), 262_144);
  return row;
}

const ceiling = sizedReceipt();
function sized(name, valid, row) {
  add(name, valid, { response: { ...fixture, metadata: { history_assessment: row } } });
}
sized('exact canonical history byte ceiling', true, ceiling);
sized('one byte over history ceiling', false, { ...ceiling, time_zone_identifier: ceiling.time_zone_identifier + 'A' });

const output = process.env.HEALTHMD_TEST_DIRECT_V3_HISTORY_CASES_WRITE;
if (output) writeFileSync(output, JSON.stringify(cases) + '\n', { flag: 'wx' });
const oraclePath = process.env.HEALTHMD_TEST_DIRECT_V3_HISTORY_ORACLE;
const oracle = oraclePath ? new Map(JSON.parse(readFileSync(oraclePath, 'utf8')).map(({ name, valid }) => [name, valid])) : undefined;
if (oracle) assert.equal(cases.length, oracle.size);
const yieldToHost = async () => {};
async function parse(content) {
  const parsed = await losslessJson.parse(Buffer.from(content), { maximumBytes: 2_097_152, yieldToHost });
  assert.ok(parsed.ok);
  return parsed.value;
}
for (const entry of cases) {
  test('v3 history ' + entry.name, async () => {
    const actual = await validateDirectV3QueryHistory(await parse(entry.response), await parse(entry.query),
      entry.peer, entry.source, yieldToHost);
    assert.equal(actual, entry.valid);
    if (oracle) assert.equal(actual, oracle.get(entry.name));
  });
}
