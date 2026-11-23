import type { JsonValue } from '../../encoding/types.js';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import { encodeUtf8, compareStrings } from '../../encoding/utf8.js';
import {
  parseAgentDataGrantDate, parseAgentDataStoredDate,
  parseAgentDataGrantInstant, parseAgentDataStoredInstant,
  compareAgentDataInstants, formatAgentDataUtcInstant,
} from '../../domain/agent-data-time.js';
import type { AgentDataDate, AgentDataInstant } from '../../domain/agent-data-time.types.js';
import type {
  NativeAgentDataBacking, NativeAgentDataCatalogPort, AgentDataCatalogContext,
  AgentDataCatalogPage, AgentDataCatalogPageResult,
} from '../agent-data-catalog.types.js';

type Phase = 'open' | 'query';
export class AgentDataCatalogFailure extends Error {
  constructor(readonly code: string, message: string, readonly phase: Phase) {
    super(message);
    this.name = 'AgentDataCatalogFailure';
  }
}
const fail = (code: string, message: string, phase: Phase): never => {
  throw new AgentDataCatalogFailure(code, message, phase);
};
class ShapeFailure extends Error {}
const bad = (): never => { throw new ShapeFailure(); };
const pause = async (): Promise<void> => {};
const nil: JsonValue = { kind: 'null' };
const str = (value: string): JsonValue => ({ kind: 'string', value });
const obj = (fields: Record<string, JsonValue>): JsonValue => ({
  kind: 'object', entries: Object.entries(fields).map(([key, value]) => ({ key, value })),
});
const optionalText = (value: string | undefined): JsonValue => value === undefined ? nil : str(value);

/** Native data is copied through own data descriptors, without invoking accessors. */
function nativeObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return bad();
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(k => typeof k !== 'string' || !keys.includes(k))) return bad();
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !(Object.hasOwn(d, 'value'))) return bad();
    out[key] = d.value;
  }
  return out;
}
function scalar(value: unknown): string {
  if (typeof value !== 'string' || encodeUtf8(value) === undefined) return bad();
  return value;
}
function nullableScalar(value: unknown): string | null {
  return value === null ? null : scalar(value);
}
function nativeArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) return bad();
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1) return bad();
  const out: unknown[] = [];
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !(Object.hasOwn(d, 'value'))) return bad();
    out.push(d.value);
  }
  return out;
}
async function parse(text: string): Promise<JsonValue | undefined> {
  const bytes = encodeUtf8(text);
  if (bytes === undefined) return undefined;
  const result = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: pause });
  return result.ok ? result.value : undefined;
}
/** Value is parsed before the owning Serde struct: every duplicate is last-wins. */
function fields(value: JsonValue, keys: readonly string[]): Map<string, JsonValue> {
  if (value.kind !== 'object') return bad();
  const out = new Map(value.entries.map(e => [e.key, e.value]));
  if (out.size !== keys.length || [...out.keys()].some(k => !keys.includes(k))) return bad();
  return out;
}
function text(value: JsonValue | undefined): string {
  return value?.kind === 'string' ? value.value : bad();
}
function strings(value: JsonValue | undefined): string[] {
  return value?.kind === 'array' ? value.items.map(x => text(x)) : bad();
}
function integer(value: JsonValue | undefined): bigint {
  if (value?.kind !== 'number') return bad();
  const number = exactScalars.parseSerdeNumber(value.lexeme);
  if (!number || number.representation === 'binary64') return bad();
  return BigInt(number.decimal);
}
function selection(value: JsonValue, key: string): string[] | null {
  if (value.kind !== 'object') return bad();
  const tag = text(new Map(value.entries.map(e => [e.key, e.value])).get('type'));
  if (tag === 'all_available') { fields(value, ['type']); return null; }
  if (tag !== 'explicit') return bad();
  return strings(fields(value, ['type', key]).get(key));
}
function identifiers(values: string[] | null, count: number, length: number): void {
  if (values === null) return;
  if (!values.length || values.length > count || new Set(values).size !== values.length) return bad();
  for (const value of values) {
    if (!value.length || encodeUtf8(value)!.length > length || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) return bad();
  }
}
interface Scope {
  metrics: string[] | null;
  sources: string[] | null;
  dates: readonly [AgentDataDate, AgentDataDate] | null;
  times: readonly [AgentDataInstant, AgentDataInstant] | null;
  levels: string[];
}
interface Grant extends Scope { bulkDownload: boolean; }
function interval<T>(value: JsonValue, start: string, end: string, parser: (s: string) => T | undefined): readonly [T, T] | null {
  if (value.kind !== 'object') return bad();
  const tag = text(new Map(value.entries.map(e => [e.key, e.value])).get('type'));
  if (tag === 'all_available') { fields(value, ['type']); return null; }
  if (tag !== 'exact') return bad();
  const f = fields(value, ['type', start, end]);
  const a = parser(text(f.get(start))), b = parser(text(f.get(end)));
  return a === undefined || b === undefined ? bad() : [a, b];
}
function decodeGrant(value: JsonValue): Grant {
  const f = fields(value, ['schema', 'schema_version', 'metrics', 'sources', 'dates', 'times', 'detail_levels', 'bulk_download']);
  const schema = text(f.get('schema')), version = integer(f.get('schema_version'));
  if (version < 0n || version > 65535n) return bad();
  const metrics = selection(f.get('metrics')!, 'metric_ids');
  const sources = selection(f.get('sources')!, 'source_ids');
  const dates = interval(f.get('dates')!, 'start_date', 'end_date', parseAgentDataGrantDate);
  const times = interval(f.get('times')!, 'start_inclusive', 'end_exclusive', parseAgentDataGrantInstant);
  const levels = strings(f.get('detail_levels'));
  const bulk = f.get('bulk_download');
  if (levels.some(s => s !== 'common' && s !== 'lossless') || bulk?.kind !== 'boolean') return bad();
  if (schema !== 'healthmd.agent_data_grant' || version !== 1n) return bad();
  identifiers(metrics, 512, 512); identifiers(sources, 128, 128);
  if (dates !== null && dates[0].days > dates[1].days) return bad();
  if (times !== null && compareAgentDataInstants(times[0], times[1]) >= 0) return bad();
  if (!levels.length || new Set(levels).size !== levels.length) return bad();
  return { metrics, sources, dates, times, levels, bulkDownload: bulk.value };
}
interface RecordScope {
  metrics: string[];
  source: string;
  level: 'common' | 'lossless';
  date: AgentDataDate | undefined;
  start: AgentDataInstant | undefined;
  end: AgentDataInstant | undefined;
}
interface Snapshot { revision: string; records: RecordScope[]; }
async function snapshot(value: unknown, backing: NativeAgentDataBacking = 'database'): Promise<Snapshot> {
  const f = nativeObject(value, ['status', 'schema', 'schemaVersion', 'backing', 'indexRevision', 'records']);
  if (f.status !== 'success' || f.schema !== 'healthmd.native_agent_data_catalog_snapshot' || f.schemaVersion !== 1 || f.backing !== backing) return bad();
  const revision = scalar(f.indexRevision);
  const records: RecordScope[] = [];
  const owned = nativeArray(f.records).map(raw => {
    const r = nativeObject(raw, ['metricIdsJson', 'sourceId', 'detailLevel', 'ownerDate', 'startTime', 'endTime']);
    return { metricText: scalar(r.metricIdsJson), source: scalar(r.sourceId), detail: scalar(r.detailLevel),
      date: nullableScalar(r.ownerDate), start: nullableScalar(r.startTime), end: nullableScalar(r.endTime) };
  });
  for (const { metricText, source, detail, date, start, end } of owned) {
    const parsed = await parse(metricText);
    let metrics: string[] = [];
    // SQLite's Vec<String> decoder defaults the entire value on any invalid element.
    if (parsed?.kind === 'array' && parsed.items.every(x => x.kind === 'string')) metrics = parsed.items.map(x => text(x));
    records.push({ metrics, source, level: detail === 'lossless' ? 'lossless' : 'common',
      date: date === null ? undefined : parseAgentDataStoredDate(date),
      start: start === null ? undefined : parseAgentDataStoredInstant(start),
      end: end === null ? undefined : parseAgentDataStoredInstant(end) });
  }
  return { revision, records };
}
function allowed(grant: Scope, record: RecordScope): boolean {
  if (!grant.levels.includes(record.level) || !record.metrics.length ||
      !record.metrics.every(m => grant.metrics === null || grant.metrics.includes(m)) ||
      grant.sources !== null && !grant.sources.includes(record.source)) return false;
  if (grant.dates !== null && (record.date === undefined || record.date.days < grant.dates[0].days || record.date.days > grant.dates[1].days)) return false;
  if (grant.times !== null) {
    const start = record.start ?? record.end;
    if (start === undefined) return false;
    const end = record.end ?? start;
    const [lo, hi] = grant.times;
    return compareAgentDataInstants(end, start) > 0
      ? compareAgentDataInstants(start, hi) < 0 && compareAgentDataInstants(end, lo) > 0
      : compareAgentDataInstants(start, lo) >= 0 && compareAgentDataInstants(start, hi) < 0;
  }
  return true;
}
interface Aggregate {
  metric: string; source: string; level: string; count: bigint;
  firstDate?: AgentDataDate; lastDate?: AgentDataDate;
  firstTime?: AgentDataInstant; lastTime?: AgentDataInstant;
}
function aggregate(records: readonly RecordScope[], grant: Grant): JsonValue[] {
  const metrics = new Map<string, Map<string, Map<string, Aggregate>>>();
  for (const record of records) {
    if (!allowed(grant, record)) continue;
    for (const metric of record.metrics) {
      let sources = metrics.get(metric);
      if (!sources) { sources = new Map(); metrics.set(metric, sources); }
      let levels = sources.get(record.source);
      if (!levels) { levels = new Map(); sources.set(record.source, levels); }
      let a = levels.get(record.level);
      if (!a) { a = { metric, source: record.source, level: record.level, count: 0n }; levels.set(record.level, a); }
      a.count++;
      if (record.date !== undefined) {
        if (!a.firstDate || record.date.days < a.firstDate.days) a.firstDate = record.date;
        if (!a.lastDate || record.date.days > a.lastDate.days) a.lastDate = record.date;
      }
      if (record.start !== undefined) {
        if (!a.firstTime || compareAgentDataInstants(record.start, a.firstTime) < 0) a.firstTime = record.start;
        if (!a.lastTime || compareAgentDataInstants(record.start, a.lastTime) > 0) a.lastTime = record.start;
      }
    }
  }
  const sorted: Aggregate[] = [];
  for (const sources of metrics.values()) for (const levels of sources.values()) sorted.push(...levels.values());
  sorted.sort((a, b) => compareStrings(a.metric, b.metric) || compareStrings(a.source, b.source) || compareStrings(a.level, b.level));
  return sorted.map(a => obj({
    type: str('metric'), metric_id: str(a.metric), source_id: str(a.source), detail_level: str(a.level),
    record_count: { kind: 'number', lexeme: a.count.toString() },
    coverage: obj({ first_owner_date: optionalText(a.firstDate?.text), last_owner_date: optionalText(a.lastDate?.text),
      first_time: optionalText(a.firstTime === undefined ? undefined : formatAgentDataUtcInstant(a.firstTime)),
      last_time: optionalText(a.lastTime === undefined ? undefined : formatAgentDataUtcInstant(a.lastTime)) }),
  }));
}
function queryFailure(code: string, message: string): never { return fail(code, message, 'query'); }
const nativeMessages: Readonly<Record<string, string>> = {
  database_unavailable: 'the Agent Data database could not be opened',
  database_missing: 'the Agent Data database does not exist; run `healthmd data import`',
  store_metadata_invalid: 'the Agent Data store metadata is invalid',
  grant_unavailable: 'the Agent Data grant could not be read',
  grant_invalid_json: 'the Agent Data grant is not valid JSON',
  grant_too_large: 'the Agent Data grant must be a bounded non-symlink file',
  database_not_healthmd: 'the file is not an imported Health.md Agent Data database',
  database_newer: 'the Agent Data database was created by a newer Health.md version',
  index_invalid: 'the Agent Data index could not be loaded',
};
function nativeFailure(value: unknown): string | undefined {
  try {
    const f = nativeObject(value, ['status', 'reason']);
    if (f.status === 'failure' && typeof f.reason === 'string' && Object.hasOwn(nativeMessages, f.reason)) return nativeMessages[f.reason];
  } catch { /* A malformed native reply is never an application-supplied error. */ }
  return undefined;
}
const indexFailure = (phase: Phase): never => phase === 'open'
  ? fail('open', 'the Agent Data index could not be loaded', phase)
  : fail('healthmd_agent_index_failed', 'The Agent Data store could not complete the bounded read.', phase);
async function loadSnapshot(port: NativeAgentDataCatalogPort, phase: Phase, backing: NativeAgentDataBacking = 'database'): Promise<Snapshot> {
  let raw: unknown;
  try { raw = await port.loadSnapshot(); } catch { return indexFailure(phase); }
  const message = nativeFailure(raw);
  if (message !== undefined && phase === 'open') return fail('open', message, phase);
  try { return await snapshot(raw, backing); } catch { return indexFailure(phase); }
}

export async function openAgentDataGrant(port: Pick<NativeAgentDataCatalogPort, 'loadGrant'>): Promise<Grant> {
  let raw: unknown;
  try { raw = await port.loadGrant(); }
  catch { return fail('open', 'the Agent Data grant could not be read', 'open'); }
  const message = nativeFailure(raw);
  if (message !== undefined) return fail('open', message, 'open');
  let grantText: string;
  try {
    const f = nativeObject(raw, ['status', 'grantJson']);
    if (f.status !== 'success') return bad();
    grantText = scalar(f.grantJson);
  } catch { return fail('open', 'the Agent Data grant could not be read', 'open'); }
  const parsed = await parse(grantText);
  if (parsed === undefined) return fail('open', 'the Agent Data grant is not valid JSON', 'open');
  let grant: Grant;
  try { grant = decodeGrant(parsed); }
  catch { return fail('open', 'the Agent Data grant is invalid', 'open'); }
  return grant;
}

/** Copies and validates exact page bounds before any native await. */
export function copyCatalogPage(page: AgentDataCatalogPage): AgentDataCatalogPage {
  let maxItems: number, maxBytes: number, offset: bigint;
  try {
    const p = nativeObject(page, ['maxItems', 'maxBytes', 'offset']);
    if (typeof p.maxItems !== 'number' || !Number.isInteger(p.maxItems) || p.maxItems < 1 || p.maxItems > 1000 ||
    typeof p.maxBytes !== 'number' || !Number.isInteger(p.maxBytes) || p.maxBytes < 1 || p.maxBytes > 1048576 ||
    typeof p.offset !== 'bigint' || p.offset < 0n || p.offset > 18446744073709551615n) return bad();
    maxItems = p.maxItems; maxBytes = p.maxBytes; offset = p.offset;
  } catch { return queryFailure('query_arguments', 'invalid agent data page bounds'); }
  return { maxItems, maxBytes, offset };
}
export async function catalogFromSnapshot(grant: Grant, current: Snapshot, page: AgentDataCatalogPage): Promise<AgentDataCatalogPageResult> {
  const { maxItems, maxBytes, offset } = copyCatalogPage(page);
  const values = aggregate(current.records, grant);
  if (offset > BigInt(values.length)) return queryFailure('healthmd_agent_cursor_invalid', 'The Agent Data cursor is invalid.');
  const items: JsonValue[] = [];
  let total = 0;
  for (let i = Number(offset); i < values.length && items.length < maxItems; i++) {
    const value = values[i]!;
    let length = 0;
    await losslessJson.writeCanonical(value, { async write(bytes) { length += bytes.length; } }, pause);
    if (length > maxBytes) return queryFailure('healthmd_agent_page_too_small', 'The requested Agent Data page is too small for one catalog item.');
    if (items.length && total + length > maxBytes) break;
    total += length; items.push(value);
  }
  const next = offset + BigInt(items.length);
  return { indexRevision: current.revision, items, nextOffset: next < BigInt(values.length) ? next : null };
}
export async function openAgentDataCatalog(port: NativeAgentDataCatalogPort): Promise<AgentDataCatalogContext> {
  const grant = await openAgentDataGrant(port);
  await loadSnapshot(port, 'open');
  return {
    async catalog(page: AgentDataCatalogPage): Promise<AgentDataCatalogPageResult> {
      const owned = copyCatalogPage(page);
      const current = await loadSnapshot(port, 'query');
      return catalogFromSnapshot(grant, current, owned);
    },
  };
}

export { loadSnapshot as loadCatalogSnapshot };
// Internal shared seams for stored records. These are not package export paths.
export { nativeObject, nativeArray, scalar, nullableScalar, parse, snapshot, allowed, selection, identifiers, interval, fields, text, strings, integer, nativeFailure, indexFailure };
export type { Grant, Scope, RecordScope, Snapshot };
export function allowsFullArtifacts(grant: Grant): boolean {
  return grant.bulkDownload && grant.metrics === null && grant.sources === null && grant.dates === null && grant.times === null && grant.levels.includes('common') && grant.levels.includes('lossless');
}
