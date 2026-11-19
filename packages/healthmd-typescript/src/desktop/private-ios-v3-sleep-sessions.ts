import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { dataFields, ownedBytes, sameBytes, canonical, prettyNativePage } from './internal/native-query.js';

/** Native owns lossless v3 envelope, peer/UUID/history validation and complete page admission. */
export interface NativeValidatedSleepSessionsQueryCapability {
  readonly schema: 'healthmd.native_validated_sleep_sessions_query';
  readonly schemaVersion: 1;
  queryValidatedPage(queryJsonUtf8: Uint8Array): Promise<unknown>;
}
export class PrivateIosV3SleepSessionsScope extends Error {
  constructor() {
    super('Private native sleep query unavailable.');
    this.name = 'PrivateIosV3SleepSessionsScope';
  }
}
const unavailable = (): never => { throw new PrivateIosV3SleepSessionsScope(); };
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
function numeric(value: JsonValue): void {
  // The owning parser already rejects non-finite/out-of-Serde-domain numeric lexemes.
  if (value.kind !== 'number') return unavailable();
}
function dateRange(value: JsonValue): void {
  const range = fields(value, ['start_date', 'end_date']);
  string(range.get('start_date')!);
  string(range.get('end_date')!);
}
function strings(value: JsonValue): void { for (const item of array(value)) string(item); }
function limitations(value: JsonValue): void {
  for (const item of array(value)) {
    const entry = fields(item, ['code', 'message']);
    string(entry.get('code')!); string(entry.get('message')!);
  }
}
function source(value: JsonValue): void {
  const entry = fields(value, ['schema', 'schema_version', 'digest']);
  string(entry.get('schema')!); integer(entry.get('schema_version')!); string(entry.get('digest')!);
}
function evidence(value: JsonValue): void {
  for (const item of array(value)) {
    const entry = fields(item, ['evidence_id', 'locator', 'source', 'source_id'], ['provider_id']);
    string(entry.get('evidence_id')!); string(entry.get('source_id')!);
    if (entry.has('provider_id')) string(entry.get('provider_id')!);
    source(entry.get('source')!);
    const locator = entry.get('locator')!;
    if (locator.kind !== 'object') return unavailable();
    const type = locator.entries.reduce<JsonValue | undefined>((last, next) => next.key === 'type' ? next.value : last, undefined);
    if (type?.kind !== 'string') return unavailable();
    if (type.value === 'canonical_uuid') {
      const members = fields(locator, ['type', 'owner_date', 'uuid']);
      string(members.get('owner_date')!); string(members.get('uuid')!);
    } else if (type.value === 'summary_key') {
      const members = fields(locator, ['type', 'owner_date', 'key']);
      string(members.get('owner_date')!); string(members.get('key')!);
    } else return unavailable(); // Other locator variants are not this qualified profile.
  }
}
function window(value: JsonValue, exact: boolean): void {
  const entry = fields(value, ['duration_seconds', 'start_offset_seconds']);
  if (exact) {
    integer(entry.get('duration_seconds')!, 14400n);
    integer(entry.get('start_offset_seconds')!, 0n);
  } else {
    numeric(entry.get('duration_seconds')!); numeric(entry.get('start_offset_seconds')!);
  }
}
function requestScope(value: JsonValue): JsonValue {
  const args = fields(value, ['dates', 'include_naps', 'metrics', 'page', 'sources', 'window']);
  const dates = fields(args.get('dates')!, ['range', 'type']);
  string(dates.get('type')!, 'exact');
  const range = fields(dates.get('range')!, ['start_date', 'end_date']);
  string(range.get('start_date')!, '2026-07-01'); string(range.get('end_date')!, '2026-07-02');
  const metrics = fields(args.get('metrics')!, ['type', 'metric_ids']);
  string(metrics.get('type')!, 'explicit'); string(array(metrics.get('metric_ids')!, 1)[0]!, 'heart_rate');
  const sources = fields(args.get('sources')!, ['type']); string(sources.get('type')!, 'all_available');
  const page = fields(args.get('page')!, ['max_items', 'max_bytes']);
  integer(page.get('max_items')!, 1n); integer(page.get('max_bytes')!, 65536n);
  const naps = args.get('include_naps')!;
  if (naps.kind !== 'boolean' || naps.value) return unavailable();
  window(args.get('window')!, true);
  // registry::merge_sleep_metrics forces lossless in the native envelope and unions/sorts these IDs.
  const merged = ['heart_rate', 'sleep_awake', 'sleep_bedtime', 'sleep_core', 'sleep_deep',
    'sleep_in_bed', 'sleep_rem', 'sleep_total', 'sleep_wake'];
  return object([
    ['schema', text('healthmd.query_request')], ['schema_version', number('1')],
    ['dates', args.get('dates')!], ['metrics', object([['type', text('explicit')],
      ['metric_ids', { kind: 'array', items: merged.map(text) }]])],
    ['page', args.get('page')!], ['sources', args.get('sources')!],
    ['operation', object([['type', text('sleep_session_listing')], ['include_naps', naps], ['window', args.get('window')!]])],
  ]);
}

/** Representation/profile guard only. Dates, UUIDs, history scope and provenance stay native-owned. */
function sleepPage(value: JsonValue): void {
  const page = fields(value, ['schema', 'schema_version', 'coverage', 'evidence', 'items', 'limitations', 'metadata', 'sources']);
  string(page.get('schema')!, 'healthmd.query_response'); integer(page.get('schema_version')!, 1n);
  // packet/next_cursor are ABSENT in the source; neither insert defaults nor traverse a cursor.
  limitations(page.get('limitations')!); evidence(page.get('evidence')!);
  for (const item of array(page.get('sources')!)) source(item);
  const metadata = page.get('metadata')!;
  if (metadata.kind !== 'object') return unavailable();
  const history = metadata.entries.reduce<JsonValue | undefined>((last, next) => next.key === 'history_assessment' ? next.value : last, undefined);
  if (history?.kind !== 'object') return unavailable();
  // Preserve the COMPLETE opaque native metadata tree, including nine-digit clocks and IDs.
  const coverage = fields(page.get('coverage')!, ['requested_range', 'available_range', 'status',
    'days_considered', 'days_with_values', 'missing'], ['missing_interval_count', 'missing_truncated']);
  dateRange(coverage.get('requested_range')!); dateRange(coverage.get('available_range')!);
  string(coverage.get('status')!, 'partial');
  integer(coverage.get('days_considered')!); integer(coverage.get('days_with_values')!);
  if (coverage.has('missing_interval_count')) integer(coverage.get('missing_interval_count')!);
  if (coverage.has('missing_truncated') && coverage.get('missing_truncated')!.kind !== 'boolean') return unavailable();
  for (const item of array(coverage.get('missing')!)) {
    const missing = fields(item, ['range', 'status'], ['reason']);
    dateRange(missing.get('range')!); string(missing.get('status')!);
    if (missing.has('reason')) string(missing.get('reason')!);
  }
  const item = fields(array(page.get('items')!, 1)[0]!, ['type', 'sleep_session']);
  string(item.get('type')!, 'sleep_session');
  const session = fields(item.get('sleep_session')!, ['session_id', 'owner_date', 'calendar_dates', 'classification',
    'completeness', 'start', 'end', 'local_start', 'local_end', 'calendar_timezone', 'analysis_start', 'analysis_end',
    'requested_window', 'elapsed_duration_seconds', 'observed_duration_seconds', 'untracked_duration_seconds',
    'asleep_duration_seconds', 'awake_duration_seconds', 'stage_durations_seconds', 'physiology', 'evidence', 'limitations']);
  for (const key of ['session_id', 'owner_date', 'start', 'end', 'local_start', 'local_end', 'calendar_timezone', 'analysis_start', 'analysis_end']) string(session.get(key)!);
  string(session.get('classification')!, 'overnight'); string(session.get('completeness')!, 'complete');
  strings(session.get('calendar_dates')!); window(session.get('requested_window')!, false);
  for (const key of ['elapsed_duration_seconds', 'observed_duration_seconds', 'untracked_duration_seconds', 'asleep_duration_seconds', 'awake_duration_seconds']) numeric(session.get(key)!);
  const stages = session.get('stage_durations_seconds')!;
  if (stages.kind !== 'object') return unavailable();
  for (const stage of stages.entries) numeric(stage.value);
  limitations(session.get('limitations')!); evidence(session.get('evidence')!);
  for (const value of array(session.get('physiology')!)) {
    const physiology = fields(value, ['metric_id', 'status', 'sample_count', 'observed_owner_dates', 'evidence'], ['first_sample_at', 'last_sample_at']);
    string(physiology.get('metric_id')!); string(physiology.get('status')!); integer(physiology.get('sample_count')!);
    strings(physiology.get('observed_owner_dates')!); evidence(physiology.get('evidence')!);
    for (const key of ['first_sample_at', 'last_sample_at']) if (physiology.has(key)) string(physiology.get(key)!);
  }
}

/** One native-validated lossless overnight page in the frozen typed scope. No public routing. */
export async function executePrivateSleepSessionsQuery(
  argumentsUtf8: Uint8Array, capability: NativeValidatedSleepSessionsQueryCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    const input = ownedBytes(argumentsUtf8, 8192); // Private closed scope, not a public argv limit.
    const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_validated_sleep_sessions_query' ||
        native.schemaVersion !== 1 || typeof native.queryValidatedPage !== 'function') return unavailable();
    const args = await losslessJson.parse(input, { maximumBytes: 8192, yieldToHost: tick });
    if (!args.ok) return unavailable();
    const query = await canonical(requestScope(args.value));
    const raw = await Reflect.apply(native.queryValidatedPage, capability, [ownedBytes(query, 8192)]);
    const reply = dataFields(raw, ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8']);
    if (reply.schema !== 'healthmd.native_validated_query_page' || reply.schemaVersion !== 1) return unavailable();
    const echoed = ownedBytes(reply.queryJsonUtf8, 8192);
    const response = ownedBytes(reply.responseJsonUtf8, 65536);
    if (!sameBytes(echoed, query)) return unavailable();
    const parsed = await losslessJson.parse(response, { maximumBytes: 65536, yieldToHost: tick });
    if (!parsed.ok) return unavailable();
    sleepPage(parsed.value);
    return Object.freeze({ stdout: await prettyNativePage(parsed.value), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
