import { parseAgentDataStoredDate } from '../../domain/agent-data-time.js';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import { calendarZoneTableIds } from '../../generated/calendar-zone-table-ids.js';
import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';

const registryV2 = '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78';
const registryV3 = '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337';
const profile = 'apple_health_data_v11';
const nyCalendar = 'America/New_York';
const metric = 'sleep_total_hours';
const maximumBytes = 2048;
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

function civil(raw: JsonValue | undefined) {
  const value = text(raw);
  const date = parseAgentDataStoredDate(value);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || date?.text !== value ||
      value.startsWith('0000-') || value.startsWith('9999-')) unsupported();
  return date;
}

async function parse(raw: Uint8Array): Promise<JsonValue> {
  if (!(raw instanceof Uint8Array) || raw.byteLength > maximumBytes) unsupported();
  const parsed = await losslessJson.parse(new Uint8Array(raw), { maximumBytes, yieldToHost: async () => {} });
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
  const disabled = config.get('disabled_output_keys');
  const sleepDisabled = current && disabled?.kind === 'array' && disabled.items.length === 1
    && matches(disabled.items[0], metric);
  if (!sleepDisabled) elements(disabled, 0);
  strings(config.get('selected_selection_ids'), ['sleep_total']);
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
  return { calendar, sessionId, start, end, sleepDisabled,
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

function numberValue(bits: string) {
  return { number: { bits, representation: 'binary64' }, unit: { id: 'hour' }, value_type: 'number' };
}

function sleepTotal(raw: JsonValue, owner: Owner, fixedOffset: number | undefined, ordinal: number, maximumHours: number) {
  const record = fields(raw, 15);
  const recordId = `apple-daily-${owner.text}-${metric}`;
  check(record, {
    aggregation: 'pass_through', attribution: 'direct', end: null, kind: 'sdk_aggregate',
    output_key: metric, owner_date: owner.text, semantic_id: 'sleep_total', source_ordinal: String(ordinal),
    record_id: recordId, weight: null,
  });
  fields(record.get('attributes'), 0);
  elements(record.get('extensions'), 0);
  strings(record.get('selection_ids'), ['sleep_total']);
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
  check(fields(value.get('unit'), 1), { id: 'hour' });
  const number = fields(value.get('number'), 2);
  check(number, { representation: 'binary64' });
  const bits = text(number.get('bits'));
  const hours = exactScalars.binary64FromBits(bits);
  if (hours === undefined || exactScalars.binary64Bits(hours) !== bits || hours <= 0 || hours > maximumHours) unsupported();
  return { hours, daily: {
    aggregation: 'pass_through', output_key: metric, semantic_id: 'sleep_total',
    source_record_ids: [recordId], value: numberValue(bits),
  } };
}

type Observation = ReturnType<typeof sleepTotal>;
interface Day {
  readonly owner: Owner;
  readonly observation?: Observation;
}

function rollups(config: Config, days: readonly Day[], observations: readonly Observation[]) {
  if (observations.length === 0) return [];
  let sum = 0, minimum = Infinity, maximum = -Infinity;
  for (const { hours } of observations) {
    sum += hours;
    minimum = Math.min(minimum, hours);
    maximum = Math.max(maximum, hours);
  }
  const total = numberValue(exactScalars.binary64Bits(sum)!);
  const daysCounted = observations.length;
  return [{
    calendar_time_zone: config.calendar,
    end_date: config.end.text,
    period: 'range',
    source_dates: days.map(({ owner }) => owner.text),
    start_date: config.start.text,
    values: [{
      days_counted: daysCounted,
      output_key: metric,
      primary_value: total,
      rule: 'sum',
      statistics: {
        average_of_daily_values: numberValue(exactScalars.binary64Bits(sum / daysCounted)!),
        days_counted: { number: { decimal: String(daysCounted), representation: 'unsigned_integer' },
          unit: { id: 'count' }, value_type: 'number' },
        latest: observations[daysCounted - 1]!.daily.value,
        maximum_daily_value: numberValue(exactScalars.binary64Bits(maximum)!),
        minimum_daily_value: numberValue(exactScalars.binary64Bits(minimum)!),
        sum: total,
      },
    }],
  }];
}

/** Private bounded sleep-total session for the supported UTC and archived New York captures. */
export async function openAppleV11SleepRangeSession(configurationBytes: Uint8Array) {
  const config = configuration(await parse(configurationBytes));
  const days: Day[] = [];
  const observations: Observation[] = [];
  let filtered = 0;
  let index = 0;
  let status: 'open' | 'terminal' | 'disposed' = 'open';
  let busy = false;

  function response(state: 'processing' | 'completed' | 'cancelled'): Uint8Array {
    const complete = state === 'completed';
    return encodeUtf8(JSON.stringify({
      canonical_model_version: 2,
      core_api_version: 4,
      days: complete ? days.map(({ owner, observation }) => ({
        owner_date: owner.text, values: observation ? [observation.daily] : [],
      })) : [],
      next_batch_index: index,
      profile,
      profile_revision: 2,
      records_accepted: observations.length,
      records_filtered: filtered,
      registry_sha256: config.registry,
      retained_extensions: [],
      rollups: complete ? rollups(config, days, observations) : [],
      schema: 'healthmd.semantic_result',
      selected_output_keys: config.sleepDisabled ? [] : [metric],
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
    observations.length = 0;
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
        const offset = fixedOwnerOffset(config, owner);
        const final = input.get('final_batch');
        const records = input.get('records');
        if (final?.kind !== 'boolean' || records?.kind !== 'array' || records.items.length > 1) unsupported();

        let observation: Observation | undefined;
        if (records.items.length === 1) {
          if (cancellation.isCancelled()) return cancel();
          const validated = sleepTotal(records.items[0]!, owner, offset, observations.length + filtered + 1, config.maximumHours);
          if (config.sleepDisabled) filtered += 1;
          else observation = validated;
        }
        checkOpen();
        index += 1;
        days.push(observation === undefined ? { owner } : { owner, observation });
        if (observation !== undefined) observations.push(observation);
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
