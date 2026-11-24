import { dataCatalog } from '../generated/data-catalog.js';
import {
  compareAgentDataInstants, formatAgentDataUtcInstant, parseAgentDataStoredDate, parseAgentDataStoredInstant,
} from '../domain/agent-data-time.js';
import { incumbentMaximumDecodedBytes } from './internal/mcp-frames.js';
import { AgentDataQueryWaiters, type AgentDataQueryCancellation } from './internal/mcp-query-waiters.js';
import { openAgentDataSession } from '../operations/agent-data-session.js';
import { openAgentDataRecordsSession } from '../operations/agent-data-records-session.js';
import type { NativeAgentDataRecordsSessionPort } from '../operations/agent-data-records-session.types.js';
/** Private compiled-host qualification profile. Ordinary CLI serving stays incumbent.
 * Named profiles admit separately qualified operations without UI. The cursor
 * profiles admit separately scoped pagination; full product serving remains gated.
 */
import { openAgentDataMetadataSession } from '../operations/agent-data-metadata-session.js';
import type { NativeAgentDataMetadataPort } from '../operations/agent-data-metadata-session.types.js';
import { collectQueryPages, executeQueryPages } from '../operations/internal/query-pages.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import { encodeUtf8, decodeUtf8 } from '../encoding/utf8.js';
import { decodeBase64UrlNoPad } from '../encoding/base64-url-decode.js';
import type { JsonValue } from '../encoding/types.js';
import { openAgentDataCatalog, AgentDataCatalogFailure } from '../operations/agent-data-catalog.js';
import type { NativeAgentDataBacking, NativeAgentDataCatalogPort, AgentDataCatalogPage, AgentDataCatalogPageResult } from '../operations/agent-data-catalog.types.js';
import { openAgentDataAllCommonRecordsCursor } from '../operations/agent-data-records-cursor.js';
import { copyRecordsQuery } from '../operations/internal/records.js';
import { openAgentDataRecords } from '../operations/agent-data-records.js';
import type { NativeAgentDataRecordsPort } from '../operations/agent-data-records.types.js';
import { openAgentDataRecordReadCursor } from '../operations/agent-data-record-read-cursor.js';
import { openAgentDataRecordRead } from '../operations/agent-data-record-read.js';
import type { NativeValueSha256Port } from '../operations/agent-data-record-read.types.js';
import { openAgentDataCatalogCursor } from '../operations/agent-data-cursor.js';
import type { AgentDataQueryCheckpoint, NativeCursorMacPort } from '../operations/agent-data-cursor.types.js';
import { openAgentDataArtifactReadCursor } from '../operations/agent-data-artifact-read-cursor.js';
import { openAgentDataArtifactsCursor } from '../operations/agent-data-artifacts-cursor.js';
import { openAgentDataArtifacts } from '../operations/agent-data-artifacts.js';
import type { NativeAgentDataArtifactsPort } from '../operations/agent-data-artifacts.types.js';
const pause = async (): Promise<void> => {};
const nil: JsonValue = { kind: 'null' };
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (values: Record<string, JsonValue>): JsonValue => ({
  kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })),
});
function field(value: JsonValue, name: string): JsonValue | undefined {
  if (value.kind !== 'object') return undefined;
  for (let at = value.entries.length - 1; at >= 0; --at) if (value.entries[at]!.key === name) return value.entries[at]!.value;
  return undefined;
}
function keys(value: JsonValue, allowed: readonly string[]): boolean {
  return value.kind === 'object' && value.entries.every(entry => allowed.includes(entry.key));
}
function string(value: JsonValue | undefined): string | undefined { return value?.kind === 'string' ? value.value : undefined; }
async function bytes(value: JsonValue): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []; let length = 0;
  await losslessJson.writeCanonical(value, { async write(chunk) { chunks.push(chunk); length += chunk.length; } }, pause);
  const result = new Uint8Array(length); let at = 0;
  for (const chunk of chunks) { result.set(chunk, at); at += chunk.length; }
  return result;
}
async function jsonText(value: JsonValue): Promise<string> {
  const result = decodeUtf8(await bytes(value));
  if (result === undefined) throw Error('invalid_native_catalog_json');
  return result;
}
function integer(value: JsonValue | undefined, max: bigint): number | undefined {
  if (value?.kind !== 'number') return undefined;
  const parsed = exactScalars.parseSerdeNumber(value.lexeme);
  if (!parsed || parsed.representation === 'binary64') return undefined;
  const n = exactScalars.parseU64(parsed.decimal);
  return n !== undefined && n >= 1n && n <= max ? Number(n) : undefined;
}
export class AgentDataConformanceScope extends Error {
  constructor() { super('agent_data_conformance_scope_not_qualified'); }
}
const instructions = 'Use this read-only Health.md Agent Data surface to discover and retrieve only records permitted by the configured metric, source, date/time, detail-level, and bulk-download grant. Start with healthmd_data_catalog, then use healthmd_data_records. Health.md filters and pages stored exports but does not interpret them or modify their source.';
const protocols = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
export interface AgentDataCatalogConformanceSession { handle(frame: Uint8Array): Promise<Uint8Array | undefined>; close?(): Promise<void>; }

/** Compare an already admitted initialize frame without giving the observer a store. */
export async function observeAgentDataInitialize(frame: Uint8Array): Promise<Uint8Array> {
  if (frame.byteLength !== 106) throw new AgentDataConformanceScope();
  const session = createSession('0.1.0-alpha.7', 'catalog', async () => {
    throw new AgentDataConformanceScope();
  });
  const reply = await session.handle(frame);
  if (reply?.byteLength !== 534) throw new AgentDataConformanceScope();
  return reply;
}
const observedCatalogFrame = '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"healthmd_data_catalog","arguments":{}}}';

function hasExactKeys(value: JsonValue, expected: readonly string[]): boolean {
  return value.kind === 'object' && value.entries.length === expected.length
    && new Set(value.entries.map(entry => entry.key)).size === expected.length
    && keys(value, expected);
}

function validObservedCoverage(coverage: JsonValue): boolean {
  if (!hasExactKeys(coverage, ['first_owner_date', 'first_time', 'last_owner_date', 'last_time'])) return false;
  const firstDay = field(coverage, 'first_owner_date');
  const lastDay = field(coverage, 'last_owner_date');
  if (firstDay?.kind !== 'null' || lastDay?.kind !== 'null') {
    if (firstDay?.kind !== 'string' || lastDay?.kind !== 'string') return false;
    const from = parseAgentDataStoredDate(firstDay.value), to = parseAgentDataStoredDate(lastDay.value);
    if (from?.text !== firstDay.value || to?.text !== lastDay.value || from.days > to.days) return false;
  }
  const firstTime = field(coverage, 'first_time');
  const lastTime = field(coverage, 'last_time');
  if (firstTime?.kind === 'null' && lastTime?.kind === 'null') return true;
  if (firstTime?.kind !== 'string' || lastTime?.kind !== 'string') return false;
  const from = parseAgentDataStoredInstant(firstTime.value), to = parseAgentDataStoredInstant(lastTime.value);
  return from !== undefined && to !== undefined && formatAgentDataUtcInstant(from) === firstTime.value
    && formatAgentDataUtcInstant(to) === lastTime.value && compareAgentDataInstants(from, to) <= 0;
}

function validObservedCatalogItem(item: JsonValue): boolean {
  if (!hasExactKeys(item, ['coverage', 'detail_level', 'metric_id', 'record_count', 'source_id', 'type'])) return false;
  const source = string(field(item, 'source_id'));
  const metric = string(field(item, 'metric_id'));
  const detail = string(field(item, 'detail_level'));
  const count = field(item, 'record_count');
  const coverage = field(item, 'coverage');
  if (!source || !metric?.startsWith(source + '#') || metric.length <= source.length + 1
    || (detail !== 'common' && detail !== 'lossless') || string(field(item, 'type')) !== 'metric'
    || count?.kind !== 'number' || coverage === undefined) return false;
  const parsed = exactScalars.parseSerdeNumber(count.lexeme);
  const records = parsed && parsed.representation !== 'binary64' ? exactScalars.parseU64(parsed.decimal) : undefined;
  return records !== undefined && records > 0n && validObservedCoverage(coverage);
}

/** Renders one native-authorized catalog page admitted by the installed synthetic scope. */
export async function observeAgentDataCatalog(frame: Uint8Array, nativePage: Uint8Array): Promise<Uint8Array> {
  if (frame.byteLength !== 103 || decodeUtf8(frame) !== observedCatalogFrame || nativePage.byteLength !== 2523) {
    throw new AgentDataConformanceScope();
  }
  const parsed = await losslessJson.parse(nativePage, { maximumBytes: 2523, yieldToHost: pause });
  if (!parsed.ok) throw new AgentDataConformanceScope();
  const page = parsed.value;
  const items = field(page, 'items');
  const receipt = field(page, 'receipt');
  if (!hasExactKeys(page, ['items', 'next_cursor', 'operation', 'receipt', 'schema', 'schema_version'])
    || string(field(page, 'schema')) !== 'healthmd.agent_query_response'
    || integer(field(page, 'schema_version'), 1n) !== 1 || string(field(page, 'operation')) !== 'catalog'
    || field(page, 'next_cursor')?.kind !== 'null' || items?.kind !== 'array' || items.items.length !== 8
    || !items.items.every(validObservedCatalogItem) || receipt === undefined
    || !hasExactKeys(receipt, ['index_revision', 'policy_enforced', 'returned_items', 'source_kind'])
    || string(field(receipt, 'source_kind')) !== 'database' || integer(field(receipt, 'returned_items'), 8n) !== 8) {
    throw new AgentDataConformanceScope();
  }
  const enforced = field(receipt, 'policy_enforced');
  const indexRevision = string(field(receipt, 'index_revision'));
  if (enforced?.kind !== 'boolean' || !enforced.value || indexRevision?.length !== 64 || !/^[0-9a-f]+$/.test(indexRevision)) {
    throw new AgentDataConformanceScope();
  }

  const session = createSession('0.1.0-alpha.7', 'catalog', async () => ({
    items: items.items, indexRevision, nextOffset: null,
  }));
  const reply = await session.handle(frame);
  if (reply?.byteLength !== 2908) throw new AgentDataConformanceScope();
  return reply;
}

const observedRecordsFrame = '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"healthmd_data_records","arguments":{"metrics":{"type":"all_available"},"detail_level":"common"}}}';
const observedArtifactsFrame = '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"healthmd_data_artifacts","arguments":{}}}';
const observedRecordId = '63d6b1d389f69b49af427ffe48b3a593419048dce08358706afd0a98505e5e6a';
const observedArtifactId = '308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9';
const observedRecordReadFrame = `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"healthmd_data_record_read","arguments":{"record_id":"${observedRecordId}","page":{"max_items":1,"max_bytes":262144,"cursor":null}}}}`;
const observedArtifactReadFrame = `{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"healthmd_data_artifact_read","arguments":{"artifact_id":"${observedArtifactId}","page":{"max_items":1,"max_bytes":262144,"cursor":null}}}}`;

function isObservedDigest(value: string | undefined): boolean {
  return value?.length === 64 && /^[0-9a-f]+$/.test(value);
}

function validObservedRecord(item: JsonValue): boolean {
  if (!hasExactKeys(item, ['artifact', 'capture_status', 'detail_level', 'end_time', 'inline',
    'locator', 'metric_ids', 'owner_date', 'record_id', 'source_id', 'start_time', 'type', 'value'])) return false;
  const source = string(field(item, 'source_id'));
  const ownerDate = string(field(item, 'owner_date'));
  const inline = field(item, 'inline');
  const value = field(item, 'value');
  if (source !== 'healthmd.health_data' || string(field(item, 'type')) !== 'record'
    || string(field(item, 'detail_level')) !== 'common' || string(field(item, 'capture_status')) !== 'complete'
    || ownerDate === undefined || parseAgentDataStoredDate(ownerDate)?.text !== ownerDate
    || field(item, 'start_time')?.kind !== 'null' || field(item, 'end_time')?.kind !== 'null'
    || inline?.kind !== 'boolean' || !inline.value || value?.kind !== 'number'
    || !isObservedDigest(string(field(item, 'record_id')))) return false;
  const number = exactScalars.parseSerdeNumber(value.lexeme);
  if (!number || number.representation === 'binary64') return false;

  const artifact = field(item, 'artifact');
  const locator = field(item, 'locator');
  const metrics = field(item, 'metric_ids');
  if (artifact === undefined || !hasExactKeys(artifact, ['artifact_id', 'schema', 'schema_version'])
    || !isObservedDigest(string(field(artifact, 'artifact_id'))) || string(field(artifact, 'schema')) !== source
    || integer(field(artifact, 'schema_version'), 8n) !== 8
    || locator === undefined || !hasExactKeys(locator, ['pointer', 'type'])
    || string(field(locator, 'type')) !== 'json_pointer' || metrics?.kind !== 'array'
    || metrics.items.length !== 1) return false;
  const pointer = string(field(locator, 'pointer'));
  return pointer !== undefined && pointer.startsWith('/') && !pointer.includes('\0')
    && !/~(?:[^01]|$)/.test(pointer) && string(metrics.items[0]) === source + '#' + pointer;
}

function validObservedArtifact(item: JsonValue): boolean {
  if (!hasExactKeys(item, ['artifact_id', 'byte_count', 'capture_status', 'detail_levels',
    'media_type', 'physical_format', 'record_count', 'schemas', 'type'])) return false;
  const format = string(field(item, 'physical_format'));
  const details = field(item, 'detail_levels');
  const schemas = field(item, 'schemas');
  if (string(field(item, 'type')) !== 'artifact' || string(field(item, 'capture_status')) !== 'complete'
    || !isObservedDigest(string(field(item, 'artifact_id')))
    || integer(field(item, 'byte_count'), 6704n) === undefined
    || integer(field(item, 'record_count'), 3n) === undefined
    || (format !== 'json' && format !== 'ndjson')
    || string(field(item, 'media_type')) !== (format === 'json' ? 'application/json' : 'application/x-ndjson')
    || details?.kind !== 'array' || schemas?.kind !== 'array' || schemas.items.length < 1
    || schemas.items.length > 2) return false;
  const [first, second] = details.items.map(string);
  const validLevels = (details.items.length === 1 && (first === 'common' || first === 'lossless'))
    || (details.items.length === 2 && first === 'common' && second === 'lossless');
  return validLevels
    && schemas.items.every(row => {
      if (!hasExactKeys(row, ['schema', 'schema_version'])) return false;
      const schema = string(field(row, 'schema'));
      const version = integer(field(row, 'schema_version'), 8n);
      switch (schema) {
        case 'healthmd.health_data': return version === 8;
        case 'healthmd.api_export': return version === 2;
        case 'healthmd.healthkit_records':
        case 'healthmd.raw-changes':
        case 'healthmd.raw-snapshot': return version === 1;
        default: return false;
      }
    });
}

async function observeTerminalNativePage(
  frame: Uint8Array, nativePage: Uint8Array,
  scope: {
    operation: 'records' | 'artifacts' | 'record_read' | 'artifact_read'; request: string; pageBytes: number; wireBytes: number;
    count: number; validItem: (item: JsonValue) => boolean;
  },
): Promise<Uint8Array> {
  if (frame.byteLength !== scope.request.length || decodeUtf8(frame) !== scope.request
    || nativePage.byteLength !== scope.pageBytes) {
    throw new AgentDataConformanceScope();
  }
  const parsed = await losslessJson.parse(nativePage, { maximumBytes: scope.pageBytes, yieldToHost: pause });
  if (!parsed.ok) throw new AgentDataConformanceScope();
  const page = parsed.value;
  const items = field(page, 'items');
  const receipt = field(page, 'receipt');
  if (!hasExactKeys(page, ['items', 'next_cursor', 'operation', 'receipt', 'schema', 'schema_version'])
    || string(field(page, 'schema')) !== 'healthmd.agent_query_response'
    || integer(field(page, 'schema_version'), 1n) !== 1 || string(field(page, 'operation')) !== scope.operation
    || field(page, 'next_cursor')?.kind !== 'null' || items?.kind !== 'array' || items.items.length !== scope.count
    || !items.items.every(scope.validItem) || receipt === undefined
    || !hasExactKeys(receipt, ['index_revision', 'policy_enforced', 'returned_items', 'source_kind'])
    || string(field(receipt, 'source_kind')) !== 'database'
    || integer(field(receipt, 'returned_items'), BigInt(scope.count)) !== scope.count) {
    throw new AgentDataConformanceScope();
  }
  const enforced = field(receipt, 'policy_enforced');
  const indexRevision = string(field(receipt, 'index_revision'));
  if (enforced?.kind !== 'boolean' || !enforced.value || indexRevision === undefined || !isObservedDigest(indexRevision)) {
    throw new AgentDataConformanceScope();
  }

  const session = createSession('0.1.0-alpha.7', scope.operation, async () => ({
    items: items.items, indexRevision, nextOffset: null,
  }));
  const reply = await session.handle(frame);
  if (reply?.byteLength !== scope.wireBytes) throw new AgentDataConformanceScope();
  return reply;
}

/** Renders the one terminal synthetic records page whose exact bytes were admitted in Rust. */
export function observeAgentDataRecords(frame: Uint8Array, nativePage: Uint8Array): Promise<Uint8Array> {
  return observeTerminalNativePage(frame, nativePage, {
    operation: 'records', request: observedRecordsFrame, pageBytes: 1917, wireBytes: 2208,
    count: 3, validItem: validObservedRecord,
  });
}

/** Renders synthetic artifact metadata from the native-authorized terminal page. */
export function observeAgentDataArtifacts(frame: Uint8Array, nativePage: Uint8Array): Promise<Uint8Array> {
  return observeTerminalNativePage(frame, nativePage, {
    operation: 'artifacts', request: observedArtifactsFrame, pageBytes: 1971, wireBytes: 2282,
    count: 5, validItem: validObservedArtifact,
  });
}

function validObservedChunk(
  item: JsonValue, kind: 'record' | 'artifact', expectedId: string, byteCount: number,
): boolean {
  const idKey = kind === 'record' ? 'record_id' : 'artifact_id';
  if (!hasExactKeys(item, [idKey, 'byte_count', 'complete', 'data', 'encoding',
    'media_type', 'offset', 'sha256', 'total_byte_count', 'type'])) return false;
  const data = string(field(item, 'data'));
  const offset = field(item, 'offset');
  const complete = field(item, 'complete');
  const max = BigInt(byteCount);
  if (string(field(item, idKey)) !== expectedId || string(field(item, 'type')) !== kind + '_chunk'
    || string(field(item, 'encoding')) !== 'base64' || string(field(item, 'media_type')) !== 'application/json'
    || !isObservedDigest(string(field(item, 'sha256')))
    || complete?.kind !== 'boolean' || !complete.value || offset?.kind !== 'number' || offset.lexeme !== '0'
    || integer(field(item, 'byte_count'), max) !== byteCount || integer(field(item, 'total_byte_count'), max) !== byteCount
    || data === undefined || data.length !== Math.ceil(byteCount * 4 / 3) || !/^[A-Za-z0-9+/]+$/.test(data)) {
    return false;
  }
  const decoded = decodeBase64UrlNoPad(data.replaceAll('+', '-').replaceAll('/', '_'));
  return decoded?.length === byteCount;
}

/** Renders the frozen, complete chunk pages after admission by the native SQLite owner. */
export function observeAgentDataReadChunk(frame: Uint8Array, nativePage: Uint8Array): Promise<Uint8Array> {
  if (frame.byteLength === observedRecordReadFrame.length) {
    return observeTerminalNativePage(frame, nativePage, {
      operation: 'record_read', request: observedRecordReadFrame, pageBytes: 590, wireBytes: 739,
      count: 1, validItem: item => validObservedChunk(item, 'record', observedRecordId, 5),
    });
  }
  return observeTerminalNativePage(frame, nativePage, {
    operation: 'artifact_read', request: observedArtifactReadFrame, pageBytes: 811, wireBytes: 960,
    count: 1, validItem: item => validObservedChunk(item, 'artifact', observedArtifactId, 163),
  });
}
/** Uses the real shared grant/catalog operation; never accepts prefiltered results. */
export async function openAgentDataCatalogConformance(
  port: NativeAgentDataCatalogPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataCatalog(port); // Eager configured store admission before initialize.
  return createSession(productVersion, 'catalog', (page) => context.catalog(page));
}

export async function openAgentDataRecordsConformance(
  port: NativeAgentDataRecordsPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataRecords(port);
  return createSession(productVersion, 'records', (page, query) => context.records(page, query));
}
export async function openAgentDataRecordReadConformance(
  port: NativeAgentDataRecordsPort, sha256: NativeValueSha256Port, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataRecordRead(port, sha256);
  return createSession(productVersion, 'record_read', (page, query) => context.recordRead(page, string(field(query, 'record_id')) ?? ''));
}
export async function openAgentDataArtifactsConformance(port: NativeAgentDataArtifactsPort, productVersion: string): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataArtifacts(port);
  return createSession(productVersion, 'artifacts', page => context.artifacts(page));
}
export async function openAgentDataArtifactReadConformance(port: NativeAgentDataArtifactsPort, productVersion: string): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataArtifacts(port);
  return createSession(productVersion, 'artifact_read', (page, query) => context.artifactRead(page, string(field(query, 'artifact_id')) ?? ''));
}
/** First signed-cursor profile: catalog only; other cursor operations remain gated. */
export async function openAgentDataCatalogCursorConformance(
  port: NativeAgentDataCatalogPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataCatalogCursor(port, sha256, mac);
  const session = createSession(productVersion, 'catalog', (page, _query, cursor) =>
    context.catalog({ maxItems: page.maxItems, maxBytes: page.maxBytes, cursor }), true);
  return { handle: session.handle, close: () => context.close() };
}
/** First aggregate traversal scope: catalog only, one retained cursor context. */
export async function openAgentDataCatalogAllPagesConformance(
  port: NativeAgentDataCatalogPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataCatalogCursor(port, sha256, mac);
  const session = createSession(productVersion, 'catalog', (page, _query, cursor) =>
    context.catalog({ maxItems: page.maxItems, maxBytes: page.maxBytes, cursor }), true, 'catalog');
  return { handle: session.handle, close: () => context.close() };
}
/** First records cursor scope; complex valid selections remain independently gated. */
export async function openAgentDataAllCommonRecordsCursorConformance(
  port: NativeAgentDataRecordsPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataAllCommonRecordsCursor(port, sha256, mac);
  const session = createSession(productVersion, 'records', (page, query, cursor) => {
    let scope;
    try { scope = copyRecordsQuery(query); }
    catch { throw new AgentDataCatalogFailure('query_arguments', 'invalid agent data records query', 'query'); }
    if (scope.metrics !== null || scope.sources !== null || scope.dates !== null || scope.times !== null || scope.levels.length !== 1 || scope.levels[0] !== 'common') throw new AgentDataConformanceScope();
    return context.records({ maxItems: page.maxItems, maxBytes: page.maxBytes, cursor });
  }, true);
  return { handle: session.handle, close: () => context.close() };
}
/** First records aggregate scope: existing all_available/common selection only. */
export async function openAgentDataAllCommonRecordsAllPagesConformance(
  port: NativeAgentDataRecordsPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataAllCommonRecordsCursor(port, sha256, mac);
  const session = createSession(productVersion, 'records', (page, query, cursor) => {
    let scope;
    try { scope = copyRecordsQuery(query); }
    catch { throw new AgentDataCatalogFailure('query_arguments', 'invalid agent data records query', 'query'); }
    if (scope.metrics !== null || scope.sources !== null || scope.dates !== null || scope.times !== null || scope.levels.length !== 1 || scope.levels[0] !== 'common') throw new AgentDataConformanceScope();
    return context.records({ maxItems: page.maxItems, maxBytes: page.maxBytes, cursor });
  }, true, 'records');
  return { handle: session.handle, close: () => context.close() };
}
export async function openAgentDataRecordReadCursorConformance(
  port: NativeAgentDataRecordsPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataRecordReadCursor(port, sha256, mac);
  const session = createSession(productVersion, 'record_read', (page, query, cursor) => context.recordRead(
    { maxItems: page.maxItems, maxBytes: page.maxBytes, cursor }, string(field(query, 'record_id')) ?? ''), true);
  return { handle: session.handle, close: () => context.close() };
}
/** First record-read aggregate: nested canonical chunks, no reassembly. */
export async function openAgentDataRecordReadAllPagesConformance(
  port: NativeAgentDataRecordsPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataRecordReadCursor(port, sha256, mac);
  const session = createSession(productVersion, 'record_read', (page, query, cursor) => context.recordRead(
    { maxItems: page.maxItems, maxBytes: page.maxBytes, cursor }, string(field(query, 'record_id')) ?? ''), true, 'record_read');
  return { handle: session.handle, close: () => context.close() };
}
export async function openAgentDataArtifactReadCursorConformance(
  port: NativeAgentDataArtifactsPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataArtifactReadCursor(port, sha256, mac);
  const session = createSession(productVersion, 'artifact_read', (page, query, cursor) => context.artifactRead(
    { maxItems: page.maxItems, maxBytes: page.maxBytes, cursor }, string(field(query, 'artifact_id')) ?? ''), true);
  return { handle: session.handle, close: () => context.close() };
}
export async function openAgentDataArtifactsCursorConformance(
  port: NativeAgentDataArtifactsPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataArtifactsCursor(port, sha256, mac);
  const session = createSession(productVersion, 'artifacts', (page, _query, cursor) => context.artifacts(
    { maxItems: page.maxItems, maxBytes: page.maxBytes, cursor }), true);
  return { handle: session.handle, close: () => context.close() };
}
/** First artifact-list aggregate: metadata only, one retained context. */
export async function openAgentDataArtifactsAllPagesConformance(
  port: NativeAgentDataArtifactsPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataArtifactsCursor(port, sha256, mac);
  const session = createSession(productVersion, 'artifacts', (page, _query, cursor) => context.artifacts(
    { maxItems: page.maxItems, maxBytes: page.maxBytes, cursor }), true, 'artifacts');
  return { handle: session.handle, close: () => context.close() };
}
/** First mixed session: catalog and artifact metadata share one grant and key. */
export async function openAgentDataMetadataSessionConformance(
  port: NativeAgentDataMetadataPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataMetadataSession(port, sha256, mac);
  const session = createSession(productVersion, 'catalog', (page, _query, cursor, operation) => {
    const owned = { maxItems: page.maxItems, maxBytes: page.maxBytes, cursor };
    if (operation === 'catalog') return context.catalog(owned);
    if (operation === 'artifacts') return context.artifacts(owned);
    throw new AgentDataConformanceScope();
  }, true, false, 'metadata');
  return { handle: session.handle, close: () => context.close() };
}
/** Records and both metadata tools share one native admission and cursor key. */
export async function openAgentDataRecordsSessionConformance(
  port: NativeAgentDataRecordsSessionPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
): Promise<AgentDataCatalogConformanceSession> {
  const context = await openAgentDataRecordsSession(port, sha256, mac);
  const session = createSession(productVersion, 'catalog', (page, query, cursor, operation) => {
    const owned = { maxItems: page.maxItems, maxBytes: page.maxBytes, cursor };
    switch (operation) {
      case 'catalog': return context.catalog(owned);
      case 'artifacts': return context.artifacts(owned);
      case 'records': return context.records(owned, query);
      default: throw new AgentDataConformanceScope();
    }
  }, true, 'records', 'records');
  return { handle: session.handle, close: () => context.close() };
}

/** Full five-operation router for the installed native host. */
export async function openAgentDataSessionConformance(
  port: NativeAgentDataRecordsSessionPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort, productVersion: string,
  framing: "private" | "incumbent" = "private",
  backing: NativeAgentDataBacking = 'database',
): Promise<AgentDataCatalogConformanceSession> {
  const { session, close } = await openAgentDataRouter(port, sha256, mac, productVersion, framing, backing);
  return { handle: session.handle, close };
}

/** Each loopback HTTP session owns an independent JSON-RPC dispatcher. */
export async function openAgentDataHttpRouter(
  port: NativeAgentDataRecordsSessionPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort,
  productVersion: string, backing: NativeAgentDataBacking,
) {
  const { session, close } = await openAgentDataRouter(port, sha256, mac, productVersion, 'incumbent', backing);
  return {
    close,
    async dispatch(frame: Uint8Array, cancel: AgentDataQueryCancellation) {
      const prepared = await session.prepare(frame);
      if (prepared instanceof Uint8Array || prepared?.kind !== 'query') {
        return { reply: Promise.resolve(prepared instanceof Uint8Array ? prepared : undefined), done: Promise.resolve() };
      }
      const work = prepared.run(cancel);
      const reply = Promise.race([work, cancel.whenRequested.then(() => undefined)]).then(result =>
        cancel.requested ? prepared.cancelled() : result);
      return { reply, done: work.then(() => {}) };
    },
  };
}

async function openAgentDataRouter(
  port: NativeAgentDataRecordsSessionPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort,
  productVersion: string, framing: "private" | "incumbent", backing: NativeAgentDataBacking = 'database',
) {
  const context = await openAgentDataSession(port, sha256, mac, backing);
  const session = createSession(productVersion, 'catalog', (page, query, cursor, operation, checkpoint) => {
    const request = { maxItems: page.maxItems, maxBytes: page.maxBytes, cursor };
    switch (operation) {
      case 'catalog': return context.catalog(request, checkpoint);
      case 'artifacts': return context.artifacts(request, checkpoint);
      case 'records': return context.records(request, query, checkpoint);
      case 'record_read': return context.recordRead(request, string(field(query, 'record_id')) ?? '', checkpoint);
      case 'artifact_read': return context.artifactRead(request, string(field(query, 'artifact_id')) ?? '', checkpoint);
    }
  }, true, 'all', 'all', framing === 'incumbent' ? incumbentMaximumDecodedBytes : undefined, backing);
  return { session, close: () => context.close() };
}

/** @internal Explicit installed-host qualification for scheduled Agent Data cancellation. */
export async function openScheduledAgentDataSessionConformance(
  port: NativeAgentDataRecordsSessionPort, sha256: NativeValueSha256Port, mac: NativeCursorMacPort,
  productVersion: string, publish: (reply: Uint8Array) => Promise<void>, beforeQuery: () => Promise<void>,
  backing: NativeAgentDataBacking = 'database',
): Promise<{ accept(frame: Uint8Array): Promise<void>; close(): Promise<void> }> {
  const { session, close } = await openAgentDataRouter(port, sha256, mac, productVersion, 'incumbent', backing);
  const waiters = new AgentDataQueryWaiters();
  let writes = Promise.resolve();
  function emit(reply: Uint8Array): Promise<void> {
    writes = writes.then(() => publish(reply));
    return writes;
  }
  return {
    async accept(frame) {
      const prepared = await session.prepare(frame, waiters);
      if (prepared === undefined) return;
      if (prepared instanceof Uint8Array) {
        await emit(prepared);
        return;
      }
      if (prepared.kind === 'cancel') {
        waiters.cancel(prepared.key);
        return;
      }
      const started = waiters.start(prepared.key, async cancel => {
        const work = (async () => {
          await beforeQuery();
          if (cancel.requested) return undefined;
          return prepared.run(cancel);
        })();
        try {
          const reply = await Promise.race([work, cancel.whenRequested.then(() => undefined)]);
          if (cancel.requested) await emit(await prepared.cancelled());
          else if (reply !== undefined) await emit(reply);
        } finally {
          // Replying to the cancelled waiter never retires the held operation.
          await work;
        }
      });
      if (started !== 'started') throw new AgentDataConformanceScope();
    },
    async close() {
      try { await waiters.close(); }
      finally { await close(); }
    },
  };
}

/** Exact backend-page DTO shared by single-page and aggregate traversal. */
function queryPagePayload(operation: string, result: AgentDataCatalogPageResult & { readonly nextCursor?: string | null }, cursors: boolean, backing: NativeAgentDataBacking): JsonValue {
  if (result.nextOffset !== null && (!cursors || typeof result.nextCursor !== 'string')) throw new AgentDataConformanceScope();
  return object({ schema: text('healthmd.agent_query_response'), schema_version: number(1),
    operation: text(operation), items: { kind: 'array', items: result.items }, next_cursor: cursors && result.nextCursor != null ? text(result.nextCursor) : nil,
    receipt: object({ index_revision: text(result.indexRevision), policy_enforced: { kind: 'boolean', value: true },
      returned_items: number(result.items.length), source_kind: text(backing) }) });
}
type AgentDataOperation = 'catalog' | 'records' | 'record_read' | 'artifacts' | 'artifact_read';
/** Generated declarations are trusted source, converted through the existing lossless codec. */
async function discoveryPayload(): Promise<JsonValue> {
  const bytes = encodeUtf8(JSON.stringify(dataCatalog));
  if (bytes === undefined) throw new AgentDataConformanceScope();
  const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: pause });
  if (!parsed.ok || parsed.value.kind !== 'array' || parsed.value.items.length !== dataCatalog.length) throw new AgentDataConformanceScope();
  return object({ tools: parsed.value });
}
type PreparedQuery = {
  readonly kind: 'query';
  readonly key: string;
  run(cancel?: AgentDataQueryCancellation): Promise<Uint8Array | undefined>;
  cancelled(): Promise<Uint8Array>;
};
type PreparedFrame = Uint8Array | PreparedQuery | { readonly kind: 'cancel'; readonly key: string } | undefined;

function createSession(productVersion: string, fixedOperation: AgentDataOperation,
  run: (page: AgentDataCatalogPage, query: JsonValue, cursor: string | null, operation: AgentDataOperation,
    checkpoint?: AgentDataQueryCheckpoint) => Promise<AgentDataCatalogPageResult & { readonly nextCursor?: string | null }>,
  cursors = false,
  allPages: 'catalog' | 'records' | 'record_read' | 'artifacts' | 'all' | false = false,
  routing: 'metadata' | 'records' | 'all' | false = false,
  maximumFrameBytes = 1048576,
  backing: NativeAgentDataBacking = 'database',
) {
  const used = new Set<string>();
  let uiEnabled = false;
  const prepare = async (frame: Uint8Array, waiters?: AgentDataQueryWaiters): Promise<PreparedFrame> => {
    const parsed = await losslessJson.parse(frame, { maximumBytes: maximumFrameBytes, yieldToHost: pause });
    const error = (id: JsonValue, code: number, message: string) => bytes(object({ id, jsonrpc: text('2.0'), error: object({ code: number(code), message: text(message) }) }));
    const success = (id: JsonValue, result: JsonValue) => bytes(object({ id, jsonrpc: text('2.0'), result }));
    if (!parsed.ok) return error(nil, -32700, 'Parse error');
    const request = parsed.value;
    const id = field(request, 'id');
    const methodValue = field(request, 'method');
    const method = string(methodValue);
    let transportKey: string | undefined;
    if (waiters !== undefined) {
      if (method === 'notifications/cancelled') {
        const target = field(field(request, 'params') ?? nil, 'requestId');
        return target === undefined ? undefined : { kind: 'cancel', key: await jsonText(target) };
      }
      if (id === undefined) {
        if (methodValue !== undefined) return undefined;
      } else {
        transportKey = await jsonText(id);
        // The stdio transport rejects before the dispatcher records a used ID.
        if (waiters.has(transportKey)) return error(id, -32600, 'Duplicate request identifier');
        if (waiters.atCapacity) return error(id, -32001, 'Server overloaded');
      }
    }
    if (request.kind !== 'object' || string(field(request, 'jsonrpc')) !== '2.0') return error(nil, -32600, 'Invalid request');
    if (method === undefined) return error(id ?? nil, -32600, 'Invalid request');
    if (id === undefined) return undefined;
    let validId = id.kind === 'string' && (encodeUtf8(id.value)?.length ?? Infinity) <= 128;
    if (id.kind === 'number') {
      const value = exactScalars.parseSerdeNumber(id.lexeme);
      validId = value !== undefined && value.representation !== 'binary64' && exactScalars.parseI64(value.decimal) !== undefined;
    }
    const key = transportKey ?? await jsonText(id);
    if (!validId || (encodeUtf8(key)?.length ?? Infinity) > 128) return error(id, -32600, 'Invalid request');
    if (used.has(key)) return error(id, -32600, 'Duplicate request identifier');
    if (used.size >= 16384) return error(id, -32001, 'Session request limit exceeded');
    used.add(key);
    const params = field(request, 'params') ?? object({});
    if (method === 'initialize') {
      const protocol = string(field(params, 'protocolVersion'));
      if (protocol === undefined || !protocols.includes(protocol)) return error(id, -32602, 'Unsupported MCP protocol version');
      const extensions = field(field(params, 'capabilities') ?? nil, 'extensions');
      const mimeTypes = field(field(extensions ?? nil, 'io.modelcontextprotocol/ui') ?? nil, 'mimeTypes');
      const requestedUi = mimeTypes?.kind === 'array' && mimeTypes.items.some(value => string(value) === 'text/html;profile=mcp-app');
      if (requestedUi && routing !== 'all') throw new AgentDataConformanceScope();
      if (routing === 'all') uiEnabled = requestedUi;
      const capabilities: Record<string, JsonValue> = { tools: object({ listChanged: { kind: 'boolean', value: false } }) };
      if (requestedUi) {
        capabilities.resources = object({ subscribe: { kind: 'boolean', value: false }, listChanged: { kind: 'boolean', value: false } });
        capabilities.extensions = object({ 'io.modelcontextprotocol/ui': object({ mimeTypes: { kind: 'array', items: [text('text/html;profile=mcp-app')] } }) });
      }
      return success(id, object({ protocolVersion: text(protocol),
        capabilities: object(capabilities),
        serverInfo: object({ name: text('healthmd-mcp'), version: text(productVersion) }), instructions: text(instructions) }));
    }
    if (method === 'ping') return success(id, object({}));
    if (method === 'tools/list') {
      // The incumbent ignores params for tools/list, including non-object values.
      if (routing !== 'all') throw new AgentDataConformanceScope();
      return success(id, await discoveryPayload());
    }
    if (method.startsWith('resources/')) {
      if (routing !== 'all') throw new AgentDataConformanceScope();
      if (uiEnabled && method === 'resources/list') return success(id, object({ resources: { kind: 'array', items: [] } }));
      if (uiEnabled && method === 'resources/read') return error(id, -32601, 'Unknown resource URI');
    }
    if (method !== 'tools/call') return error(id, -32601, 'Method not found');
    const name = string(field(params, 'name')) ?? '';
    let operation = fixedOperation;
    if (routing) {
      if (name === 'healthmd_data_catalog') operation = 'catalog';
      else if (name === 'healthmd_data_artifacts') operation = 'artifacts';
      else if ((routing === 'records' || routing === 'all') && name === 'healthmd_data_records') operation = 'records';
      else if (routing === 'all' && name === 'healthmd_data_record_read') operation = 'record_read';
      else if (routing === 'all' && name === 'healthmd_data_artifact_read') operation = 'artifact_read';
    }
    const tool = { catalog: 'healthmd_data_catalog', records: 'healthmd_data_records', record_read: 'healthmd_data_record_read', artifacts: 'healthmd_data_artifacts', artifact_read: 'healthmd_data_artifact_read' }[operation];
    if (['healthmd_data_catalog', 'healthmd_data_records', 'healthmd_data_record_read', 'healthmd_data_artifacts', 'healthmd_data_artifact_read'].includes(name) && name !== tool) throw new AgentDataConformanceScope();
    if (name !== tool) return error(id, -32602, 'Unknown tool');
    const args = field(params, 'arguments') ?? object({});
    const queryKeys = operation === 'records' ? ['metrics', 'sources', 'dates', 'times', 'detail_level'] : operation === 'record_read' ? ['record_id'] : operation === 'artifact_read' ? ['artifact_id'] : [];
    if (!keys(args, ['page', 'all_pages', ...queryKeys])) return error(id, -32602, 'Invalid tool arguments');
    const all = field(args, 'all_pages');
    if (all !== undefined && all.kind !== 'boolean') return error(id, -32602, 'Invalid tool arguments');
    const traverse = all?.kind === 'boolean' && all.value;
    if (traverse && allPages !== operation && allPages !== 'all') throw new AgentDataConformanceScope();
    let maxItems = 250, maxBytes = 262144;
    let requestedCursor: string | null = null;
    const page = field(args, 'page');
    if (page !== undefined) {
      if (!keys(page, ['max_items', 'max_bytes', 'cursor'])) return error(id, -32602, 'Invalid tool arguments');
      const items = integer(field(page, 'max_items'), 1000n), size = integer(field(page, 'max_bytes'), 1048576n);
      if (items === undefined || size === undefined) return error(id, -32602, 'Invalid tool arguments');
      maxItems = items; maxBytes = size;
      const cursor = field(page, 'cursor');
      if (cursor !== undefined && cursor.kind !== 'null') {
        if (cursor.kind !== 'string' || (encodeUtf8(cursor.value)?.length ?? Infinity) > 8192) return error(id, -32602, 'Invalid tool arguments');
        if (!cursors) throw new AgentDataConformanceScope();
        requestedCursor = cursor.value;
      }
    }
    const responseId = id;
    async function toolReply(payload: JsonValue, isError: boolean): Promise<Uint8Array> {
      return success(responseId, object({
        content: { kind: 'array', items: [object({ type: text('text'), text: text(await jsonText(payload)) })] },
        isError: { kind: 'boolean', value: isError },
      }));
    }
    return {
      kind: 'query',
      key,
      cancelled: () => toolReply(object({
        error: text('healthmd_request_cancelled'),
        message: text('The transient health query waiter was cancelled.'),
        operation_outcome: text('cancelled'),
        status: text('cancelled'),
      }), true),
      async run(cancel) {
        const interrupted = Symbol();
        const checkpoint = cancel === undefined ? undefined : () => {
          if (cancel.requested) throw interrupted;
        };
        try {
          const query: JsonValue = args.kind === 'object' ? { kind: 'object', entries: args.entries.filter(entry => queryKeys.includes(entry.key)) } : object({});
          const fetchPage = async (cursor: string | null): Promise<JsonValue> => {
            checkpoint?.();
            const result = await run({ maxItems, maxBytes, offset: 0n }, query, cursor, operation, checkpoint);
            // Retain the page owner until it settles, then stop before following its cursor.
            checkpoint?.();
            return queryPagePayload(operation, result, cursors, backing);
          };
          const payload = routing === 'all' ? await executeQueryPages(requestedCursor, fetchPage, traverse)
            : traverse ? await collectQueryPages(requestedCursor, fetchPage) : await fetchPage(requestedCursor);
          return toolReply(payload, false);
        } catch (failure) {
          if (failure === interrupted) return undefined;
          if (!(failure instanceof AgentDataCatalogFailure)) throw failure;
          if (failure.code === 'query_arguments') return error(id, -32602, 'Invalid tool arguments');
          const payload = object({ error: text(failure.code), message: text(failure.message) });
          return toolReply(payload, true);
        }
      },
    };
  };
  return {
    prepare,
    async handle(frame: Uint8Array): Promise<Uint8Array | undefined> {
      const prepared = await prepare(frame);
      if (prepared instanceof Uint8Array) return prepared;
      if (prepared?.kind === 'query') return prepared.run();
      return undefined;
    },
  };
}
