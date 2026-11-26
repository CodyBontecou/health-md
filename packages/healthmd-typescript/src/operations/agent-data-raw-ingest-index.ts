import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import type { AgentDataIngestManifest } from './agent-data-ingest-manifest.js';
import {
  field, get, indexRecordIdentity, instant, isDaily, recordTimes, sqliteSchemaVersion, uint,
  type AgentDataIndexSource, type IndexLocator,
} from './internal/agent-data-index-values.js';

const snapshot = 'healthmd.raw-snapshot';
const changes = 'healthmd.raw-changes';
export const maximumAgentDataNdjsonLineBytes = 2_097_152;
const maximumArtifactBytes = 67_108_864;

type RawSchema = typeof snapshot | typeof changes;
interface RawRecord {
  readonly locator: IndexLocator;
  readonly wireType: string;
  readonly startTime: string | undefined;
  readonly endTime: string | undefined;
}
interface ParsedRaw {
  readonly schema: RawSchema;
  readonly records: readonly RawRecord[];
}
type RawParse = ParsedRaw | 'outside_scope' | 'ignored' | undefined;

function record(locator: IndexLocator, value: JsonValue, wireType: string, event?: JsonValue): RawRecord {
  const { startTime, endTime } = recordTimes(value);
  return { locator, wireType, startTime: startTime ?? instant(get(event, 'observedAt')), endTime };
}

function completeManifest(value: JsonValue | undefined, schema: RawSchema): boolean {
  return field(value, 'schema') === schema + '.manifest' &&
    uint(value, 'version') === 1n && field(value, 'status') === 'COMPLETE';
}

export function parseRawJson(value: JsonValue): RawParse {
  if (field(value, 'schema') === 'healthmd.api_export' || isDaily(value)) return 'outside_scope';
  const header = get(value, 'header');
  const manifest = get(value, 'manifest');
  const schema = field(header, 'schema');
  if (schema !== snapshot && schema !== changes) {
    return value.kind === 'array' && value.items.every(isDaily) ? 'outside_scope' : undefined;
  }
  if (uint(header, 'version') !== 1n || !completeManifest(manifest, schema)) return;
  const keys = schema === snapshot ? ['snapshotId'] : ['archiveId', 'chainId'];
  if (keys.some(key => field(header, key) === undefined || field(header, key) !== field(manifest, key))) return;
  const sequence = uint(header, 'sequence');
  if (schema === changes && (sequence === undefined || sequence !== uint(manifest, 'sequence'))) return;

  const collection = schema === snapshot ? 'records' : 'events';
  const values = get(value, collection);
  const count = uint(manifest, schema === snapshot ? 'recordCount' : 'eventCount');
  if (values?.kind !== 'array' || BigInt(values.items.length) !== count) return;
  const records: RawRecord[] = [];
  for (const [index, item] of values.items.entries()) {
    const source = schema === snapshot ? item : get(item, 'record') ?? item;
    const wire = field(source, 'wireType');
    const locator = { type: 'json_pointer' as const, pointer: `/${collection}/${index}` };
    if (schema === snapshot) {
      if (!wire) return;
      records.push(record(locator, source, wire));
    } else {
      records.push(record(locator, source, wire ?? field(item, 'wireType') ?? 'unknown_deletion', item));
    }
  }
  return { schema, records };
}

function* bufferedLines(bytes: Uint8Array) {
  let start = 0;
  while (start < bytes.length) {
    const window = bytes.subarray(start, start + maximumAgentDataNdjsonLineBytes + 1);
    const next = window.indexOf(10);
    const line = next < 0 ? window : window.subarray(0, next + 1);
    yield line;
    start += line.length;
  }
}

export function parseRawNdjson(bytes: Uint8Array, yieldToHost: () => Promise<void>): Promise<RawParse> {
  return parseRawNdjsonLines(bufferedLines(bytes), yieldToHost);
}

async function trimLineEnd(line: Uint8Array, yieldToHost: () => Promise<void>) {
  let end = line.length;
  let budget = 65_536;
  while (end > 0) {
    const byte = line[end - 1];
    if (byte !== 32 && byte !== 9 && byte !== 10 && byte !== 13) break;
    end--;
    if (--budget === 0) {
      await yieldToHost();
      budget = 65_536;
    }
  }
  return line.subarray(0, end);
}

/** Parse physical lines, including their original delimiters, from one source. */
export async function parseRawNdjsonLines(
  lines: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, yieldToHost: () => Promise<void>,
): Promise<RawParse> {
  let number = 0;
  let snapshotId: string | undefined;
  let finalized = false;
  const records: RawRecord[] = [];
  for await (const rawLine of lines) {
    number++;
    if (finalized || rawLine.length > maximumAgentDataNdjsonLineBytes) return;
    const line = await trimLineEnd(rawLine, yieldToHost);
    const parsed = await losslessJson.parse(line, { maximumBytes: maximumAgentDataNdjsonLineBytes, yieldToHost });
    if (!parsed.ok) return;
    const value = parsed.value;
    const kind = field(value, 'kind');
    if (kind === 'header' && number === 1) {
      const header = get(value, 'header');
      if (header === undefined) return;
      if (field(header, 'schema') !== snapshot) return 'ignored';
      snapshotId = field(header, 'snapshotId');
      if (uint(header, 'version') !== 1n || snapshotId === undefined) return;
    } else if (snapshotId === undefined) {
      return;
    } else if (kind === 'record') {
      const source = get(value, 'record');
      const wire = field(source, 'wireType');
      if (!source || !wire) return;
      records.push(record({ type: 'ndjson_line', line: number }, source, wire));
    } else if (kind === 'manifest') {
      const manifest = get(value, 'manifest');
      if (!completeManifest(manifest, snapshot) || field(manifest, 'snapshotId') !== snapshotId ||
          uint(manifest, 'recordCount') !== BigInt(records.length)) return;
      finalized = true;
    } else if (kind !== 'issue') {
      return;
    }
  }
  return finalized ? { schema: snapshot, records } : undefined;
}

/** Derive the stored index of one verified raw upload. Native owns file format and writes. */
export async function deriveRawAgentDataIngestIndex(
  upload: AgentDataIngestManifest, bytes: Uint8Array, sourceFormat: 'json' | 'ndjson' | 'unsupported',
  hash: (bytes: Uint8Array) => Promise<string>, yieldToHost: () => Promise<void>,
) {
  const { kind, byteCount, sha256, physicalFormat, mediaType, schema, schemaVersion } = upload;
  const captureStatus = upload.completeness.type;
  if (kind !== 'raw_snapshot' && kind !== 'raw_changes') return { status: 'outside_scope' } as const;
  if (bytes.length !== byteCount || bytes.length === 0 || bytes.length > maximumArtifactBytes) {
    throw Error('unverified raw artifact bytes');
  }
  // Hash and parse the same owned snapshot. The hash port reads its input.
  const owned = new Uint8Array(bytes);
  if (await hash(owned) !== sha256) throw Error('unverified raw artifact bytes');
  let parsed: RawParse;
  if (sourceFormat === 'json' && physicalFormat === 'json') {
    const decoded = await losslessJson.parse(owned, { maximumBytes: maximumArtifactBytes, yieldToHost });
    if (decoded.ok) parsed = parseRawJson(decoded.value);
  } else if (sourceFormat === 'ndjson' && physicalFormat === 'ndjson') {
    parsed = await parseRawNdjson(owned, yieldToHost);
  }
  if (parsed === 'outside_scope') return { status: 'outside_scope' } as const;
  const source = { sha256, relativePath: `ingest/${sha256}`, byteCount, physicalFormat, mediaType };
  if (parsed === undefined || parsed === 'ignored') {
    return { status: 'indexed' as const, artifact: {
      ...rawArtifactColumns(source, schema, schemaVersion), capture_status: captureStatus,
      detail_levels: [], record_count_decimal: '0',
    }, records: [] };
  }
  return projectRawIndex({ ...source, mediaType: physicalFormat === 'json' ? 'application/json' : 'application/x-ndjson' },
    parsed, hash);
}

function rawArtifactColumns(artifact: AgentDataIndexSource, schema: string, version: bigint | undefined) {
  const { sha256, relativePath, byteCount, physicalFormat, mediaType } = artifact;
  return { artifact_id: sha256, relative_path: relativePath, byte_count_decimal: String(byteCount),
    physical_format: physicalFormat, media_type: mediaType,
    schemas: [{ schema, schema_version_decimal: sqliteSchemaVersion(version) }] };
}

export async function projectRawIndex(
  artifact: AgentDataIndexSource, parsed: ParsedRaw, hash: (bytes: Uint8Array) => Promise<string>,
) {
  const { sha256 } = artifact;
  const records = [];
  for (const row of parsed.records) {
    const metrics = [`${parsed.schema}#wire:${row.wireType}`];
    const recordId = await indexRecordIdentity(sha256, row.locator, metrics, hash);
    records.push({ record_id: recordId, artifact_id: sha256, locator: row.locator,
      metric_ids: metrics, source_id: parsed.schema, source_schema: parsed.schema,
      source_schema_version_decimal: '1', detail_level: 'lossless',
      owner_date: row.startTime?.split('T', 1)[0] ?? null, start_time: row.startTime ?? null,
      end_time: row.endTime ?? null, capture_status: 'complete' });
  }
  return { status: 'indexed' as const, artifact: {
    ...rawArtifactColumns(artifact, parsed.schema, 1n),
    capture_status: 'complete', detail_levels: ['lossless'], record_count_decimal: String(records.length),
  }, records };
}
