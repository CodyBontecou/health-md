import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import type { AgentDataIngestManifest } from './agent-data-ingest-manifest.js';
import {
  field, get, indexRecordIdentity, isDaily, recordTimes, sqliteSchemaVersion, text, uint, type AgentDataIndexSource,
} from './internal/agent-data-index-values.js';

const daily = 'healthmd.health_data';
const api = 'healthmd.api_export';
const archive = 'healthmd.healthkit_records';
const provider = 'healthmd.external_provider_daily';
const maximumArtifactBytes = 67_108_864;
const reserved = new Set(['schema', 'schema_version', 'date', 'type', 'units', 'unit_system',
  'raw_capture_status', 'time_context', 'metadata', 'schemaProfile', 'schemaVersion', 'healthkit_record_archive']);

type Detail = 'common' | 'lossless';
type Schema = { readonly name: string; readonly version: bigint | undefined };
interface RecordSource {
  readonly id: string;
  readonly schema: Schema;
  readonly ownerDate: string | null;
  readonly status: string;
  readonly detail: Detail;
}
interface IndexRecord {
  readonly pointer: string;
  readonly metrics: readonly string[];
  readonly source: RecordSource;
  readonly startTime?: string | undefined;
  readonly endTime?: string | undefined;
}
interface ParsedIndex {
  readonly schemas: Schema[];
  readonly detail: Set<Detail>;
  readonly records: IndexRecord[];
  status: string;
}

function array(value: JsonValue | undefined): readonly JsonValue[] | undefined {
  return value?.kind === 'array' ? value.items : undefined;
}

function objectEntries(value: Extract<JsonValue, { kind: 'object' }>): readonly [string, JsonValue][] {
  const fields = new Map(value.entries.map(({ key, value: member }) => [key, member]));
  return [...fields].sort(([left], [right]) => exactScalars.compareStrings(left, right));
}

const escape = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');
const date = (value: string | undefined) => value === undefined ? undefined : parseAgentDataStoredDate(value)?.text;

function addSchema(index: ParsedIndex, schema: Schema) {
  if (index.schemas.some(item => item.name === schema.name && item.version === schema.version)) return;
  index.schemas.push(schema);
  index.schemas.sort((left, right) => {
    const names = exactScalars.compareStrings(left.name, right.name);
    if (names !== 0 || left.version === right.version) return names;
    if (left.version === undefined) return -1;
    if (right.version === undefined) return 1;
    return left.version < right.version ? -1 : 1;
  });
}

function commonRows(value: JsonValue, pointer: string, source: RecordSource, rows: IndexRecord[]) {
  if (value.kind === 'array') {
    const metrics = [`${source.schema.name}#${pointer}`];
    for (const [index, item] of value.items.entries()) {
      rows.push({ pointer: `${pointer}/${index}`, metrics, source, ...recordTimes(item) });
    }
  } else if (value.kind === 'object') {
    for (const [key, child] of objectEntries(value)) {
      commonRows(child, `${pointer}/${escape(key)}`, source, rows);
    }
  } else if (value.kind !== 'null') {
    rows.push({ pointer, metrics: [`${source.schema.name}#${pointer}`], source });
  }
}

function archiveMetrics(value: JsonValue, fallback: string): readonly string[] {
  const attribution = get(value, 'metric_attribution');
  const inputs = [get(attribution, 'direct_metric_ids'), get(attribution, 'dependency_metric_ids'),
    get(value, 'selected_metric_ids')];
  const ids = new Set<string>();
  for (const list of inputs) {
    for (const member of array(list) ?? []) {
      const metric = text(member);
      if (metric !== undefined) ids.add(`${archive}#metric:${metric}`);
    }
  }
  return ids.size === 0 ? [`${archive}#kind:${fallback}`] : [...ids].sort(exactScalars.compareStrings);
}

function archiveRows(value: JsonValue, pointer: string, dailySource: RecordSource, index: ParsedIndex): boolean {
  if (field(value, 'schema') !== archive) return false;
  const schema = { name: archive, version: uint(value, 'schema_version') };
  addSchema(index, schema);
  index.detail.add('lossless');
  const source: RecordSource = { id: archive, schema, ownerDate: dailySource.ownerDate, detail: 'lossless',
    status: field(value, 'capture_status') ?? dailySource.status };
  for (const [collection, fallback] of [['records', 'record'], ['external_records', 'external_record'],
    ['medication_inventory', 'medications']] as const) {
    for (const [number, item] of (array(get(value, collection)) ?? []).entries()) {
      index.records.push({ pointer: `${pointer}/${collection}/${number}`, metrics: archiveMetrics(item, fallback),
        source, ...recordTimes(item) });
    }
  }
  return true;
}

function dailyRows(value: JsonValue, pointer: string, index: ParsedIndex): boolean {
  if (value.kind !== 'object' || !isDaily(value)) return false;
  const ownerDate = date(field(value, 'date'));
  if (ownerDate === undefined) return false;
  const version = get(value, 'schema_version') === undefined
    ? uint(value, 'schemaVersion') : uint(value, 'schema_version');
  const schema = { name: field(value, 'schema') ?? daily, version };
  const status = field(value, 'raw_capture_status') ?? 'legacy_unavailable';
  addSchema(index, schema);
  index.detail.add('common');
  if (index.status === 'partial' || status === 'partial') index.status = 'partial';
  else if (index.status === '' || (index.status !== 'complete' && status !== 'complete')) index.status = status;
  else index.status = 'complete';
  const source: RecordSource = { id: schema.name, schema, ownerDate, status, detail: 'common' };
  for (const [key, child] of objectEntries(value)) {
    if (!reserved.has(key)) commonRows(child, `${pointer}/${escape(key)}`, source, index.records);
  }
  const raw = get(value, 'healthkit_record_archive');
  return raw === undefined || archiveRows(raw, `${pointer}/healthkit_record_archive`, source, index);
}

function providerRows(value: JsonValue, pointer: string, index: ParsedIndex): boolean {
  const name = field(value, 'provider');
  if (field(value, 'schema') !== provider || !name) return false;
  const schema = { name: provider, version: uint(value, 'schema_version') };
  addSchema(index, schema);
  index.detail.add('lossless');
  const source: RecordSource = { id: `provider:${name}`, schema, detail: 'lossless', status: 'complete',
    ownerDate: date(field(value, 'date')) ?? null };
  for (const [number, item] of (array(get(value, 'payloads')) ?? []).entries()) {
    index.records.push({ pointer: `${pointer}/payloads/${number}`,
      metrics: [`${provider}#provider:${name}/payload:${field(item, 'name') ?? 'payload'}`],
      source, ...recordTimes(item) });
  }
  return true;
}

export function parseDailyIndex(value: JsonValue): ParsedIndex | 'outside_scope' | 'invalid' | undefined {
  const index: ParsedIndex = { schemas: [], detail: new Set(), records: [], status: '' };
  if (field(value, 'schema') === api) {
    const rows = array(get(value, 'records'));
    if (rows === undefined) return 'invalid';
    index.schemas.push({ name: api, version: uint(value, 'schema_version') });
    index.status = array(get(value, 'failed_date_details'))?.length === 0 ? 'complete' : 'partial';
    index.detail.add('common');
    if (!rows.every((row, number) => dailyRows(row, `/records/${number}`, index)) ||
        !(array(get(value, 'external_records')) ?? []).every((row, number) =>
          providerRows(row, `/external_records/${number}`, index))) return 'invalid';
    return index;
  }
  if (isDaily(value)) return dailyRows(value, '', index) ? index : 'invalid';
  const header = field(get(value, 'header'), 'schema');
  if (header === 'healthmd.raw-snapshot' || header === 'healthmd.raw-changes') return 'outside_scope';
  if (value.kind === 'array' && value.items.every(isDaily)) {
    return value.items.every((row, number) => dailyRows(row, `/${number}`, index)) ? index : 'invalid';
  }
}

/** Derive a SQLite index plan for a verified daily or API JSON artifact. */
export async function deriveDailyAgentDataIngestIndex(
  manifest: AgentDataIngestManifest, bytes: Uint8Array, sourceFormat: 'json' | 'ndjson' | 'unsupported',
  hash: (bytes: Uint8Array) => Promise<string>, yieldToHost: () => Promise<void>,
) {
  const { kind, byteCount, sha256, physicalFormat, mediaType, schema, schemaVersion } = manifest;
  const captureStatus = manifest.completeness.type;
  if (kind !== 'health_data_daily' && kind !== 'external_provider_daily') return { status: 'outside_scope' } as const;
  if (bytes.length !== byteCount || bytes.length === 0 || bytes.length > maximumArtifactBytes) {
    throw Error('unverified daily artifact bytes');
  }
  const owned = new Uint8Array(bytes);
  if (await hash(owned) !== sha256) throw Error('unverified daily artifact bytes');
  if (sourceFormat === 'ndjson' && physicalFormat === 'ndjson') return { status: 'outside_scope' } as const;
  let index: ReturnType<typeof parseDailyIndex>;
  if (sourceFormat === 'json' && physicalFormat === 'json') {
    const decoded = await losslessJson.parse(owned, { maximumBytes: maximumArtifactBytes, yieldToHost });
    if (decoded.ok) index = parseDailyIndex(decoded.value);
  }
  if (index === 'outside_scope') return { status: 'outside_scope' } as const;
  const parsed = index === undefined || index === 'invalid' ? undefined : index;
  return projectDailyIndex({
    sha256, relativePath: `ingest/${sha256}`, byteCount, physicalFormat,
    mediaType: parsed === undefined ? mediaType : 'application/json',
  }, parsed ?? { schemas: [{ name: schema, version: schemaVersion }], detail: new Set(), records: [], status: captureStatus }, hash);
}

export async function projectDailyIndex(
  artifact: AgentDataIndexSource, index: ParsedIndex, hash: (bytes: Uint8Array) => Promise<string>,
  schemaVersion: (value: bigint | undefined) => string | null = sqliteSchemaVersion,
) {
  const { sha256, relativePath, byteCount, physicalFormat, mediaType } = artifact;
  const rows = [];
  for (const item of index.records) {
    const locator = { type: 'json_pointer' as const, pointer: item.pointer };
    const recordId = await indexRecordIdentity(sha256, locator, item.metrics, hash);
    const source = item.source;
    rows.push({ record_id: recordId, artifact_id: sha256, locator, metric_ids: item.metrics,
      source_id: source.id, source_schema: source.schema.name, source_schema_version_decimal: schemaVersion(source.schema.version),
      detail_level: source.detail, owner_date: source.ownerDate, start_time: item.startTime ?? null,
      end_time: item.endTime ?? null, capture_status: source.status });
  }
  return { status: 'indexed' as const, artifact: {
    artifact_id: sha256, relative_path: relativePath, byte_count_decimal: String(byteCount),
    physical_format: physicalFormat, media_type: mediaType,
    schemas: index.schemas.map(item => ({ schema: item.name, schema_version_decimal: schemaVersion(item.version) })),
    capture_status: index.status, detail_levels: [...index.detail].sort(),
    record_count_decimal: String(rows.length),
  }, records: rows };
}
