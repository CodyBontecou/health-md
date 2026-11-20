import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { ExactNumber, JsonValue } from '../encoding/types.js';

const configurationLimit = 2_048;
const batchLimit = 8_192;
const calendar = 'Asia/Kathmandu';
const registry = '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337';
const duration = { key: 'workout_minutes', unit: 'minute', rule: 'sum' } as const;
// The v3 registry orders the range rows separately from the admitted input order.
const metrics = [
  { key: 'workout_avg_heart_rate', unit: 'beat_per_minute', rule: 'weighted_average' },
  { key: 'workout_max_heart_rate', unit: 'beat_per_minute', rule: 'maximum' },
  { key: 'workout_min_heart_rate', unit: 'beat_per_minute', rule: 'minimum' },
  { key: 'workout_avg_power', unit: 'watt', rule: 'weighted_average' },
  { key: 'workout_max_power', unit: 'watt', rule: 'maximum' },
] as const;
const inputOrder = [metrics[0], metrics[3], metrics[1], metrics[2], metrics[4]];

type Metric = typeof metrics[number] | typeof duration;
type Fields = ReadonlyMap<string, JsonValue>;
type FailureCode = 'unsupported_authority' | 'unsupported_scope' | 'invalid_semantic_batch';

export class AppleV11WorkoutRangeFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AppleV11WorkoutRangeFailure';
  }
}

function refuse(code: FailureCode = 'unsupported_scope'): never {
  throw new AppleV11WorkoutRangeFailure(code);
}

function object(value: JsonValue | undefined, size: number): Fields {
  if (value?.kind !== 'object' || value.entries.length !== size) refuse();
  const entries = new Map(value.entries.map(({ key, value }) => [key, value]));
  if (entries.size !== size) refuse();
  return entries;
}

function array(value: JsonValue | undefined, size: number): readonly JsonValue[] {
  if (value?.kind !== 'array' || value.items.length !== size) refuse();
  return value.items;
}

function text(value: JsonValue | undefined): string {
  if (value?.kind !== 'string') refuse();
  return value.value;
}

function matches(value: JsonValue | undefined, expected: string | number | boolean | null): boolean {
  if (expected === null) return value?.kind === 'null';
  if (typeof expected === 'number') return value?.kind === 'number' && value.lexeme === String(expected);
  if (typeof expected === 'boolean') return value?.kind === 'boolean' && value.value === expected;
  return value?.kind === 'string' && value.value === expected;
}

function check(fields: Fields, fixed: Record<string, string | number | boolean | null>): void {
  for (const [key, expected] of Object.entries(fixed)) {
    if (!matches(fields.get(key), expected)) refuse();
  }
}

function strings(value: JsonValue | undefined, expected: readonly string[]): void {
  if (!array(value, expected.length).every((item, index) => matches(item, expected[index]!))) refuse();
}

function civil(value: JsonValue | undefined) {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(raw) || raw.startsWith('0000-') || raw.startsWith('9999-')) refuse();
  const date = parseAgentDataStoredDate(raw);
  if (date?.text !== raw) refuse();
  return date;
}

async function parse(input: Uint8Array, maximumBytes: number): Promise<JsonValue> {
  if (!(input instanceof Uint8Array) || input.byteLength > maximumBytes) refuse();
  const result = await losslessJson.parse(new Uint8Array(input), { maximumBytes, yieldToHost: async () => {} });
  if (!result.ok) refuse();
  return result.value;
}

async function configuration(input: Uint8Array) {
  const fields = object(await parse(input, configurationLimit), 14);
  if (!matches(fields.get('profile'), 'apple_health_data_v11') ||
      !matches(fields.get('profile_revision'), 2) ||
      !matches(fields.get('registry_version'), 3) ||
      !matches(fields.get('registry_sha256'), registry)) refuse('unsupported_authority');
  check(fields, {
    calendar_time_zone: calendar,
    canonical_model_version: 2,
    retain_platform_extensions: false,
    schema: 'healthmd.semantic_session_config',
    semantic_input_version: 2,
  });
  strings(fields.get('selected_selection_ids'), ['workouts']);
  strings(fields.get('rollup_periods'), ['range']);
  const sessionId = text(fields.get('session_id'));
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(sessionId)) refuse();
  const disabled = fields.get('disabled_output_keys');
  const visibleMinutes = disabled?.kind === 'array' && disabled.items.length === 0;
  if (!visibleMinutes) strings(disabled, ['workout_minutes', 'workout_count', 'workouts']);
  const range = object(fields.get('rollup_range'), 2);
  const start = civil(range.get('start_date'));
  const end = civil(range.get('end_date'));
  if (end.days - start.days !== 3n) refuse();
  return { sessionId, visibleMinutes, start, end };
}

function signed(value: JsonValue | undefined): bigint {
  const fields = object(value, 2);
  check(fields, { representation: 'signed_integer' });
  const decimal = exactScalars.parseI128(text(fields.get('decimal')));
  if (decimal === undefined) refuse();
  return decimal;
}

function fact(value: JsonValue, metric: Metric, owner: string, ordinal: number, ids: Set<string>) {
  const fields = object(value, 15);
  check(fields, {
    aggregation: 'pass_through', attribution: 'direct', end: null, kind: 'sdk_aggregate',
    output_key: metric.key, owner_date: owner, semantic_id: 'workouts',
    source_ordinal: String(ordinal), start: null,
  });
  object(fields.get('attributes'), 0);
  array(fields.get('extensions'), 0);
  strings(fields.get('selection_ids'), ['workouts']);
  const id = text(fields.get('record_id'));
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(id) || ids.has(id)) refuse();
  ids.add(id);
  const measure = object(fields.get('value'), 3);
  check(measure, { value_type: 'number' });
  check(object(measure.get('unit'), 1), { id: metric.unit });
  const amount = signed(measure.get('number'));
  // Bound exact conversions and products before applying incumbent binary64 arithmetic.
  if (amount < 0n || amount > 1_000_000n) refuse();
  const weight = fields.get('weight');
  if (metric.rule !== 'weighted_average') {
    if (!matches(weight, null)) refuse();
    return { amount, weight: 0 };
  }
  if (matches(weight, null)) refuse('invalid_semantic_batch');
  const seconds = signed(weight);
  if (seconds <= 0n) refuse('invalid_semantic_batch');
  if (seconds > 86_400n) refuse();
  return { amount, weight: Number(seconds) };
}

type Fact = ReturnType<typeof fact>;

function primary(metric: Metric, earlier: Fact, later: Fact): ExactNumber {
  if (metric.rule === 'weighted_average') {
    const products = Number(earlier.amount) * earlier.weight + Number(later.amount) * later.weight;
    const bits = exactScalars.binary64Bits(products / (earlier.weight + later.weight));
    if (bits === undefined) refuse();
    return { bits, representation: 'binary64' };
  }
  const lower = earlier.amount < later.amount ? earlier.amount : later.amount;
  const upper = earlier.amount > later.amount ? earlier.amount : later.amount;
  const value = metric.rule === 'sum' ? earlier.amount + later.amount : metric.rule === 'minimum' ? lower : upper;
  return { decimal: value.toString(), representation: 'signed_integer' };
}

/** Compute only the private range-row projection of a bounded, complete v3 workout batch. */
export async function reduceAppleV11WorkoutRange(configBytes: Uint8Array, batchBytes: Uint8Array) {
  const config = await configuration(configBytes);
  const fields = object(await parse(batchBytes, batchLimit), 7);
  check(fields, {
    batch_index: 0, final_batch: true, schema: 'healthmd.semantic_input',
    semantic_input_version: 2, session_id: config.sessionId,
  });
  const owners = array(fields.get('owner_dates'), 2).map(civil);
  const first = owners[0]!;
  const second = owners[1]!;
  if (first.days !== config.start.days + 1n || second.days !== config.end.days - 1n) refuse();

  const order = config.visibleMinutes ? [...inputOrder, duration] : inputOrder;
  const records = array(fields.get('records'), order.length * 2);
  const ids = new Set<string>();
  const byDay = owners.map((owner, day) => new Map(order.map((metric, index) => {
    const position = day * order.length + index;
    return [metric.key, fact(records[position]!, metric, owner.text, position + 1, ids)] as const;
  })));
  const outputs = config.visibleMinutes ? [duration, ...metrics] : metrics;
  return {
    calendar_time_zone: calendar,
    end_date: config.end.text,
    period: 'range',
    source_dates: [first.text, second.text],
    start_date: config.start.text,
    values: outputs.map(metric => ({
      days_counted: 2,
      output_key: metric.key,
      primary_value: {
        number: primary(metric, byDay[0]!.get(metric.key)!, byDay[1]!.get(metric.key)!),
        unit: { id: metric.unit },
        value_type: 'number',
      },
      rule: metric.rule,
    })),
  };
}
