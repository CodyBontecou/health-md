import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const moduleUrl = process.env.HEALTHMD_AGENT_DATA_TIME_MODULE ?? new URL('../dist/domain/agent-data-time.js', import.meta.url).href;
const time = await import(moduleUrl);
const bytes = readFileSync(new URL('../../../apps/cli/tests/typescript-host/codec/fixtures/native-identity-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'), '5fec21b582fc5d8c7819463784610f9644ad8d7028685ff979f15406e062dd0a');
const corpus = JSON.parse(bytes).cases;

test('stored instants match the 26 actual Rust strict RFC3339 identity string controls', () => {
  const selected = corpus.filter(row => row.case_id === 'canonical-valid' || row.case_id === 'malformed-date' || (row.case_id.startsWith('date-') && !['date-numeric', 'date-null', 'date-bool'].includes(row.case_id)));
  assert.equal(selected.length, 26);
  for (const row of selected) {
    const raw = JSON.parse(Buffer.from(row.raw_input_hex, 'hex').toString('utf8'));
    const actual = time.parseAgentDataStoredInstant(raw.createdAt);
    assert.equal(actual !== undefined, row.result.ok, row.case_id);
    if (actual) {
      assert.equal(actual.seconds, BigInt(row.result.created_unix_seconds), row.case_id);
      assert.equal(actual.nanos, row.result.created_nanos, row.case_id);
    }
  }
});

test('first ordinary UTC date/instant work without ambient date or locale authority', () => {
  const previousDate = globalThis.Date, previousIntl = globalThis.Intl;
  try {
    globalThis.Date = class { constructor() { throw Error('ambient Date unavailable'); } };
    globalThis.Intl = undefined;
    const canonical = corpus.find(row => row.case_id === 'canonical-valid');
    const input = JSON.parse(Buffer.from(canonical.raw_input_hex, 'hex').toString('utf8')).createdAt;
    const expected = { seconds: BigInt(canonical.result.created_unix_seconds), nanos: canonical.result.created_nanos };
    assert.deepEqual(time.parseAgentDataGrantInstant(input), expected);
    assert.equal(time.formatAgentDataUtcInstant(expected), input);
    assert.deepEqual(time.parseAgentDataGrantDate('1970-01-01'), { days: 0n, text: '1970-01-01' });
    assert.deepEqual(time.parseAgentDataStoredDate('1970-01-01'), { days: 0n, text: '1970-01-01' });
  } finally { globalThis.Date = previousDate; globalThis.Intl = previousIntl; }
});

test('Chrono leap order retains the nanosecond pair rather than collapsing to elapsed nanoseconds', () => {
  const leap = { seconds: 59n, nanos: 1000000000 }, next = { seconds: 60n, nanos: 0 };
  assert.equal(time.compareAgentDataInstants(leap, next), -1);
  assert.equal(time.compareAgentDataInstants(next, leap), 1);
  assert.equal(time.compareAgentDataInstants(leap, { ...leap }), 0);
});

test('252 frozen production Rust selection-serde and SQLite date/time parser results match exact UTC AutoSi output', () => {
  const path = process.env.HEALTHMD_AGENT_DATA_TIME_FIXTURE ?? new URL('./fixtures/agent-data-time-rust-v1.json', import.meta.url);
  const raw = readFileSync(path);
  assert.equal(createHash('sha256').update(raw).digest('hex'), 'c3879d1d4cdcbaab9bfc60493277e00ecb935c0573e69c38fdb13bbc66dc2ac6');
  const rows = JSON.parse(raw);
  assert.equal(rows.length, 252);
  const parsers = {
    grant_date: time.parseAgentDataGrantDate,
    stored_date: time.parseAgentDataStoredDate,
    grant_instant: time.parseAgentDataGrantInstant,
    stored_instant: time.parseAgentDataStoredInstant,
  };
  for (const row of rows) {
    const actual = parsers[row.mode](row.input);
    const result = actual === undefined ? null : 'days' in actual
      ? { days: String(actual.days), text: actual.text }
      : { seconds: String(actual.seconds), nanos: actual.nanos, text: time.formatAgentDataUtcInstant(actual) };
    assert.deepEqual(result, row.result, row.mode + ' ' + JSON.stringify(row.input));
  }
});

test('invalid scalar input and impossible native instant pairs fail closed', () => {
  for (const parse of [time.parseAgentDataGrantDate, time.parseAgentDataStoredDate, time.parseAgentDataGrantInstant, time.parseAgentDataStoredInstant]) {
    assert.equal(parse('\ud800'), undefined);
    assert.equal(parse('2026-01-01\udc00'), undefined);
  }
  for (const instant of [
    { seconds: 0n, nanos: -1 }, { seconds: 0n, nanos: 0.5 },
    { seconds: 0n, nanos: 1000000000 }, { seconds: 59n, nanos: 2000000000 },
    { seconds: 1n << 63n, nanos: 0 }, { seconds: -(1n << 63n), nanos: 0 },
  ]) assert.throws(() => time.formatAgentDataUtcInstant(instant), /^Error: Invalid Agent Data instant$/);
});
