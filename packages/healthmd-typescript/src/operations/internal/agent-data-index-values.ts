import { formatAgentDataUtcInstant, parseAgentDataStoredInstant } from '../../domain/agent-data-time.js';
import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { isIngestDigest } from '../agent-data-ingest-manifest.js';

export function get(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (value?.kind !== 'object') return;
  for (let at = value.entries.length - 1; at >= 0; at--) {
    const entry = value.entries[at]!;
    if (entry.key === key) return entry.value;
  }
}
export const text = (value: JsonValue | undefined) => value?.kind === 'string' ? value.value : undefined;
export const field = (value: JsonValue | undefined, key: string) => text(get(value, key));
export const uint = (value: JsonValue | undefined, key: string) => {
  const leaf = get(value, key);
  return leaf?.kind === 'number' ? exactScalars.parseU64(leaf.lexeme) : undefined;
};

function signedDecimal(value: string | undefined): bigint | undefined {
  if (value === undefined || !/^[+-]?[0-9]+$/u.test(value)) return;
  const digits = value.replace(/^[+-]?0*/u, '') || '0';
  return exactScalars.parseI64(value.startsWith('-') && digits !== '0' ? '-' + digits : digits);
}

export function instant(value: JsonValue | undefined): string | undefined {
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

export function isDaily(value: JsonValue): boolean {
  return field(value, 'date') !== undefined &&
    (field(value, 'schema') === 'healthmd.health_data' || field(value, 'type') === 'health-data');
}

export function recordTimes(value: JsonValue) {
  return { startTime: firstInstant(value, startKeys), endTime: firstInstant(value, endKeys) };
}

export type IndexLocator = { readonly type: 'json_pointer'; readonly pointer: string } |
  { readonly type: 'ndjson_line'; readonly line: number };

export interface AgentDataIndexSource {
  readonly sha256: string;
  readonly relativePath: string;
  readonly byteCount: number | bigint;
  readonly physicalFormat: 'json' | 'ndjson';
  readonly mediaType: string;
}

export async function indexRecordIdentity(
  artifactId: string, locator: IndexLocator, metrics: readonly string[],
  hash: (bytes: Uint8Array) => Promise<string>,
): Promise<string> {
  // The native tagged enum serializes the discriminator first.
  const transcript = exactScalars.encodeUtf8('healthmd.agent-data.record.v1\n' +
    artifactId + JSON.stringify(locator) + JSON.stringify(metrics));
  if (transcript === undefined) throw Error('invalid ingest record identity');
  const id = await hash(transcript);
  if (!isIngestDigest(id)) throw Error('invalid ingest record hash');
  return id;
}

export function sqliteSchemaVersion(version: bigint | undefined): string | null {
  const maxSigned = 9_223_372_036_854_775_807n;
  return version === undefined ? null : String(version > maxSigned ? maxSigned : version);
}
