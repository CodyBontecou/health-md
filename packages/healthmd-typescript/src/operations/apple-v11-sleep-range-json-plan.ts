import { formatAgentDataUtcInstant, parseAgentDataStoredDate, parseAgentDataStoredInstant } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { appleV11StandardOutputs } from '../generated/apple-v11-standard-range.js';
import { appleV11WorkoutOutputs } from './internal/apple-v11-workout-range-contract.js';
import { isSleepClockKey, validSleepClockMinutes } from './internal/apple-v11-sleep-clock.js';
import type { CancellationProbe } from './android-frozen-daily-shadow.types.js';

const scope = {
  interface_version: 1,
  profile: 'apple_health_data_v11',
  registry_version: 2,
  registry_sha256: '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78',
  profile_revision: 2,
  render_profile_revision: 2,
  calendar_timezone: 'America/New_York',
  timestamp_timezone: 'UTC',
  sleep_day_attribution: 'morning_ends',
  sleep_owner_day_rule: 'session_end_date',
  sleep_interval_clipping: 'none',
  unit_system: 'metric',
  base_directory: 'health',
  format_directory: '',
  write_mode: 'overwrite',
} as const;
const rangeScope = { ...scope, rollup_directory: 'rollups' } as const;
const { interface_version: originalRangeVersion, calendar_timezone: originalRangeCalendar,
  base_directory: originalBaseDirectory, rollup_directory: originalRollupDirectory,
  registry_version: sleepRegistryVersion, registry_sha256: sleepRegistrySHA256, ...combinedScope } = rangeScope;
const workoutRangeRegistry = {
  version: 3, digest: '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337',
} as const;
const dailyScope = {
  ...scope,
  filename_template: '{date}',
  folder_template: '',
  raw_capture_status: 'not_requested',
  render_source: 'core_fallback',
  metric_unit: 'hour',
} as const;
const dailyMarkdownScope = {
  ...dailyScope,
  include_metadata: false,
  group_by_category: true,
  use_emoji: true,
  section_header_level: 2,
  bullet: '-',
  include_summary: false,
  custom_template: null,
} as const;
const dailyBasesScope = {
  ...dailyScope,
  include_date: true,
  date_key: 'date',
  include_type: true,
  type_key: 'type',
  type_value: 'health-data',
  archive_diagnostics: null,
  markdown_format_directory: '',
  bases_suffix: '-bases',
} as const;
const fullPlanScope = {
  ...dailyMarkdownScope,
  ...dailyBasesScope,
  rollup_directory: rangeScope.rollup_directory,
} as const;
const formats = {
  json: { schema: 'healthmd.apple_v11_sleep_range_json_comparison', mediaType: 'application/json', suffix: '.json' },
  csv: { schema: 'healthmd.apple_v11_sleep_range_csv_comparison', mediaType: 'text/csv; charset=utf-8', suffix: '.csv' },
  md: { schema: 'healthmd.apple_v11_sleep_range_markdown_comparison', mediaType: 'text/markdown; charset=utf-8', suffix: '.md' },
  bases: { schema: 'healthmd.apple_v11_sleep_range_bases_comparison', mediaType: 'text/markdown; charset=utf-8', suffix: '-bases.md' },
} as const;
const sleepMetric = {
  key: 'sleep_total_hours',
  canonical_key: 'sleep_total_hours',
  category: 'Sleep',
  display_name: 'Total Sleep',
  unit: 'hours',
  days_counted: 1,
  rule: 'sum',
} as const;
// Apple v11 sleep presentations from the native data dictionary, in display order.
const sleepNames = new Map([
  ['sleep_awake_hours', 'Awake During Sleep'],
  ['sleep_bedtime', 'Bedtime'],
  ['sleep_core_hours', 'Core Sleep'],
  ['sleep_deep_hours', 'Deep Sleep'],
  ['sleep_rem_hours', 'REM Sleep'],
  ['sleep_in_bed_hours', 'Time in Bed'],
  ['sleep_total_hours', 'Total Sleep'],
  ['sleep_wake', 'Wake Time'],
]);
const statistics = ['daily_average', 'minimum', 'maximum'] as const;
const nativeSleepNotes = 'Sum the daily values in the period. Daily averages divide by days with data, not calendar days.';
const nativeClockNotes = 'Summarize the time-of-day values across days; keep dates separate from clock-time calculations.';
const combinedSchema = 'healthmd.apple_v11_sleep_range_combined_comparison';
const dailyJsonSchema = 'healthmd.apple_v11_sleep_daily_json_comparison';
const dailyCsvSchema = 'healthmd.apple_v11_sleep_daily_csv_comparison';
const dailyMarkdownSchema = 'healthmd.apple_v11_sleep_daily_markdown_comparison';
const dailyBasesSchema = 'healthmd.apple_v11_sleep_daily_bases_comparison';
const fullPlanSchema = 'healthmd.apple_v11_sleep_full_plan_comparison';
const maximumRequestBytes = 2_048;
const maximumSleepCohortRequestBytes = 16_384;
const maximumCombinedRequestBytes = 262_144;
const maximumCombinedDays = 31;
const oneNanosecondInHours = 1 / 3_600_000_000_000;
type Format = keyof typeof formats;
const nativeRangeFormats = [
  ['csv', 'csv', 'CSV'], ['json', 'json', 'JSON'],
  ['markdown', 'md', 'Markdown'], ['obsidian_bases', 'bases', 'Bases'],
] as const;
type RangeOutput = {
  readonly formats: readonly Format[];
  readonly organizeIntoFolders: boolean;
};
type Sha256 = (chunks: readonly Uint8Array[]) => Promise<string>;
type ScopeValue = string | number | boolean | null;
type FrameScope = Readonly<Record<string, ScopeValue>>;
type FailureCode = 'invalid_request' | 'request_too_large' | 'hash_unavailable';

/** Keep the original failure class for the bounded range comparison family. */
export class AppleV11SleepRangeJsonPlanFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AppleV11SleepRangeJsonPlanFailure';
  }
}

export class AppleV11SleepRangeCombinedCancellation extends Error {
  readonly code = 'cancelled';
  constructor() {
    super('cancelled');
    this.name = 'AppleV11SleepRangeCombinedCancellation';
  }
}

interface Artifact<Kind extends Format> {
  readonly artifact_id: string;
  readonly relative_path: string;
  readonly media_type: (typeof formats)[Kind]['mediaType'];
  readonly write_mode: typeof scope.write_mode;
  readonly byte_count: number;
  readonly sha256: string;
}

interface Plan<Kind extends Format> {
  readonly schema: 'healthmd.artifact_plan';
  readonly artifact_plan_version: 2;
  readonly request_id: string;
  readonly session_id: string;
  readonly profile: typeof scope.profile;
  readonly items: readonly [Artifact<Kind>];
  readonly total_byte_count: number;
}

interface CombinedPlan extends Omit<Plan<'json'>, 'items'> {
  readonly items: readonly Artifact<Format>[];
}

type GroupBytes = readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
type GroupItems = readonly [Artifact<'csv'>, Artifact<'json'>, Artifact<'md'>, Artifact<'bases'>];

interface FullPlan extends Omit<CombinedPlan, 'items'> {
  readonly items: readonly [...GroupItems, ...GroupItems, ...GroupItems];
}

interface DailyOwner {
  readonly owner: string;
  readonly sleepHours: number | null;
  readonly displayValue: string | null;
}

function invalid(): never {
  throw new AppleV11SleepRangeJsonPlanFailure('invalid_request');
}

function fields(value: JsonValue, count: number): Map<string, JsonValue> {
  if (value.kind !== 'object' || value.entries.length !== count) invalid();
  const entries = new Map(value.entries.map(({ key, value: field }) => [key, field]));
  if (entries.size !== count) invalid();
  return entries;
}

function text(value: JsonValue | undefined): string {
  if (value?.kind !== 'string') invalid();
  return value.value;
}

function civil(value: JsonValue | undefined) {
  const input = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(input) || input.startsWith('0000-') || input.startsWith('9999-')) invalid();
  const date = parseAgentDataStoredDate(input);
  if (date?.text !== input) invalid();
  return date;
}

function identifierBytes(value: string): Uint8Array {
  if (!value.length || value.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value)) invalid();
  const bytes = encodeUtf8(value);
  if (!bytes || bytes.length > 128) invalid();
  return bytes;
}

function matchesScopeValue(actual: JsonValue | undefined, expected: ScopeValue): boolean {
  if (expected === null) return actual?.kind === 'null';
  if (typeof expected === 'number') return actual?.kind === 'number' && actual.lexeme === String(expected);
  return (actual?.kind === 'string' || actual?.kind === 'boolean') && actual.value === expected;
}

async function readFrame(
  input: Uint8Array, schema: string, frameScope: FrameScope, extraFields: number,
  maximumBytes = maximumRequestBytes,
  optionalFields: readonly string[] = [],
) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumBytes) {
    throw new AppleV11SleepRangeJsonPlanFailure('request_too_large');
  }
  const parsed = await losslessJson.parse(new Uint8Array(input), {
    maximumBytes,
    yieldToHost: async () => {},
  });
  if (!parsed.ok) invalid();
  const optionalCount = parsed.value.kind === 'object'
    ? parsed.value.entries.filter(entry => optionalFields.includes(entry.key)).length : 0;
  const request = fields(parsed.value, Object.keys(frameScope).length + 1 + extraFields + optionalCount);
  if (text(request.get('schema')) !== schema) invalid();
  for (const [key, expected] of Object.entries(frameScope)) {
    if (!matchesScopeValue(request.get(key), expected)) invalid();
  }
  return request;
}

function readRangeOutput(output: JsonValue | undefined, windowed: boolean): RangeOutput {
  if (output === undefined) {
    return { formats: nativeRangeFormats.map(([, format]) => format), organizeIntoFolders: false };
  }
  if (!windowed) invalid();
  const selection = fields(output, 2);
  const requested = selection.get('formats');
  const organize = selection.get('organize_formats_into_folders');
  if (requested?.kind !== 'array' || requested.items.length < 1 || requested.items.length > nativeRangeFormats.length
    || organize?.kind !== 'boolean') invalid();
  const ids = new Set(requested.items.map(text));
  const selected = nativeRangeFormats.filter(([id]) => ids.has(id)).map(([, format]) => format);
  if (selected.length !== requested.items.length) invalid();
  return { formats: selected, organizeIntoFolders: organize.value };
}

function readIdentity(request: ReadonlyMap<string, JsonValue>) {
  const requestId = text(request.get('request_id'));
  const sessionId = text(request.get('session_id'));
  return {
    requestId, sessionId,
    requestIdBytes: identifierBytes(requestId), sessionIdBytes: identifierBytes(sessionId),
  };
}

function sleepHoursFromFrame(value: JsonValue | undefined, allowSubhourPrecision = false): number | null {
  if (value?.kind === 'null') return null;
  const hours = exactScalars.binary64FromBits(text(value));
  if (hours === undefined || hours < oneNanosecondInHours || hours > 48 ||
    (!allowSubhourPrecision && !Number.isInteger(hours * 4))) invalid();
  return hours;
}

async function readRequest(input: Uint8Array, schema: string) {
  const full = schema === fullPlanSchema;
  const combined = schema === combinedSchema;
  const request = await readFrame(input, schema, full ? fullPlanScope : combined ? combinedScope : rangeScope,
    combined ? 12 : 6, combined ? maximumCombinedRequestBytes : maximumRequestBytes,
    combined ? ['presentation', 'output', 'range_values'] : []);
  const cohort = combined && matchesScopeValue(request.get('interface_version'), 3);
  const mixed = combined && matchesScopeValue(request.get('interface_version'), 4);
  const windowed = mixed || cohort || (combined && matchesScopeValue(request.get('interface_version'), 2));
  const workoutRegistry = windowed && matchesScopeValue(request.get('registry_version'), workoutRangeRegistry.version)
    && matchesScopeValue(request.get('registry_sha256'), workoutRangeRegistry.digest);
  if ((cohort || mixed) && !workoutRegistry) invalid();
  if (mixed !== request.has('range_values')) invalid();
  if (combined && !workoutRegistry && (!matchesScopeValue(request.get('registry_version'), sleepRegistryVersion)
    || !matchesScopeValue(request.get('registry_sha256'), sleepRegistrySHA256))) invalid();
  const calendar = combined ? text(request.get('calendar_timezone')) : originalRangeCalendar;
  if (combined && !windowed && !matchesScopeValue(request.get('interface_version'), originalRangeVersion)) invalid();
  if (calendar !== originalRangeCalendar && !(windowed && calendar === 'UTC') &&
    !(workoutRegistry && isCalendarIdentifier(calendar))) invalid();
  if (input.byteLength > (mixed ? maximumCombinedRequestBytes : cohort ? maximumSleepCohortRequestBytes : windowed ? 4_096 : maximumRequestBytes)) {
    throw new AppleV11SleepRangeJsonPlanFailure('request_too_large');
  }
  const baseDirectory = combined ? text(request.get('base_directory')) : originalBaseDirectory;
  const rollupDirectory = combined ? text(request.get('rollup_directory')) : originalRollupDirectory;
  if (baseDirectory !== originalBaseDirectory && !(windowed && (baseDirectory === 'Health' || baseDirectory === '')) &&
      !(workoutRegistry && validRangePath(baseDirectory))) invalid();
  if (rollupDirectory !== originalRollupDirectory && !(windowed && rollupDirectory === 'Rollups')) invalid();
  const nativePresentation = request.has('presentation');
  if ((cohort || mixed) && !nativePresentation) invalid();
  if (nativePresentation) {
    const presentation = text(request.get('presentation'));
    const supported = mixed ? ['native_sleep_workout_rollup', 'native_apple_range_rollup']
      : [cohort ? 'native_sleep_durations' : 'native_sleep_total'];
    if (!windowed || !supported.includes(presentation)) invalid();
  }
  const output = readRangeOutput(request.get('output'), windowed);
  const identity = readIdentity(request);
  const start = civil(request.get('start_date'));
  const end = civil(request.get('end_date'));
  const expectedDays = end.days - start.days + 1n;
  if (windowed ? expectedDays < 1n || expectedDays > BigInt(maximumCombinedDays) : expectedDays !== 4n) invalid();
  const generatedAt = text(request.get('generated_at'));
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\dZ$/u.test(generatedAt)) invalid();
  const instant = parseAgentDataStoredInstant(generatedAt);
  if (!instant || formatAgentDataUtcInstant(instant) !== generatedAt) invalid();

  const nativeDays = request.get('source_days');
  if (nativeDays?.kind !== 'array' ||
    (windowed ? nativeDays.items.length === 0 || nativeDays.items.length > Number(expectedDays)
      : nativeDays.items.length !== 2)) invalid();
  const sourceDates: string[] = [];
  const sourceDays: DailyOwner[] = [];
  const valuesByKey = new Map<string, number[]>();
  let previous = start.days - 1n;
  for (const rawDay of nativeDays.items) {
    const hasClocks = cohort && rawDay.kind === 'object' && rawDay.entries.some(({ key }) => key === 'sleep_minutes_bits');
    const day = fields(rawDay, mixed ? 1 : full || hasClocks ? 3 : 2);
    const date = civil(day.get('owner_date'));
    if (date.days <= previous || date.days > end.days) invalid();
    previous = date.days;
    sourceDates.push(date.text);
    if (mixed) continue;
    if (cohort) {
      const durations = day.get('sleep_hours_bits');
      if (durations?.kind !== 'object' || durations.entries.length > sleepNames.size - 2) invalid();
      const values = fields(durations, durations.entries.length);
      for (const [key, bits] of values) {
        if (!sleepNames.has(key) || isSleepClockKey(key)) invalid();
        const hours = sleepHoursFromFrame(bits, true);
        if (hours === null) invalid();
        appendValue(valuesByKey, key, hours);
      }
      if (hasClocks) {
        const clocks = day.get('sleep_minutes_bits');
        if (clocks?.kind !== 'object' || clocks.entries.length === 0 || clocks.entries.length > 2) invalid();
        for (const [key, bits] of fields(clocks, clocks.entries.length)) {
          const minutes = exactScalars.binary64FromBits(text(bits));
          if (!isSleepClockKey(key) || minutes === undefined || !validSleepClockMinutes(minutes)) invalid();
          appendValue(valuesByKey, key, minutes);
        }
      }
    } else {
      const hours = sleepHoursFromFrame(day.get('sleep_total_hours_bits'), workoutRegistry);
      const displayValue = full ? readDisplayValue(day.get('display_value'), hours) : null;
      sourceDays.push({ owner: date.text, sleepHours: hours, displayValue });
      if (hours !== null) appendValue(valuesByKey, sleepMetric.key, hours);
    }
  }
  if (!mixed && (valuesByKey.size === 0 || (!windowed && valuesByKey.get(sleepMetric.key)?.length !== 1))) invalid();
  if (full && (sourceDays[0]!.sleepHours === null || sourceDays[1]!.sleepHours !== null)) invalid();
  const display = workoutRegistry ? exactRangeDisplay : rangeDisplay;
  const metrics = mixed ? projectedMetrics(request.get('range_values'), sourceDates.length) : [...sleepNames].flatMap(([key, name]) => {
    const values = valuesByKey.get(key);
    return values === undefined ? [] : [rangeMetric(key, name, values, nativePresentation, display)];
  });
  const coverage = sourceDates.length / Number(expectedDays) * 100;
  return { ...identity, start: start.text, end: end.text,
    generatedAt, calendar, baseDirectory, rollupDirectory, sourceDates, owners: sourceDays, output,
    expectedDays: Number(expectedDays), coverage, rulesVersion: workoutRegistry ? 12 : 11, metrics };
}

function appendValue(valuesByKey: Map<string, number[]>, key: string, amount: number): void {
  const values = valuesByKey.get(key);
  if (values === undefined) valuesByKey.set(key, [amount]);
  else values.push(amount);
}

function rangeMetric(key: string, name: string, values: readonly number[], nativePresentation: boolean,
  display: (value: number) => string) {
  // Rust reduces each metric independently in owner date order.
  const total = values.reduce((sum, daily) => sum + daily, 0);
  const average = total / values.length;
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const base = { ...sleepMetric, key, canonical_key: key, display_name: name, days_counted: values.length };
  if (isSleepClockKey(key)) {
    const primary = Math.round(average);
    return { ...base, unit: 'time', rule: 'time_of_day', primary_value: display(primary), notes: nativeClockNotes,
      statistics: [
        { name: 'earliest_time', value: display(minimum) },
        { name: 'latest_time', value: display(maximum) },
        { name: 'average_time_of_day', value: display(primary) },
        { name: 'days_counted', value: display(values.length) },
      ] };
  }
  const statisticPairs: readonly (readonly [string, number])[] = nativePresentation
    ? [['sum', total], ['daily_average', average], ['minimum_daily_value', minimum],
      ['maximum_daily_value', maximum], ['days_counted', values.length]]
    : [[statistics[0], average], [statistics[1], minimum], [statistics[2], maximum]];
  return { ...base, primary_value: display(total),
    statistics: statisticPairs.map(([statistic, value]) => ({ name: statistic, value: display(value) })),
    ...(nativePresentation ? { notes: nativeSleepNotes } : {}) };
}

type RangeMetric = {
  readonly key: string;
  readonly canonical_key: string;
  readonly display_name: string;
  readonly category: string;
  readonly unit: string;
  readonly rule: string;
  readonly primary_value: string;
  readonly days_counted: number;
  readonly statistics: readonly { readonly name: string; readonly value: string }[];
  readonly notes?: string;
};

const sumPresentation = ['sum', 'daily_average', 'minimum_daily_value', 'maximum_daily_value', 'days_counted'];
const clockPresentation = ['earliest_time', 'latest_time', 'average_time_of_day', 'days_counted'];
const weightPresentation = ['weighted_average', 'minimum_daily_value', 'maximum_daily_value', 'latest', 'days_counted'];
const listPresentation = ['union', 'value_counts', 'days_counted'];
const workoutNotes = {
  sum: 'Sum of available daily workout values in the requested range.',
  minimum: 'Minimum available workout measurement in the requested range.',
  maximum: 'Maximum available workout measurement in the requested range.',
  weighted_average: 'Weighted by active seconds of workouts with this measurement; missing measurements do not contribute.',
  union: 'Distinct recorded workout types in the requested range.',
};
const publicWorkoutUnits = new Map([
  ['count', 'count'], ['minute', 'min'], ['kilocalorie', 'kcal'], ['kilometer', 'km'], ['mile', 'mi'],
  ['beat_per_minute', 'bpm'], ['step_per_minute', 'spm'], ['meter', 'm'], ['millisecond', 'ms'],
  ['centimeter', 'cm'], ['revolution_per_minute', 'rpm'], ['watt', 'W'],
]);
const numericStats = ['average_of_daily_values', 'days_counted', 'latest', 'maximum_daily_value', 'minimum_daily_value', 'sum'];

function normalizeListItem(value: string): string {
  return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '').replace(/^['"]+|['"]+$/gu, '');
}

function projectedValue(raw: JsonValue | undefined, kind: 'text_list' | 'text' | 'boolean' | 'binary64' | 'signed_integer' | 'unsigned_integer',
  unit: string): string {
  if (raw === undefined) invalid();
  const value = fields(raw, kind === 'text' || kind === 'text_list' || kind === 'boolean' ? 2 : 3);
  if (kind === 'text_list') {
    const items = value.get('items');
    if (text(value.get('value_type')) !== kind || items?.kind !== 'array') invalid();
    return '[' + items.items.map(item => normalizeListItem(text(item))).join(', ') + ']';
  }
  if (kind === 'boolean') {
    const valueFlag = value.get('boolean');
    if (text(value.get('value_type')) !== kind || valueFlag?.kind !== 'boolean') invalid();
    return String(valueFlag.value);
  }
  if (kind === 'text') {
    if (text(value.get('value_type')) !== kind) invalid();
    const counts = text(value.get('text'));
    if (unit !== 'counts') return counts;
    const at = counts.lastIndexOf(': ');
    return at < 0 ? counts.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
      : normalizeListItem(counts.slice(0, at)) + counts.slice(at);
  }
  const rawNumber = value.get('number');
  const rawUnit = value.get('unit');
  if (text(value.get('value_type')) !== 'number' || rawNumber === undefined || rawUnit === undefined ||
      text(fields(rawUnit, 1).get('id')) !== unit) invalid();
  const number = fields(rawNumber, 2);
  if (text(number.get('representation')) !== kind) invalid();
  if (kind === 'binary64') {
    const amount = exactScalars.binary64FromBits(text(number.get('bits')));
    if (amount === undefined) invalid();
    return exactRangeDisplay(amount);
  }
  const decimal = text(number.get('decimal'));
  const exact = kind === 'signed_integer' ? exactScalars.parseI128(decimal) : exactScalars.parseU128(decimal);
  if (exact === undefined) invalid();
  return exact.toString();
}

function projectedMetrics(raw: JsonValue | undefined, sourceDays: number): RangeMetric[] {
  if (raw?.kind !== 'array' || raw.items.length === 0 || raw.items.length > sleepNames.size + appleV11WorkoutOutputs.length + appleV11StandardOutputs.length) invalid();
  const seen = new Set<string>();
  let hasExtendedMetrics = false;
  const metrics = raw.items.map((item): RangeMetric => {
    const row = fields(item, 5);
    const key = text(row.get('output_key'));
    const workout = appleV11WorkoutOutputs.find(output => output.key === key);
    const activity = appleV11StandardOutputs.find(output => output.key === key);
    const sleepName = sleepNames.get(key);
    if (seen.has(key) || (workout === undefined && activity === undefined && sleepName === undefined)) invalid();
    seen.add(key);
    hasExtendedMetrics ||= workout !== undefined || activity !== undefined;
    const clock = isSleepClockKey(key);
    const rule = activity?.rule ?? workout?.rule ?? (clock ? 'time_of_day' : 'sum');
    if (text(row.get('rule')) !== rule) invalid();
    const days = row.get('days_counted');
    if (days?.kind !== 'number') invalid();
    const count = Number(days.lexeme);
    if (!Number.isInteger(count) || String(count) !== days.lexeme || count < 1 || count > sourceDays) invalid();
    const kind = activity?.kind ?? workout?.kind ?? 'binary64';
    const scalarLatest = rule === 'latest' && (kind === 'text' || kind === 'boolean');
    const inputUnit = activity?.unit ?? (workout && 'unit' in workout ? workout.unit : clock ? 'time_of_day_minute' : 'hour');
    const rawPrimary = row.get('primary_value');
    let nativeUnit = inputUnit;
    if (key === 'bmi') {
      if (rawPrimary === undefined) invalid();
      const primaryUnit = fields(rawPrimary, 3).get('unit');
      if (primaryUnit === undefined) invalid();
      if (text(fields(primaryUnit, 1).get('id')) === 'unitless') nativeUnit = 'unitless';
    }
    const unit = activity?.publicUnit ?? (workout === undefined ? (clock ? 'time' : 'hours') : publicWorkoutUnits.get(nativeUnit) ?? '');
    const expected = scalarLatest ? ['days_counted']
      : rule === 'union' ? listPresentation : rule === 'histogram' ? ['latest', 'value_counts', 'days_counted'] : rule === 'time_of_day'
      ? [...numericStats, 'earliest_time', 'latest_time', 'average_time_of_day']
      : rule === 'weighted_average' ? [...numericStats, 'weighted_average'] : numericStats;
    const rawStats = row.get('statistics');
    if (rawStats === undefined) invalid();
    const stats = fields(rawStats, expected.length);
    const values = new Map(expected.map(name => [name, projectedValue(stats.get(name),
      name === 'days_counted' ? 'unsigned_integer' : name === 'value_counts' ? 'text'
        : name === 'average_of_daily_values' ? 'binary64' : name === 'union' ? 'text_list' : kind,
      name === 'days_counted' ? 'count' : name === 'value_counts' ? 'counts' : nativeUnit)]));
    const primary = projectedValue(rawPrimary, rule === 'union' ? 'text_list' : rule === 'average' ? 'binary64' : kind, nativeUnit);
    const primaryName = rule === 'average' ? 'average_of_daily_values' : rule === 'time_of_day' ? 'average_time_of_day'
      : rule === 'minimum' || rule === 'maximum' ? rule + '_daily_value' : rule === 'histogram' ? 'latest' : rule;
    if ((!scalarLatest && values.get(primaryName) !== primary) || values.get('days_counted') !== String(count)) invalid();
    const order = activity?.statistics ?? (rule === 'union' ? listPresentation : clock ? clockPresentation
      : rule === 'weighted_average' ? weightPresentation : sumPresentation);
    const notes = activity ? activity.notes : workout === undefined
      ? (clock ? nativeClockNotes : nativeSleepNotes) : workoutNotes[workout.rule];
    return {
      key, canonical_key: key, category: activity ? activity.category : workout === undefined ? 'Sleep' : 'Workouts',
      display_name: activity?.label ?? sleepName ?? key.split('_').map(word => word[0]!.toUpperCase() + word.slice(1)).join(' '),
      unit: rule === 'union' ? '' : unit,
      rule, days_counted: count, primary_value: primary,
      ...(notes === null ? {} : { notes }),
      statistics: order.flatMap(name => {
        const semanticName = name === 'daily_average' ? 'average_of_daily_values'
          : name === 'minimum' || name === 'maximum' ? name + '_daily_value' : name;
        const value = values.get(semanticName);
        return value === undefined ? [] : [{ name, value }];
      }),
    };
  });
  if (!hasExtendedMetrics) invalid();
  return metrics.sort((left, right) =>
    compareText(left.category, right.category) || compareText(left.display_name, right.display_name) || compareText(left.key, right.key));
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left === right ? 0 : 1;
}

function isCalendarIdentifier(value: string): boolean {
  return value.length <= 64 && (value === 'GMT'
    || /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+$/u.test(value));
}

function validRangePath(value: string): boolean {
  const bytes = encodeUtf8(value);
  return bytes !== undefined && bytes.byteLength <= 4096 && !/^[A-Za-z]:/u.test(value)
    && !/[\\{}\u0000-\u001f\u007f-\u009f]/u.test(value)
    && value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..');
}

/** Rust Display for the positive normal binary64 values admitted by the registry 3 sleep range. */
function exactRangeDisplay(value: number): string {
  if (Object.is(value, -0)) return '-0';
  if (value < 0) return '-' + exactRangeDisplay(-value);
  const [mantissa = '', exponent = '0'] = value.toString().split('e');
  const point = mantissa.indexOf('.');
  const fractionalDigits = point < 0 ? 0 : mantissa.length - point - 1;
  const scale = Number(exponent) - fractionalDigits;
  let coefficient = BigInt(mantissa.replace('.', ''));

  if (scale < 0) {
    // ECMAScript already found the shortest decimal. In the equal-distance case its
    // even coefficient can be the lower neighbor, while Rust chooses the upper one.
    // Check the upper midpoint with integers so rounding cannot create a false tie.
    const bits = BigInt('0x' + exactScalars.binary64Bits(value)!);
    const exponentBits = Number(bits >> 52n);
    const exponent2 = (exponentBits === 0 ? 1 : exponentBits) - 1023 - 52;
    const significand = (bits & ((1n << 52n) - 1n)) | (exponentBits === 0 ? 0n : 1n << 52n);
    const places = BigInt(-scale);
    const scaled = significand * 5n ** places;
    const shift = BigInt(exponent2) + places + 1n;
    const midpoint = 2n * coefficient + 1n;
    const atMidpoint = shift >= 0n ? (scaled << shift) === midpoint : scaled === (midpoint << -shift);
    if (atMidpoint) coefficient += 1n;
  }

  const digits = coefficient.toString();
  if (scale >= 0) return digits + '0'.repeat(scale);
  const decimalPoint = digits.length + scale;
  return decimalPoint > 0 ? digits.slice(0, decimalPoint) + '.' + digits.slice(decimalPoint)
    : '0.' + '0'.repeat(-decimalPoint) + digits;
}

type ClosedJson = string | number | readonly ClosedJson[] | { readonly [key: string]: ClosedJson };

function quoted(value: string): string {
  return JSON.stringify(value).replaceAll('/', '\\/');
}

function foundationPretty(value: ClosedJson, depth = 0): string {
  if (typeof value === 'string') return quoted(value);
  if (typeof value === 'number') {
    // Coverage is the only fraction outside the exact quarter-hour domain.
    return Number.isInteger(value) ? String(value) : trimFraction(value.toFixed(16 - Math.floor(Math.log10(value))));
  }
  const indent = '  '.repeat(depth);
  const members = Array.isArray(value)
    ? value.map(member => foundationPretty(member, depth + 1))
    // All object keys in this projection are fixed ASCII without case collisions.
    : Object.entries(value).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1)
      .map(([key, member]) => quoted(key) + ' : ' + foundationPretty(member, depth + 1));
  if (!members.length) return Array.isArray(value) ? '[\n\n]' : '{\n\n}';
  const contents = members.map(member => indent + '  ' + member).join(',\n');
  return Array.isArray(value) ? `[\n${contents}\n${indent}]` : `{\n${contents}\n${indent}}`;
}

type RangeRequest = Awaited<ReturnType<typeof readRequest>>;
type ArtifactIdentity = ReturnType<typeof readIdentity>;

function trimFraction(value: string): string {
  return value.replace(/0+$/u, '').replace(/\.$/u, '');
}

function rangeDisplay(value: number): string {
  // In binary64 only odd eighths are exact half-cent ties. Native selects the even cent.
  const eighths = value * 8;
  const rounded = Number.isInteger(eighths) && eighths % 2 === 1 ? Math.round(value * 50) / 50 : value;
  const [integer, fraction] = trimFraction(rounded.toFixed(2)).split('.');
  const grouped = integer!.replace(/\B(?=(?:[0-9]{3})+$)/gu, ',');
  return fraction === undefined ? grouped : grouped + '.' + fraction;
}

const timeContext = {
  calendar_timezone: scope.calendar_timezone,
  sleep_day_attribution: scope.sleep_day_attribution,
  sleep_interval_clipping: scope.sleep_interval_clipping,
  sleep_owner_day_rule: scope.sleep_owner_day_rule,
  timestamp_timezone: scope.timestamp_timezone,
} as const;

function renderDailyJson(owner: string, sleepHours: number | null): Uint8Array {
  const body: Record<string, ClosedJson> = {
    date: owner,
    raw_capture_status: dailyScope.raw_capture_status,
    schema: 'healthmd.health_data',
    schema_profile: 'apple-v11',
    schema_version: 11,
    time_context: timeContext,
    type: 'health-data',
    unit_system: dailyScope.unit_system,
    units: {},
  };
  if (sleepHours !== null) {
    body.sleep = { [sleepMetric.key]: sleepHours };
    body.units = { [sleepMetric.key]: dailyScope.metric_unit };
  }
  return encodeUtf8(foundationPretty(body))!;
}

const dailyCsvMetadata = [
  ['schema', 'healthmd.health_data'],
  ['schema_version', '11'],
  ['schema_profile', 'apple-v11'],
  ['unit_system', dailyScope.unit_system],
  ['time_context.calendar_timezone', timeContext.calendar_timezone],
  ['time_context.timestamp_timezone', timeContext.timestamp_timezone],
  ['time_context.sleep_day_attribution', timeContext.sleep_day_attribution],
  ['time_context.sleep_owner_day_rule', timeContext.sleep_owner_day_rule],
  ['time_context.sleep_interval_clipping', timeContext.sleep_interval_clipping],
] as const;

function renderDailyCsv(owner: string, displayValue: string | null): Uint8Array {
  // Every dynamic cell is a validated ISO civil date or a bounded decimal.
  const rows = [
    'Date,Category,Metric,Value,Unit,Timestamp',
    ...dailyCsvMetadata.map(([key, value]) => [owner, 'Metadata', key, value, '', ''].join(',')),
    [owner, 'Raw HealthKit', 'Raw Capture Status', dailyScope.raw_capture_status, 'status', ''].join(','),
  ];
  if (displayValue !== null) {
    rows.push([owner, sleepMetric.category, sleepMetric.display_name, displayValue, dailyScope.metric_unit, ''].join(','));
  }
  return encodeUtf8(rows.join('\n') + '\n')!;
}

function renderDailyMarkdown(owner: string, sleepHours: number | null, displayValue: string | null): Uint8Array {
  const facts = sleepHours === null ? {} : { [sleepMetric.key]: sleepHours };
  const lines = [
    '> Health.md sleep attribution: `morning_ends` (Morning ends); whole sessions by wake-up date.',
    `> Profile: \`apple-v11\`; calendar timezone: \`${scope.calendar_timezone}\`; timestamp timezone: \`UTC\`; owner rule: \`session_end_date\`; clipping: \`none\`.`,
    '',
    '> Sleep summary facts: `' + JSON.stringify(facts) + '`',
    '',
    `# Health Data — ${owner}`,
  ];
  if (displayValue !== null) {
    lines.push('', `## 😴 ${sleepMetric.category}`,
      `${dailyMarkdownScope.bullet} **${sleepMetric.display_name}:** ${displayValue} ${dailyScope.metric_unit}`);
  }
  return encodeUtf8(lines.join('\n') + '\n')!;
}

function renderDailyBases(owner: string, displayValue: string | null): Uint8Array {
  const lines = [
    '---',
    'schema: healthmd.health_data',
    'schema_version: 11',
    'schema_profile: apple-v11',
    'time_context:',
    `  calendar_timezone: ${timeContext.calendar_timezone}`,
    `  timestamp_timezone: ${timeContext.timestamp_timezone}`,
    `  sleep_day_attribution: ${timeContext.sleep_day_attribution}`,
    `  sleep_owner_day_rule: ${timeContext.sleep_owner_day_rule}`,
    `  sleep_interval_clipping: ${timeContext.sleep_interval_clipping}`,
    `${dailyBasesScope.date_key}: ${owner}`,
    `${dailyBasesScope.type_key}: ${dailyBasesScope.type_value}`,
    `raw_capture_status: ${dailyBasesScope.raw_capture_status}`,
    'raw_record_count: 0',
    'raw_query_failure_count: 0',
    'raw_integrity_warning_count: 0',
  ];
  if (displayValue !== null) lines.push(`${sleepMetric.key}: ${displayValue}`);
  // The fixed diagnostic units are present even for a successful empty day.
  lines.push('units:',
    '  raw_integrity_warning_count: warnings',
    '  raw_query_failure_count: queries',
    '  raw_record_count: records');
  if (displayValue !== null) lines.push(`  ${sleepMetric.key}: ${dailyBasesScope.metric_unit}`);
  lines.push('---');
  return encodeUtf8(lines.join('\n') + '\n')!;
}

function renderJson(request: RangeRequest, periodId: string): Uint8Array {
  const { metrics } = request;
  const days = request.sourceDates.length;
  const document = {
    calendar_timezone: request.calendar,
    categories: Object.fromEntries(categoryMetrics(request)),
    coverage_percent: request.coverage,
    days_counted: days,
    days_expected: request.expectedDays,
    end_date: request.end,
    generated_at: request.generatedAt,
    metrics,
    period_id: periodId,
    rollup_period: 'range',
    rollup_rules_version: request.rulesVersion,
    schema: 'healthmd.rollup_summary',
    schema_profile: 'apple-rollup-v11',
    schema_version: 11,
    source_dates: request.sourceDates,
    source_schema: 'healthmd.health_data',
    source_schema_profile: 'apple-v11',
    source_schema_version: 11,
    start_date: request.start,
    time_context: { ...timeContext, calendar_timezone: request.calendar },
    type: 'health_rollup',
    units: Object.fromEntries(metrics.filter(metric => metric.unit !== '').map(metric => [metric.key, metric.unit])),
  };
  return encodeUtf8(foundationPretty(document) + '\n')!;
}

const csvHeader = [
  'Schema', 'Schema Version', 'Source Schema', 'Source Schema Version', 'Rollup Rules Version', 'Calendar Timezone',
  'Period', 'Period ID', 'Start Date', 'End Date', 'Days Expected', 'Days Counted', 'Coverage Percent',
  'Category', 'Metric', 'Key', 'Canonical Key', 'Primary Value', 'Unit', 'Metric Days Counted', 'Rule',
  'Statistic', 'Statistic Value', 'Notes', 'Schema Profile', 'Source Schema Profile', 'Timestamp Timezone',
  'Sleep Day Attribution', 'Sleep Owner Day Rule', 'Sleep Interval Clipping',
].join(',');

function renderCsv(request: RangeRequest, periodId: string): Uint8Array {
  const common = [
    'healthmd.rollup_summary', '11', 'healthmd.health_data', '11', request.rulesVersion, request.calendar, 'range',
    periodId, request.start, request.end, request.expectedDays, request.sourceDates.length, rangeDisplay(request.coverage),
  ];
  const authority = [
    'apple-rollup-v11', 'apple-v11', scope.timestamp_timezone, scope.sleep_day_attribution,
    scope.sleep_owner_day_rule, scope.sleep_interval_clipping,
  ];
  const rows = request.metrics.flatMap(metric => {
    const details = [
      metric.category, metric.display_name, metric.key, metric.canonical_key,
      metric.primary_value, metric.unit, metric.days_counted, metric.rule,
    ];
    return [{ name: 'primary', value: metric.primary_value }, ...metric.statistics]
      .map(({ name, value }) => [...common, ...details, name, value, metric.notes ?? '', ...authority]
        .map(field => typeof field === 'string' && /[",\r\n]/u.test(field)
          ? '"' + field.replaceAll('"', '""') + '"' : field).join(','));
  });
  return encodeUtf8([csvHeader, ...rows, ''].join('\n'))!;
}

function rangeTitle(periodId: string): string {
  return `Range Health Summary — ${periodId}`;
}

function rangeFrontmatter(request: RangeRequest, periodLines: readonly string[], quoteUnits: boolean): string[] {
  const days = request.sourceDates.length;
  return [
    '---',
    'schema: healthmd.rollup_summary',
    'schema_version: 11',
    'type: health_rollup',
    'rollup_period: range',
    ...periodLines,
    `start_date: ${request.start}`,
    `end_date: ${request.end}`,
    `calendar_timezone: ${request.calendar}`,
    `days_expected: ${request.expectedDays}`,
    `days_counted: ${days}`,
    `coverage_percent: ${rangeDisplay(request.coverage)}`,
    'source_schema: healthmd.health_data',
    'source_schema_version: 11',
    `rollup_rules_version: ${request.rulesVersion}`,
    `generated_at: ${request.generatedAt}`,
    'schema_profile: apple-rollup-v11',
    'source_schema_profile: apple-v11',
    'time_context:',
    `  calendar_timezone: ${request.calendar}`,
    `  timestamp_timezone: ${scope.timestamp_timezone}`,
    `  sleep_day_attribution: ${scope.sleep_day_attribution}`,
    `  sleep_owner_day_rule: ${scope.sleep_owner_day_rule}`,
    `  sleep_interval_clipping: ${scope.sleep_interval_clipping}`,
    'source_dates:',
    ...request.sourceDates.map(date => `  - ${date}`),
    ...rangeUnits(request, quoteUnits),
  ];
}

function renderMarkdown(request: RangeRequest, periodId: string): Uint8Array {
  const days = request.sourceDates.length;
  // The range renderer always includes its own frontmatter and fixed English notes.
  const lines = [
    ...rangeFrontmatter(request, [`period_id: ${periodId}`], false),
    '---',
    '',
    `# ${rangeTitle(periodId)}`,
    '',
    `Generated from ${days} HealthKit daily aggregate snapshot${days === 1 ? '' : 's'} in this range period.`,
    '',
    '## Coverage',
    '',
    `- **Period:** ${request.start} → ${request.end}`,
    `- **Days counted:** ${days} / ${request.expectedDays} (${rangeDisplay(request.coverage)}%)`,
    `- **Missing days:** ${request.expectedDays - days}`,
    '- **Rule source:** `_healthmd_data_dictionary.json` schema v8',
    `- **Source dates:** ${request.sourceDates.join(', ')}`,
    '',
    ...categoryMetrics(request).flatMap(([category, metrics]) => [
      `## ${category}`, '',
      '| Metric | Key | Value | Unit | Days | Rule |',
      '|---|---:|---:|---|---:|---|',
      ...metrics.map(metric => `| ${tableCell(metric.display_name)} | \`${metric.key}\` | ${tableCell(metric.primary_value)} | ${tableCell(metric.unit)} | ${metric.days_counted}/${request.expectedDays} | ${metric.rule} |`),
      '', '<details>', `<summary>${category} statistics</summary>`, '',
      '| Key | Statistic | Value |', '|---|---:|---:|',
      ...metrics.flatMap(metric => metric.statistics.map(({ name, value }) => `| \`${metric.key}\` | ${name} | ${tableCell(value)} |`)),
      '', '</details>', '',
    ]),
    '## Roll-up notes',
    '',
    '- Missing daily values are ignored and reported through the days-counted columns.',
    '- Daily averages divide by days with data, not by calendar days.',
    '- Weighted workout metrics use daily workout duration when available, then fall back to unweighted daily values.',
    '- Summary files are derived artifacts and can be regenerated from HealthKit daily aggregates plus the data dictionary.',
    '',
  ];
  return encodeUtf8(lines.join('\n'))!;
}

function categoryMetrics(request: RangeRequest) {
  const categories = new Map<string, RangeMetric[]>();
  for (const metric of request.metrics) {
    const values = categories.get(metric.category);
    if (values === undefined) categories.set(metric.category, [metric]);
    else values.push(metric);
  }
  return [...categories];
}

function tableCell(value: string): string {
  return value.replace(/\r\n?/gu, '\n').replace(/[\n<>|\p{Cc}]/gu, char =>
    char === '\n' ? '<br>' : char === '<' ? '&lt;' : char === '>' ? '&gt;' :
      char === '|' ? '\\|' : '\\u' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
}

function rangeUnits(request: RangeRequest, quote: boolean): string[] {
  const units = metricsByKey(request).filter(metric => metric.unit !== '');
  return units.length === 0 ? [] : ['units:', ...units.map(metric =>
    `  ${metric.key}: ${quote ? JSON.stringify(metric.unit) : metric.unit}`)];
}

function yamlString(value: string): string {
  return '"' + value.replace(/["\\\p{Cc}]/gu, char => {
    if (char === '"' || char === '\\' || '\b\t\n\f\r'.includes(char)) return JSON.stringify(char).slice(1, -1);
    return '\\u' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
  }) + '"';
}

function metricsByKey(request: RangeRequest) {
  return [...request.metrics].sort((left, right) => left.key < right.key ? -1 : left.key === right.key ? 0 : 1);
}

function renderBases(request: RangeRequest, periodId: string): Uint8Array {
  const title = rangeTitle(periodId);
  const lines = [
    ...rangeFrontmatter(request, [`period_id: ${yamlString(periodId)}`, `title: ${yamlString(title)}`], true),
    'rollup_metrics:',
    ...metricsByKey(request).flatMap(metric => [
      `  ${metric.key}:`,
      `    value: ${yamlString(metric.primary_value)}`,
      `    unit: ${yamlString(metric.unit)}`,
      `    category: ${yamlString(metric.category)}`,
      `    display_name: ${yamlString(metric.display_name)}`,
      `    canonical_key: ${metric.canonical_key}`,
      `    rule: ${metric.rule}`,
      `    days_counted: ${metric.days_counted}`,
      '    statistics:',
      ...metric.statistics.map(({ name, value }) => `      ${name}: ${yamlString(value)}`),
      ...(metric.notes === undefined ? [] : [`    notes: ${yamlString(metric.notes)}`]),
    ]),
    '---',
    '',
    `# ${title}`,
    '',
    'Structured roll-up summary for Obsidian Bases. Query `rollup_metrics` and top-level period fields from the YAML frontmatter.',
    '',
  ];
  return encodeUtf8(lines.join('\n'))!;
}

async function digest(sha256: Sha256, chunks: readonly Uint8Array[], checkpoint?: () => void): Promise<string> {
  checkpoint?.();
  let value: unknown;
  try {
    value = await sha256(chunks);
  } catch {
    // Omit capability diagnostics from this comparison boundary.
  }
  checkpoint?.();
  if (typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/u.test(value)) return value;
  throw new AppleV11SleepRangeJsonPlanFailure('hash_unavailable');
}

function planHeader(request: ArtifactIdentity) {
  return {
    schema: 'healthmd.artifact_plan',
    artifact_plan_version: 2,
    request_id: request.requestId,
    session_id: request.sessionId,
    profile: scope.profile,
  } as const;
}

async function identifyArtifact<Kind extends Format>(
  request: ArtifactIdentity,
  sha256: Sha256,
  format: Kind,
  relativePath: string,
  artifactBytes: Uint8Array,
  checkpoint?: () => void,
): Promise<{ readonly item: Artifact<Kind>; readonly artifactBytes: Uint8Array }> {
  const mediaType = formats[format].mediaType;
  const contentDigest = await digest(sha256, [new Uint8Array(artifactBytes)], checkpoint);
  const fields = [new Uint8Array(request.requestIdBytes), new Uint8Array(request.sessionIdBytes),
    ...[scope.profile, relativePath, mediaType, scope.write_mode, contentDigest].map(value => encodeUtf8(value)!)];
  const preimage = [encodeUtf8('healthmd.artifact_id.v1\0')!];
  for (const field of fields) {
    const length = new Uint8Array(8);
    new DataView(length.buffer).setUint32(4, field.length, false);
    preimage.push(length, field);
  }
  const artifactId = await digest(sha256, preimage, checkpoint);
  return {
    item: {
      artifact_id: artifactId, relative_path: relativePath, media_type: mediaType,
      write_mode: scope.write_mode, byte_count: artifactBytes.length, sha256: contentDigest,
    },
    artifactBytes,
  };
}

async function rangeArtifact<Kind extends Format>(
  request: RangeRequest,
  sha256: Sha256,
  format: Kind,
  render: (request: RangeRequest, periodId: string) => Uint8Array,
  checkpoint?: () => void,
) {
  checkpoint?.();
  const periodId = `${request.start}_to_${request.end}`;
  const organized = request.output.organizeIntoFolders;
  const folder = organized ? nativeRangeFormats.find(([, kind]) => kind === format)![2] : '';
  const suffix = organized && format === 'bases' ? '.md' : formats[format].suffix;
  const path = [request.baseDirectory, request.rollupDirectory, folder, 'Range', periodId + suffix]
    .filter(Boolean).join('/');
  if (!validRangePath(path)) invalid();
  return identifyArtifact(request, sha256, format, path, render(request, periodId), checkpoint);
}

async function planRange<Kind extends Format>(
  input: Uint8Array,
  sha256: Sha256,
  format: Kind,
  render: (request: RangeRequest, periodId: string) => Uint8Array,
): Promise<{ readonly plan: Plan<Kind>; readonly artifactBytes: Uint8Array }> {
  const request = await readRequest(input, formats[format].schema);
  const { item, artifactBytes } = await rangeArtifact(request, sha256, format, render);
  return {
    plan: { ...planHeader(request), items: [item], total_byte_count: item.byte_count },
    artifactBytes,
  };
}

/** Return one read-only JSON artifact comparison. Native code owns settings and all authority. */
export function planAppleV11SleepRangeJson(
  input: Uint8Array, sha256: Sha256,
): Promise<{ readonly plan: Plan<'json'>; readonly artifactBytes: Uint8Array }> {
  return planRange(input, sha256, 'json', renderJson);
}

/** Return the separately framed, read-only CSV projection of the same closed native range. */
export function planAppleV11SleepRangeCsv(
  input: Uint8Array, sha256: Sha256,
): Promise<{ readonly plan: Plan<'csv'>; readonly artifactBytes: Uint8Array }> {
  return planRange(input, sha256, 'csv', renderCsv);
}

/** Return the separately framed Markdown projection of the closed native range. */
export function planAppleV11SleepRangeMarkdown(
  input: Uint8Array, sha256: Sha256,
): Promise<{ readonly plan: Plan<'md'>; readonly artifactBytes: Uint8Array }> {
  return planRange(input, sha256, 'md', renderMarkdown);
}

/** Return the separately framed Obsidian Bases projection of the closed native range. */
export function planAppleV11SleepRangeBases(
  input: Uint8Array, sha256: Sha256,
): Promise<{ readonly plan: Plan<'bases'>; readonly artifactBytes: Uint8Array }> {
  return planRange(input, sha256, 'bases', renderBases);
}

async function readDailyRequest(
  input: Uint8Array, schema: string, additionalFields = 0, frameScope: FrameScope = dailyScope,
) {
  const frame = await readFrame(input, schema, frameScope, 4 + additionalFields);
  return {
    frame,
    identity: readIdentity(frame),
    owner: civil(frame.get('owner_date')).text,
    sleepHours: sleepHoursFromFrame(frame.get('sleep_total_hours_bits')),
  };
}

function readDisplayValue(display: JsonValue | undefined, hours: number | null): string | null {
  if (hours === null) {
    if (display?.kind !== 'null') invalid();
    return null;
  }
  const value = text(display);
  if (value !== String(hours)) invalid();
  return value;
}

function readDailyDisplayValue(request: Awaited<ReturnType<typeof readDailyRequest>>): string | null {
  return readDisplayValue(request.frame.get('display_value'), request.sleepHours);
}

function dailyPath(owner: string, format: Format): string {
  return `${dailyScope.base_directory}/${owner}${formats[format].suffix}`;
}

async function planDailyArtifact<Kind extends Format>(
  request: Awaited<ReturnType<typeof readDailyRequest>>, sha256: Sha256, format: Kind, bytes: Uint8Array,
): Promise<{ readonly plan: Plan<Kind>; readonly artifactBytes: Uint8Array }> {
  const { item, artifactBytes } = await identifyArtifact(request.identity, sha256, format, dailyPath(request.owner, format), bytes);
  return { plan: { ...planHeader(request.identity), items: [item], total_byte_count: item.byte_count }, artifactBytes };
}

/** Compare one owner day from the closed v11 native JSON fallback. */
export async function planAppleV11SleepDailyJson(
  input: Uint8Array, sha256: Sha256,
): Promise<{ readonly plan: Plan<'json'>; readonly artifactBytes: Uint8Array }> {
  const request = await readDailyRequest(input, dailyJsonSchema);
  return planDailyArtifact(request, sha256, 'json', renderDailyJson(request.owner, request.sleepHours));
}

/** Compare one owner day from the closed v11 native CSV fallback. */
export async function planAppleV11SleepDailyCsv(
  input: Uint8Array, sha256: Sha256,
): Promise<{ readonly plan: Plan<'csv'>; readonly artifactBytes: Uint8Array }> {
  const request = await readDailyRequest(input, dailyCsvSchema, 1);
  return planDailyArtifact(request, sha256, 'csv', renderDailyCsv(request.owner, readDailyDisplayValue(request)));
}

/** Compare one owner day from the closed metadata-off v11 Markdown fallback. */
export async function planAppleV11SleepDailyMarkdown(
  input: Uint8Array, sha256: Sha256,
): Promise<{ readonly plan: Plan<'md'>; readonly artifactBytes: Uint8Array }> {
  const request = await readDailyRequest(input, dailyMarkdownSchema, 1, dailyMarkdownScope);
  const bytes = renderDailyMarkdown(request.owner, request.sleepHours, readDailyDisplayValue(request));
  return planDailyArtifact(request, sha256, 'md', bytes);
}

/** Compare one owner day from the closed v11 native Bases frontmatter fallback. */
export async function planAppleV11SleepDailyBases(
  input: Uint8Array, sha256: Sha256,
): Promise<{ readonly plan: Plan<'bases'>; readonly artifactBytes: Uint8Array }> {
  const request = await readDailyRequest(input, dailyBasesSchema, 1, dailyBasesScope);
  return planDailyArtifact(request, sha256, 'bases', renderDailyBases(request.owner, readDailyDisplayValue(request)));
}

function cancellationCheckpoint(cancellation: CancellationProbe): () => void {
  return () => {
    if (cancellation.isCancelled()) throw new AppleV11SleepRangeCombinedCancellation();
  };
}

type ArtifactResult<Kind extends Format> = Awaited<ReturnType<typeof identifyArtifact<Kind>>>;

function artifactGroup(
  csv: ArtifactResult<'csv'>, json: ArtifactResult<'json'>, markdown: ArtifactResult<'md'>, bases: ArtifactResult<'bases'>,
): { readonly items: GroupItems; readonly artifactBytes: GroupBytes } {
  return {
    items: [csv.item, json.item, markdown.item, bases.item],
    artifactBytes: [csv.artifactBytes, json.artifactBytes, markdown.artifactBytes, bases.artifactBytes],
  };
}

async function rangeGroup(request: RangeRequest, sha256: Sha256, checkpoint: () => void) {
  const csv = await rangeArtifact(request, sha256, 'csv', renderCsv, checkpoint);
  const json = await rangeArtifact(request, sha256, 'json', renderJson, checkpoint);
  const markdown = await rangeArtifact(request, sha256, 'md', renderMarkdown, checkpoint);
  const bases = await rangeArtifact(request, sha256, 'bases', renderBases, checkpoint);
  return artifactGroup(csv, json, markdown, bases);
}

async function dailyGroup(identity: ArtifactIdentity, day: DailyOwner, sha256: Sha256, checkpoint: () => void) {
  const artifact = <Kind extends Format>(format: Kind, render: () => Uint8Array) => {
    checkpoint();
    return identifyArtifact(identity, sha256, format, dailyPath(day.owner, format), render(), checkpoint);
  };
  const csv = await artifact('csv', () => renderDailyCsv(day.owner, day.displayValue));
  const json = await artifact('json', () => renderDailyJson(day.owner, day.sleepHours));
  const markdown = await artifact('md', () => renderDailyMarkdown(day.owner, day.sleepHours, day.displayValue));
  const bases = await artifact('bases', () => renderDailyBases(day.owner, day.displayValue));
  return artifactGroup(csv, json, markdown, bases);
}

/** Return the selected native range formats in canonical order after both hashes for each artifact. */
export async function planAppleV11SleepRangeCombined(
  input: Uint8Array,
  sha256: Sha256,
  cancellation: CancellationProbe,
): Promise<{
  readonly plan: CombinedPlan;
  readonly artifactBytes: readonly Uint8Array[];
}> {
  const checkpoint = cancellationCheckpoint(cancellation);
  checkpoint();
  const request = await readRequest(input, combinedSchema);
  const renderers = { csv: renderCsv, json: renderJson, md: renderMarkdown, bases: renderBases };
  const items: Artifact<Format>[] = [];
  const artifactBytes: Uint8Array[] = [];
  for (const format of request.output.formats) {
    const artifact = await rangeArtifact(request, sha256, format, renderers[format], checkpoint);
    items.push(artifact.item);
    artifactBytes.push(artifact.artifactBytes);
  }
  checkpoint();
  return {
    plan: { ...planHeader(request), items, total_byte_count: items.reduce((sum, item) => sum + item.byte_count, 0) },
    artifactBytes,
  };
}

/** Compare the original native order: two daily groups, then four range artifacts. */
export async function planAppleV11SleepFull(
  input: Uint8Array, sha256: Sha256, cancellation: CancellationProbe,
): Promise<{
  readonly plan: FullPlan;
  readonly artifactBytes: readonly [...GroupBytes, ...GroupBytes, ...GroupBytes];
}> {
  const checkpoint = cancellationCheckpoint(cancellation);
  checkpoint();
  const request = await readRequest(input, fullPlanSchema);
  const populated = await dailyGroup(request, request.owners[0]!, sha256, checkpoint);
  const empty = await dailyGroup(request, request.owners[1]!, sha256, checkpoint);
  const range = await rangeGroup(request, sha256, checkpoint);
  checkpoint();
  const items = [...populated.items, ...empty.items, ...range.items] as const;
  return {
    plan: { ...planHeader(request), items, total_byte_count: items.reduce((sum, item) => sum + item.byte_count, 0) },
    artifactBytes: [...populated.artifactBytes, ...empty.artifactBytes, ...range.artifactBytes],
  };
}
