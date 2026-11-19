import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { decodeUtf8 } from '../encoding/utf8.js';
import { dataFields, ownedBytes, sameBytes, canonical } from './internal/native-query.js';

/** Supplied only by an owning native iPhone v3 summary-query host, never argv or a file loader. */
export interface NativeValidatedMetricSeriesQueryCapability {
  readonly schema: 'healthmd.native_validated_metric_series_query';
  readonly schemaVersion: 1;
  queryValidatedPage(queryJsonUtf8: Uint8Array): Promise<unknown>;
}
export class PrivateIosV3MetricSeriesScope extends Error {
  constructor() {
    super('Private native metric query unavailable.');
    this.name = 'PrivateIosV3MetricSeriesScope';
  }
}
const unavailable = (): never => { throw new PrivateIosV3MetricSeriesScope(); };
const tick = async (): Promise<void> => {};
const stringNode = (value: string): JsonValue => ({ kind: 'string', value });
const numberNode = (lexeme: string): JsonValue => ({ kind: 'number', lexeme });
const object = (entries: readonly (readonly [string, JsonValue])[]): JsonValue => ({
  kind: 'object', entries: entries.map(([key, value]) => ({ key, value })),
});

function fields(value: JsonValue, keys: readonly string[]): Map<string, JsonValue> {
  if (value.kind !== 'object') return unavailable();
  const result = new Map<string, JsonValue>();
  for (const entry of value.entries) {
    if (!keys.includes(entry.key)) return unavailable();
    result.set(entry.key, entry.value); // serde Value duplicate-last-wins, never prototype lookup.
  }
  if (result.size !== keys.length) return unavailable();
  return result;
}
function string(value: JsonValue, expected?: string): string {
  if (value.kind !== 'string' || (expected !== undefined && value.value !== expected)) return unavailable();
  return value.value;
}
function array(value: JsonValue, length: number): readonly JsonValue[] {
  if (value.kind !== 'array' || value.items.length !== length) return unavailable();
  return value.items;
}
function integer(value: JsonValue, signed: boolean): bigint {
  if (value.kind !== 'number') return unavailable();
  const parsed = exactScalars.parseSerdeNumber(value.lexeme);
  if (!parsed || parsed.representation === 'binary64') return unavailable();
  const result = signed ? exactScalars.parseI64(parsed.decimal) : exactScalars.parseU64(parsed.decimal);
  if (result === undefined) return unavailable();
  return result;
}
function exactInteger(value: JsonValue, expected: bigint): void {
  if (integer(value, false) !== expected) return unavailable();
}
function range(value: JsonValue, start: string, end: string): void {
  const members = fields(value, ['start_date', 'end_date']);
  string(members.get('start_date')!, start);
  string(members.get('end_date')!, end);
}
function source(value: JsonValue): string {
  const members = fields(value, ['schema', 'schema_version', 'digest']);
  string(members.get('schema')!, 'healthmd.health_data');
  exactInteger(members.get('schema_version')!, 8n);
  const digest = string(members.get('digest')!);
  if (!/^[0-9a-f]{64}$/.test(digest)) return unavailable();
  return digest;
}
function evidence(value: JsonValue, sourceDigest: string): void {
  const members = fields(value, ['evidence_id', 'locator', 'source', 'source_id']);
  string(members.get('evidence_id')!, 'evidence-steps-2026-03-15');
  string(members.get('source_id')!, 'apple_health');
  if (source(members.get('source')!) !== sourceDigest) return unavailable();
  const locator = fields(members.get('locator')!, ['type', 'owner_date', 'uuid']);
  string(locator.get('type')!, 'canonical_uuid');
  string(locator.get('owner_date')!, '2026-03-15');
  string(locator.get('uuid')!, 'a1700000-0000-4000-8000-000000000010');
}

function requestScope(argumentsValue: JsonValue): JsonValue {
  const members = fields(argumentsValue, ['dates', 'metrics', 'page', 'sources']);
  const dates = fields(members.get('dates')!, ['type', 'range']);
  string(dates.get('type')!, 'exact');
  range(dates.get('range')!, '2026-03-15', '2026-03-16');
  const metrics = fields(members.get('metrics')!, ['type', 'metric_ids']);
  string(metrics.get('type')!, 'explicit');
  string(array(metrics.get('metric_ids')!, 1)[0]!, 'steps');
  const sources = fields(members.get('sources')!, ['type']);
  string(sources.get('type')!, 'all_available');
  const page = fields(members.get('page')!, ['max_items', 'max_bytes']);
  exactInteger(page.get('max_items')!, 250n);
  exactInteger(page.get('max_bytes')!, 262144n);
  // Supplied page is intentionally retained: no default cursor:null is inserted.
  return object([
    ['schema', stringNode('healthmd.query_request')], ['schema_version', numberNode('1')],
    ['dates', members.get('dates')!], ['metrics', members.get('metrics')!],
    ['sources', members.get('sources')!], ['page', members.get('page')!],
    ['operation', object([['type', stringNode('metric_series')]])],
  ]);
}

/** This is a bounded one-metric profile guard, supplementary to complete native validation. */
function metricPage(value: JsonValue): void {
  const page = fields(value, ['schema', 'schema_version', 'coverage', 'evidence', 'items',
    'limitations', 'next_cursor', 'sources']);
  string(page.get('schema')!, 'healthmd.query_response');
  exactInteger(page.get('schema_version')!, 1n);
  // Metadata and packet are ABSENT in the source representation; do not fabricate null/defaults.
  string(page.get('next_cursor')!); // Opaque: preserve all scalar bytes; never decode, trim or follow.
  array(page.get('limitations')!, 0);
  const digest = source(array(page.get('sources')!, 1)[0]!);
  evidence(array(page.get('evidence')!, 1)[0]!, digest);
  const coverage = fields(page.get('coverage')!, ['requested_range', 'available_range', 'status',
    'days_considered', 'days_with_values', 'missing']);
  range(coverage.get('requested_range')!, '2026-03-15', '2026-03-16');
  range(coverage.get('available_range')!, '2026-03-15', '2026-03-16');
  string(coverage.get('status')!, 'available');
  exactInteger(coverage.get('days_considered')!, 2n);
  exactInteger(coverage.get('days_with_values')!, 1n);
  const missing = fields(array(coverage.get('missing')!, 1)[0]!, ['range', 'status', 'reason']);
  range(missing.get('range')!, '2026-03-16', '2026-03-16');
  string(missing.get('status')!, 'complete_empty');
  if (string(missing.get('reason')!).length === 0) return unavailable();
  const item = fields(array(page.get('items')!, 1)[0]!, ['type', 'metric']);
  string(item.get('type')!, 'metric');
  const metric = fields(item.get('metric')!, ['metric_id', 'display_name', 'owner_date', 'value',
    'status', 'evidence', 'limitations']);
  string(metric.get('metric_id')!, 'steps');
  if (string(metric.get('display_name')!).length === 0) return unavailable();
  string(metric.get('owner_date')!, '2026-03-15');
  string(metric.get('status')!, 'available');
  array(metric.get('limitations')!, 0);
  evidence(array(metric.get('evidence')!, 1)[0]!, digest);
  const amount = fields(metric.get('value')!, ['type', 'value']);
  string(amount.get('type')!, 'count');
  integer(amount.get('value')!, true); // Native count is i64; no JS Number conversion.
}

/** Insert only Serde pretty whitespace into already canonical, string-escaped scalar tokens. */
async function prettyNativePage(value: JsonValue): Promise<string> {
  const compact = decodeUtf8(await canonical(value));
  if (compact === undefined) return unavailable();
  let result = '';
  let depth = 0;
  let quoted = false;
  let escaped = false;
  const indent = () => '  '.repeat(depth);
  for (let at = 0; at < compact.length; at += 1) {
    const char = compact[at]!;
    if (quoted) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') {
      quoted = true;
      result += char;
    } else if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']';
      result += char;
      if (compact[at + 1] === close) { result += close; at += 1; }
      else { depth += 1; result += '\n' + indent(); }
    } else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth < 0) return unavailable();
      result += '\n' + indent() + char;
    } else if (char === ',') result += ',\n' + indent();
    else if (char === ':') result += ': ';
    else result += char;
  }
  if (quoted || escaped || depth !== 0) return unavailable();
  return result + '\n';
}

/** Private fixed source scope, one native validated nonempty summary page. No public route. */
export async function executePrivateMetricSeriesQuery(
  argumentsUtf8: Uint8Array, capability: NativeValidatedMetricSeriesQueryCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    const input = ownedBytes(argumentsUtf8, 8_192); // Private profile limit, not a product argv quota.
    const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_validated_metric_series_query' ||
        native.schemaVersion !== 1 || typeof native.queryValidatedPage !== 'function') return unavailable();
    const parsed = await losslessJson.parse(input, { maximumBytes: 8_192, yieldToHost: tick });
    if (!parsed.ok) return unavailable();
    const request = await canonical(requestScope(parsed.value));
    const raw = await Reflect.apply(native.queryValidatedPage, capability, [ownedBytes(request, 8_192)]);
    const reply = dataFields(raw, ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8']);
    if (reply.schema !== 'healthmd.native_validated_query_page' || reply.schemaVersion !== 1) return unavailable();
    const echoed = ownedBytes(reply.queryJsonUtf8, 8_192);
    const response = ownedBytes(reply.responseJsonUtf8, 262_144);
    if (!sameBytes(echoed, request)) return unavailable();
    const page = await losslessJson.parse(response, { maximumBytes: 262_144, yieldToHost: tick });
    if (!page.ok) return unavailable();
    metricPage(page.value);
    return Object.freeze({ stdout: await prettyNativePage(page.value), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
