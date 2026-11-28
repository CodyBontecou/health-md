import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { normalizeAdvancedQueryInvocation } from './private-ios-v3-source-records.js';
import { dataFields, ownedBytes, sameBytes, prettyNativePage } from './internal/native-query.js';

export interface NativeBoundSourceRecordsInvocation {
  readonly schema: 'healthmd.native_bound_query_invocation';
  readonly schemaVersion: 1;
  readonly detailLevel: 'lossless';
  readonly queryJsonUtf8: Uint8Array;
}
/** Native owns one immutable invocation and independently enforces it before query access.
 * The exposed frozen record/byte view is ownership metadata, not JS authentication.
 */
export interface NativeBoundSourceRecordsQueryCapability {
  readonly schema: 'healthmd.native_bound_source_records_query';
  readonly schemaVersion: 1;
  readonly invocation: NativeBoundSourceRecordsInvocation;
  queryValidatedPage(queryJsonUtf8: Uint8Array): Promise<unknown>;
}
export interface NativeBoundSourceRecordsInvocationV2 {
  readonly schema: 'healthmd.native_bound_query_invocation';
  readonly schemaVersion: 2;
  readonly detailLevel: 'lossless';
  readonly requestedQueryJsonUtf8: Uint8Array;
  readonly admittedQueryJsonUtf8: Uint8Array;
}
/** Native owns both views of one operation and admits them together before consuming its page. */
export interface NativeBoundSourceRecordsQueryCapabilityV2 {
  readonly schema: 'healthmd.native_bound_source_records_query';
  readonly schemaVersion: 2;
  readonly invocation: NativeBoundSourceRecordsInvocationV2;
  queryValidatedPage(requestedQueryJsonUtf8: Uint8Array, admittedQueryJsonUtf8: Uint8Array): Promise<unknown>;
}
export class PrivateIosV3BoundSourceRecordsScope extends Error {
  constructor() {
    super('Private native bound source records query unavailable.');
    this.name = 'PrivateIosV3BoundSourceRecordsScope';
  }
}
const unavailable = (): never => { throw new PrivateIosV3BoundSourceRecordsScope(); };
const tick = async (): Promise<void> => {};
function fields(value: JsonValue, keys: readonly string[]): Map<string, JsonValue> {
  if (value.kind !== 'object') return unavailable();
  const result = new Map<string, JsonValue>();
  for (const entry of value.entries) {
    if (!keys.includes(entry.key)) return unavailable();
    result.set(entry.key, entry.value);
  }
  if (keys.some(key => !result.has(key))) return unavailable();
  return result;
}
function text(value: JsonValue, expected?: string): void {
  if (value.kind !== 'string' || (expected !== undefined && value.value !== expected)) return unavailable();
}
function array(value: JsonValue): readonly JsonValue[] {
  if (value.kind !== 'array') return unavailable();
  return value.items;
}
function integer(value: JsonValue, expected?: bigint): void {
  if (value.kind !== 'number') return unavailable();
  const parsed = exactScalars.parseSerdeNumber(value.lexeme);
  if (!parsed || parsed.representation === 'binary64') return unavailable();
  const n = exactScalars.parseI64(parsed.decimal);
  if (n === undefined || n < 0n || (expected !== undefined && n !== expected)) return unavailable();
}
function outerFence(value: JsonValue): void {
  const args = fields(value, ['request', 'detail_level']);
  text(args.get('detail_level')!, 'lossless');
  const request = args.get('request')!;
  if (request.kind !== 'object') return unavailable();
  const entries = new Map<string, JsonValue>();
  for (const entry of request.entries) entries.set(entry.key, entry.value);
  const operation = fields(entries.get('operation')!, ['type']);
  text(operation.get('type')!, 'source_record_listing');
}
/** Native has already admitted complete typed/history/UUID/evidence semantics.
 * Check only the two scoped representation states; retain all native opaque payload fields.
 */
function nativePage(value: JsonValue, acceptsCursor = false): void {
  const keys = ['schema', 'schema_version', 'coverage', 'evidence', 'items', 'limitations', 'metadata', 'sources'];
  if (value.kind !== 'object') return unavailable();
  const cursor = value.entries.find(entry => entry.key === 'next_cursor')?.value;
  if (cursor !== undefined && acceptsCursor) {
    if (cursor.kind !== 'null' && cursor.kind !== 'string') return unavailable();
    keys.push('next_cursor');
  }
  if (value.entries.length !== keys.length) return unavailable();
  const page = fields(value, keys);
  text(page.get('schema')!, 'healthmd.query_response'); integer(page.get('schema_version')!, 1n);
  const coverage = fields(page.get('coverage')!, ['available_range', 'days_considered', 'days_with_values', 'missing', 'requested_range', 'status']);
  const status = coverage.get('status')!;
  if (status.kind !== 'string' || !['available', 'complete_empty'].includes(status.value)) return unavailable();
  integer(coverage.get('days_considered')!); integer(coverage.get('days_with_values')!);
  for (const name of ['available_range', 'requested_range']) {
    const range = fields(coverage.get(name)!, ['start_date', 'end_date']);
    text(range.get('start_date')!); text(range.get('end_date')!);
  }
  array(coverage.get('missing')!);
  for (const item of array(page.get('items')!)) {
    const entry = fields(item, ['type', 'evidence']);
    text(entry.get('type')!, 'evidence');
    if (entry.get('evidence')!.kind !== 'object') return unavailable();
  }
  for (const name of ['evidence', 'sources', 'limitations']) {
    if (array(page.get(name)!).some(entry => entry.kind !== 'object')) return unavailable();
  }
  const metadata = page.get('metadata')!;
  if (metadata.kind !== 'object') return unavailable();
  let history: JsonValue | undefined;
  for (const entry of metadata.entries) if (entry.key === 'history_assessment') history = entry.value;
  if (history?.kind !== 'object') return unavailable();
}

/** Private one-invocation native binding; no public router or caller-chosen native authority. */
export async function executePrivateBoundSourceRecordsQuery(
  argumentsUtf8: Uint8Array, capability: NativeBoundSourceRecordsQueryCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    const input = ownedBytes(argumentsUtf8, 8192);
    const parsed = await losslessJson.parse(input, { maximumBytes: 8192, yieldToHost: tick });
    if (!parsed.ok) return unavailable();
    outerFence(parsed.value); // Refuse unsupported outer/operation scope before port reflection.
    const native = dataFields(capability, ['schema', 'schemaVersion', 'invocation', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_bound_source_records_query' ||
        native.schemaVersion !== 1 || typeof native.queryValidatedPage !== 'function') return unavailable();
    const invocation = dataFields(native.invocation, ['schema', 'schemaVersion', 'detailLevel', 'queryJsonUtf8']);
    if (!Object.isFrozen(native.invocation) || invocation.schema !== 'healthmd.native_bound_query_invocation' ||
        invocation.schemaVersion !== 1 || invocation.detailLevel !== 'lossless') return unavailable();
    const bound = ownedBytes(invocation.queryJsonUtf8, 8192); // Snapshot before canonicalization can yield.
    const normalized = await normalizeAdvancedQueryInvocation(parsed.value);
    if (!normalized.ok || normalized.detailLevel !== 'lossless' || normalized.allPages ||
        !sameBytes(normalized.queryJsonUtf8, bound)) return unavailable();
    const raw = await Reflect.apply(native.queryValidatedPage, capability, [ownedBytes(bound, 8192)]);
    const reply = dataFields(raw, ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8']);
    if (reply.schema !== 'healthmd.native_validated_query_page' || reply.schemaVersion !== 1) return unavailable();
    const echoed = ownedBytes(reply.queryJsonUtf8, 8192);
    const response = ownedBytes(reply.responseJsonUtf8, 65536);
    if (!sameBytes(echoed, bound)) return unavailable();
    const value = await losslessJson.parse(response, { maximumBytes: 65536, yieldToHost: tick });
    if (!value.ok) return unavailable();
    nativePage(value.value);
    return Object.freeze({ stdout: await prettyNativePage(value.value), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}

/** Acquire the validated native-owned page for either of the existing private renderers. */
export async function readPrivateBoundSourceRecordsPageV2(
  argumentsUtf8: Uint8Array, capability: NativeBoundSourceRecordsQueryCapabilityV2,
): Promise<JsonValue> {
  const outcome = await readPrivateBoundSourceRecordsOutcomeV2(argumentsUtf8, capability, false);
  if (outcome.isError) return unavailable();
  return outcome.value;
}

const rejectedQueryMessage = 'The iPhone rejected the bounded query. Check dates, metrics, and readiness.';

async function boundCursor(query: Uint8Array): Promise<string | null> {
  const parsed = await losslessJson.parse(query, { maximumBytes: 8192, yieldToHost: tick });
  if (!parsed.ok || parsed.value.kind !== 'object') return unavailable();
  const pages = parsed.value.entries.filter(entry => entry.key === 'page');
  if (pages.length !== 1) return unavailable();
  const page = pages[0]?.value;
  if (page?.kind !== 'object') return unavailable();
  const cursors = page.entries.filter(entry => entry.key === 'cursor');
  if (cursors.length > 1) return unavailable();
  const cursor = cursors[0]?.value;
  if (cursor === undefined || cursor.kind === 'null') return null;
  if (cursor.kind === 'string') return cursor.value;
  return unavailable();
}

/** Read a bound page or the native MCP rejection resulting from that same invocation. */
export async function readPrivateBoundSourceRecordsOutcomeV2(
  argumentsUtf8: Uint8Array, capability: NativeBoundSourceRecordsQueryCapabilityV2,
  acceptsCursor = false,
): Promise<Readonly<{ value: JsonValue; isError: boolean }>> {
  try {
    const input = ownedBytes(argumentsUtf8, 8192);
    const native = dataFields(capability, ['schema', 'schemaVersion', 'invocation', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_bound_source_records_query' ||
        native.schemaVersion !== 2 || typeof native.queryValidatedPage !== 'function') return unavailable();
    const invocation = dataFields(native.invocation, ['schema', 'schemaVersion', 'detailLevel',
      'requestedQueryJsonUtf8', 'admittedQueryJsonUtf8']);
    if (!Object.isFrozen(native.invocation) || invocation.schema !== 'healthmd.native_bound_query_invocation' ||
        invocation.schemaVersion !== 2 || invocation.detailLevel !== 'lossless') return unavailable();
    const requested = ownedBytes(invocation.requestedQueryJsonUtf8, 8192);
    const admitted = ownedBytes(invocation.admittedQueryJsonUtf8, 8192);

    const parsed = await losslessJson.parse(input, { maximumBytes: 8192, yieldToHost: tick });
    if (!parsed.ok) return unavailable();
    outerFence(parsed.value);
    const normalized = await normalizeAdvancedQueryInvocation(parsed.value);
    if (!normalized.ok || normalized.detailLevel !== 'lossless' || normalized.allPages ||
        !sameBytes(normalized.queryJsonUtf8, requested)) return unavailable();
    if (acceptsCursor && await boundCursor(requested) !== await boundCursor(admitted)) return unavailable();

    const raw = await Reflect.apply(native.queryValidatedPage, capability,
      [ownedBytes(requested, 8192), ownedBytes(admitted, 8192)]);
    const reply = dataFields(raw, ['schema', 'schemaVersion', 'requestedQueryJsonUtf8',
      'admittedQueryJsonUtf8', 'responseJsonUtf8']);
    const isError = reply.schema === 'healthmd.native_validated_query_rejection';
    if ((!isError && reply.schema !== 'healthmd.native_validated_query_page') || reply.schemaVersion !== 2) {
      return unavailable();
    }
    const echoedRequested = ownedBytes(reply.requestedQueryJsonUtf8, 8192);
    const echoedAdmitted = ownedBytes(reply.admittedQueryJsonUtf8, 8192);
    const maximumBytes = isError ? 256 : 65536;
    const response = ownedBytes(reply.responseJsonUtf8, maximumBytes);
    if (!sameBytes(echoedRequested, requested) || !sameBytes(echoedAdmitted, admitted)) return unavailable();

    const value = await losslessJson.parse(response, { maximumBytes, yieldToHost: tick });
    if (!value.ok) return unavailable();
    if (isError) {
      if (value.value.kind !== 'object' || value.value.entries.length !== 2) return unavailable();
      const error = fields(value.value, ['error', 'message']);
      text(error.get('error')!, 'healthmd_query_rejected');
      text(error.get('message')!, rejectedQueryMessage);
    } else {
      nativePage(value.value, acceptsCursor);
    }
    return Object.freeze({ value: value.value, isError });
  } catch {
    return unavailable();
  }
}

/** Project one native-owned page using the separately bound requested and admitted query bytes. */
export async function executePrivateBoundSourceRecordsQueryV2(
  argumentsUtf8: Uint8Array, capability: NativeBoundSourceRecordsQueryCapabilityV2,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    const value = await readPrivateBoundSourceRecordsPageV2(argumentsUtf8, capability);
    return Object.freeze({ stdout: await prettyNativePage(value), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
