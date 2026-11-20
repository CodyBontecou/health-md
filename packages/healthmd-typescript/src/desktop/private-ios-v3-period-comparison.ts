import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { dataFields, ownedBytes, sameBytes, canonical, prettyNativePage } from './internal/native-query.js';

/** Native owns summary v3 envelope, peer/UUID/history validation and complete page admission. */
export interface NativeValidatedPeriodComparisonQueryCapability {
  readonly schema: 'healthmd.native_validated_period_comparison_query';
  readonly schemaVersion: 1;
  queryValidatedPage(queryJsonUtf8: Uint8Array): Promise<unknown>;
}
export class PrivateIosV3PeriodComparisonScope extends Error {
  constructor() {
    super('Private native period comparison query unavailable.');
    this.name = 'PrivateIosV3PeriodComparisonScope';
  }
}
const unavailable = (): never => { throw new PrivateIosV3PeriodComparisonScope(); };
const tick = async (): Promise<void> => {};
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (lexeme: string): JsonValue => ({ kind: 'number', lexeme });
const object = (entries: readonly (readonly [string, JsonValue])[]): JsonValue => ({
  kind: 'object', entries: entries.map(([key, value]) => ({ key, value })),
});
function fields(value: JsonValue, required: readonly string[], optional: readonly string[] = []): Map<string, JsonValue> {
  if (value.kind !== 'object') return unavailable();
  const result = new Map<string, JsonValue>();
  for (const entry of value.entries) {
    if (!required.includes(entry.key) && !optional.includes(entry.key)) return unavailable();
    result.set(entry.key, entry.value); // Same duplicate-last-wins Value semantics as native.
  }
  if (required.some(key => !result.has(key))) return unavailable();
  return result;
}
function string(value: JsonValue, expected?: string): void {
  if (value.kind !== 'string' || value.value.length === 0 ||
      (expected !== undefined && value.value !== expected)) return unavailable();
}
function array(value: JsonValue, size?: number): readonly JsonValue[] {
  if (value.kind !== 'array' || (size !== undefined && value.items.length !== size)) return unavailable();
  return value.items;
}
function integer(value: JsonValue, expected?: bigint): void {
  if (value.kind !== 'number') return unavailable();
  const parsed = exactScalars.parseSerdeNumber(value.lexeme);
  if (!parsed || parsed.representation === 'binary64') return unavailable();
  const n = exactScalars.parseI64(parsed.decimal);
  if (n === undefined || n < 0n || (expected !== undefined && n !== expected)) return unavailable();
}
function dateRange(value: JsonValue): void {
  const range = fields(value, ['start_date', 'end_date']);
  string(range.get('start_date')!);
  string(range.get('end_date')!);
}

function emptyArray(value: JsonValue): void { array(value, 0); }
function limitations(value: JsonValue): void {
  for (const item of array(value)) {
    const entry = fields(item, ['code', 'message']);
    string(entry.get('code')!); string(entry.get('message')!);
  }
}
function fixedRange(value: JsonValue, start: string, end: string): void {
  const range = fields(value, ['start_date', 'end_date']);
  string(range.get('start_date')!, start); string(range.get('end_date')!, end);
}
function aggregation(value: JsonValue): void {
  const entry = fields(value, ['kind', 'metric_id']);
  string(entry.get('kind')!, 'sum'); string(entry.get('metric_id')!, 'steps');
}
function requestScope(value: JsonValue): JsonValue {
  const args = fields(value, ['dates', 'metrics', 'first', 'second', 'aggregations', 'page']);
  const dates = fields(args.get('dates')!, ['range', 'type']);
  string(dates.get('type')!, 'exact');
  fixedRange(dates.get('range')!, '2026-05-01', '2026-05-02');
  const metrics = fields(args.get('metrics')!, ['type', 'metric_ids']);
  string(metrics.get('type')!, 'explicit'); string(array(metrics.get('metric_ids')!, 1)[0]!, 'steps');
  fixedRange(args.get('first')!, '2026-05-01', '2026-05-01');
  fixedRange(args.get('second')!, '2026-05-02', '2026-05-02');
  aggregation(array(args.get('aggregations')!, 1)[0]!);
  const page = fields(args.get('page')!, ['max_items', 'max_bytes']);
  integer(page.get('max_items')!, 1n); integer(page.get('max_bytes')!, 65536n);
  // Native registry::healthmd_compare_periods copies these descriptors and defaults summary/all sources.
  return object([
    ['schema', text('healthmd.query_request')], ['schema_version', number('1')],
    ['dates', args.get('dates')!], ['page', args.get('page')!], ['metrics', args.get('metrics')!],
    ['sources', object([['type', text('all_available')]])],
    ['operation', object([['type', text('period_comparison')], ['first', args.get('first')!],
      ['second', args.get('second')!], ['aggregations', args.get('aggregations')!]])],
  ]);
}
/** Reuse the same closed request normalization for either private MCP lifecycle. */
export function normalizePrivatePeriodComparisonArguments(argumentsValue: JsonValue): Promise<Uint8Array> {
  return canonical(requestScope(argumentsValue));
}

function count(value: JsonValue): void {
  const entry = fields(value, ['type', 'value']);
  string(entry.get('type')!, 'count');
  const numeric = entry.get('value')!;
  if (numeric.kind !== 'number') return unavailable();
  const parsed = exactScalars.parseSerdeNumber(numeric.lexeme);
  // Native HealthMdQueryValue.count owns signed Int64, distinct from nonnegative page/count metadata.
  if (!parsed || parsed.representation === 'binary64' || exactScalars.parseI64(parsed.decimal) === undefined) return unavailable();
}
function coverage(value: JsonValue): void {
  const entry = fields(value, ['requested_range', 'available_range', 'status', 'days_considered', 'days_with_values', 'missing']);
  dateRange(entry.get('requested_range')!); dateRange(entry.get('available_range')!);
  string(entry.get('status')!, 'available'); integer(entry.get('days_considered')!, 2n);
  integer(entry.get('days_with_values')!, 2n); emptyArray(entry.get('missing')!);
}

/** Closed native-validated representation guard, not native date/UUID/history/reducer policy. */
function comparisonPage(value: JsonValue): void {
  const page = fields(value, ['schema', 'schema_version', 'coverage', 'evidence', 'items', 'limitations', 'metadata', 'sources']);
  string(page.get('schema')!, 'healthmd.query_response'); integer(page.get('schema_version')!, 1n);
  // Packet/cursor are ABSENT in the native page. Do not add null/default tokens or follow a cursor.
  coverage(page.get('coverage')!); emptyArray(page.get('evidence')!); limitations(page.get('limitations')!);
  for (const value of array(page.get('sources')!)) {
    const source = fields(value, ['schema', 'schema_version', 'digest']);
    string(source.get('schema')!); integer(source.get('schema_version')!); string(source.get('digest')!);
  }
  const metadata = page.get('metadata')!;
  if (metadata.kind !== 'object') return unavailable();
  const history = metadata.entries.reduce<JsonValue | undefined>((last, entry) =>
    entry.key === 'history_assessment' ? entry.value : last, undefined);
  if (history?.kind !== 'object') return unavailable();
  // The entire native-approved metadata tree, clocks and opaque identities flow unchanged to formatter.
  const item = fields(array(page.get('items')!, 1)[0]!, ['type', 'comparison']);
  string(item.get('type')!, 'comparison');
  const comparison = fields(item.get('comparison')!, ['metric_id', 'aggregation', 'first_range', 'second_range',
    'first_value', 'second_value', 'absolute_change', 'direction', 'coverage', 'evidence', 'limitations']);
  // Native model values are optional generally; this complete count comparison requires all three.
  // percent_change is ABSENT in this zero-baseline scope, not null/0/Infinity.
  string(comparison.get('metric_id')!, 'steps'); aggregation(comparison.get('aggregation')!);
  dateRange(comparison.get('first_range')!); dateRange(comparison.get('second_range')!);
  count(comparison.get('first_value')!); count(comparison.get('second_value')!); count(comparison.get('absolute_change')!);
  string(comparison.get('direction')!, 'increased'); coverage(comparison.get('coverage')!);
  emptyArray(comparison.get('evidence')!); limitations(comparison.get('limitations')!);
}

/** One losslessly parsed native-validated page shared by the private CLI and MCP projections. */
export async function readPrivatePeriodComparisonPage(
  argumentsUtf8: Uint8Array, capability: NativeValidatedPeriodComparisonQueryCapability,
): Promise<JsonValue> {
  try {
    const input = ownedBytes(argumentsUtf8, 8192); // Private closed scope, not a public argv limit.
    const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_validated_period_comparison_query' ||
        native.schemaVersion !== 1 || typeof native.queryValidatedPage !== 'function') return unavailable();
    const args = await losslessJson.parse(input, { maximumBytes: 8192, yieldToHost: tick });
    if (!args.ok) return unavailable();
    const query = await normalizePrivatePeriodComparisonArguments(args.value);
    const raw = await Reflect.apply(native.queryValidatedPage, capability, [ownedBytes(query, 8192)]);
    const reply = dataFields(raw, ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8']);
    if (reply.schema !== 'healthmd.native_validated_query_page' || reply.schemaVersion !== 1) return unavailable();
    const echoed = ownedBytes(reply.queryJsonUtf8, 8192);
    const response = ownedBytes(reply.responseJsonUtf8, 65536);
    if (!sameBytes(echoed, query)) return unavailable();
    const parsed = await losslessJson.parse(response, { maximumBytes: 65536, yieldToHost: tick });
    if (!parsed.ok) return unavailable();
    comparisonPage(parsed.value);
    return parsed.value;
  } catch {
    return unavailable();
  }
}

/** One native-validated zero-baseline count comparison page in the frozen typed scope. No public routing. */
export async function executePrivatePeriodComparisonQuery(
  argumentsUtf8: Uint8Array, capability: NativeValidatedPeriodComparisonQueryCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    const page = await readPrivatePeriodComparisonPage(argumentsUtf8, capability);
    return Object.freeze({ stdout: await prettyNativePage(page), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
