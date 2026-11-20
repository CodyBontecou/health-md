import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import type { Sha256Handle, ShadowSha256Port } from './android-frozen-daily-shadow.types.js';

const authority = {
  schema: 'healthmd.android_v6_wake_date_summary_json_preview',
  interface_version: 1,
  profile: 'android_sleep_v6',
  public_schema: 'healthmd.health_data',
  public_profile: 'android-sleep-v6',
  public_schema_version: 6,
  core_api_version: 4,
  semantic_input_version: 2,
  canonical_model_version: 2,
  render_input_version: 2,
  artifact_plan_version: 2,
  registry_version: 2,
  registry_sha256: '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78',
  profile_revision: 1,
  render_profile_revision: 2,
  calendar_timezone: 'America/Los_Angeles',
  timestamp_timezone: 'UTC',
  sleep_day_attribution: 'morning_ends',
  sleep_owner_day_rule: 'session_end_date',
  sleep_interval_clipping: 'none',
  unit_system: 'metric',
} as const;

const mediaType = 'application/json';
const writeMode = 'overwrite';
const maximumRequestBytes = 2048;
const maximumSleepSeconds = 48 * 3600;

type FailureCode = 'invalid_request' | 'request_too_large' | 'hash_unavailable';

export class AndroidV6WakeDatePreviewJsonFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AndroidV6WakeDatePreviewJsonFailure';
  }
}

interface Artifact {
  readonly artifact_id: string;
  readonly relative_path: string;
  readonly media_type: typeof mediaType;
  readonly write_mode: typeof writeMode;
  readonly byte_count: number;
  readonly sha256: string;
}

interface Plan {
  readonly schema: 'healthmd.artifact_plan';
  readonly artifact_plan_version: 2;
  readonly request_id: string;
  readonly session_id: string;
  readonly profile: typeof authority.profile;
  readonly items: readonly [Artifact];
  readonly total_byte_count: number;
}

function invalid(): never {
  throw new AndroidV6WakeDatePreviewJsonFailure('invalid_request');
}

function identityBytes(value: string): Uint8Array {
  if (value.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value)) invalid();
  const bytes = encodeUtf8(value);
  if (!bytes?.length || bytes.length > 128) invalid();
  return bytes;
}

async function readRequest(input: Uint8Array) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumRequestBytes) {
    throw new AndroidV6WakeDatePreviewJsonFailure('request_too_large');
  }
  const parsed = await losslessJson.parse(new Uint8Array(input), {
    maximumBytes: maximumRequestBytes,
    yieldToHost: async () => {},
  });
  if (!parsed.ok || parsed.value.kind !== 'object') invalid();
  const fields = new Map<string, JsonValue>();
  for (const { key, value } of parsed.value.entries) {
    if (fields.has(key)) invalid();
    fields.set(key, value);
  }
  if (fields.size !== Object.keys(authority).length + 6) invalid();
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
  function positiveInteger(key: string, maximum: number): number {
    const field = fields.get(key);
    if (field?.kind !== 'number' || !/^[1-9][0-9]{0,9}$/u.test(field.lexeme)) invalid();
    const value = Number(field.lexeme);
    if (value > maximum) invalid();
    return value;
  }

  const requestId = text('request_id');
  const sessionId = text('session_id');
  const requestIdBytes = identityBytes(requestId);
  const sessionIdBytes = identityBytes(sessionId);
  const date = text('owner_date');
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || date.startsWith('0000-') || date.startsWith('9999-') ||
      parseAgentDataStoredDate(date)?.text !== date) invalid();
  const total = positiveInteger('total_sleep_seconds', maximumSleepSeconds);
  const light = positiveInteger('light_sleep_seconds', maximumSleepSeconds);
  if (light > total) invalid();
  const steps = positiveInteger('steps', 2147483647);
  return { requestId, requestIdBytes, sessionId, sessionIdBytes, date, total, light, steps };
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours && minutes) return `${hours}h ${minutes}m`;
  if (hours) return `${hours}h`;
  return `${minutes}m`;
}

function render(request: Awaited<ReturnType<typeof readRequest>>): Uint8Array {
  // This closed projection preserves Android's public insertion order, four spaces,
  // Double lexemes for whole seconds, integer steps, and no trailing newline.
  const body = `{
    "date": "${request.date}",
    "type": "health-data",
    "sleep": {
        "totalDuration": ${request.total}.0,
        "totalDurationFormatted": "${formatDuration(request.total)}",
        "lightSleep": ${request.light}.0,
        "lightSleepFormatted": "${formatDuration(request.light)}"
    },
    "activity": {
        "steps": ${request.steps}
    },
    "schema": "${authority.public_schema}",
    "schema_version": ${authority.public_schema_version},
    "schema_profile": "${authority.public_profile}",
    "time_context": {
        "calendar_timezone": "${authority.calendar_timezone}",
        "timestamp_timezone": "${authority.timestamp_timezone}",
        "sleep_day_attribution": "${authority.sleep_day_attribution}",
        "sleep_owner_day_rule": "${authority.sleep_owner_day_rule}",
        "sleep_interval_clipping": "${authority.sleep_interval_clipping}"
    },
    "unit_system": "${authority.unit_system}",
    "units": {
        "sleep_light_hours": "hours",
        "sleep_total_hours": "hours",
        "steps": "steps"
    }
}`;
  return encodeUtf8(body)!;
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
    // Fixed domain errors keep provider diagnostics outside the read-only result.
  } finally {
    if (handle !== undefined) {
      try { await port.discard(handle); } catch { /* The caller owns the port lifetime. */ }
    }
  }
  throw new AndroidV6WakeDatePreviewJsonFailure('hash_unavailable');
}

/** Private comparison from native-owned summary facts. Admission, destination and engine pins are outside this boundary. */
export async function planAndroidV6WakeDatePreviewJson(
  typedRequest: Uint8Array,
  sha256Port: ShadowSha256Port,
): Promise<{ readonly plan: Plan; readonly artifactBytes: Uint8Array }> {
  const request = await readRequest(typedRequest);
  const artifactBytes = render(request);
  const relativePath = `health/${request.date}.json`;
  const sha256 = await hash(sha256Port, [new Uint8Array(artifactBytes)]);
  const fields = [request.requestIdBytes, request.sessionIdBytes,
    ...[authority.profile, relativePath, mediaType, writeMode, sha256].map(value => encodeUtf8(value)!)];
  // Rust and Kotlin retain this identity grammar for artifact-plan version 2.
  const preimage = [encodeUtf8('healthmd.artifact_id.v1\0')!];
  for (const field of fields) {
    const length = new Uint8Array(8);
    new DataView(length.buffer).setUint32(4, field.length, false);
    preimage.push(length, field);
  }
  const artifactId = await hash(sha256Port, preimage);
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: authority.artifact_plan_version,
      request_id: request.requestId,
      session_id: request.sessionId,
      profile: authority.profile,
      items: [{
        artifact_id: artifactId,
        relative_path: relativePath,
        media_type: mediaType,
        write_mode: writeMode,
        byte_count: artifactBytes.length,
        sha256,
      }],
      total_byte_count: artifactBytes.length,
    },
    artifactBytes,
  };
}
