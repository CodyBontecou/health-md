import { parseAgentDataStoredDate } from '../../domain/agent-data-time.js';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import { appleV11StandardOutputs } from '../../generated/apple-v11-standard-range.js';
import { appleV11RangeOrder } from '../../generated/apple-v11-range-order.js';
import { calendarZoneTableIds } from '../../generated/calendar-zone-table-ids.js';
import { appleV11WorkoutOutputs } from './apple-v11-workout-range-contract.js';
import { isSleepClockKey, validSleepClockMinutes } from './apple-v11-sleep-clock.js';
import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';

const registryV2 = '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78';
const registryV3 = '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337';
const profile = 'apple_health_data_v11';
const nyCalendar = 'America/New_York';
// Native registry order for daily and rollup values. Selected keys use lexical order.
const sleepSelections = ['sleep_total', 'sleep_bedtime', 'sleep_wake', 'sleep_deep', 'sleep_rem', 'sleep_core', 'sleep_awake', 'sleep_in_bed'];
const sleepOutputs = sleepSelections.map(selection => {
  const clock = isSleepClockKey(selection);
  return { key: clock ? selection : `${selection}_hours`, selection, kind: 'binary64' as const,
    unit: clock ? 'time_of_day_minute' : 'hour', rule: clock ? 'time_of_day' : 'sum' };
});
const outputs = [...sleepOutputs, ...appleV11WorkoutOutputs.map(output => ({ ...output, selection: 'workouts' })),
  ...appleV11StandardOutputs];
const byKey = new Map(outputs.map(output => [output.key, output]));
const outputKeys = appleV11RangeOrder;
const registryV3Selections = [...new Set(outputs.map(output => output.selection))];
export const maximumSleepRangeInputBytes = 131_072;
const bloodPressureSelections = ["blood_pressure_systolic", "blood_pressure_diastolic"];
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
  const config = fields(raw, raw.kind === 'object' && raw.entries.some(({ key }) => key === 'rollup_range') ? 14 : 13);
  const digest = config.get('registry_sha256');
  const retained = matches(config.get('registry_version'), 2) && matches(digest, registryV2);
  const current = matches(config.get('registry_version'), 3) && matches(digest, registryV3);
  const daily = matches(config.get('profile_revision'), 1);
  if (!matches(config.get('profile'), profile) ||
      !(daily ? current : matches(config.get('profile_revision'), 2) && (retained || current))) {
    throw Error('unsupported_authority');
  }
  check(config, {
    canonical_model_version: 2, retain_platform_extensions: false,
    schema: 'healthmd.semantic_session_config', semantic_input_version: 2,
  });
  const available = retained ? sleepSelections.slice(0, 1) : registryV3Selections;
  const selected = checkedSubset(config.get('selected_selection_ids'), available);
  if (selected.size === 0) unsupported();
  const disabled = checkedSubset(config.get('disabled_output_keys'), retained ? [] : outputKeys);
  const enabledKeys = outputs.filter(({ key, selection }) => selected.has(selection) && !disabled.has(key))
    .map(({ key }) => key).sort();
  strings(config.get('rollup_periods'), daily ? [] : ['range']);
  const range = daily ? undefined : ownerRange(config.get('rollup_range'));
  if (daily && config.has('rollup_range')) unsupported();
  const calendar = text(config.get('calendar_time_zone'));
  if (retained) {
    // The retained New York transcript admits only its original F window.
    if (calendar !== 'UTC' && (calendar !== nyCalendar ||
        range?.start.text !== '2026-10-31' || range.end.text !== '2026-11-03')) unsupported();
  } else if (!calendars.has(calendar)) unsupported();
  const sessionId = text(config.get('session_id'));
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(sessionId)) unsupported();
  return { calendar, sessionId, range, outputKeys: enabledKeys,
    revision: daily ? 1 : 2,
    bloodPressureSelected: bloodPressureSelections.every(selection => selected.has(selection)),
    registry: retained ? registryV2 : registryV3, maximumHours: retained ? 24 : 48 };
}

function ownerRange(value: JsonValue | undefined) {
  const range = fields(value, 2);
  const start = civil(range.get('start_date'));
  const end = civil(range.get('end_date'));
  if (end.days < start.days || end.days - start.days >= 31n) unsupported();
  return { start, end };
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

function finiteNumberValue(amount: number, unit: string) {
  const bits = exactScalars.binary64Bits(amount);
  if (bits === undefined) unsupported();
  return numberValue(bits, unit);
}

function signedValue(amount: bigint, unit: string) {
  if (amount < -(1n << 127n) || amount >= (1n << 127n)) unsupported();
  return { number: { decimal: amount.toString(), representation: 'signed_integer' },
    unit: { id: unit }, value_type: 'number' };
}

function binaryNumber(raw: JsonValue | undefined) {
  const number = fields(raw, 2);
  check(number, { representation: 'binary64' });
  const bits = text(number.get('bits'));
  const amount = exactScalars.binary64FromBits(bits);
  if (amount === undefined || exactScalars.binary64Bits(amount) !== bits) unsupported();
  return { bits, amount };
}

type Output = typeof outputs[number];
type NumberValue = ReturnType<typeof numberValue> | ReturnType<typeof signedValue>;
type ScalarValue = { readonly value_type: 'text'; readonly text: string }
  | { readonly value_type: 'boolean'; readonly boolean: boolean };
type ListValue = { readonly items: readonly string[]; readonly value_type: 'text_list' };
type Measured =
  | { kind: 'number'; value: NumberValue; amount: number | bigint; weight: number }
  | { kind: 'list'; value: ListValue }
  | { kind: 'scalar'; value: ScalarValue };

function measure(record: Fields, output: Output, maximumHours: number): Measured {
  const raw = record.get('value');
  const weight = record.get('weight');
  if (output.rule !== 'weighted_average' && !matches(weight, null)) unsupported();
  if (output.kind === 'text' || output.kind === 'boolean') {
    const scalar = fields(raw, 2);
    check(scalar, { value_type: output.kind });
    if (output.kind === 'text') {
      const content = text(scalar.get('text'));
      if (encodeUtf8(content)!.length > 8192) unsupported();
      return { kind: 'scalar', value: { text: content, value_type: 'text' } };
    }
    const flag = scalar.get('boolean');
    if (flag?.kind !== 'boolean') unsupported();
    return { kind: 'scalar', value: { boolean: flag.value, value_type: 'boolean' } };
  }
  if (output.kind === 'text_list') {
    const list = fields(raw, 2);
    check(list, { value_type: 'text_list' });
    const members = list.get('items');
    if (members?.kind !== 'array' || members.items.length > 512) unsupported();
    const items = members.items.map(text);
    if (new Set(items).size !== items.length || items.some(item => encodeUtf8(item)!.length > 512)) unsupported();
    return { kind: 'list', value: { items, value_type: 'text_list' } };
  }

  const value = fields(raw, 3);
  check(value, { value_type: 'number' });
  check(fields(value.get('unit'), 1), { id: output.unit });
  if (output.kind === 'signed_integer') {
    const number = fields(value.get('number'), 2);
    check(number, { representation: 'signed_integer' });
    const amount = exactScalars.parseI128(text(number.get('decimal')));
    if (amount === undefined || amount < 0n) unsupported();
    return { kind: 'number', value: signedValue(amount, output.unit), amount, weight: 0 };
  }

  const { bits, amount } = binaryNumber(value.get('number'));
  if (output.unit === 'time_of_day_minute' && !validSleepClockMinutes(amount)) unsupported();
  if (output.unit === 'hour' && output.key.startsWith('sleep_') && (amount <= 0 || amount > maximumHours)) unsupported();
  const seconds = output.rule === 'weighted_average' ? binaryNumber(weight).amount : 0;
  if (output.rule === 'weighted_average' && seconds <= 0) unsupported();
  return { kind: 'number', value: numberValue(bits, output.unit), amount, weight: seconds };
}

function captureRecord(raw: JsonValue, owner: Owner, fixedOffset: number | undefined, ordinal: number, config: Config) {
  const record = fields(raw, 15);
  const key = text(record.get('output_key'));
  const order = outputKeys.indexOf(key);
  const output = byKey.get(key);
  if (output === undefined || (config.registry === registryV2 && order !== 0)) unsupported();
  const recordId = `apple-daily-${owner.text}-${key}`;
  check(record, {
    aggregation: 'pass_through', attribution: 'direct', end: null, kind: 'sdk_aggregate',
    owner_date: owner.text, semantic_id: output.selection, source_ordinal: String(ordinal),
    record_id: recordId,
  });
  fields(record.get('attributes'), 0);
  elements(record.get('extensions'), 0);
  const bloodPressure = bloodPressureSelections.includes(output.selection);
  if (bloodPressure) {
    const pair = checkedSubset(record.get('selection_ids'), bloodPressureSelections);
    if (pair.size !== bloodPressureSelections.length) unsupported();
  } else {
    strings(record.get('selection_ids'), [output.selection]);
  }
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
  const measurement = measure(record, output, config.maximumHours);
  return { measurement, order, offset, bloodPressure, daily: {
    aggregation: 'pass_through', output_key: key, semantic_id: output.selection,
    source_record_ids: [recordId], value: measurement.value,
  } };
}

type Observation = ReturnType<typeof captureRecord>;
interface Day {
  readonly owner: Owner;
  readonly observations: readonly Observation[];
}

interface CapturedDay extends Day {
  readonly lastOrder: number;
  readonly offset: number | undefined;
}

function completedDay({ owner, observations }: Day, config: Config): Day {
  if (!config.outputKeys.includes('bmi')) return { owner, observations };
  const visible = observations.filter(({ daily }) => config.outputKeys.includes(daily.output_key));
  const height = observations.find(({ daily }) => daily.output_key === 'height_m');
  const weight = observations.find(({ daily }) => daily.output_key === 'weight_kg');
  if (visible.some(({ daily }) => daily.output_key === 'bmi') ||
      height?.measurement.kind !== 'number' || weight?.measurement.kind !== 'number' ||
      height.measurement.amount <= 0) return { owner, observations: visible };
  const meters = Number(height.measurement.amount);
  const amount = Number(weight.measurement.amount) / (meters * meters);
  const value = finiteNumberValue(amount, 'unitless');
  visible.push({
    order: outputKeys.indexOf('bmi'), offset: height.offset, bloodPressure: false,
    measurement: { kind: 'number', value, amount, weight: 0 },
    daily: {
      aggregation: 'latest', output_key: 'bmi', semantic_id: 'bmi',
      source_record_ids: [...height.daily.source_record_ids, ...weight.daily.source_record_ids], value,
    },
  });
  visible.sort((left, right) => left.order - right.order);
  return { owner, observations: visible };
}

function daysCounted(count: number) {
  return { number: { decimal: String(count), representation: 'unsigned_integer' },
    unit: { id: 'count' }, value_type: 'number' };
}

function compareScalarStrings(left: string, right: string): number {
  // The Rust BTreeMap orders UTF-8, which follows Unicode scalar order.
  const a = Array.from(left);
  const b = Array.from(right);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const order = a[index]!.codePointAt(0)! - b[index]!.codePointAt(0)!;
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function countedTextRollup(output: Output, observations: readonly Observation[]) {
  const counts = new Map<string, number>();
  for (const { measurement } of observations) {
    const items = measurement.kind === 'list' && output.rule === 'union' ? measurement.value.items
      : measurement.kind === 'scalar' && measurement.value.value_type === 'text' ? [measurement.value.text] : unsupported();
    for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  const items = [...counts.keys()].sort(compareScalarStrings);
  const valueCounts = { text: items.map(item => `${item}: ${counts.get(item)}`).join(', '), value_type: 'text' };
  const count = daysCounted(observations.length);
  if (output.rule === 'histogram') {
    const latest = observations.at(-1)!.daily.value;
    return {
      days_counted: observations.length, output_key: output.key, primary_value: latest, rule: 'histogram',
      statistics: { days_counted: count, latest, value_counts: valueCounts },
    };
  }
  const primary = { items, value_type: 'text_list' };
  return {
    days_counted: observations.length, output_key: output.key, primary_value: primary, rule: 'union',
    statistics: { days_counted: count, union: primary, value_counts: valueCounts },
  };
}

function numericRollup(output: Exclude<Output, { kind: 'text_list' | 'text' | 'boolean' }>, observations: readonly Observation[]) {
  const first = observations[0]!.measurement;
  if (first.kind !== 'number') unsupported();
  const unit = first.value.unit.id;
  const number = (amount: number) => finiteNumberValue(amount, unit);
  const aggregate = (amount: number | bigint) =>
    typeof amount === 'bigint' ? signedValue(amount, unit) : number(amount);
  let sum = 0, minimum = Infinity, maximum = -Infinity, weighted = 0, weights = 0;
  let integerSum = 0n, integerMin: bigint | undefined, integerMax: bigint | undefined;
  for (const { measurement } of observations) {
    if (measurement.kind !== 'number' || measurement.value.unit.id !== unit) unsupported();
    const { amount, weight } = measurement;
    const daily = Number(amount);
    sum += daily;
    minimum = Math.min(minimum, daily);
    maximum = Math.max(maximum, daily);
    if (typeof amount === 'bigint') {
      integerSum += amount;
      if (integerMin === undefined || amount < integerMin) integerMin = amount;
      if (integerMax === undefined || amount > integerMax) integerMax = amount;
    }
    if (output.rule === 'weighted_average') {
      weighted += daily * weight;
      weights += weight;
    }
  }
  const total = aggregate(output.kind === 'signed_integer' ? integerSum : sum);
  const low = aggregate(integerMin ?? minimum);
  const high = aggregate(integerMax ?? maximum);
  const count = observations.length;
  const dailyAverage = sum / count;
  let primary: NumberValue;
  switch (output.rule) {
    case 'time_of_day': primary = number(Math.round(dailyAverage)); break;
    case 'average': primary = number(dailyAverage); break;
    case 'latest': {
      const last = observations.at(-1)!.measurement;
      if (last.kind !== 'number') unsupported();
      primary = last.value;
      break;
    }
    case 'weighted_average': primary = number(weighted / weights); break;
    case 'minimum': primary = low; break;
    case 'maximum': primary = high; break;
    default: primary = total; break;
  }
  return {
    days_counted: count,
    output_key: output.key,
    primary_value: primary,
    rule: output.rule,
    statistics: {
      average_of_daily_values: number(dailyAverage),
      ...(output.rule === 'time_of_day' ? { average_time_of_day: primary } : {}),
      days_counted: daysCounted(count),
      ...(output.rule === 'time_of_day' ? { earliest_time: low } : {}),
      latest: observations[count - 1]!.daily.value,
      ...(output.rule === 'time_of_day' ? { latest_time: high } : {}),
      maximum_daily_value: high,
      minimum_daily_value: low,
      sum: total,
      ...(output.rule === 'weighted_average' ? { weighted_average: primary } : {}),
    },
  };
}

type RangeRow = ReturnType<typeof numericRollup> | ReturnType<typeof countedTextRollup> | {
  days_counted: number;
  output_key: string;
  primary_value: ScalarValue;
  rule: string;
  statistics: { days_counted: ReturnType<typeof daysCounted> };
};

function rollups(config: Config, days: readonly Day[]) {
  const { range } = config;
  if (range === undefined) return [];
  const observationsByKey = new Map<string, Observation[]>();
  for (const { observations } of days) {
    for (const observation of observations) {
      const key = observation.daily.output_key;
      const prior = observationsByKey.get(key);
      if (prior === undefined) observationsByKey.set(key, [observation]);
      else prior.push(observation);
    }
  }
  if (observationsByKey.size === 0) return [];
  return [{
    calendar_time_zone: config.calendar,
    end_date: range.end.text,
    period: 'range',
    source_dates: days.map(({ owner }) => owner.text),
    start_date: range.start.text,
    values: outputKeys.flatMap<RangeRow>(key => {
      const observations = observationsByKey.get(key);
      const output = byKey.get(key);
      if (observations === undefined || output === undefined) return [];
      if (output.kind === 'text_list' || output.rule === 'union' || output.rule === 'histogram') {
        return [countedTextRollup(output, observations)];
      }
      if (output.kind === 'text' || output.kind === 'boolean') {
        const latest = observations.at(-1)!.measurement;
        if (latest.kind !== 'scalar') unsupported();
        return [{
          days_counted: observations.length, output_key: key, primary_value: latest.value, rule: output.rule,
          statistics: { days_counted: daysCounted(observations.length) },
        }];
      }
      return [numericRollup(output, observations)];
    }),
  }];
}

/** Private bounded Apple v11 daily and range semantics for the pinned registries. */
export async function openAppleV11SleepRangeSession(configurationBytes: Uint8Array) {
  const config = configuration(await parse(configurationBytes));
  const days: CapturedDay[] = [];
  let accepted = 0;
  let filtered = 0;
  let index = 0;
  let status: 'open' | 'terminal' | 'disposed' = 'open';
  let busy = false;

  function response(state: 'processing' | 'completed' | 'cancelled'): Uint8Array {
    const completed = state === 'completed' ? days.map(day => completedDay(day, config)) : [];
    return encodeUtf8(JSON.stringify({
      canonical_model_version: 2,
      core_api_version: 4,
      days: completed.map(({ owner, observations }) => ({
        owner_date: owner.text, values: observations.map(({ daily }) => daily),
      })),
      next_batch_index: index,
      profile,
      profile_revision: config.revision,
      records_accepted: accepted,
      records_filtered: filtered,
      registry_sha256: config.registry,
      retained_extensions: [],
      rollups: completed.length > 0 ? rollups(config, completed) : [],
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
        const final = input.get('final_batch');
        const records = input.get('records');
        const limit = config.registry === registryV2 ? 1 : outputs.length;
        if (final?.kind !== 'boolean' || records?.kind !== 'array' || records.items.length > limit) unsupported();
        const ownerDates = input.get('owner_dates');
        const empty = config.revision === 1 && index === 0 && final.value && records.items.length === 0 &&
          ownerDates?.kind === 'array' && ownerDates.items.length === 0;
        const owner = empty ? undefined : civil(elements(ownerDates, 1)[0]);
        const { range } = config;
        if (range && (!owner || owner.days < range.start.days || owner.days > range.end.days)) unsupported();
        const prior = days.at(-1);
        const continuing = prior !== undefined && owner?.days === prior.owner.days;
        if (owner && prior && (owner.days < prior.owner.days || (continuing && range !== undefined))) {
          throw Error('semantic_sequence_invalid');
        }
        if (owner && !continuing && days.length >= 31) unsupported();
        let offset = continuing ? prior.offset : owner && fixedOwnerOffset(config, owner);

        if (records.items.length > 0 && cancellation.isCancelled()) return cancel();
        const observations: Observation[] = [];
        let lastOrder = continuing ? prior.lastOrder : -1;
        let batchFiltered = 0;
        for (const [position, record] of records.items.entries()) {
          if (!owner) unsupported();
          const observation = captureRecord(record, owner, offset, accepted + filtered + position + 1, config);
          if (observation.order <= lastOrder) unsupported();
          lastOrder = observation.order;
          offset = observation.offset;
          const key = observation.daily.output_key;
          const bmiInput = config.outputKeys.includes('bmi') && (key === 'weight_kg' || key === 'height_m');
          if (bmiInput || (config.outputKeys.includes(key) &&
            (!observation.bloodPressure || config.bloodPressureSelected))) observations.push(observation);
          else batchFiltered += 1;
        }
        checkOpen();
        index += 1;
        accepted += observations.length;
        filtered += batchFiltered;
        if (owner) {
          if (continuing) days.pop();
          days.push({ owner, lastOrder, offset,
            observations: continuing ? [...prior.observations, ...observations] : observations });
        }
        if (!final.value) return response('processing');
        if (cancellation.isCancelled()) return cancel();
        let completed: Uint8Array;
        try {
          completed = response('completed');
        } catch (error) {
          // Rust commits only a successful batch, including reduction at the final batch.
          if (owner) {
            days.pop();
            if (continuing) days.push(prior);
          }
          accepted -= observations.length;
          filtered -= batchFiltered;
          index -= 1;
          throw error;
        }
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
