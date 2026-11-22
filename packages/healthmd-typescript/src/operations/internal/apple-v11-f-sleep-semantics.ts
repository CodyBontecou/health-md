import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';

const registry = '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78';
const profile = 'apple_health_data_v11';
const calendar = 'America/New_York';
const metric = 'sleep_total_hours';
const dates = ['2026-11-01', '2026-11-02'] as const;
const start = '2026-10-31';
const end = '2026-11-03';
type Fields = ReadonlyMap<string, JsonValue>;
type Scalar = string | number | boolean | null;

function unsupported(): never {
  throw Error('unsupported_semantic_scope');
}

function fields(value: JsonValue | undefined, count: number): Fields {
  if (value?.kind !== 'object' || value.entries.length !== count) unsupported();
  const map = new Map(value.entries.map(({ key, value: member }) => [key, member]));
  if (map.size !== count) unsupported();
  return map;
}

function elements(value: JsonValue | undefined, count: number): readonly JsonValue[] {
  if (value?.kind !== 'array' || value.items.length !== count) unsupported();
  return value.items;
}

function text(value: JsonValue | undefined): string {
  if (value?.kind !== 'string') unsupported();
  return value.value;
}

function matches(value: JsonValue | undefined, expected: Scalar): boolean {
  if (expected === null) return value?.kind === 'null';
  if (typeof expected === 'number') return value?.kind === 'number' && value.lexeme === String(expected);
  if (typeof expected === 'boolean') return value?.kind === 'boolean' && value.value === expected;
  return value?.kind === 'string' && value.value === expected;
}

function check(actual: Fields, expected: Readonly<Record<string, Scalar>>): void {
  for (const [key, value] of Object.entries(expected)) {
    if (!matches(actual.get(key), value)) unsupported();
  }
}

function strings(value: JsonValue | undefined, expected: readonly string[]): string[] {
  const actual = elements(value, expected.length).map(text);
  if (!actual.every((entry, index) => entry === expected[index])) unsupported();
  return actual;
}

function configuration(raw: JsonValue): string {
  const config = fields(raw, 14);
  if (!matches(config.get('profile'), profile) || !matches(config.get('profile_revision'), 2) ||
      !matches(config.get('registry_version'), 2) || !matches(config.get('registry_sha256'), registry)) {
    throw Error('unsupported_authority');
  }
  check(config, {
    calendar_time_zone: calendar,
    canonical_model_version: 2,
    retain_platform_extensions: false,
    schema: 'healthmd.semantic_session_config',
    semantic_input_version: 2,
  });
  elements(config.get('disabled_output_keys'), 0);
  strings(config.get('selected_selection_ids'), ['sleep_total']);
  strings(config.get('rollup_periods'), ['range']);
  check(fields(config.get('rollup_range'), 2), { start_date: start, end_date: end });
  const sessionId = text(config.get('session_id'));
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(sessionId)) unsupported();
  return sessionId;
}

function batch(raw: JsonValue, sessionId: string, index: 0 | 1) {
  const input = fields(raw, 7);
  check(input, {
    batch_index: index,
    final_batch: index === 1,
    schema: 'healthmd.semantic_input',
    semantic_input_version: 2,
    session_id: sessionId,
  });
  const owner = strings(input.get('owner_dates'), [dates[index]])[0]!;
  return { owner, records: elements(input.get('records'), index === 0 ? 1 : 0) };
}

function sleepTotal(raw: JsonValue, owner: string) {
  const record = fields(raw, 15);
  check(record, {
    aggregation: 'pass_through', attribution: 'direct', end: null, kind: 'sdk_aggregate',
    output_key: metric, owner_date: owner, semantic_id: 'sleep_total', source_ordinal: '1',
    record_id: `apple-daily-${owner}-${metric}`, weight: null,
  });
  fields(record.get('attributes'), 0);
  elements(record.get('extensions'), 0);
  strings(record.get('selection_ids'), ['sleep_total']);
  // The admitted native aggregate starts at midnight EDT on the DST-change day.
  check(fields(record.get('start'), 4), {
    calendar_utc_offset_seconds: -14400, epoch_seconds: '1793505600', nanoseconds: 0, source_utc_offset_seconds: null,
  });
  const value = fields(record.get('value'), 3);
  check(value, { value_type: 'number' });
  check(fields(value.get('unit'), 1), { id: 'hour' });
  const number = fields(value.get('number'), 2);
  check(number, { representation: 'binary64' });
  const bits = text(number.get('bits'));
  const hours = exactScalars.binary64FromBits(bits);
  if (hours === undefined || exactScalars.binary64Bits(hours) !== bits || hours <= 0 || hours > 24) unsupported();
  return {
    aggregation: 'pass_through',
    output_key: metric,
    semantic_id: 'sleep_total',
    source_record_ids: [text(record.get('record_id'))],
    value: { number: { bits, representation: 'binary64' }, unit: { id: 'hour' }, value_type: 'number' },
  };
}

/** Private completed reduction for the native F two-batch sleep-total boundary. */
export async function reduceAppleV11FSleepSemantics(
  frames: readonly [configuration: Uint8Array, populatedBatch: Uint8Array, emptyBatch: Uint8Array],
  cancellation: CancellationProbe,
) {
  function checkpoint() {
    if (cancellation.isCancelled()) throw Error('cancelled');
  }

  async function parse(bytes: Uint8Array): Promise<JsonValue> {
    const parsed = await losslessJson.parse(bytes, {
      maximumBytes: 2048, yieldToHost: async () => { checkpoint(); },
    });
    checkpoint();
    if (!parsed.ok) unsupported();
    return parsed.value;
  }

  checkpoint();
  if (frames.length !== 3 || frames.some(frame => !(frame instanceof Uint8Array) || frame.length > 2048)) unsupported();
  const rawConfig = new Uint8Array(frames[0]);
  const rawFirst = new Uint8Array(frames[1]);
  const rawLast = new Uint8Array(frames[2]);
  const sessionId = configuration(await parse(rawConfig));
  const first = batch(await parse(rawFirst), sessionId, 0);
  const daily = sleepTotal(first.records[0]!, first.owner);
  const last = batch(await parse(rawLast), sessionId, 1);

  const owners = [first.owner, last.owner];
  const days = [{ owner_date: first.owner, values: [daily] }, { owner_date: last.owner, values: [] }];
  const value = daily.value;
  const count = { number: { decimal: String(first.records.length), representation: 'unsigned_integer' },
    unit: { id: 'count' }, value_type: 'number' };
  // With one positive binary64 observation all numeric reductions preserve
  // its exact bits. The successful empty day contributes only to coverage.
  const rollups = [{
    calendar_time_zone: calendar,
    end_date: end,
    period: 'range',
    source_dates: owners,
    start_date: start,
    values: [{
      days_counted: first.records.length,
      output_key: metric,
      primary_value: value,
      rule: 'sum',
      statistics: {
        average_of_daily_values: value,
        days_counted: count,
        latest: value,
        maximum_daily_value: value,
        minimum_daily_value: value,
        sum: value,
      },
    }],
  }];

  function response(state: 'processing' | 'completed'): Uint8Array {
    const complete = state === 'completed';
    // This bounded result vocabulary is ASCII and the keys are in Rust's
    // canonical order. Exact float and integer payloads remain strings.
    return encodeUtf8(JSON.stringify({
      canonical_model_version: 2,
      core_api_version: 4,
      days: complete ? days : [],
      next_batch_index: complete ? 2 : 1,
      profile,
      profile_revision: 2,
      records_accepted: first.records.length,
      records_filtered: 0,
      registry_sha256: registry,
      retained_extensions: [],
      rollups: complete ? rollups : [],
      schema: 'healthmd.semantic_result',
      selected_output_keys: [metric],
      semantic_input_version: 2,
      session_id: sessionId,
      sleep_capture_context: {
        calendar_timezone: calendar,
        schema_profile: 'apple-v11',
        sleep_day_attribution: 'morning_ends',
        sleep_interval_clipping: 'none',
        sleep_owner_day_rule: 'session_end_date',
      },
      state,
    }))!;
  }

  checkpoint();
  return { processing: response('processing'), completed: response('completed') };
}
