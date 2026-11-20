import { parseAgentDataStoredDate } from '../../domain/agent-data-time.js';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import type { Sha256Handle, ShadowSha256Port } from '../android-frozen-daily-shadow.types.js';

export const androidV5SparseStepsProfile = 'android_analytical_v5';

const authority = {
  profile: androidV5SparseStepsProfile,
  interface_version: 1,
  registry_version: 1,
  registry_sha256: '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99',
  profile_revision: 1,
  render_profile_revision: 2,
  calendar_timezone: 'UTC',
  sleep_attribution: 'NIGHT_BEGINS',
  display_units: 'imperial',
} as const;
const writeMode = 'overwrite';

export const MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES = 2048;

type FailureCode = 'invalid_request' | 'request_too_large' | 'hash_unavailable';

export class AndroidV5SparseStepsJsonFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AndroidV5SparseStepsJsonFailure';
  }
}

export interface AndroidV5SparseStepsArtifact<MediaType extends string> {
  readonly artifact_id: string;
  readonly relative_path: string;
  readonly media_type: MediaType;
  readonly write_mode: typeof writeMode;
  readonly byte_count: number;
  readonly sha256: string;
}

function invalid(): never {
  throw new AndroidV5SparseStepsJsonFailure('invalid_request');
}

function identityBytes(value: string): Uint8Array {
  if (value.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value)) invalid();
  const bytes = encodeUtf8(value);
  if (!bytes?.length || bytes.length > 128) invalid();
  return bytes;
}

export async function readAndroidV5SparseStepsRequest(
  input: Uint8Array,
  schema: string,
  formats?: readonly ['json', 'csv'],
) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES) {
    throw new AndroidV5SparseStepsJsonFailure('request_too_large');
  }
  const parsed = await losslessJson.parse(new Uint8Array(input), {
    maximumBytes: MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES,
    yieldToHost: async () => {},
  });
  if (!parsed.ok || parsed.value.kind !== 'object') invalid();
  const fields = new Map<string, JsonValue>();
  for (const { key, value } of parsed.value.entries) {
    if (fields.has(key)) invalid();
    fields.set(key, value);
  }
  if (fields.size !== Object.keys(authority).length + 5 + Number(formats !== undefined)) invalid();
  const schemaField = fields.get('schema');
  if (schemaField?.kind !== 'string' || schemaField.value !== schema) invalid();
  if (formats !== undefined) {
    const mask = fields.get('formats');
    if (mask?.kind !== 'array' || mask.items.length !== formats.length ||
        !formats.every((format, index) => {
          const item = mask.items[index];
          return item?.kind === 'string' && item.value === format;
        })) invalid();
  }
  for (const [key, expected] of Object.entries(authority)) {
    const actual = fields.get(key);
    if (typeof expected === 'number' ? actual?.kind !== 'number' || actual.lexeme !== String(expected)
      : actual?.kind !== 'string' || actual.value !== expected) invalid();
  }
  function text(key: string): string {
    const field = fields.get(key);
    if (field?.kind !== 'string') invalid();
    return field.value;
  }
  const requestId = text('request_id');
  const sessionId = text('session_id');
  const requestIdBytes = identityBytes(requestId);
  const sessionIdBytes = identityBytes(sessionId);
  const date = text('owner_date');
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || date.startsWith('0000-') || date.startsWith('9999-') ||
      parseAgentDataStoredDate(date)?.text !== date) invalid();
  const decimal = text('steps_decimal');
  if (!/^[1-9][0-9]{0,9}$/u.test(decimal)) invalid();
  const steps = exactScalars.parseI64(decimal);
  if (steps === undefined || steps > 2147483647n) invalid();
  return { requestId, requestIdBytes, sessionId, sessionIdBytes, date, steps: Number(steps) };
}

async function hash(port: ShadowSha256Port, chunks: readonly Uint8Array[]): Promise<string> {
  let handle: Sha256Handle | undefined;
  try {
    handle = await port.create();
    for (const chunk of chunks) await port.update(handle, chunk);
    const digest = await port.finish(handle);
    handle = undefined;
    if (typeof digest === 'string' && digest.length === 64 && /^[0-9a-f]{64}$/u.test(digest)) return digest;
  } catch {
    // Keep provider errors out of this data-only boundary.
  } finally {
    if (handle !== undefined) {
      try { await port.discard(handle); } catch { /* The owned host reclaims its handles on disposal. */ }
    }
  }
  throw new AndroidV5SparseStepsJsonFailure('hash_unavailable');
}

type SparseStepsRequest = Awaited<ReturnType<typeof readAndroidV5SparseStepsRequest>>;

export function renderAndroidV5SparseStepsJson(request: SparseStepsRequest): Uint8Array {
  // Historical Kotlin insertion order and four-space pretty JSON. Positive Int32 prints exactly.
  return encodeUtf8(JSON.stringify({
    date: request.date,
    type: 'health-data',
    units: 'imperial',
    schemaProfile: 'android-analytical-v5',
    schemaVersion: 5,
    activity: { steps: request.steps },
  }, null, 4))!;
}

export async function identifyAndroidV5SparseStepsArtifact<MediaType extends string>(
  request: Pick<SparseStepsRequest, 'requestIdBytes' | 'sessionIdBytes'>,
  relativePath: string, mediaType: MediaType, artifactBytes: Uint8Array,
  sha256Port: ShadowSha256Port,
): Promise<AndroidV5SparseStepsArtifact<MediaType>> {
  const sha256 = await hash(sha256Port, [new Uint8Array(artifactBytes)]);
  const fields = [request.requestIdBytes, request.sessionIdBytes,
    ...[androidV5SparseStepsProfile, relativePath, mediaType, writeMode, sha256].map(field => encodeUtf8(field)!)];
  const preimage = [encodeUtf8('healthmd.artifact_id.v1\0')!];
  for (const field of fields) {
    // The reviewed identity grammar uses a big-endian u64 byte count. Every field here is < 2^32.
    const length = new Uint8Array(8);
    new DataView(length.buffer).setUint32(4, field.length, false);
    preimage.push(length, field);
  }
  const artifactId = await hash(sha256Port, preimage);
  return {
    artifact_id: artifactId,
    relative_path: relativePath,
    media_type: mediaType,
    write_mode: writeMode,
    byte_count: artifactBytes.length,
    sha256,
  };
}
