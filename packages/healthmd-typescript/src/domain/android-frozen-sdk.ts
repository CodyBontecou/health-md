// Operation-scoped translation of healthmd-core/src/semantic.rs: Android frozen-v4
// post-capture SDK facts. Native SDK aggregates are never reconstructed from samples.
// Registry ownership, public wire grammar, persisted authority and all OS I/O remain unchanged.
import type { ExactNumber, JsonValue } from '../encoding/types.js';
import type { AndroidFrozenSdkDependencies, AndroidFrozenSdkSemanticSession } from './android-frozen-sdk.types.js';
import type { CancellationProbe } from '../operations/android-frozen-daily-shadow.types.js';
import { inventories } from '../generated/registry.js';
import { shadowDomainPolicy } from '../generated/shadow-domain-policy.js';
const messages = {
  semantic_config_too_large: 'semantic configuration exceeds the size limit',
  invalid_semantic_config: 'semantic configuration is invalid',
  semantic_batch_too_large: 'semantic batch exceeds the size limit',
  invalid_semantic_batch: 'semantic batch is invalid',
  semantic_limit_exceeded: 'semantic session exceeds a limit',
  semantic_sequence_invalid: 'semantic input sequence is invalid',
  semantic_session_terminal: 'semantic session is terminal',
  unsupported_semantic_operation: 'semantic operation is unsupported for the profile',
  invalid_registry: 'metric registry is invalid',
  host_scope_unsupported: 'shadow operation is unsupported'
} as const;
type Code = keyof typeof messages;
export class SemanticFailure extends Error {
  readonly code: Code;
  constructor(code: Code) {
    super(messages[code]);
    this.name = 'SemanticFailure';
    this.code = code;
  }
}
function fail(code: Code): never {
  throw new SemanticFailure(code);
}
class ShapeFailure extends Error {}
function shape(): never {
  throw new ShapeFailure();
}
const nil: JsonValue = {
  kind: 'null'
};
const string = (value: string): JsonValue => ({
  kind: 'string',
  value
});
const numeric = (value: number | bigint): JsonValue => ({
  kind: 'number',
  lexeme: String(value)
});
const boolean = (value: boolean): JsonValue => ({
  kind: 'boolean',
  value
});
const array = (items: readonly JsonValue[]): JsonValue => ({
  kind: 'array',
  items
});
function object(values: Record<string, JsonValue>): JsonValue {
  return {
    kind: 'object',
    entries: Object.entries(values).map(([key, value]) => ({
      key,
      value
    }))
  };
}
function struct(value: JsonValue, keys: readonly string[], required: readonly string[] = keys): Map<string, JsonValue> {
  if (value.kind !== 'object') return shape();
  const fields = new Map<string, JsonValue>();
  for (const entry of value.entries) {
    if (!keys.includes(entry.key) || fields.has(entry.key)) shape();
    fields.set(entry.key, entry.value);
  }
  for (const key of required) if (!fields.has(key)) shape();
  return fields;
}
function str(value: JsonValue | undefined): string {
  if (value?.kind !== 'string') return shape();
  return value.value;
}
function flag(value: JsonValue | undefined): boolean {
  if (value?.kind !== 'boolean') return shape();
  return value.value;
}
function list(value: JsonValue | undefined): readonly JsonValue[] {
  if (value?.kind !== 'array') return shape();
  return value.items;
}
function strings(value: JsonValue | undefined): string[] {
  return list(value).map(str);
}
function uint(value: JsonValue | undefined, maximum = 0xffff_ffff): number {
  if (value?.kind !== 'number' || !/^(?:0|[1-9][0-9]*)$/.test(value.lexeme)) return shape();
  const number = Number(value.lexeme);
  if (!Number.isSafeInteger(number) || number > maximum) return shape();
  return number;
}
function signed32(value: JsonValue | undefined): number {
  if (value?.kind !== 'number' || !/^(?:0|-?[1-9][0-9]*)$/.test(value.lexeme)) return shape();
  const number = Number(value.lexeme);
  if (!Number.isInteger(number) || number < -2147483648 || number > 2147483647) return shape();
  return number;
}
function member(value: JsonValue | undefined, choices: readonly string[]): string {
  const result = str(value);
  if (!choices.includes(result)) shape();
  return result;
}
const nullable = (value: JsonValue | undefined): JsonValue | undefined => value?.kind === 'null' ? undefined : value;
const profileNames = ['apple_health_data_v7', 'apple_health_data_v8', 'android_frozen_v4', 'android_analytical_v5', 'apple_health_data_v11', 'android_sleep_v6'];
const aggregations = ['pass_through', 'sum', 'average', 'minimum', 'maximum', 'latest', 'count', 'duration_sum', 'weighted_average', 'union', 'histogram', 'time_of_day'];
const kinds = ['observation', 'sdk_aggregate', 'workout', 'state_of_mind', 'category', 'extension_ref'];
const L = shadowDomainPolicy.limits;
const timeZones = new Set<string>(shadowDomainPolicy.accepted_time_zone_labels);
interface Config {
  session: string;
  profile: string;
  version: number;
  model: number;
  registryVersion: number;
  hash: string;
  revision: number;
  zone: string;
  selected: string[];
  disabled: string[];
  retainExtensions: boolean;
  periods: string[];
  range?: {
    start: string;
    end: string;
  };
}
interface RawBinding {
  status: string;
  selection_id?: string;
  source_aggregation?: string;
}
interface RawOutput {
  key: string;
  selection_id?: string;
  selection_ids?: readonly string[];
  unit?: string;
  daily_aggregation?: string;
  rollup?: string;
}
interface RawDocument {
  registry_version: number;
  metrics: readonly {
    semantic_id: string;
    apple: RawBinding;
    android: RawBinding;
  }[];
  profiles: readonly {
    id: string;
    outputs: readonly RawOutput[];
  }[];
}
interface Output {
  ids: Set<string>;
  unit: string;
  aggregation: string;
  ordinal: number;
}
interface ProfileIndex {
  semantic: Map<string, string>;
  selections: Set<string>;
  outputs: Map<string, Output>;
}
const documents = inventories as unknown as readonly {
  sha256: string;
  document: RawDocument;
}[];
function readConfig(value: JsonValue): Config {
  const names = ['schema', 'semantic_input_version', 'canonical_model_version', 'registry_version', 'registry_sha256', 'profile_revision', 'session_id', 'profile', 'calendar_time_zone', 'selected_selection_ids', 'disabled_output_keys', 'retain_platform_extensions', 'rollup_periods', 'rollup_range'];
  const fields = struct(value, names, names.filter(key => key !== 'rollup_range'));
  if (str(fields.get('schema')) !== 'healthmd.semantic_session_config') fail('invalid_semantic_config');
  const rangeValue = nullable(fields.get('rollup_range'));
  let range: {
    start: string;
    end: string;
  } | undefined;
  if (rangeValue) {
    const row = struct(rangeValue, ['start_date', 'end_date']);
    range = {
      start: str(row.get('start_date')),
      end: str(row.get('end_date'))
    };
  }
  return {
    session: str(fields.get('session_id')),
    profile: member(fields.get('profile'), profileNames),
    version: uint(fields.get('semantic_input_version')),
    model: uint(fields.get('canonical_model_version')),
    registryVersion: uint(fields.get('registry_version')),
    hash: str(fields.get('registry_sha256')),
    revision: uint(fields.get('profile_revision')),
    zone: str(fields.get('calendar_time_zone')),
    selected: strings(fields.get('selected_selection_ids')),
    disabled: strings(fields.get('disabled_output_keys')),
    retainExtensions: flag(fields.get('retain_platform_extensions')),
    periods: list(fields.get('rollup_periods')).map(v => member(v, ['iso_week', 'calendar_month', 'calendar_year', 'range'])),
    ...(range ? {
      range
    } : {})
  };
}
function identifier(value: string, maximum = 128): boolean {
  return value.length > 0 && value.length <= maximum && /^[A-Za-z0-9._:/@-]+$/.test(value);
}
function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}
function utf8Length(value: string, deps: AndroidFrozenSdkDependencies): number {
  const bytes = deps.scalars.encodeUtf8(value);
  if (!bytes) fail('invalid_semantic_batch');
  return bytes.length;
}
function civilDate(value: string): string {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) fail('invalid_semantic_batch');
  const year = Number(value.slice(0, 4)),
    month = Number(value.slice(5, 7)),
    day = Number(value.slice(8, 10));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || year > 9998 || month < 1 || month > 12 || day < 1 || day > days[month - 1]!) fail('invalid_semantic_batch');
  return value;
}
function civilDayIndex(value: string): number {
  civilDate(value);
  const year = Number(value.slice(0, 4)),
    month = Number(value.slice(5, 7)),
    day = Number(value.slice(8, 10));
  const y = year - 1,
    leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) + lengths.slice(0, month - 1).reduce((a, b) => a + b, 0) + day;
}
function inferredUnit(key: string): string {
  if (key === 'steps' || key.endsWith('_count') || ['flights_climbed', 'wheelchair_pushes', 'swimming_strokes'].includes(key)) return 'count';
  const fixed: Record<string, string> = {
    weight_kg: 'kg',
    height_m: 'm',
    walking_speed: 'm/s',
    running_speed: 'm/s',
    steps_cadence: 'spm',
    steps_cadence_max: 'spm',
    vo2_max: 'mL/kg/min'
  };
  if (fixed[key]) return fixed[key];
  if (key.includes('blood_oxygen') || key.endsWith('_percent')) return 'percent';
  for (const [suffix, unit] of [['_km', 'km'], ['_hours', 'hours'], ['_minutes', 'minutes'], ['_kg', 'kg'], ['_mg', 'mg'], ['_ug', 'µg'], ['_mcg', 'µg'], ['_g', 'g']] as const) if (key.endsWith(suffix)) return unit;
  if (key.endsWith('_l')) return 'L';
  if (key.includes('temperature')) return '°C';
  return '';
}
function inferredAggregation(key: string, ids: Set<string>, source: Map<string, string>): string {
  if (['sleep_bedtime', 'sleep_wake', 'vo2_max_measurement_method', 'menstrual_flow', 'cervical_mucus', 'cervical_mucus_appearance', 'cervical_mucus_sensation', 'ovulation_test', 'intermenstrual_bleeding', 'sexual_activity', 'protection_used'].includes(key)) return 'latest';
  if (key.endsWith('_min') || key === 'workout_min_heart_rate') return 'minimum';
  if (key.endsWith('_max') || key === 'workout_max_heart_rate' || key === 'workout_max_power') return 'maximum';
  if (key.startsWith('workout_avg_') || ['workout_running_cadence', 'workout_cycling_cadence'].includes(key)) return 'weighted_average';
  if (key === 'workouts') return 'list';
  if (['workout_calories', 'workout_distance_km'].includes(key)) return 'sum';
  if (key.endsWith('_count') || ['workout_count', 'planned_workout_count', 'medical_resource_count'].includes(key)) return 'count';
  if (key.includes('sleep_') && key.endsWith('_hours') || ['workout_minutes', 'menstruation_period_days', 'menstruation_period_hours'].includes(key)) return 'duration_sum';
  for (const id of [...ids].sort()) if (source.has(id)) return source.get(id)!;
  return 'latest';
}
function profileIndex(config: Config): ProfileIndex {
  const inventory = documents.find(item => item.sha256 === config.hash);
  if (!inventory) fail('invalid_semantic_config');
  const doc = inventory.document;
  const raw = doc.profiles.find(profile => profile.id === config.profile);
  if (!raw) fail('invalid_semantic_config');
  const platform = config.profile.startsWith('apple_') ? 'apple' : 'android';
  const semantic = new Map<string, string>(),
    selections = new Set<string>(),
    source = new Map<string, string>();
  for (const metric of doc.metrics) {
    const binding = metric[platform];
    if (binding.status === 'backed') {
      if (!binding.selection_id) fail('invalid_registry');
      selections.add(binding.selection_id);
      semantic.set(metric.semantic_id, binding.selection_id);
      if (binding.source_aggregation) source.set(binding.selection_id, binding.source_aggregation);
    }
  }
  const outputs = new Map<string, Output>();
  for (const [ordinal, row] of raw.outputs.entries()) {
    const ids = new Set(row.selection_ids ?? []);
    if (row.selection_id) ids.add(row.selection_id);
    const unit = row.unit || inferredUnit(row.key),
      aggregation = row.daily_aggregation || inferredAggregation(row.key, ids, source);
    outputs.set(row.key, {
      ids,
      unit,
      aggregation,
      ordinal
    });
  }
  return {
    semantic,
    selections,
    outputs
  };
}
type SdkProfile = 'android_frozen_v4' | 'android_analytical_v5' | 'android_sleep_v6' | 'apple_health_data_v8';

function validateConfig(config: Config, deps: AndroidFrozenSdkDependencies, profile: SdkProfile): ProfileIndex {
  const successor = ['apple_health_data_v11', 'android_sleep_v6'].includes(config.profile);
  const inventory = documents.find(item => item.sha256 === config.hash);
  const historical = documents[0]?.sha256 === config.hash;
  const current = documents[1]?.sha256 === config.hash;
  const compatible = historical ? ['apple_health_data_v7', 'android_frozen_v4', 'android_analytical_v5'].includes(config.profile) : current ? ['apple_health_data_v8', 'android_frozen_v4', 'android_analytical_v5'].includes(config.profile) : successor;
  const semanticRevision = config.revision === 1 || config.revision === 2 && ['apple_health_data_v8', 'apple_health_data_v11'].includes(config.profile);
  if (!inventory || !compatible || inventory.document.registry_version !== config.registryVersion || (successor ? config.registryVersion !== 2 && config.registryVersion !== 3 : config.registryVersion !== 1) || config.version !== (successor ? 2 : 1) || config.model !== (successor ? 2 : 1) || !semanticRevision || !identifier(config.session) || utf8Length(config.zone, deps) > 64 || !timeZones.has(config.zone) || config.selected.length > L.semantic_selection_ids || config.disabled.length > L.semantic_selection_ids || config.selected.some(id => !identifier(id)) || config.disabled.some(id => !identifier(id)) || !unique(config.selected) || !unique(config.disabled) || !unique(config.periods)) fail('invalid_semantic_config');
  const containsRange = config.periods.includes('range');
  if (containsRange !== Boolean(config.range) || containsRange && (config.periods.length !== 1 || config.revision !== 2 || !config.profile.startsWith('apple_'))) fail('invalid_semantic_config');
  if (config.profile === 'apple_health_data_v11' && config.periods.length > 0 && !containsRange) fail('unsupported_semantic_operation');
  if (!containsRange && config.revision !== 1) fail('invalid_semantic_config');
  if (config.range) {
    const start = civilDayIndex(config.range.start),
      end = civilDayIndex(config.range.end);
    if (start > end || end - start + 1 > L.semantic_session_owner_dates) fail('invalid_semantic_config');
  }
  const index = profileIndex(config);
  if (config.selected.some(id => !index.selections.has(id)) || config.disabled.some(key => !index.outputs.has(key))) fail('invalid_semantic_config');
  if (!config.profile.startsWith('apple_') && config.periods.length > 0) fail('unsupported_semantic_operation');
  if (config.profile !== profile) fail('host_scope_unsupported');
  if (profile === 'android_analytical_v5' &&
      (config.zone !== 'UTC' || config.revision !== 1 || config.disabled.length !== 0 ||
        config.retainExtensions || config.periods.length !== 0)) fail('host_scope_unsupported');
  if (profile === 'android_sleep_v6' &&
      (config.hash !== '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78' ||
        config.registryVersion !== 2 || config.retainExtensions)) fail('host_scope_unsupported');
  if (profile === 'apple_health_data_v8' &&
      (config.zone !== 'UTC' || config.revision !== 1 || config.selected.length !== 1 ||
        config.selected[0] !== 'steps' || config.disabled.length !== 0 ||
        config.retainExtensions || config.periods.length !== 0)) fail('host_scope_unsupported');
  return index;
}
interface Value {
  ast: JsonValue;
  tag: string;
  number?: ExactNumber;
  unit?: string;
  text?: string;
  items?: string[];
}
interface Timestamp {
  ast: JsonValue;
  seconds: string;
  nanos: number;
  source: number | null;
  calendar: number;
}
interface Extension {
  ast: JsonValue;
  namespace: string;
  version: number;
  token: string;
  ids: string[];
}
interface RecordFact {
  ast: JsonValue;
  id: string;
  ordinal: string;
  date: string;
  semantic: string;
  ids: string[];
  attribution: string;
  kind: string;
  output: string | null;
  aggregation: string;
  start: Timestamp | null;
  end: Timestamp | null;
  value: Value | null;
  weight: ExactNumber | null;
  attributes: Map<string, Value>;
  extensions: Extension[];
}
interface Batch {
  schema: string;
  version: number;
  session: string;
  index: number;
  final: boolean;
  dates: string[];
  records: RecordFact[];
}
function exactNumber(value: JsonValue): ExactNumber {
  if (value.kind !== 'object') return shape();
  const representation = value.entries.find(entry => entry.key === 'representation')?.value;
  const tag = member(representation, ['binary64', 'signed_integer', 'unsigned_integer']);
  const fields = struct(value, ['representation', tag === 'binary64' ? 'bits' : 'decimal']);
  if (tag === 'binary64') return {
    representation: tag,
    bits: str(fields.get('bits'))
  };
  const decimal = str(fields.get('decimal'));
  return tag === 'signed_integer' ? {
    representation: tag,
    decimal
  } : {
    representation: 'unsigned_integer',
    decimal
  };
}
function numberAst(value: ExactNumber): JsonValue {
  return value.representation === 'binary64' ? object({
    representation: string(value.representation),
    bits: string(value.bits)
  }) : object({
    representation: string(value.representation),
    decimal: string(value.decimal)
  });
}
function typedValue(value: JsonValue): Value {
  if (value.kind !== 'object') return shape();
  const tag = member(value.entries.find(entry => entry.key === 'value_type')?.value, ['number', 'text', 'boolean', 'text_list']);
  const names = tag === 'number' ? ['value_type', 'number', 'unit'] : ['value_type', tag === 'text' ? 'text' : tag === 'boolean' ? 'boolean' : 'items'];
  const fields = struct(value, names);
  if (tag === 'number') {
    const n = exactNumber(fields.get('number')!);
    const unit = struct(fields.get('unit')!, ['id']);
    const id = str(unit.get('id'));
    return {
      tag,
      number: n,
      unit: id,
      ast: object({
        value_type: string(tag),
        number: numberAst(n),
        unit: object({
          id: string(id)
        })
      })
    };
  }
  if (tag === 'text') {
    const text = str(fields.get('text'));
    return {
      tag,
      text,
      ast: object({
        value_type: string(tag),
        text: string(text)
      })
    };
  }
  if (tag === 'boolean') {
    const v = flag(fields.get('boolean'));
    return {
      tag,
      ast: object({
        value_type: string(tag),
        boolean: boolean(v)
      })
    };
  }
  const items = strings(fields.get('items'));
  return {
    tag,
    items,
    ast: object({
      value_type: string(tag),
      items: array(items.map(string))
    })
  };
}
function timestamp(value: JsonValue): Timestamp {
  const f = struct(value, ['epoch_seconds', 'nanoseconds', 'source_utc_offset_seconds', 'calendar_utc_offset_seconds'], ['epoch_seconds', 'nanoseconds', 'calendar_utc_offset_seconds']);
  const seconds = str(f.get('epoch_seconds')),
    nanos = uint(f.get('nanoseconds'));
  const source = nullable(f.get('source_utc_offset_seconds')) ? signed32(f.get('source_utc_offset_seconds')) : null;
  const calendar = signed32(f.get('calendar_utc_offset_seconds'));
  return {
    seconds,
    nanos,
    source,
    calendar,
    ast: object({
      epoch_seconds: string(seconds),
      nanoseconds: numeric(nanos),
      source_utc_offset_seconds: source === null ? nil : numeric(source),
      calendar_utc_offset_seconds: numeric(calendar)
    })
  };
}
function extension(value: JsonValue): Extension {
  const f = struct(value, ['namespace', 'version', 'retention_token', 'selection_ids']);
  const namespace = str(f.get('namespace')),
    version = uint(f.get('version')),
    token = str(f.get('retention_token')),
    ids = strings(f.get('selection_ids'));
  return {
    namespace,
    version,
    token,
    ids,
    ast: object({
      namespace: string(namespace),
      version: numeric(version),
      retention_token: string(token),
      selection_ids: array(ids.map(string))
    })
  };
}
function record(value: JsonValue, deps: AndroidFrozenSdkDependencies): RecordFact {
  const names = ['record_id', 'source_ordinal', 'owner_date', 'semantic_id', 'selection_ids', 'attribution', 'kind', 'output_key', 'aggregation', 'start', 'end', 'value', 'weight', 'attributes', 'extensions'];
  const optionals = ['output_key', 'start', 'end', 'value', 'weight', 'attributes', 'extensions'];
  const f = struct(value, names, names.filter(key => !optionals.includes(key)));
  const id = str(f.get('record_id')),
    ordinal = str(f.get('source_ordinal')),
    date = str(f.get('owner_date')),
    semantic = str(f.get('semantic_id')),
    ids = strings(f.get('selection_ids'));
  const attribution = member(f.get('attribution'), ['direct', 'dependency']),
    kind = member(f.get('kind'), kinds),
    aggregation = member(f.get('aggregation'), aggregations);
  const output = nullable(f.get('output_key')) ? str(f.get('output_key')) : null;
  const start = nullable(f.get('start')) ? timestamp(f.get('start')!) : null,
    end = nullable(f.get('end')) ? timestamp(f.get('end')!) : null;
  const val = nullable(f.get('value')) ? typedValue(f.get('value')!) : null,
    weight = nullable(f.get('weight')) ? exactNumber(f.get('weight')!) : null;
  const attrs = f.get('attributes') ?? object({});
  if (attrs.kind !== 'object') return shape();
  const attributes = new Map<string, Value>();
  for (const pair of attrs.entries) attributes.set(pair.key, typedValue(pair.value));
  const sortedAttributes = new Map([...attributes].sort((a, b) => deps.scalars.compareStrings(a[0], b[0])));
  const extensions = list(f.get('extensions') ?? array([])).map(extension);
  const ast = object({
    record_id: string(id),
    source_ordinal: string(ordinal),
    owner_date: string(date),
    semantic_id: string(semantic),
    selection_ids: array(ids.map(string)),
    attribution: string(attribution),
    kind: string(kind),
    output_key: output === null ? nil : string(output),
    aggregation: string(aggregation),
    start: start?.ast ?? nil,
    end: end?.ast ?? nil,
    value: val?.ast ?? nil,
    weight: weight ? numberAst(weight) : nil,
    attributes: object(Object.fromEntries([...sortedAttributes].map(([key, v]) => [key, v.ast]))),
    extensions: array(extensions.map(v => v.ast))
  });
  return {
    id,
    ordinal,
    date,
    semantic,
    ids,
    attribution,
    kind,
    output,
    aggregation,
    start,
    end,
    value: val,
    weight,
    attributes: sortedAttributes,
    extensions,
    ast
  };
}
function readBatch(value: JsonValue, deps: AndroidFrozenSdkDependencies): Batch {
  const f = struct(value, ['schema', 'semantic_input_version', 'session_id', 'batch_index', 'final_batch', 'owner_dates', 'records']);
  return {
    schema: str(f.get('schema')),
    version: uint(f.get('semantic_input_version')),
    session: str(f.get('session_id')),
    index: uint(f.get('batch_index')),
    final: flag(f.get('final_batch')),
    dates: strings(f.get('owner_dates')),
    records: list(f.get('records')).map(value => record(value, deps))
  };
}
const internalUnits = new Set(['unitless', 'count', 'second', 'minute', 'hour', 'meter', 'kilometer', 'mile', 'meter_per_second', 'kilometer_per_hour', 'mile_per_hour', 'centimeter', 'inch', 'kilogram', 'pound', 'kilogram_per_square_meter', 'gram', 'milligram', 'microgram', 'liter', 'fluid_ounce', 'kilocalorie', 'kilocalorie_per_hour_kilogram', 'beat_per_minute', 'breath_per_minute', 'millisecond', 'ratio_0_1', 'percent_0_100', 'degree_celsius', 'degree_fahrenheit', 'millimeter_hg', 'milligram_per_deciliter', 'international_unit', 'watt', 'revolution_per_minute', 'step_per_minute', 'decibel', 'microsiemens', 'liter_per_minute', 'milliliter_per_kilogram_minute', 'time_of_day_minute']);
function integer128(value: string, signed: boolean, deps: AndroidFrozenSdkDependencies): bigint {
  const result = signed ? deps.scalars.parseI128(value) : deps.scalars.parseU128(value);
  if (result === undefined) fail('invalid_semantic_batch');
  return result;
}
function validateNumber(number: ExactNumber, deps: AndroidFrozenSdkDependencies): void {
  if (number.representation === 'binary64') {
    if (!/^[0-9a-f]{16}$/.test(number.bits) || deps.scalars.binary64FromBits(number.bits) === undefined) fail('invalid_semantic_batch');
  } else integer128(number.decimal, number.representation === 'signed_integer', deps);
}
function numberF64(number: ExactNumber, deps: AndroidFrozenSdkDependencies): number {
  validateNumber(number, deps);
  // This explicit lossy conversion is the incumbent i128/u128-as-f64 operation,
  // used only by normalization/derivation; persisted decimal wrappers stay exact.
  return number.representation === 'binary64' ? deps.scalars.binary64FromBits(number.bits)! : Number(integer128(number.decimal, number.representation === 'signed_integer', deps));
}
function validateValue(value: Value, deps: AndroidFrozenSdkDependencies): void {
  if (value.tag === 'number') {
    validateNumber(value.number!, deps);
    if (!internalUnits.has(value.unit!)) fail('invalid_semantic_batch');
  }
  if (value.tag === 'text' && utf8Length(value.text!, deps) > 8192) fail('semantic_limit_exceeded');
  if (value.tag === 'text_list' && (value.items!.length > 512 || value.items!.some(item => utf8Length(item, deps) > 512) || !unique(value.items!))) fail('semantic_limit_exceeded');
}
const targetUnits: Record<string, string> = {
  unitless: 'unitless',
  'kg/m²': 'kilogram_per_square_meter',
  steps: 'count',
  count: 'count',
  entries: 'count',
  drinks: 'count',
  events: 'count',
  falls: 'count',
  floors: 'count',
  pushes: 'count',
  sessions: 'count',
  strokes: 'count',
  uses: 'count',
  sec: 'second',
  second: 'second',
  seconds: 'second',
  min: 'minute',
  minute: 'minute',
  minutes: 'minute',
  hour: 'hour',
  hours: 'hour',
  m: 'meter',
  km: 'kilometer',
  mi: 'mile',
  'm/s': 'meter_per_second',
  kg: 'kilogram',
  g: 'gram',
  mg: 'milligram',
  'µg': 'microgram',
  mcg: 'microgram',
  L: 'liter',
  l: 'liter',
  kcal: 'kilocalorie',
  'kcal/hr/kg': 'kilocalorie_per_hour_kilogram',
  bpm: 'beat_per_minute',
  'breaths/min': 'breath_per_minute',
  ms: 'millisecond',
  '%': 'percent_0_100',
  percent: 'percent_0_100',
  '°C': 'degree_celsius',
  mmHg: 'millimeter_hg',
  'mg/dL': 'milligram_per_deciliter',
  IU: 'international_unit',
  W: 'watt',
  rpm: 'revolution_per_minute',
  spm: 'step_per_minute',
  cm: 'centimeter',
  dB: 'decibel',
  'µS': 'microsiemens',
  'L/min': 'liter_per_minute',
  'mL/kg/min': 'milliliter_per_kilogram_minute',
  time: 'time_of_day_minute'
};
function binaryValue(number: number, unit: string, deps: AndroidFrozenSdkDependencies): Value {
  const bits = deps.scalars.binary64Bits(number);
  if (bits === undefined) fail('invalid_semantic_batch');
  const n: ExactNumber = {
    representation: 'binary64',
    bits
  };
  return {
    tag: 'number',
    number: n,
    unit,
    ast: object({
      value_type: string('number'),
      number: numberAst(n),
      unit: object({
        id: string(unit)
      })
    })
  };
}
function normalize(value: Value, target: string, deps: AndroidFrozenSdkDependencies): Value {
  if (target === '') return value;
  const expected = targetUnits[target];
  if (value.tag !== 'number') {
    if (expected && expected !== 'unitless') fail('invalid_semantic_batch');
    return value;
  }
  if (!expected) fail('invalid_semantic_batch');
  if (value.unit === expected) return value;
  const source = value.unit!,
    n = numberF64(value.number!, deps);
  if (source === 'degree_fahrenheit' && target === '°C') return binaryValue((n - 32) * (5 / 9), 'degree_celsius', deps);
  const factors: Record<string, number> = {
    'ratio_0_1|%': 100,
    'ratio_0_1|percent': 100,
    'meter|km': 0.001,
    'meter|mi': 0.000621371192237334,
    'centimeter|m': 0.01,
    'inch|m': 0.0254,
    'pound|kg': 0.45359237,
    'fluid_ounce|L': 0.0295735295625,
    'kilometer_per_hour|m/s': 1 / 3.6,
    'mile_per_hour|m/s': 0.44704,
    'second|min': 1 / 60,
    'second|minutes': 1 / 60,
    'second|hours': 1 / 3600
  };
  const factor = factors[source + '|' + target];
  if (factor === undefined) fail('invalid_semantic_batch');
  return binaryValue(n * factor, expected, deps);
}
interface State {
  next: number;
  lastOrdinal: bigint | null;
  lastDate: string | null;
  lastDeclared: string | null;
  dates: Set<string>;
  ids: Set<string>;
  records: RecordFact[];
  filtered: bigint;
  bytes: number;
  terminal: boolean;
}
function cloneState(s: State): State {
  return {
    ...s,
    dates: new Set(s.dates),
    ids: new Set(s.ids),
    records: [...s.records]
  };
}
function validateTimestamp(t: Timestamp, deps: AndroidFrozenSdkDependencies): void {
  if (deps.scalars.parseI64(t.seconds) === undefined || t.nanos > 999999999 || Math.abs(t.calendar) > 64800 || t.source !== null && Math.abs(t.source) > 64800) fail('invalid_semantic_batch');
}
function validateAggregation(actual: string, key: string, expected: string): void {
  if (actual === 'pass_through' || expected === '') return;
  if (['workout_max_heart_rate', 'workout_max_power'].includes(key)) expected = 'maximum';else if (key === 'workout_min_heart_rate') expected = 'minimum';
  const compatible: Record<string, readonly string[]> = {
    sum: ['sum', 'cumulative'],
    average: ['average', 'discreteAvg'],
    minimum: ['minimum', 'discreteMin', 'first_time'],
    maximum: ['maximum', 'discreteMax', 'last_time'],
    latest: ['latest', 'mostRecent', 'category_latest'],
    count: ['count'],
    duration_sum: ['duration_sum', 'duration'],
    weighted_average: ['weighted_average'],
    union: ['list'],
    histogram: ['histogram'],
    time_of_day: ['time_of_day']
  };
  if (!compatible[actual]?.includes(expected)) fail('invalid_semantic_batch');
}
function validateRecord(r: RecordFact, s: State, declared: Set<string>, index: ProfileIndex, deps: AndroidFrozenSdkDependencies): void {
  if (!identifier(r.id) || !identifier(r.semantic) || r.ids.length === 0 || r.ids.length > L.semantic_selection_ids || !unique(r.ids) || r.ids.some(id => !identifier(id) || !index.selections.has(id)) || r.extensions.length > L.semantic_extensions_per_record || r.attributes.size > 64) fail('invalid_semantic_batch');
  if (s.ids.has(r.id)) fail('semantic_sequence_invalid');
  s.ids.add(r.id);
  const ordinal = deps.scalars.parseU64(r.ordinal);
  if (ordinal === undefined) fail('invalid_semantic_batch');
  if (s.lastOrdinal !== null && ordinal <= s.lastOrdinal) fail('semantic_sequence_invalid');
  civilDate(r.date);
  if (!declared.has(r.date) || s.lastDate !== null && r.date < s.lastDate) fail('semantic_sequence_invalid');
  s.lastOrdinal = ordinal;
  s.lastDate = r.date;
  s.dates.add(r.date);
  if (s.dates.size > L.semantic_session_owner_dates) fail('semantic_limit_exceeded');
  if (r.start) validateTimestamp(r.start, deps);
  if (r.end) validateTimestamp(r.end, deps);
  if (r.start && r.end) {
    const a = deps.scalars.parseI64(r.start.seconds)!,
      b = deps.scalars.parseI64(r.end.seconds)!;
    if (b < a || b === a && r.end.nanos < r.start.nanos) fail('invalid_semantic_batch');
  }
  if (r.value) validateValue(r.value, deps);
  if (r.weight) validateNumber(r.weight, deps);
  for (const value of r.attributes.values()) validateValue(value, deps);
  for (const e of r.extensions) {
    if (!identifier(e.namespace) || e.version === 0 || utf8Length(e.token, deps) === 0 || utf8Length(e.token, deps) > L.semantic_extension_token_bytes || e.ids.length === 0 || e.ids.length > L.semantic_selection_ids || !unique(e.ids) || e.ids.some(id => !identifier(id))) fail('invalid_semantic_batch');
    if (e.ids.some(id => !r.ids.includes(id))) fail('invalid_semantic_batch');
  }
  const expected = index.semantic.get(r.semantic);
  if (!expected || !r.ids.includes(expected)) fail('invalid_semantic_batch');
  if (r.kind === 'extension_ref') {
    if (r.output !== null || r.value !== null) fail('invalid_semantic_batch');
    return;
  }
  if (r.aggregation === 'pass_through' && r.kind !== 'sdk_aggregate') fail('invalid_semantic_batch');
  const output = r.output === null ? undefined : index.outputs.get(r.output);
  const pressure = r.ids.length === 2 && r.ids.some(id => id.includes('systolic')) && r.ids.some(id => id.includes('diastolic'));
  if (!output || !output.ids.has(expected) || !r.ids.every(id => output.ids.has(id)) && !pressure || r.value === null) fail('invalid_semantic_batch');
  validateAggregation(r.aggregation, r.output!, output.aggregation);
}
function pressurePair(ids: readonly string[]): boolean {
  return ids.some(id => id.includes('systolic')) && ids.some(id => id.includes('diastolic'));
}
function retain(r: RecordFact, c: Config): boolean {
  if (r.kind === 'extension_ref' && !c.retainExtensions) return false;
  if (c.selected.includes('bmi') && !c.disabled.includes('bmi') && r.ids.some(id => id === 'weight' || id === 'height')) return true;
  if (r.output !== null && c.disabled.includes(r.output)) return false;
  const matching = r.ids.filter(id => c.selected.includes(id)).length;
  return pressurePair(r.ids) ? matching === r.ids.length : matching > 0;
}
interface DailyValue {
  key: string;
  semantic: string;
  aggregation: string;
  value: Value;
  sources: string[];
}
function result(config: Config, s: State, index: ProfileIndex, state: 'processing' | 'completed' | 'cancelled',
  days: JsonValue[], extensions: JsonValue[]): JsonValue {
  const wakeDate = config.profile === 'android_sleep_v6';
  return object({
    schema: string('healthmd.semantic_result'),
    semantic_input_version: numeric(config.version),
    canonical_model_version: numeric(config.model),
    core_api_version: numeric(wakeDate ? 4 : shadowDomainPolicy.semantic_result_core_api_version),
    registry_sha256: string(config.hash),
    profile_revision: numeric(config.revision),
    session_id: string(config.session),
    profile: string(config.profile),
    state: string(state),
    next_batch_index: numeric(s.next),
    records_accepted: numeric(s.records.length),
    records_filtered: numeric(s.filtered),
    days: array(days),
    rollups: array([]),
    retained_extensions: array(extensions),
    ...(wakeDate ? {
      sleep_capture_context: object({
        calendar_timezone: string(config.zone),
        schema_profile: string('android-sleep-v6'),
        sleep_day_attribution: string('morning_ends'),
        sleep_interval_clipping: string('none'),
        sleep_owner_day_rule: string('session_end_date'),
      }),
      selected_output_keys: array([...index.outputs].filter(([key, output]) =>
        !config.disabled.includes(key) && [...output.ids].some(id => config.selected.includes(id)))
        .map(([key]) => key).sort().map(string)),
    } : {}),
  });
}
function cancelled(config: Config, s: State, index: ProfileIndex): JsonValue {
  s.records = [];
  s.ids.clear();
  s.terminal = true;
  return result(config, s, index, 'cancelled', [], []);
}
function dailyValueAst(v: DailyValue): JsonValue {
  return object({
    output_key: string(v.key),
    semantic_id: string(v.semantic),
    aggregation: string(v.aggregation),
    value: v.value.ast,
    source_record_ids: array(v.sources.map(string))
  });
}
async function reduce(config: Config, s: State, index: ProfileIndex, deps: AndroidFrozenSdkDependencies, cancellation: CancellationProbe): Promise<JsonValue[] | null> {
  const grouped = new Map<string, Map<string, RecordFact[]>>();
  let work = 0;
  for (const r of s.records) {
    if (++work % 64 === 0) await deps.yieldToHost();
    if (r.kind === 'extension_ref') continue;
    let day = grouped.get(r.date);
    if (!day) {
      day = new Map();
      grouped.set(r.date, day);
    }
    const key = r.output!;
    const group = day.get(key) ?? [];
    group.push(r);
    day.set(key, group);
  }
  if (config.selected.length > 0) for (const date of s.dates) if (!grouped.has(date)) grouped.set(date, new Map());
  const days: JsonValue[] = [];
  for (const date of [...grouped.keys()].sort()) {
    await deps.yieldToHost();
    if (cancellation.isCancelled()) return null;
    const values: DailyValue[] = [];
    const day = grouped.get(date)!;
    for (const key of [...day.keys()].sort(deps.scalars.compareStrings)) {
      const records = day.get(key)!,
        first = records[0]!,
        output = index.outputs.get(key)!;
      if (records.some(r => r.aggregation !== first.aggregation)) fail('invalid_semantic_batch');
      const normalized = records.map(r => ['count', 'union', 'histogram'].includes(first.aggregation) ? r.value! : normalize(r.value!, output.unit, deps));
      const sdk = records.filter(r => r.kind === 'sdk_aggregate').length;
      if (sdk > 0 && records.length !== 1) fail('invalid_semantic_batch');
      if (sdk === 0) fail('host_scope_unsupported');
      values.push({
        key,
        semantic: first.semantic,
        aggregation: first.aggregation,
        value: normalized[0]!,
        sources: records.map(r => r.id).sort(deps.scalars.compareStrings)
      });
    }
    if (!values.some(v => v.key === 'bmi') && config.selected.includes('bmi') && index.outputs.has('bmi') && !config.disabled.includes('bmi')) {
      const weight = values.find(v => v.key === 'weight_kg')?.value,
        height = values.find(v => v.key === 'height_m')?.value;
      if (weight?.tag === 'number' && height?.tag === 'number') {
        const w = numberF64(weight.number!, deps),
          h = numberF64(height.number!, deps);
        if (h > 0) values.push({
          key: 'bmi',
          semantic: 'bmi',
          aggregation: 'latest',
          value: binaryValue(w / (h * h), 'unitless', deps),
          sources: values.filter(v => v.key === 'weight_kg' || v.key === 'height_m').flatMap(v => v.sources)
        });
      }
    }
    const selected = values.filter(v => !config.disabled.includes(v.key) && [...index.outputs.get(v.key)!.ids].some(id => config.selected.includes(id))).sort((a, b) => index.outputs.get(a.key)!.ordinal - index.outputs.get(b.key)!.ordinal);
    days.push(object({
      owner_date: string(date),
      values: array(selected.map(dailyValueAst))
    }));
  }
  return days;
}
function retainedExtensions(config: Config, s: State, deps: AndroidFrozenSdkDependencies): JsonValue[] {
  if (!config.retainExtensions) return [];
  const retained = s.records.flatMap(r => r.extensions.filter(e => {
    const matching = e.ids.filter(id => config.selected.includes(id)).length;
    return pressurePair(e.ids) ? matching === e.ids.length : matching > 0;
  }).map(e => ({
    r,
    e
  })));
  const cmp = deps.scalars.compareStrings;
  retained.sort((a, b) => cmp(a.r.date, b.r.date) || cmp(a.r.id, b.r.id) || cmp(a.e.namespace, b.e.namespace) || a.e.version - b.e.version || cmp(a.e.token, b.e.token) || compareLists(a.e.ids, b.e.ids, cmp));
  return retained.map(({
    r,
    e
  }) => object({
    owner_date: string(r.date),
    record_id: string(r.id),
    extension: e.ast
  }));
}
function compareLists(a: readonly string[], b: readonly string[], compare: (a: string, b: string) => number): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = compare(a[i]!, b[i]!);
    if (c) return c;
  }
  return a.length - b.length;
}
async function parse(bytes: Uint8Array, maximum: number, deps: AndroidFrozenSdkDependencies, code: Code): Promise<JsonValue> {
  const parsed = await deps.json.parse(bytes, {
    maximumBytes: maximum,
    yieldToHost: deps.yieldToHost
  });
  if (!parsed.ok) fail(code);
  return parsed.value;
}
function validateAppleV8StepsBatch(batch: Batch, deps: AndroidFrozenSdkDependencies): void {
  if (!batch.final || batch.dates.length !== 1 || batch.dates[0] !== '2026-03-15' ||
      batch.records.length !== 1) fail('host_scope_unsupported');

  const record = batch.records[0]!;
  const value = record.value;
  if (record.date !== batch.dates[0] || record.id !== `apple-daily-${record.date}-steps` ||
      record.kind !== 'sdk_aggregate' || record.semantic !== 'steps' || record.output !== 'steps' ||
      record.ids.length !== 1 || record.ids[0] !== 'steps' || record.attribution !== 'direct' ||
      record.aggregation !== 'pass_through' || record.start?.seconds !== '1773532800' ||
      record.start.nanos !== 0 || record.start.calendar !== 0 || record.start.source !== null ||
      record.end !== null || record.weight !== null ||
      record.attributes.size !== 0 || record.extensions.length !== 0 ||
      value?.unit !== 'count' || value.number?.representation !== 'unsigned_integer' ||
      deps.scalars.parseI64(value.number.decimal) === undefined) fail('host_scope_unsupported');
}

export function createAndroidFrozenSdkSemanticSession(configBytes: Uint8Array, deps: AndroidFrozenSdkDependencies): Promise<AndroidFrozenSdkSemanticSession> {
  return createSdkSemanticSession(configBytes, deps, 'android_frozen_v4');
}

/** Internal semantic comparison for the Android analytical daily profile. */
export function createAndroidAnalyticalV5SdkSemanticSession(configBytes: Uint8Array, deps: AndroidFrozenSdkDependencies): Promise<AndroidFrozenSdkSemanticSession> {
  return createSdkSemanticSession(configBytes, deps, 'android_analytical_v5');
}

/** Internal candidate for one bounded Android wake-date v6 SDK capture batch. */
export function createAndroidWakeDateV6SdkSemanticSession(configBytes: Uint8Array, deps: AndroidFrozenSdkDependencies): Promise<AndroidFrozenSdkSemanticSession> {
  return createSdkSemanticSession(configBytes, deps, 'android_sleep_v6');
}

/** Internal candidate for a single historical Apple UTC steps aggregate. */
export function createAppleV8StepsSemanticSession(configBytes: Uint8Array, deps: AndroidFrozenSdkDependencies): Promise<AndroidFrozenSdkSemanticSession> {
  return createSdkSemanticSession(configBytes, deps, 'apple_health_data_v8');
}

async function createSdkSemanticSession(configBytes: Uint8Array, deps: AndroidFrozenSdkDependencies, profile: SdkProfile): Promise<AndroidFrozenSdkSemanticSession> {
  if (configBytes.length > L.semantic_config_bytes) fail('semantic_config_too_large');
  let config: Config;
  try {
    config = readConfig(await parse(new Uint8Array(configBytes), L.semantic_config_bytes, deps, 'invalid_semantic_config'));
  } catch (error) {
    if (error instanceof ShapeFailure) fail('invalid_semantic_config');
    throw error;
  }
  const index = validateConfig(config, deps, profile);
  let state: State = {
    next: 0,
    lastOrdinal: null,
    lastDate: null,
    lastDeclared: null,
    dates: new Set(),
    ids: new Set(),
    records: [],
    filtered: 0n,
    bytes: 0,
    terminal: false
  };
  const process = async (bytes: Uint8Array, originalByteLength: number, cancellation: CancellationProbe): Promise<JsonValue> => {
    const s = cloneState(state);
    if (s.terminal) fail('semantic_session_terminal');
    if (cancellation.isCancelled()) {
      const value = cancelled(config, s, index);
      state = s;
      return value;
    }
    if (originalByteLength > L.semantic_batch_bytes) fail('semantic_batch_too_large');
    if (s.bytes + originalByteLength > L.semantic_session_bytes) fail('semantic_limit_exceeded');
    let batch: Batch;
    try {
      batch = readBatch(await parse(bytes, L.semantic_batch_bytes, deps, 'invalid_semantic_batch'), deps);
    } catch (error) {
      if (error instanceof ShapeFailure) fail('invalid_semantic_batch');
      throw error;
    }
    if (batch.schema !== 'healthmd.semantic_input' || batch.version !== config.version || batch.session !== config.session) fail('invalid_semantic_batch');
    if (batch.index !== s.next) fail('semantic_sequence_invalid');
    if (profile === 'apple_health_data_v8') validateAppleV8StepsBatch(batch, deps);
    if (profile === 'android_sleep_v6' &&
        (batch.index !== 0 || !batch.final || batch.dates.length !== 1 || batch.records.some(record =>
          record.aggregation !== 'pass_through' || (record.kind !== 'sdk_aggregate' && record.kind !== 'extension_ref')))) {
      fail('host_scope_unsupported');
    }
    if (batch.dates.length > L.semantic_session_owner_dates) fail('semantic_limit_exceeded');
    const declared = new Set<string>();
    let previous = s.lastDeclared;
    for (const raw of batch.dates) {
      const date = civilDate(raw);
      if (previous !== null && date < previous || declared.has(date)) fail('semantic_sequence_invalid');
      previous = date;
      declared.add(date);
      s.dates.add(date);
    }
    if (s.dates.size > L.semantic_session_owner_dates) fail('semantic_limit_exceeded');
    s.lastDeclared = previous;
    if (batch.records.length > L.semantic_batch_records || s.records.length + batch.records.length > L.semantic_session_records) fail('semantic_limit_exceeded');
    for (const [recordIndex, r] of batch.records.entries()) {
      if (recordIndex % 64 === 0) {
        await deps.yieldToHost();
        if (cancellation.isCancelled()) {
          const value = cancelled(config, s, index);
          state = s;
          return value;
        }
      }
      let size = 0;
      await deps.json.writeCanonical(r.ast, {
        async write(chunk) {
          size += chunk.length;
        }
      }, deps.yieldToHost);
      if (size > L.semantic_record_bytes) fail('semantic_limit_exceeded');
      validateRecord(r, s, declared, index, deps);
      if (retain(r, config)) s.records.push(r);else s.filtered++;
    }
    s.bytes += originalByteLength;
    s.next = Math.min(s.next + 1, 0xffff_ffff);
    if (!batch.final) {
      const value = result(config, s, index, 'processing', [], []);
      state = s;
      return value;
    }
    await deps.yieldToHost();
    if (cancellation.isCancelled()) {
      const value = cancelled(config, s, index);
      state = s;
      return value;
    }
    const days = await reduce(config, s, index, deps, cancellation);
    if (days === null) {
      const value = cancelled(config, s, index);
      state = s;
      return value;
    }
    await deps.yieldToHost();
    if (cancellation.isCancelled()) {
      const value = cancelled(config, s, index);
      state = s;
      return value;
    }
    s.terminal = true;
    const value = result(config, s, index, 'completed', days, retainedExtensions(config, s, deps));
    state = s;
    return value;
  };
  // Rust's &mut session API permits only one batch at a time. Preserve that ownership
  // across asynchronous parser/writer yields; a failed batch does not poison the queue.
  let frontier: Promise<void> = Promise.resolve();
  return {
    processBatch(bytes, cancellation) {
      const originalByteLength = bytes.byteLength;
      // Oversized requests need only their original size; do not retain caller-owned
      // memory that can be detached while this request waits for the session frontier.
      const owned = originalByteLength <= L.semantic_batch_bytes ? new Uint8Array(bytes) : new Uint8Array(0);
      const task = frontier.then(() => process(owned, originalByteLength, cancellation));
      frontier = task.then(() => {}, () => {});
      return task;
    }
  };
}
