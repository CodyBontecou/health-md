import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import type { Sha256Handle, ShadowSha256Port } from './android-frozen-daily-shadow.types.js';

const authority = {
  schema: 'healthmd.android_v6_wake_date_summary_json_preview',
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
const sleepDurations = [
  { input: 'total_sleep_seconds', output: 'totalDuration', unit: 'sleep_total_hours', legacy: true },
  { input: 'deep_sleep_seconds', output: 'deepSleep', unit: 'sleep_deep_hours', legacy: false },
  { input: 'rem_sleep_seconds', output: 'remSleep', unit: 'sleep_rem_hours', legacy: false },
  { input: 'light_sleep_seconds', output: 'lightSleep', unit: 'sleep_light_hours', legacy: true },
  { input: 'awake_seconds', output: 'awakeTime', unit: 'sleep_awake_hours', legacy: false },
  { input: 'in_bed_seconds', output: 'inBedTime', unit: 'sleep_in_bed_hours', legacy: false },
] as const;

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
  const version = fields.get('interface_version');
  if (version?.kind !== 'number' || (version.lexeme !== '1' && version.lexeme !== '2')) invalid();
  const legacy = version.lexeme === '1';
  if (fields.size !== Object.keys(authority).length + (legacy ? 7 : 11)) invalid();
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
  function integer(key: string, maximum: number, allowZero = false): number {
    const field = fields.get(key);
    if (field?.kind !== 'number' || !/^(?:0|[1-9][0-9]{0,9})$/u.test(field.lexeme)) invalid();
    const value = Number(field.lexeme);
    if (value > maximum || (!allowZero && value === 0)) invalid();
    return value;
  }
  function summaryValue(key: string, maximum: number, allowZero = false): number | null {
    return !legacy && fields.get(key)?.kind === 'null' ? null : integer(key, maximum, allowZero);
  }

  const requestId = text('request_id');
  const sessionId = text('session_id');
  const requestIdBytes = identityBytes(requestId);
  const sessionIdBytes = identityBytes(sessionId);
  const date = text('owner_date');
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || date.startsWith('0000-') || date.startsWith('9999-') ||
      parseAgentDataStoredDate(date)?.text !== date) invalid();
  if (legacy && integer('light_sleep_seconds', maximumSleepSeconds) >
      integer('total_sleep_seconds', maximumSleepSeconds)) invalid();
  const durations = sleepDurations.flatMap(duration => {
    if (legacy && !duration.legacy) return [];
    const seconds = summaryValue(duration.input, maximumSleepSeconds);
    return seconds === null ? [] : [{ ...duration, seconds }];
  });
  const steps = summaryValue('steps', 2147483647, !legacy);
  if (!durations.length && steps === null) invalid();
  return { requestId, requestIdBytes, sessionId, sessionIdBytes, date, durations, steps };
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours && minutes) return `${hours}h ${minutes}m`;
  if (hours) return `${hours}h`;
  return `${minutes}m`;
}

function render(request: Awaited<ReturnType<typeof readRequest>>): Uint8Array {
  // Native v6 orders duration fields by presentation and unit keys lexically.
  const sleep = request.durations.flatMap(({ output, seconds }) => [
    `        "${output}": ${seconds}.0`,
    `        "${output}Formatted": "${formatDuration(seconds)}"`,
  ]);
  const sleepGroup = sleep.length ? `    "sleep": {\n${sleep.join(',\n')}\n    },\n` : '';
  const activityGroup = request.steps === null ? '' : `    "activity": {\n        "steps": ${request.steps}\n    },\n`;
  const units = request.durations.map(({ unit }) => `        "${unit}": "hours"`);
  if (request.steps !== null) units.push('        "steps": "steps"');
  const body = `{
    "date": "${request.date}",
    "type": "health-data",
${sleepGroup}${activityGroup}    "schema": "${authority.public_schema}",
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
${units.sort().join(',\n')}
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
