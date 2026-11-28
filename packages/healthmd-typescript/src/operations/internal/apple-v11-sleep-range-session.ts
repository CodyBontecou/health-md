import { parseAgentDataStoredDate } from '../../domain/agent-data-time.js';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import { calendarZoneTableIds } from '../../generated/calendar-zone-table-ids.js';
import { isSleepClockKey, validSleepClockMinutes } from './apple-v11-sleep-clock.js';
import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';

const registryV2 = '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78';
const registryV3 = '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337';
const profile = 'apple_health_data_v11';
const nyCalendar = 'America/New_York';
// Native registry order for daily and rollup values. Selected keys use lexical order.
const selections = ['sleep_total', 'sleep_bedtime', 'sleep_wake', 'sleep_deep', 'sleep_rem', 'sleep_core', 'sleep_awake', 'sleep_in_bed'];
const outputs = selections.map(selection => isSleepClockKey(selection) ? selection : `${selection}_hours`);
export const maximumSleepRangeInputBytes = 6144;
const calendars = new Set(calendarZoneTableIds.map(([name]) => name));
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

function checkedSubset(value: JsonValue | undefined, allowed: readonly string[]): Set<string> {
  if (value?.kind !== 'array' || value.items.length > allowed.length) unsupported();
  const items = value.items.map(text);
  const unique = new Set(items);
  if (unique.size !== items.length || items.some(item => !allowed.includes(item))) unsupported();
  return unique;
}

function civil(raw: JsonValue | undefined) {
  const value = text(raw);
  const date = parseAgentDataStoredDate(value);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || date?.text !== value ||
      value.startsWith('0000-') || value.startsWith('9999-')) unsupported();
  return date;
}

async function parse(raw: Uint8Array): Promise<JsonValue> {
  if (!(raw instanceof Uint8Array) || raw.byteLength > maximumSleepRangeInputBytes) unsupported();
  const parsed = await losslessJson.parse(new Uint8Array(raw), { maximumBytes: maximumSleepRangeInputBytes, yieldToHost: async () => {} });
  if (!parsed.ok) unsupported();
  return parsed.value;
}

function configuration(raw: JsonValue) {
  const config = fields(raw, 14);
  const digest = config.get('registry_sha256');
  const retained = matches(config.get('registry_version'), 2) && matches(digest, registryV2);
  const current = matches(config.get('registry_version'), 3) && matches(digest, registryV3);
  if (!matches(config.get('profile'), profile) || !matches(config.get('profile_revision'), 2) || !(retained || current)) {
    throw Error('unsupported_authority');
  }
  check(config, {
    canonical_model_version: 2, retain_platform_extensions: false,
    schema: 'healthmd.semantic_session_config', semantic_input_version: 2,
  });
  const available = retained ? selections.slice(0, 1) : selections;
  const selected = checkedSubset(config.get('selected_selection_ids'), available);
  if (selected.size === 0) unsupported();
  const disabled = checkedSubset(config.get('disabled_output_keys'), retained ? [] : outputs);
  const outputKeys = outputs.filter((key, index) =>
    selected.has(selections[index]!) && !disabled.has(key)).sort();
  strings(config.get('rollup_periods'), ['range']);
  const range = fields(config.get('rollup_range'), 2);
  const start = civil(range.get('start_date'));
  const end = civil(range.get('end_date'));
  const calendar = text(config.get('calendar_time_zone'));
  if (end.days < start.days || end.days - start.days >= 31n) unsupported();
  if (retained) {
    // The retained New York transcript admits only its original F window.
    if (calendar !== 'UTC' && (calendar !== nyCalendar ||
        start.text !== '2026-10-31' || end.text !== '2026-11-03')) unsupported();
  } else if (!calendars.has(calendar)) unsupported();
  const sessionId = text(config.get('session_id'));
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(sessionId)) unsupported();
  return { calendar, sessionId, start, end, outputKeys,
    registry: retained ? registryV2 : registryV3, maximumHours: retained ? 24 : 48 };
}

type Config = ReturnType<typeof configuration>;
type Owner = ReturnType<typeof civil>;

function fixedOwnerOffset(config: Config, owner: Owner): number | undefined {
  if (config.calendar === 'UTC' || config.calendar === 'GMT') return 0;
  if (config.registry === registryV3) return undefined;
  if (owner.text === '2026-11-01') return -14400;
  if (owner.text === '2026-11-02') return -18000;
  return unsupported();
}

function numberValue(bits: string, unit: string) {
  return { number: { bits, representation: 'binary64' }, unit: { id: unit }, value_type: 'number' };
}

function sleepRecord(raw: JsonValue, owner: Owner, fixedOffset: number | undefined, ordinal: number, config: Config) {
  const record = fields(raw, 15);
  const key = text(record.get('output_key'));
  const order = outputs.indexOf(key);
  const selection = selections[order];
  if (selection === undefined || (config.registry === registryV2 && order !== 0)) unsupported();
  const recordId = `apple-daily-${owner.text}-${key}`;
  check(record, {
    aggregation: 'pass_through', attribution: 'direct', end: null, kind: 'sdk_aggregate',
    owner_date: owner.text, semantic_id: selection, source_ordinal: String(ordinal),
    record_id: recordId, weight: null,
  });
  fields(record.get('attributes'), 0);
  elements(record.get('extensions'), 0);
  strings(record.get('selection_ids'), [selection]);
  const start = fields(record.get('start'), 4);
  // The capture adapter supplies the offset for each owner date. Verify the
  // exact local-midnight relationship without consulting the JS host's tzdata.
  const offsetValue = start.get('calendar_utc_offset_seconds');
  if (offsetValue?.kind !== 'number') unsupported();
  const offset = Number(offsetValue.lexeme);
  if (!Number.isInteger(offset) || Math.abs(offset) > 64800 ||
      (fixedOffset !== undefined && offset !== fixedOffset)) unsupported();
  check(start, {
    calendar_utc_offset_seconds: offset, epoch_seconds: String(owner.days * 86400n - BigInt(offset)),
    nanoseconds: 0, source_utc_offset_seconds: null,
  });
  const value = fields(record.get('value'), 3);
  check(value, { value_type: 'number' });
  const clock = isSleepClockKey(key);
  const unit = clock ? 'time_of_day_minute' : 'hour';
  check(fields(value.get('unit'), 1), { id: unit });
  const number = fields(value.get('number'), 2);
  check(number, { representation: 'binary64' });
  const bits = text(number.get('bits'));
  const amount = exactScalars.binary64FromBits(bits);
  if (amount === undefined || exactScalars.binary64Bits(amount) !== bits ||
    (clock ? !validSleepClockMinutes(amount) : amount <= 0 || amount > config.maximumHours)) unsupported();
  return { amount, order, offset, daily: {
    aggregation: 'pass_through', output_key: key, semantic_id: selection,
    source_record_ids: [recordId], value: numberValue(bits, unit),
  } };
}

type Observation = ReturnType<typeof sleepRecord>;
interface Day {
  readonly owner: Owner;
  readonly observations: readonly Observation[];
}

function metricRollup(key: string, observations: readonly Observation[]) {
  const clock = isSleepClockKey(key);
  const unit = clock ? 'time_of_day_minute' : 'hour';
  const number = (amount: number) => numberValue(exactScalars.binary64Bits(amount)!, unit);
  let sum = 0, minimum = Infinity, maximum = -Infinity;
  for (const { amount } of observations) {
    sum += amount;
    minimum = Math.min(minimum, amount);
    maximum = Math.max(maximum, amount);
  }
  const total = number(sum);
  const daysCounted = observations.length;
  const dailyAverage = sum / daysCounted;
  const primary = clock ? number(Math.round(dailyAverage)) : total;
  return {
    days_counted: daysCounted,
    output_key: key,
    primary_value: primary,
    rule: clock ? 'time_of_day' : 'sum',
    statistics: {
      average_of_daily_values: number(dailyAverage),
      ...(clock ? { average_time_of_day: primary } : {}),
      days_counted: { number: { decimal: String(daysCounted), representation: 'unsigned_integer' },
        unit: { id: 'count' }, value_type: 'number' },
      ...(clock ? { earliest_time: number(minimum) } : {}),
      latest: observations[daysCounted - 1]!.daily.value,
      ...(clock ? { latest_time: number(maximum) } : {}),
      maximum_daily_value: number(maximum),
      minimum_daily_value: number(minimum),
      sum: total,
    },
  };
}

function rollups(config: Config, days: readonly Day[]) {
  const byKey = new Map<string, Observation[]>();
  for (const { observations } of days) {
    for (const observation of observations) {
      const key = observation.daily.output_key;
      const prior = byKey.get(key);
      if (prior === undefined) byKey.set(key, [observation]);
      else prior.push(observation);
    }
  }
  if (byKey.size === 0) return [];
  return [{
    calendar_time_zone: config.calendar,
    end_date: config.end.text,
    period: 'range',
    source_dates: days.map(({ owner }) => owner.text),
    start_date: config.start.text,
    values: outputs.flatMap(key => {
      const observations = byKey.get(key);
      return observations === undefined ? [] : [metricRollup(key, observations)];
    }),
  }];
}

/** Private bounded Apple v11 sleep range session for the pinned registries. */
export async function openAppleV11SleepRangeSession(configurationBytes: Uint8Array) {
  const config = configuration(await parse(configurationBytes));
  const days: Day[] = [];
  let accepted = 0;
  let filtered = 0;
  let index = 0;
  let status: 'open' | 'terminal' | 'disposed' = 'open';
  let busy = false;

  function response(state: 'processing' | 'completed' | 'cancelled'): Uint8Array {
    const complete = state === 'completed';
    return encodeUtf8(JSON.stringify({
      canonical_model_version: 2,
      core_api_version: 4,
      days: complete ? days.map(({ owner, observations }) => ({
        owner_date: owner.text, values: observations.map(({ daily }) => daily),
      })) : [],
      next_batch_index: index,
      profile,
      profile_revision: 2,
      records_accepted: accepted,
      records_filtered: filtered,
      registry_sha256: config.registry,
      retained_extensions: [],
      rollups: complete ? rollups(config, days) : [],
      schema: 'healthmd.semantic_result',
      selected_output_keys: config.outputKeys,
      semantic_input_version: 2,
      session_id: config.sessionId,
      sleep_capture_context: {
        calendar_timezone: config.calendar,
        schema_profile: 'apple-v11',
        sleep_day_attribution: 'morning_ends',
        sleep_interval_clipping: 'none',
        sleep_owner_day_rule: 'session_end_date',
      },
      state,
    }))!;
  }

  function clear() {
    days.length = 0;
    accepted = 0;
  }

  function cancel(): Uint8Array {
    checkOpen();
    clear();
    status = 'terminal';
    return response('cancelled');
  }

  function checkOpen() {
    if (status === 'disposed') throw Error('semantic_session_disposed');
    if (status === 'terminal') throw Error('semantic_session_terminal');
  }

  return {
    async accept(bytes: Uint8Array, cancellation: CancellationProbe): Promise<Uint8Array> {
      checkOpen();
      if (busy) throw Error('semantic_session_busy');
      busy = true;
      try {
        if (cancellation.isCancelled()) return cancel();
        const raw = await parse(bytes);
        checkOpen();
        const input = fields(raw, 7);
        check(input, {
          schema: 'healthmd.semantic_input', semantic_input_version: 2, session_id: config.sessionId,
        });
        if (!matches(input.get('batch_index'), index)) throw Error('semantic_sequence_invalid');
        const owner = civil(elements(input.get('owner_dates'), 1)[0]);
        if (owner.days < config.start.days || owner.days > config.end.days) unsupported();
        const prior = days.at(-1)?.owner;
        if (prior !== undefined && owner.days <= prior.days) throw Error('semantic_sequence_invalid');
        let offset = fixedOwnerOffset(config, owner);
        const final = input.get('final_batch');
        const records = input.get('records');
        const limit = config.registry === registryV2 ? 1 : outputs.length;
        if (final?.kind !== 'boolean' || records?.kind !== 'array' || records.items.length > limit) unsupported();

        if (records.items.length > 0 && cancellation.isCancelled()) return cancel();
        const observations: Observation[] = [];
        let lastOrder = -1;
        let batchFiltered = 0;
        for (const [position, record] of records.items.entries()) {
          const observation = sleepRecord(record, owner, offset, accepted + filtered + position + 1, config);
          if (observation.order <= lastOrder) unsupported();
          lastOrder = observation.order;
          offset = observation.offset;
          if (config.outputKeys.includes(observation.daily.output_key)) observations.push(observation);
          else batchFiltered += 1;
        }
        checkOpen();
        index += 1;
        accepted += observations.length;
        filtered += batchFiltered;
        days.push({ owner, observations });
        if (!final.value) return response('processing');
        if (cancellation.isCancelled()) return cancel();
        const completed = response('completed');
        if (cancellation.isCancelled()) return cancel();
        checkOpen();
        status = 'terminal';
        clear();
        return completed;
      } finally {
        busy = false;
      }
    },

    dispose(): void {
      status = 'disposed';
      clear();
    },
  };
}
