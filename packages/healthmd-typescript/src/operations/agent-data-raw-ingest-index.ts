import { formatAgentDataUtcInstant, parseAgentDataStoredInstant } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { isIngestDigest, type AgentDataIngestManifest } from './agent-data-ingest-manifest.js';

const snapshot = 'healthmd.raw-snapshot';
const changes = 'healthmd.raw-changes';
const maximumLineBytes = 2_097_152;
const maximumArtifactBytes = 67_108_864;

type RawSchema = typeof snapshot | typeof changes;
type Locator = { readonly type: 'json_pointer'; readonly pointer: string } |
  { readonly type: 'ndjson_line'; readonly line: number };
interface RawRecord {
  readonly locator: Locator;
  readonly wireType: string;
  readonly startTime: string | undefined;
  readonly endTime: string | undefined;
}
interface ParsedRaw {
  readonly schema: RawSchema;
  readonly records: readonly RawRecord[];
}
type RawParse = ParsedRaw | 'outside_scope' | undefined;

function get(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (value?.kind !== 'object') return;
  for (let at = value.entries.length - 1; at >= 0; at--) {
    const entry = value.entries[at]!;
    if (entry.key === key) return entry.value;
  }
}
const text = (value: JsonValue | undefined) => value?.kind === 'string' ? value.value : undefined;
const field = (value: JsonValue | undefined, key: string) => text(get(value, key));
const uint = (value: JsonValue | undefined, key: string) => {
  const leaf = get(value, key);
  return leaf?.kind === 'number' ? exactScalars.parseU64(leaf.lexeme) : undefined;
};

function signedDecimal(value: string | undefined): bigint | undefined {
  if (value === undefined || !/^[+-]?[0-9]+$/u.test(value)) return;
  const digits = value.replace(/^[+-]?0*/u, '') || '0';
  return exactScalars.parseI64(value.startsWith('-') && digits !== '0' ? '-' + digits : digits);
}

function instant(value: JsonValue | undefined): string | undefined {
  const string = text(value);
  const epoch = get(value, 'epochSecond');
  const seconds = signedDecimal(field(value, 'epochSecondExact')) ??
    (epoch?.kind === 'number' ? exactScalars.parseI64(epoch.lexeme) : undefined);
  const nano = uint(value, 'nano');
  const nanos = nano !== undefined && nano <= 4_294_967_295n ? Number(nano) : 0;
  const parsed = string !== undefined ? parseAgentDataStoredInstant(string) :
    seconds === undefined ? undefined : { seconds, nanos };
  if (parsed === undefined) return;
  try {
    return formatAgentDataUtcInstant(parsed).replace(/Z$/u, '+00:00');
  } catch {
    return undefined;
  }
}

const startKeys = ['start_date', 'startDate', 'startTimeISO', 'startTime', 'start_time',
  'timestamp', 'scheduledDate', 'fetched_at', 'observedAt'];
const endKeys = ['end_date', 'endDate', 'endTimeISO', 'endTime', 'end_time'];
function firstInstant(value: JsonValue, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const result = instant(get(value, key));
    if (result !== undefined) return result;
  }
}

function record(locator: Locator, value: JsonValue, wireType: string, event?: JsonValue): RawRecord {
  return { locator, wireType,
    startTime: firstInstant(value, startKeys) ?? instant(get(event, 'observedAt')),
    endTime: firstInstant(value, endKeys) };
}

function completeManifest(value: JsonValue | undefined, schema: RawSchema): boolean {
  return field(value, 'schema') === schema + '.manifest' &&
    uint(value, 'version') === 1n && field(value, 'status') === 'COMPLETE';
}

function isDaily(value: JsonValue): boolean {
  return field(value, 'date') !== undefined &&
    (field(value, 'schema') === 'healthmd.health_data' || field(value, 'type') === 'health-data');
}

function parseJson(value: JsonValue): RawParse {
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

async function parseNdjson(bytes: Uint8Array, yieldToHost: () => Promise<void>): Promise<RawParse> {
  let start = 0, number = 1;
  let snapshotId: string | undefined;
  let finalized = false;
  const records: RawRecord[] = [];
  while (start < bytes.length) {
    const next = bytes.subarray(start, start + maximumLineBytes).indexOf(10);
    const end = next < 0 ? bytes.length : start + next + 1;
    if (finalized || end - start > maximumLineBytes) return;
    const rawLine = bytes.subarray(start, next < 0 ? end : end - 1);
    const line = next >= 0 && rawLine.at(-1) === 13 ? rawLine.subarray(0, -1) : rawLine;
    const parsed = await losslessJson.parse(line, { maximumBytes: maximumLineBytes, yieldToHost });
    if (!parsed.ok) return;
    const value = parsed.value;
    const kind = field(value, 'kind');
    if (kind === 'header' && number === 1) {
      const header = get(value, 'header');
      snapshotId = field(header, 'snapshotId');
      if (field(header, 'schema') !== snapshot || uint(header, 'version') !== 1n || snapshotId === undefined) return;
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
    start = end;
    number++;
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
    if (decoded.ok) parsed = parseJson(decoded.value);
  } else if (sourceFormat === 'ndjson' && physicalFormat === 'ndjson') {
    parsed = await parseNdjson(owned, yieldToHost);
  }
  if (parsed === 'outside_scope') return { status: 'outside_scope' } as const;
  const records = [];
  if (parsed !== undefined) {
    for (const row of parsed.records) {
      const metrics = [`${parsed.schema}#wire:${row.wireType}`];
      const transcript = exactScalars.encodeUtf8('healthmd.agent-data.record.v1\n' +
        sha256 + JSON.stringify(row.locator) + JSON.stringify(metrics));
      if (transcript === undefined) throw Error('invalid raw record identity');
      const recordId = await hash(transcript);
      if (!isIngestDigest(recordId)) throw Error('invalid raw record hash');
      records.push({ record_id: recordId, artifact_id: sha256, locator: row.locator,
        metric_ids: metrics, source_id: parsed.schema, source_schema: parsed.schema,
        source_schema_version_decimal: '1', detail_level: 'lossless',
        owner_date: row.startTime?.split('T', 1)[0] ?? null, start_time: row.startTime ?? null,
        end_time: row.endTime ?? null, capture_status: 'complete' });
    }
  }
  const maxSigned = 9_223_372_036_854_775_807n;
  const version = parsed === undefined ? (schemaVersion > maxSigned ? maxSigned : schemaVersion) : 1n;
  return { status: 'indexed' as const, artifact: {
    artifact_id: sha256, relative_path: `ingest/${sha256}`,
    byte_count_decimal: String(byteCount), physical_format: physicalFormat,
    media_type: parsed === undefined ? mediaType :
      physicalFormat === 'json' ? 'application/json' : 'application/x-ndjson',
    schemas: [{ schema: parsed?.schema ?? schema, schema_version_decimal: String(version) }],
    capture_status: parsed === undefined ? captureStatus : 'complete',
    detail_levels: parsed === undefined ? [] : ['lossless'], record_count_decimal: String(records.length),
  }, records };
}
