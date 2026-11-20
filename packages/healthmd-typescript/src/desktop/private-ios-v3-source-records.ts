import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { dataFields, ownedBytes, sameBytes, canonical, prettyNativePage } from './internal/native-query.js';

/** Native owns lossless v3 envelope, peer/UUID/history validation and complete page admission. */
export interface NativeValidatedSourceRecordsQueryCapability {
  readonly schema: 'healthmd.native_validated_source_records_query';
  readonly schemaVersion: 1;
  queryValidatedPage(queryJsonUtf8: Uint8Array): Promise<unknown>;
}
export class PrivateIosV3SourceRecordsScope extends Error {
  constructor() {
    super('Private native source records query unavailable.');
    this.name = 'PrivateIosV3SourceRecordsScope';
  }
}
const unavailable = (): never => { throw new PrivateIosV3SourceRecordsScope(); };
const tick = async (): Promise<void> => {};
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

export type AdvancedQueryInvocationResult =
  | Readonly<{ ok: true; queryJsonUtf8: Uint8Array; detailLevel: 'summary' | 'lossless'; allPages: boolean }>
  | Readonly<{ ok: false; errorUtf8: string }>;

/** Actual registry::query_invocation("healthmd_query", Value) boundary, not query authorization.
 * The private caller transfers an owned, valid lossless parser AST until this settles.
 * Serde parsing failures precede this function; native parser position strings are not invented here.
 */
export async function normalizeAdvancedQueryInvocation(value: JsonValue): Promise<AdvancedQueryInvocationResult> {
  const error = (errorUtf8: string): AdvancedQueryInvocationResult => Object.freeze({ ok: false, errorUtf8 });
  if (value.kind !== 'object') return error('arguments must be an object');
  const arguments_ = new Map<string, JsonValue>();
  for (const entry of value.entries) arguments_.set(entry.key, entry.value);
  // Source order: all_pages type, unknown outer key, request object, then detail level.
  const allPages = arguments_.get('all_pages');
  if (allPages !== undefined && allPages.kind !== 'boolean') return error('all_pages must be a boolean');
  if ([...arguments_.keys()].some(key => !['request', 'detail_level', 'all_pages'].includes(key))) {
    return error('unknown argument');
  }
  const query = arguments_.get('request');
  if (query?.kind !== 'object') return error('request must be an object');
  const detail = arguments_.get('detail_level');
  // Native as_str().unwrap_or("summary") deliberately defaults nonstring values too.
  const detailLevel = detail?.kind === 'string' ? detail.value : 'summary';
  if (detailLevel !== 'summary' && detailLevel !== 'lossless') return error('invalid detail_level');
  // The nested request is opaque Value. Reuse the locked Serde canonical writer, including
  // last-wins keys, UTF8 key order, u64/f64 policy and exact scalar formatting.
  return Object.freeze({ ok: true, queryJsonUtf8: await canonical(query), detailLevel,
    allPages: allPages?.kind === 'boolean' ? allPages.value : false });
}
function requestScope(value: JsonValue): void {
  const args = fields(value, ['request', 'detail_level']);
  string(args.get('detail_level')!, 'lossless');
  const query = args.get('request')!;
  const request = fields(query, ['schema', 'schema_version', 'metrics', 'dates', 'sources', 'operation', 'page']);
  string(request.get('schema')!, 'healthmd.query_request'); integer(request.get('schema_version')!, 1n);
  const metrics = fields(request.get('metrics')!, ['type', 'metric_ids']);
  string(metrics.get('type')!, 'explicit'); string(array(metrics.get('metric_ids')!, 1)[0]!, 'heart_rate');
  const dates = fields(request.get('dates')!, ['range', 'type']);
  string(dates.get('type')!, 'exact');
  const range = fields(dates.get('range')!, ['start_date', 'end_date']);
  string(range.get('start_date')!, '2026-07-02'); string(range.get('end_date')!, '2026-07-02');
  const sources = fields(request.get('sources')!, ['type']); string(sources.get('type')!, 'all_available');
  const operation = fields(request.get('operation')!, ['type']); string(operation.get('type')!, 'source_record_listing');
  const page = fields(request.get('page')!, ['max_items', 'max_bytes']);
  integer(page.get('max_items')!, 1n); integer(page.get('max_bytes')!, 65536n);
  // Advanced registry query passes this native request through unchanged. The purpose-bound
  // capability owns LOSSLESS on the envelope and supports_evidence_values admission.
}

function sourceDescriptor(value: JsonValue): void {
  const source = fields(value, ['schema', 'schema_version', 'digest']);
  string(source.get('schema')!); integer(source.get('schema_version')!); string(source.get('digest')!);
}
function reference(value: JsonValue): void {
  const ref = fields(value, ['evidence_id', 'locator', 'source', 'source_id']);
  string(ref.get('evidence_id')!); string(ref.get('source_id')!, 'apple_health');
  sourceDescriptor(ref.get('source')!);
  const locator = fields(ref.get('locator')!, ['type', 'owner_date', 'uuid']);
  string(locator.get('type')!, 'canonical_uuid'); string(locator.get('owner_date')!); string(locator.get('uuid')!);
}

/** Closed native-validated representation guard, not a replacement for native query/history policy. */
function sourceRecordsPage(value: JsonValue): void {
  const page = fields(value, ['schema', 'schema_version', 'coverage', 'evidence', 'items', 'limitations', 'metadata', 'sources']);
  string(page.get('schema')!, 'healthmd.query_response'); integer(page.get('schema_version')!, 1n);
  // Actual source omits packet/next_cursor; do not insert defaults or traverse a continuation.
  reference(array(page.get('evidence')!, 1)[0]!);
  for (const value of array(page.get('sources')!)) sourceDescriptor(value);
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
  const item = fields(array(page.get('items')!, 1)[0]!, ['type', 'evidence']);
  string(item.get('type')!, 'evidence');
  const record = fields(item.get('evidence')!, ['reference', 'value', 'metric_ids']);
  reference(record.get('reference')!);
  string(array(record.get('metric_ids')!, 1)[0]!, 'heart_rate');
  const typed = fields(record.get('value')!, ['type', 'value']);
  string(typed.get('type')!, 'canonical_healthkit_record');
  const payload = fields(typed.get('value')!, ['start', 'end']);
  // Native-approved strings stay strings: no Date/precision conversion or archive reinterpretation.
  string(payload.get('start')!); string(payload.get('end')!);
}

/** One native-validated lossless source-record page in the frozen typed scope. No public routing. */
export async function executePrivateSourceRecordsQuery(
  argumentsUtf8: Uint8Array, capability: NativeValidatedSourceRecordsQueryCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    const input = ownedBytes(argumentsUtf8, 8192); // Private closed scope, not a public argv limit.
    const args = await losslessJson.parse(input, { maximumBytes: 8192, yieldToHost: tick });
    if (!args.ok) return unavailable();
    requestScope(args.value); // Preserve the exact closed fence BEFORE generic normalization/native reflection.
    const invocation = await normalizeAdvancedQueryInvocation(args.value);
    if (!invocation.ok || invocation.detailLevel !== 'lossless' || invocation.allPages) return unavailable();
    const query = invocation.queryJsonUtf8;
    const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_validated_source_records_query' ||
        native.schemaVersion !== 1 || typeof native.queryValidatedPage !== 'function') return unavailable();
    const raw = await Reflect.apply(native.queryValidatedPage, capability, [ownedBytes(query, 8192)]);
    const reply = dataFields(raw, ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8']);
    if (reply.schema !== 'healthmd.native_validated_query_page' || reply.schemaVersion !== 1) return unavailable();
    const echoed = ownedBytes(reply.queryJsonUtf8, 8192);
    const response = ownedBytes(reply.responseJsonUtf8, 65536);
    if (!sameBytes(echoed, query)) return unavailable();
    const parsed = await losslessJson.parse(response, { maximumBytes: 65536, yieldToHost: tick });
    if (!parsed.ok) return unavailable();
    sourceRecordsPage(parsed.value);
    return Object.freeze({ stdout: await prettyNativePage(parsed.value), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
