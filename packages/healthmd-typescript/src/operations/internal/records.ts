import type { JsonValue } from '../../encoding/types.js';
import type { AgentDataQueryCheckpoint } from '../agent-data-cursor.types.js';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import { compareStrings } from '../../encoding/utf8.js';
import { lookupJsonPointer } from '../../encoding/json-pointer.js';
import { parseAgentDataGrantDate, parseAgentDataGrantInstant, compareAgentDataInstants, formatAgentDataUtcInstant } from '../../domain/agent-data-time.js';
import {
  AgentDataCatalogFailure, openAgentDataGrant, nativeObject, nativeArray, scalar, nullableScalar,
  snapshot, allowed, selection, identifiers, interval, fields, text, nativeFailure, indexFailure,
} from './agent-data.js';
import type { Grant, Scope, RecordScope } from './agent-data.js';
import type { NativeAgentDataRecordsPort, AgentDataRecordsContext } from '../agent-data-records.types.js';
import type { NativeAgentDataBacking, AgentDataCatalogPage, AgentDataCatalogPageResult } from '../agent-data-catalog.types.js';

const pause = async (): Promise<void> => {};
const maximumNdjsonLineBytes = 2_097_152;
const nil: JsonValue = { kind: 'null' };
const str = (value: string): JsonValue => ({ kind: 'string', value });
const num = (value: bigint | number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const obj = (value: Record<string, JsonValue>): JsonValue => ({ kind: 'object', entries: Object.entries(value).map(([key, value]) => ({ key, value })) });
const fail = (code: string, message = 'The Agent Data store could not complete the bounded read.'): never => { throw new AgentDataCatalogFailure(code, message, 'query'); };
export class AgentDataRecordsScope extends Error {
  constructor() { super('agent_data_records_conformance_scope_not_qualified'); }
}
interface IndexedRecord {
  scope: RecordScope;
  recordId: string; artifactId: string; locator: string; pointer: boolean;
  schema: string; schemaVersion: bigint | null; capture: string; lineCapability: object | null;
}
interface Artifact { count: bigint; capability: unknown; }
interface RecordsSnapshot { revision: string; records: IndexedRecord[]; artifacts: Map<string, Artifact>; }
export function ndjsonLineNumber(value: string): bigint {
  let at = value[0] === '+' ? 1 : 0, n = 0n;
  if (at === value.length) return 0n;
  for (; at < value.length; at++) {
    const digit = value.charCodeAt(at) - 48;
    if (digit < 0 || digit > 9) return 0n;
    n = n * 10n + BigInt(digit);
    if (n > 18446744073709551615n) return 0n;
  }
  return n;
}
async function load(port: NativeAgentDataRecordsPort, phase: 'open' | 'query', backing: NativeAgentDataBacking = 'database'): Promise<RecordsSnapshot> {
  let raw: unknown;
  try { raw = await port.loadRecordsSnapshot(); } catch { return indexFailure(phase); }
  const message = nativeFailure(raw);
  if (message !== undefined && phase === 'open') throw new AgentDataCatalogFailure('open', message, phase);
  try {
    const f = nativeObject(raw, ['status', 'schema', 'schemaVersion', 'backing', 'indexRevision', 'records', 'artifacts']);
    if (f.status !== 'success' || f.schema !== 'healthmd.native_agent_data_records_snapshot' || f.schemaVersion !== 1 || f.backing !== backing) throw Error('shape');
    const revision = scalar(f.indexRevision);
    // Copy ALL raw data descriptors and capability identities before parsing yields.
    const fields = ['metricIdsJson', 'sourceId', 'detailLevel', 'ownerDate', 'startTime', 'endTime', 'recordId', 'artifactId', 'locatorType', 'locatorValue', 'sourceSchema', 'sourceSchemaVersion', 'captureStatus'];
    const boundedLines = typeof port.readVerifiedNdjsonRecord === 'function';
    if (boundedLines) fields.push('lineCapability');
    const records = nativeArray(f.records).map(value => {
      const r = nativeObject(value, fields);
      const version = nullableScalar(r.sourceSchemaVersion);
      const parsedVersion = version === null ? null :
        (backing === 'database' ? exactScalars.parseI64(version) : exactScalars.parseU64(version));
      if (parsedVersion === undefined) throw Error('shape');
      const lineCapability = boundedLines ? r.lineCapability : null;
      if (lineCapability !== null && typeof lineCapability !== 'object') throw Error('shape');
      return {
        metricIdsJson: scalar(r.metricIdsJson), sourceId: scalar(r.sourceId), detailLevel: scalar(r.detailLevel),
        ownerDate: nullableScalar(r.ownerDate), startTime: nullableScalar(r.startTime), endTime: nullableScalar(r.endTime),
        recordId: scalar(r.recordId), artifactId: scalar(r.artifactId),
        pointer: scalar(r.locatorType) === 'json_pointer', locator: scalar(r.locatorValue),
        schema: scalar(r.sourceSchema), schemaVersion: parsedVersion !== null && parsedVersion < 0n ? null : parsedVersion,
        capture: scalar(r.captureStatus), lineCapability,
      };
    });
    const artifacts = new Map<string, Artifact>();
    for (const value of nativeArray(f.artifacts)) {
      const a = nativeObject(value, ['artifactId', 'byteCount', 'capability']);
      const id = scalar(a.artifactId), count = exactScalars.parseU64(scalar(a.byteCount));
      if (count === undefined || a.capability === null || typeof a.capability !== 'object') throw Error('shape');
      artifacts.set(id, { count, capability: a.capability });
    }
    const scopes = await snapshot({ status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot', schemaVersion: 1, backing, indexRevision: revision,
      records: records.map(r => ({ metricIdsJson: r.metricIdsJson, sourceId: r.sourceId, detailLevel: r.detailLevel, ownerDate: r.ownerDate, startTime: r.startTime, endTime: r.endTime })) }, backing);
    const indexed = records.map((r, i): IndexedRecord => ({ scope: scopes.records[i]!, recordId: r.recordId, artifactId: r.artifactId,
      locator: r.pointer ? r.locator : ndjsonLineNumber(r.locator).toString(), pointer: r.pointer, schema: r.schema, schemaVersion: r.schemaVersion, capture: r.capture,
      lineCapability: r.lineCapability }));
    indexed.sort(compareRecords);
    return { revision, records: indexed, artifacts };
  } catch { return indexFailure(phase); }
}
function option<T>(a: T | undefined, b: T | undefined, cmp: (a: T, b: T) => number): number {
  return a === undefined ? b === undefined ? 0 : -1 : b === undefined ? 1 : cmp(a, b);
}
function compareRecords(a: IndexedRecord, b: IndexedRecord): number {
  let n = option(a.scope.date, b.scope.date, (x, y) => x.days < y.days ? -1 : x.days > y.days ? 1 : 0)
    || option(a.scope.start, b.scope.start, compareAgentDataInstants);
  if (n) return n;
  for (let i = 0; i < Math.min(a.scope.metrics.length, b.scope.metrics.length); i++) {
    n = compareStrings(a.scope.metrics[i]!, b.scope.metrics[i]!); if (n) return n;
  }
  return a.scope.metrics.length - b.scope.metrics.length || compareStrings(a.scope.source, b.scope.source) || compareStrings(a.artifactId, b.artifactId)
    || compareStrings(a.pointer ? 'json:' + a.locator : 'ndjson:' + a.locator.padStart(20, '0'), b.pointer ? 'json:' + b.locator : 'ndjson:' + b.locator.padStart(20, '0'));
}
/** Caller AST is copied through data descriptors before any native await. */
function clone(value: unknown): JsonValue {
  const tag = Object.getOwnPropertyDescriptor(value as object, 'kind');
  if (!tag || !Object.hasOwn(tag, 'value')) throw Error('shape');
  switch (tag.value) {
    case 'null': nativeObject(value, ['kind']); return nil;
    case 'boolean': { const f = nativeObject(value, ['kind', 'value']); if (typeof f.value !== 'boolean') throw Error('shape'); return { kind: 'boolean', value: f.value }; }
    case 'string': return str(scalar(nativeObject(value, ['kind', 'value']).value));
    case 'number': { const lexeme = scalar(nativeObject(value, ['kind', 'lexeme']).lexeme); if (!exactScalars.parseSerdeNumber(lexeme)) throw Error('shape'); return { kind: 'number', lexeme }; }
    case 'array': return { kind: 'array', items: nativeArray(nativeObject(value, ['kind', 'items']).items).map(clone) };
    case 'object': return { kind: 'object', entries: nativeArray(nativeObject(value, ['kind', 'entries']).entries).map(raw => { const f = nativeObject(raw, ['key', 'value']); return { key: scalar(f.key), value: clone(f.value) }; }) };
    default: throw Error('shape');
  }
}
function query(input: JsonValue): Scope {
  if (input.kind !== 'object') throw Error('shape');
  const entries = new Map(input.entries.map(e => [e.key, e.value]));
  if ([...entries.keys()].some(k => !['metrics', 'sources', 'dates', 'times', 'detail_level'].includes(k))) throw Error('shape');
  const all = obj({ type: str('all_available') });
  const f = fields(obj({ metrics: entries.get('metrics')!, sources: entries.get('sources') ?? all, dates: entries.get('dates') ?? all, times: entries.get('times') ?? all, detail_level: entries.get('detail_level')! }), ['metrics', 'sources', 'dates', 'times', 'detail_level']);
  const metrics = selection(f.get('metrics')!, 'metric_ids'), sources = selection(f.get('sources')!, 'source_ids');
  identifiers(metrics, 512, 512); identifiers(sources, 128, 128);
  const dates = interval(f.get('dates')!, 'start_date', 'end_date', parseAgentDataGrantDate);
  const times = interval(f.get('times')!, 'start_inclusive', 'end_exclusive', parseAgentDataGrantInstant);
  const level = text(f.get('detail_level'));
  if (level !== 'common' && level !== 'lossless' || dates !== null && dates[0].days > dates[1].days || times !== null && compareAgentDataInstants(times[0], times[1]) >= 0) throw Error('shape');
  return { metrics, sources, dates, times, levels: [level] };
}
function matches(q: Scope, r: RecordScope): boolean {
  return r.metrics.some(m => q.metrics === null || q.metrics.includes(m)) && allowed({ ...q, metrics: null }, r);
}
function item(record: IndexedRecord, value: JsonValue): JsonValue {
  const r = record.scope;
  return obj({ type: str('record'), record_id: str(record.recordId), metric_ids: { kind: 'array', items: r.metrics.map(str) },
    source_id: str(r.source), detail_level: str(r.level), owner_date: r.date === undefined ? nil : str(r.date.text),
    start_time: r.start === undefined ? nil : str(formatAgentDataUtcInstant(r.start)), end_time: r.end === undefined ? nil : str(formatAgentDataUtcInstant(r.end)),
    capture_status: str(record.capture), artifact: obj({ artifact_id: str(record.artifactId), schema: str(record.schema), schema_version: record.schemaVersion === null ? nil : num(record.schemaVersion) }),
    locator: record.pointer ? obj({ type: str('json_pointer'), pointer: str(record.locator) }) : obj({ type: str('ndjson_line'), line: num(BigInt(record.locator)) }),
    inline: { kind: 'boolean', value: true }, value });
}
async function length(value: JsonValue): Promise<number> {
  let n = 0; await losslessJson.writeCanonical(value, { async write(bytes) { n += bytes.length; } }, pause); return n;
}
async function payload(port: Pick<NativeAgentDataRecordsPort, 'readVerifiedArtifact'>, artifact: Artifact): Promise<Uint8Array> {
  const bytes = await verifiedBytes(() => port.readVerifiedArtifact(artifact.capability));
  if (BigInt(bytes.length) !== artifact.count) return fail('healthmd_agent_store_corrupt', 'The Agent Data store failed its stored-byte integrity verification.');
  return bytes;
}
async function verifiedBytes(read: () => Promise<unknown>, maximum?: number): Promise<Uint8Array> {
  try {
    const raw = await read();
    const status = Object.getOwnPropertyDescriptor(raw as object, 'status');
    if (status?.value === 'failure') {
      const f = nativeObject(raw, ['status', 'reason']);
      if (f.reason === 'store_corrupt') return fail('healthmd_agent_store_corrupt', 'The Agent Data store failed its stored-byte integrity verification.');
      if (f.reason === 'index_invalid') return fail('healthmd_agent_index_invalid');
      if (f.reason === 'source_changed') return fail('healthmd_agent_source_changed');
      throw Error('shape');
    }
    const f = nativeObject(raw, ['status', 'bytes']);
    if (f.status !== 'success' || !(f.bytes instanceof Uint8Array)) throw Error('shape');
    if (maximum !== undefined && f.bytes.length > maximum) return fail('healthmd_agent_store_corrupt', 'The Agent Data store failed its stored-byte integrity verification.');
    return new Uint8Array(f.bytes);
  } catch (error) { if (error instanceof AgentDataCatalogFailure) throw error; return fail('healthmd_agent_index_invalid'); }
}
export function ndjsonLine(bytes: Uint8Array, target: bigint): Uint8Array {
  let start = 0, lineNumber = 0n, selected: Uint8Array | undefined;
  const inspect = (end: number): void => {
    ++lineNumber;
    if (end - start > maximumNdjsonLineBytes) fail('healthmd_agent_store_corrupt', 'The Agent Data store failed its stored-byte integrity verification.');
    if (lineNumber === target) {
      let trimmed = end;
      if (bytes[trimmed - 1] === 10) { --trimmed; if (trimmed > start && bytes[trimmed - 1] === 13) --trimmed; }
      selected = bytes.subarray(start, trimmed);
    }
    start = end;
  };
  // Match split_inclusive(LF): ALL line sizes are checked before decoding the
  // selected line; unselected bytes need not be UTF8 or JSON. Final LF adds no line.
  for (let at = 0; at < bytes.length; at++) if (bytes[at] === 10) inspect(at + 1);
  if (start < bytes.length) inspect(bytes.length);
  return selected ?? fail('healthmd_agent_source_changed');
}
async function ndjsonValue(selected: Uint8Array): Promise<JsonValue> {
  const parsed = await losslessJson.parse(selected, { maximumBytes: selected.length, yieldToHost: pause });
  if (!parsed.ok) return fail('healthmd_agent_source_changed');
  const value = lookupJsonPointer(parsed.value, '/record');
  return value === undefined ? fail('healthmd_agent_source_changed') : value;
}
async function readRecordValue(port: NativeAgentDataRecordsPort, current: RecordsSnapshot, r: IndexedRecord, cache: Map<string, JsonValue>): Promise<JsonValue> {
  const a = current.artifacts.get(r.artifactId);
  if (!a) return fail('healthmd_agent_index_invalid');
  let value: JsonValue;
  if (r.pointer) {
    let document = cache.get(r.artifactId);
    if (document === undefined) {
      const bytes = await payload(port, a);
      const result = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: pause });
      if (!result.ok) return fail('healthmd_agent_source_changed');
      document = result.value; cache.set(r.artifactId, document);
    }
    const found = lookupJsonPointer(document, r.locator);
    if (found === undefined) return fail('healthmd_agent_source_changed');
    value = found;
  } else {
    const bounded = port.readVerifiedNdjsonRecord?.bind(port);
    const selected = bounded
      ? await verifiedBytes(() => bounded(a.capability, r.lineCapability ?? fail('healthmd_agent_index_invalid')), maximumNdjsonLineBytes)
      : ndjsonLine(await payload(port, a), BigInt(r.locator));
    value = await ndjsonValue(selected);
  }
  return value;
}
/** Projection uses the exact already-admitted snapshot and its native capabilities. */
export async function recordsFromSnapshot(port: NativeAgentDataRecordsPort, grant: Grant, current: RecordsSnapshot, p: AgentDataCatalogPage, q: Scope, checkpoint?: AgentDataQueryCheckpoint): Promise<AgentDataCatalogPageResult> {
  const selected = current.records.filter(r => allowed(grant, r.scope) && matches(q, r.scope));
  if (p.offset > BigInt(selected.length)) return fail('healthmd_agent_cursor_invalid', 'The Agent Data cursor is invalid.');
  const cache = new Map<string, JsonValue>(), items: JsonValue[] = []; let total = 0;
  for (let at = Number(p.offset); at < selected.length && items.length < p.maxItems; at++) {
    checkpoint?.();
    const r = selected[at]!;
    const value = await readRecordValue(port, current, r, cache);
    checkpoint?.();
    let output = item(r, value), size = await length(output);
    if (size > p.maxBytes) {
      if (output.kind !== 'object') return fail('healthmd_agent_query_failed');
      output = { kind: 'object', entries: [...output.entries.filter(e => e.key !== 'value' && e.key !== 'inline'), { key: 'inline', value: { kind: 'boolean', value: false } }, { key: 'read_with', value: str('healthmd_data_record_read') }] };
      size = await length(output);
    }
    if (size > p.maxBytes) return fail('healthmd_agent_page_too_small', 'The requested Agent Data page is too small for record metadata.');
    if (items.length && total + size > p.maxBytes) break;
    total += size; items.push(output);
  }
  const next = p.offset + BigInt(items.length);
  return { indexRevision: current.revision, items, nextOffset: next < BigInt(selected.length) ? next : null };
}
export function copyRecordsQuery(value: JsonValue): Scope { return query(clone(value)); }
/** Owns and validates once, then serializes the source typed Records operation. */
export function copyRecordsInvocation(value: JsonValue): { scope: Scope; operation: JsonValue } {
  const scope = copyRecordsQuery(value);
  const all = (): JsonValue => obj({ type: str('all_available') });
  const explicit = (values: string[] | null, key: string): JsonValue => values === null ? all() : obj({ type: str('explicit'), [key]: { kind: 'array', items: values.map(str) } });
  const operation = obj({ type: str('records'), metrics: explicit(scope.metrics, 'metric_ids'), sources: explicit(scope.sources, 'source_ids'),
    dates: scope.dates === null ? all() : obj({ type: str('exact'), start_date: str(scope.dates[0].text), end_date: str(scope.dates[1].text) }),
    times: scope.times === null ? all() : obj({ type: str('exact'), start_inclusive: str(formatAgentDataUtcInstant(scope.times[0])), end_exclusive: str(formatAgentDataUtcInstant(scope.times[1])) }),
    detail_level: str(scope.levels[0]!) });
  return { scope, operation };
}
export async function openAgentDataRecords(port: NativeAgentDataRecordsPort): Promise<AgentDataRecordsContext> {
  const grant = await openAgentDataGrant(port);
  await load(port, 'open');
  return {
    async records(page, queryJson) {
      let p: AgentDataCatalogPage, q: Scope;
      try {
        const raw = nativeObject(page, ['maxItems', 'maxBytes', 'offset']);
        if (typeof raw.maxItems !== 'number' || !Number.isInteger(raw.maxItems) || raw.maxItems < 1 || raw.maxItems > 1000 || typeof raw.maxBytes !== 'number' || !Number.isInteger(raw.maxBytes) || raw.maxBytes < 1 || raw.maxBytes > 1048576 || typeof raw.offset !== 'bigint' || raw.offset < 0n || raw.offset > 18446744073709551615n) throw Error('shape');
        p = { maxItems: raw.maxItems, maxBytes: raw.maxBytes, offset: raw.offset }; q = copyRecordsQuery(queryJson);
      } catch { return fail('query_arguments', 'invalid agent data records query'); }
      const current = await load(port, 'query');
      return recordsFromSnapshot(port, grant, current, p, q);
    },
  };
}

export { load as loadRecordsSnapshot, readRecordValue, payload as readVerifiedPayload };
export type { IndexedRecord, RecordsSnapshot };
