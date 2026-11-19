import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { dataFields, ownedBytes, sameBytes, canonical, prettyNativePage } from './internal/native-query.js';

/** Native owns summary v3 envelope, peer/UUID/history validation and complete page admission. */
export interface NativeValidatedWorkoutsQueryCapability {
  readonly schema: 'healthmd.native_validated_workouts_query';
  readonly schemaVersion: 1;
  queryValidatedPage(queryJsonUtf8: Uint8Array): Promise<unknown>;
}
export class PrivateIosV3WorkoutsScope extends Error {
  constructor() {
    super('Private native workouts query unavailable.');
    this.name = 'PrivateIosV3WorkoutsScope';
  }
}
const unavailable = (): never => { throw new PrivateIosV3WorkoutsScope(); };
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
function requestScope(value: JsonValue): JsonValue {
  const args = fields(value, ['dates', 'page']);
  const dates = fields(args.get('dates')!, ['range', 'type']);
  string(dates.get('type')!, 'exact');
  const range = fields(dates.get('range')!, ['start_date', 'end_date']);
  string(range.get('start_date')!, '2026-07-02'); string(range.get('end_date')!, '2026-07-02');
  const page = fields(args.get('page')!, ['max_items', 'max_bytes']);
  integer(page.get('max_items')!, 1n); integer(page.get('max_bytes')!, 65536n);
  // Source registry::query_invocation(healthmd_workouts): summary, explicit workouts.
  // Purpose-bound native capability owns summary on the v3 envelope; it is not a query JSON field.
  return object([
    ['schema', text('healthmd.query_request')], ['schema_version', number('1')],
    ['dates', args.get('dates')!], ['page', args.get('page')!],
    ['metrics', object([['type', text('explicit')],
      ['metric_ids', { kind: 'array', items: [text('workouts')] }]])],
    ['sources', object([['type', text('all_available')]])],
    ['operation', object([['type', text('workout_listing')]])],
  ]);
}

/** Closed native-validated representation guard, not a replacement for native query/history policy. */
function workoutPage(value: JsonValue): void {
  const page = fields(value, ['schema', 'schema_version', 'coverage', 'evidence', 'items', 'limitations', 'metadata', 'sources']);
  string(page.get('schema')!, 'healthmd.query_response'); integer(page.get('schema_version')!, 1n);
  // Actual source omits packet/next_cursor; do not insert defaults or traverse a continuation.
  emptyArray(page.get('evidence')!);
  for (const value of array(page.get('sources')!)) {
    const source = fields(value, ['schema', 'schema_version', 'digest']);
    string(source.get('schema')!); integer(source.get('schema_version')!); string(source.get('digest')!);
  }
  for (const value of array(page.get('limitations')!)) {
    const limitation = fields(value, ['code', 'message']);
    string(limitation.get('code')!); string(limitation.get('message')!);
  }
  const metadata = page.get('metadata')!;
  if (metadata.kind !== 'object') return unavailable();
  const history = metadata.entries.reduce<JsonValue | undefined>((last, next) =>
    next.key === 'history_assessment' ? next.value : last, undefined);
  if (history?.kind !== 'object') return unavailable();
  // Retain ALL opaque native-approved metadata, IDs, precise string clocks and uncertainty.
  const coverage = fields(page.get('coverage')!, ['requested_range', 'available_range', 'status',
    'days_considered', 'days_with_values', 'missing']);
  dateRange(coverage.get('requested_range')!); dateRange(coverage.get('available_range')!);
  string(coverage.get('status')!, 'available');
  integer(coverage.get('days_considered')!, 1n); integer(coverage.get('days_with_values')!, 1n);
  emptyArray(coverage.get('missing')!);
  const item = fields(array(page.get('items')!, 1)[0]!, ['type', 'workout']);
  string(item.get('type')!, 'workout');
  const workout = fields(item.get('workout')!, ['workout_id', 'activity', 'start', 'end', 'details', 'evidence_ids']);
  for (const key of ['workout_id', 'activity', 'start', 'end']) string(workout.get(key)!);
  // This first actual native witness has no detail/evidence values. Broader shapes need their own gate.
  fields(workout.get('details')!, []); emptyArray(workout.get('evidence_ids')!);
}

/** One native-validated summary workout page in the frozen typed scope. No public routing. */
export async function executePrivateWorkoutsQuery(
  argumentsUtf8: Uint8Array, capability: NativeValidatedWorkoutsQueryCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    const input = ownedBytes(argumentsUtf8, 8192); // Private closed scope, not a public argv limit.
    const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_validated_workouts_query' ||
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
    workoutPage(parsed.value);
    return Object.freeze({ stdout: await prettyNativePage(parsed.value), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
