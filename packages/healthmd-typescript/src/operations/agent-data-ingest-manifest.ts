import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';

const manifestKeys = new Set([
  'schema', 'schema_version', 'artifact_kind', 'platform', 'artifact_schema', 'artifact_schema_version',
  'owner_date', 'physical_format', 'media_type', 'byte_count', 'sha256', 'record_count', 'completeness',
]);

export type IngestCompleteness =
  | { readonly type: 'complete' }
  | { readonly type: 'partial'; readonly finalized: true; readonly covered_owner_dates: readonly string[] };

export interface AgentDataIngestManifest {
  readonly kind: 'health_data_daily' | 'external_provider_daily' | 'raw_snapshot' | 'raw_changes';
  readonly platform: 'apple' | 'android';
  readonly schema: string;
  readonly schemaVersion: bigint;
  readonly ownerDate: string;
  readonly physicalFormat: 'json' | 'ndjson';
  readonly mediaType: string;
  readonly byteCount: number;
  readonly sha256: string;
  readonly recordCount: bigint | null;
  readonly completeness: IngestCompleteness;
}

type ManifestResult =
  | { readonly status: 'valid'; readonly manifest: AgentDataIngestManifest }
  | { readonly status: 'rejected'; readonly code: 'transient' | 'manifest_incomplete' };

const incomplete = { status: 'rejected', code: 'manifest_incomplete' } as const;
const object = (value: JsonValue | undefined) => value?.kind === 'object'
  ? new Map(value.entries.map(({ key, value }) => [key, value])) : undefined;
const string = (value: JsonValue | undefined) => value?.kind === 'string' ? value.value : undefined;
const uint = (value: JsonValue | undefined) => value?.kind === 'number'
  ? exactScalars.parseU64(value.lexeme) : undefined;
const identifier = (value: string | undefined): value is string =>
  value !== undefined && value.length > 0 && [...value].length <= 128;

export function isIngestOwnerDate(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) &&
    parseAgentDataStoredDate(value) !== undefined;
}

export function isIngestDigest(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/.test(value);
}

export function isIngestCoverage(values: readonly unknown[]): values is readonly string[] {
  return values.length >= 1 && values.length <= 400 &&
    values.every(isIngestOwnerDate) && new Set(values).size === values.length;
}

/** Read the v1 manifest without interpreting the artifact or its informational record count. */
export async function decodeAgentDataIngestManifest(
  bytes: Uint8Array, surface: 'local' | 'gateway', yieldToHost: () => Promise<void>,
): Promise<ManifestResult> {
  const parsed = await losslessJson.parse(bytes, { maximumBytes: 1_048_576, yieldToHost });
  if (!parsed.ok) return incomplete;
  const fields = object(parsed.value);
  if (!fields) return incomplete;
  const completeness = object(fields.get('completeness'));
  const type = string(completeness?.get('type'));
  const finalized = completeness?.get('finalized');
  // The native gateway classifies explicit nonfinalization before validating the other fields.
  if (surface === 'gateway' && type === 'partial' && finalized?.kind === 'boolean' && !finalized.value) {
    return { status: 'rejected', code: 'transient' };
  }
  if (!completeness || [...fields.keys()].some(key => !manifestKeys.has(key)) ||
      string(fields.get('schema')) !== 'healthmd.agent_data_ingest' || uint(fields.get('schema_version')) !== 1n) {
    return incomplete;
  }

  const kind = string(fields.get('artifact_kind'));
  const platform = string(fields.get('platform'));
  const schema = string(fields.get('artifact_schema'));
  const schemaVersion = uint(fields.get('artifact_schema_version'));
  const ownerDate = string(fields.get('owner_date'));
  const physicalFormat = string(fields.get('physical_format'));
  const mediaType = string(fields.get('media_type'));
  const count = uint(fields.get('byte_count'));
  const sha256 = string(fields.get('sha256'));
  const record = fields.get('record_count');
  const recordCount = record === undefined || record.kind === 'null' ? null : uint(record);
  if ((kind !== 'health_data_daily' && kind !== 'external_provider_daily' &&
       kind !== 'raw_snapshot' && kind !== 'raw_changes') ||
      (platform !== 'apple' && platform !== 'android') ||
      !identifier(schema) || schemaVersion === undefined || schemaVersion === 0n ||
      !isIngestOwnerDate(ownerDate) || (physicalFormat !== 'json' && physicalFormat !== 'ndjson') ||
      !identifier(mediaType) || count === undefined || count === 0n || count > 67_108_864n ||
      !isIngestDigest(sha256) || recordCount === undefined || recordCount === 0n) {
    return incomplete;
  }
  const identity = { kind, platform, schema, schemaVersion, ownerDate, physicalFormat, mediaType,
    byteCount: Number(count), sha256, recordCount } as const;
  if (type === 'complete' && completeness.size === 1) {
    return { status: 'valid', manifest: { ...identity, completeness: { type } } };
  }
  const coverage = completeness.get('covered_owner_dates');
  if (type !== 'partial' || completeness.size !== 3 || finalized?.kind !== 'boolean' || !finalized.value ||
      coverage?.kind !== 'array' || kind === 'raw_snapshot' || kind === 'raw_changes') return incomplete;
  const dates = coverage.items.map(string);
  if (!isIngestCoverage(dates)) return incomplete;
  return { status: 'valid', manifest: { ...identity,
    completeness: { type: 'partial', finalized: true, covered_owner_dates: dates } } };
}
