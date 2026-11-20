import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';

const scope = {
  schema: 'healthmd.apple_v7_historical_daily_json_comparison',
  interface_version: 1,
  profile: 'apple_health_data_v7',
  registry_version: 1,
  registry_sha256: 'b988fa9a0fea4cf3a0768ee6ad89251a15386c87eb929ce1e46b136fd33b1f4b',
  profile_revision: 1,
  render_profile_revision: 1,
  calendar_timezone: 'Asia/Kathmandu',
  unit_system: 'metric',
  raw_capture_status: 'not_requested',
  base_directory: 'Health',
  format_directory: 'JSON',
  filename_template: '{date}',
  folder_template: '',
  requested_write_mode: 'update',
} as const;

const mediaType = 'application/json';
const writeMode = 'overwrite';
const maximumInputBytes = 2_048;
type Sha256 = (chunks: readonly Uint8Array[]) => Promise<string>;
type FailureCode = 'invalid_request' | 'request_too_large' | 'hash_unavailable';

export class AppleV7HistoricalJsonPlanFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AppleV7HistoricalJsonPlanFailure';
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
  readonly artifact_plan_version: 1;
  readonly request_id: string;
  readonly session_id: string;
  readonly profile: typeof scope.profile;
  readonly items: readonly [Artifact];
  readonly total_byte_count: number;
}

function invalid(): never {
  throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
}

function identifierBytes(value: string): Uint8Array {
  if (!value.length || value.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value)) invalid();
  const bytes = encodeUtf8(value);
  if (!bytes || bytes.length > 128) invalid();
  return bytes;
}

async function readRequest(input: Uint8Array) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumInputBytes) throw new AppleV7HistoricalJsonPlanFailure('request_too_large');
  const parsed = await losslessJson.parse(new Uint8Array(input), {
    maximumBytes: maximumInputBytes,
    yieldToHost: async () => {},
  });
  if (!parsed.ok || parsed.value.kind !== 'object') invalid();
  const fields = new Map<string, JsonValue>();
  for (const { key, value } of parsed.value.entries) {
    if (fields.has(key)) invalid();
    fields.set(key, value);
  }
  if (fields.size !== Object.keys(scope).length + 5) invalid();
  for (const [key, expected] of Object.entries(scope)) {
    const actual = fields.get(key);
    if (typeof expected === 'number' ? actual?.kind !== 'number' || actual.lexeme !== String(expected)
      : actual?.kind !== 'string' || actual.value !== expected) invalid();
  }
  function text(key: string): string {
    const value = fields.get(key);
    if (value?.kind !== 'string') invalid();
    return value.value;
  }

  const requestId = text('request_id');
  const sessionId = text('session_id');
  const requestIdBytes = identifierBytes(requestId);
  const sessionIdBytes = identifierBytes(sessionId);
  const date = text('owner_date');
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || date.startsWith('0000-') || date.startsWith('9999-') ||
      parseAgentDataStoredDate(date)?.text !== date) invalid();
  const steps = text('steps_decimal');
  const stepCount = exactScalars.parseI64(steps);
  if (stepCount === undefined || stepCount < 0n) invalid();
  const bodyFat = exactScalars.binary64FromBits(text('body_fat_percent_bits'));
  // Only exact half percentage points are in this scope. Both Foundation's
  // fixed-precision decimal renderer and JS print those exactly.
  if (bodyFat === undefined || bodyFat < 0 || bodyFat > 100 || Object.is(bodyFat, -0) ||
      !Number.isInteger(bodyFat * 2)) invalid();
  return { requestId, requestIdBytes, sessionId, sessionIdBytes, date, steps, bodyFat };
}

function render(request: Awaited<ReturnType<typeof readRequest>>): Uint8Array {
  // The retained v7 fallback renderer's case-folded keys are fixed in this
  // two-metric shape. Preserve its slash escaping and lack of trailing LF.
  const timezone = JSON.stringify(scope.calendar_timezone).replaceAll('/', '\\/');
  return encodeUtf8(`{
  "activity" : {
    "steps" : ${request.steps}
  },
  "body" : {
    "bodyFatPercent" : ${request.bodyFat}
  },
  "date" : "${request.date}",
  "raw_capture_status" : "${scope.raw_capture_status}",
  "schema" : "healthmd.health_data",
  "schema_version" : 7,
  "time_context" : {
    "calendar_timezone" : ${timezone},
    "timestamp_timezone" : "UTC"
  },
  "type" : "health-data",
  "unit_system" : "${scope.unit_system}",
  "units" : {
    "body_fat_percent" : "percent",
    "steps" : "count"
  }
}`)!;
}

async function hash(sha256: Sha256, chunks: readonly Uint8Array[]): Promise<string> {
  try {
    const digest = await sha256(chunks);
    if (typeof digest === 'string' && digest.length === 64 && /^[0-9a-f]{64}$/u.test(digest)) return digest;
  } catch {
    // The hashing capability's diagnostics are outside the comparison boundary.
  }
  throw new AppleV7HistoricalJsonPlanFailure('hash_unavailable');
}

/** Compare one archived post-semantic v7 shape using native-supplied inputs and SHA only. */
export async function planAppleV7HistoricalJson(
  input: Uint8Array,
  sha256: Sha256,
): Promise<{ readonly plan: Plan; readonly artifactBytes: Uint8Array }> {
  const request = await readRequest(input);
  const artifactBytes = render(request);
  const relativePath = `${scope.base_directory}/${scope.format_directory}/${request.date}.json`;
  const contentDigest = await hash(sha256, [new Uint8Array(artifactBytes)]);
  const fields = [request.requestIdBytes, request.sessionIdBytes,
    ...[scope.profile, relativePath, mediaType, writeMode, contentDigest].map(field => encodeUtf8(field)!)];
  const identity = [encodeUtf8('healthmd.artifact_id.v1\0')!];
  for (const field of fields) {
    // The checked strings are shorter than 2^32 bytes; retain the u64 wire width.
    const length = new Uint8Array(8);
    new DataView(length.buffer).setUint32(4, field.length, false);
    identity.push(length, field);
  }
  const artifactId = await hash(sha256, identity);
  const byteCount = artifactBytes.length;
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: request.requestId,
      session_id: request.sessionId,
      profile: scope.profile,
      items: [{
        artifact_id: artifactId, relative_path: relativePath, media_type: mediaType,
        write_mode: writeMode, byte_count: byteCount, sha256: contentDigest,
      }],
      total_byte_count: byteCount,
    },
    artifactBytes,
  };
}
