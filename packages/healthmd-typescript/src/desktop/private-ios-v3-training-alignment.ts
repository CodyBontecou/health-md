import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { dataFields, ownedBytes, sameBytes, canonical, prettyNativePage } from './internal/native-query.js';

/** Native owns lossless v3 envelope, peer/UUID/history validation and complete page admission. */
export interface NativeValidatedTrainingAlignmentQueryCapability {
  readonly schema: 'healthmd.native_validated_training_alignment_query';
  readonly schemaVersion: 1;
  queryValidatedPage(queryJsonUtf8: Uint8Array): Promise<unknown>;
}
export class PrivateIosV3TrainingAlignmentScope extends Error {
  constructor() {
    super('Private native training alignment query unavailable.');
    this.name = 'PrivateIosV3TrainingAlignmentScope';
  }
}
const unavailable = (): never => { throw new PrivateIosV3TrainingAlignmentScope(); };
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
function numeric(value: JsonValue): void {
  // The owning lossless parser already rejects nonfinite/out-of-Serde-domain numbers.
  if (value.kind !== 'number') return unavailable();
}
function limitations(value: JsonValue): void {
  for (const item of array(value)) {
    const entry = fields(item, ['code', 'message']);
    string(entry.get('code')!); string(entry.get('message')!);
  }
}
function window(value: JsonValue, exact: boolean): void {
  const entry = fields(value, ['duration_seconds', 'start_offset_seconds']);
  if (exact) {
    integer(entry.get('duration_seconds')!, 14400n); integer(entry.get('start_offset_seconds')!, 0n);
  } else {
    numeric(entry.get('duration_seconds')!); numeric(entry.get('start_offset_seconds')!);
  }
}
function requestScope(value: JsonValue): JsonValue {
  const args = fields(value, ['dates', 'include_naps', 'page', 'window', 'workout_activity']);
  const dates = fields(args.get('dates')!, ['range', 'type']);
  string(dates.get('type')!, 'exact');
  const range = fields(dates.get('range')!, ['start_date', 'end_date']);
  string(range.get('start_date')!, '2026-07-01'); string(range.get('end_date')!, '2026-07-02');
  const page = fields(args.get('page')!, ['max_items', 'max_bytes']);
  integer(page.get('max_items')!, 1n); integer(page.get('max_bytes')!, 65536n);
  const naps = args.get('include_naps')!;
  if (naps.kind !== 'boolean' || naps.value) return unavailable();
  string(args.get('workout_activity')!, 'running'); window(args.get('window')!, true);
  // Native registry forces lossless and unions/sorts SLEEP_METRICS +workouts.
  const metrics = ['sleep_awake', 'sleep_bedtime', 'sleep_core', 'sleep_deep', 'sleep_in_bed',
    'sleep_rem', 'sleep_total', 'sleep_wake', 'workouts'];
  return object([
    ['schema', text('healthmd.query_request')], ['schema_version', number('1')],
    ['dates', args.get('dates')!], ['page', args.get('page')!],
    ['metrics', object([['type', text('explicit')], ['metric_ids', { kind: 'array', items: metrics.map(text) }]])],
    ['sources', object([['type', text('all_available')]])],
    ['operation', object([['type', text('workout_sleep_alignment')], ['include_naps', naps],
      ['workout_activity', args.get('workout_activity')!], ['window', args.get('window')!]])],
  ]);
}
function workout(value: JsonValue): void {
  const entry = fields(value, ['workout_id', 'activity', 'start', 'end', 'details', 'evidence_ids']);
  for (const key of ['workout_id', 'activity', 'start', 'end']) string(entry.get(key)!);
  fields(entry.get('details')!, []); emptyArray(entry.get('evidence_ids')!);
}
function sleep(value: JsonValue): void {
  const entry = fields(value, ['session_id', 'owner_date', 'calendar_dates', 'classification',
    'completeness', 'start', 'end', 'local_start', 'local_end', 'calendar_timezone', 'analysis_start', 'analysis_end',
    'requested_window', 'elapsed_duration_seconds', 'observed_duration_seconds', 'untracked_duration_seconds',
    'asleep_duration_seconds', 'awake_duration_seconds', 'stage_durations_seconds', 'physiology', 'evidence', 'limitations']);
  for (const key of ['session_id', 'owner_date', 'start', 'end', 'local_start', 'local_end',
    'calendar_timezone', 'analysis_start', 'analysis_end']) string(entry.get(key)!);
  string(entry.get('classification')!, 'overnight'); string(entry.get('completeness')!, 'complete');
  for (const date of array(entry.get('calendar_dates')!)) string(date);
  window(entry.get('requested_window')!, false);
  for (const key of ['elapsed_duration_seconds', 'observed_duration_seconds', 'untracked_duration_seconds',
    'asleep_duration_seconds', 'awake_duration_seconds']) numeric(entry.get(key)!);
  const stages = entry.get('stage_durations_seconds')!;
  if (stages.kind !== 'object') return unavailable();
  for (const stage of stages.entries) numeric(stage.value);
  emptyArray(entry.get('physiology')!); emptyArray(entry.get('evidence')!);
  limitations(entry.get('limitations')!);
}

/** Closed representation guard: dates/UUID/history/authentication remain native-owned. */
function alignmentPage(value: JsonValue): void {
  const page = fields(value, ['schema', 'schema_version', 'coverage', 'evidence', 'items', 'limitations', 'metadata', 'sources']);
  string(page.get('schema')!, 'healthmd.query_response'); integer(page.get('schema_version')!, 1n);
  // packet/next_cursor are ABSENT. Do not synthesize nulls or traverse a cursor.
  emptyArray(page.get('evidence')!); limitations(page.get('limitations')!);
  for (const value of array(page.get('sources')!)) {
    const source = fields(value, ['schema', 'schema_version', 'digest']);
    string(source.get('schema')!); integer(source.get('schema_version')!); string(source.get('digest')!);
  }
  const metadata = page.get('metadata')!;
  if (metadata.kind !== 'object') return unavailable();
  const nativeMetadata = new Map<string, JsonValue>();
  for (const entry of metadata.entries) nativeMetadata.set(entry.key, entry.value);
  if (nativeMetadata.get('history_assessment')?.kind !== 'object') return unavailable();
  for (const key of ['activity_excluded_workout_count', 'aligned_workout_count', 'complete_alignment_count',
    'partial_alignment_count', 'physiology_sample_count', 'source_excluded_workout_count', 'unavailable_alignment_count']) {
    const count = nativeMetadata.get(key);
    if (count === undefined) return unavailable();
    integer(count);
  }
  // Preserve complete opaque native metadata, precise clocks and identities without revalidating policy.
  const coverage = fields(page.get('coverage')!, ['requested_range', 'available_range', 'status',
    'days_considered', 'days_with_values', 'missing']);
  dateRange(coverage.get('requested_range')!); dateRange(coverage.get('available_range')!);
  string(coverage.get('status')!, 'partial');
  integer(coverage.get('days_considered')!, 2n); integer(coverage.get('days_with_values')!, 1n);
  const missing = fields(array(coverage.get('missing')!, 1)[0]!, ['range', 'status'], ['reason']);
  dateRange(missing.get('range')!); string(missing.get('status')!, 'complete_empty');
  if (missing.has('reason')) string(missing.get('reason')!);
  const item = fields(array(page.get('items')!, 1)[0]!, ['type', 'workout_sleep_alignment']);
  string(item.get('type')!, 'workout_sleep_alignment');
  const alignment = fields(item.get('workout_sleep_alignment')!, ['alignment_id', 'workout', 'preceding_sleep',
    'following_sleep', 'seconds_from_preceding_sleep', 'seconds_until_following_sleep', 'physiology_sample_count',
    'status', 'evidence', 'limitations']);
  string(alignment.get('alignment_id')!); string(alignment.get('status')!, 'complete');
  workout(alignment.get('workout')!);
  // Generally optional native fields; this first complete two-sided scope requires both present/non-null.
  sleep(alignment.get('preceding_sleep')!); sleep(alignment.get('following_sleep')!);
  numeric(alignment.get('seconds_from_preceding_sleep')!); numeric(alignment.get('seconds_until_following_sleep')!);
  integer(alignment.get('physiology_sample_count')!, 0n);
  emptyArray(alignment.get('evidence')!); limitations(alignment.get('limitations')!);
}

/** One native-validated complete factual alignment in a partial-coverage page in the frozen typed scope. No public routing. */
export async function executePrivateTrainingAlignmentQuery(
  argumentsUtf8: Uint8Array, capability: NativeValidatedTrainingAlignmentQueryCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    const input = ownedBytes(argumentsUtf8, 8192); // Private closed scope, not a public argv limit.
    const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_validated_training_alignment_query' ||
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
    alignmentPage(parsed.value);
    return Object.freeze({ stdout: await prettyNativePage(parsed.value), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
