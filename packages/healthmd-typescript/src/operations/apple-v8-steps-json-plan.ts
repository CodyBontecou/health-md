import { createAppleV8StepsSemanticSession } from '../domain/android-frozen-sdk.js';
import { lookupJsonPointer } from '../encoding/json-pointer.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { renderAppleV8DailyJsonShadow } from '../render/apple-v8-daily-json-shadow.js';

const profile = 'apple_health_data_v8';
const mediaType = 'application/json';
const writeMode = 'overwrite';
const maximumCaptureBytes = 4_096;
const dependencies = { json: losslessJson, scalars: exactScalars, yieldToHost: async () => {} };
type Sha256 = (chunks: readonly Uint8Array[]) => Promise<string>;

export interface AppleV8StepsJsonPlan {
  readonly schema: 'healthmd.artifact_plan';
  readonly artifact_plan_version: 1;
  readonly request_id: string;
  readonly session_id: string;
  readonly profile: typeof profile;
  readonly items: readonly [{
    readonly artifact_id: string;
    readonly relative_path: string;
    readonly media_type: typeof mediaType;
    readonly write_mode: typeof writeMode;
    readonly byte_count: number;
    readonly sha256: string;
  }];
  readonly total_byte_count: number;
}

type FailureCode = 'invalid_request' | 'request_too_large' | 'invalid_semantic_result' | 'hash_unavailable';

export class AppleV8StepsJsonPlanFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AppleV8StepsJsonPlanFailure';
  }
}

function identifier(value: string, failure: FailureCode): Uint8Array {
  // Match the Rust render identifier's byte bound, forbidden delimiters and C0/C1 controls.
  const bytes = typeof value === 'string' && value.length <= 128 ? encodeUtf8(value) : undefined;
  if (!bytes?.length || bytes.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value)) {
    throw new AppleV8StepsJsonPlanFailure(failure);
  }
  return bytes;
}

function one(ast: JsonValue, pointer: string): JsonValue {
  const value = lookupJsonPointer(ast, pointer);
  if (value?.kind !== 'array' || value.items.length !== 1) {
    throw new AppleV8StepsJsonPlanFailure('invalid_semantic_result');
  }
  return value.items[0]!;
}

function text(ast: JsonValue, pointer: string): string {
  const value = lookupJsonPointer(ast, pointer);
  if (value?.kind !== 'string') throw new AppleV8StepsJsonPlanFailure('invalid_semantic_result');
  return value.value;
}

type OrderedJson =
  | { value_type: 'string'; value: string }
  | { value_type: 'number'; decimal: string }
  | { value_type: 'object'; entries: readonly { key: string; value: OrderedJson }[] };

function typedString(value: string): OrderedJson {
  return { value_type: 'string', value };
}

function typedNumber(decimal: string): OrderedJson {
  return { value_type: 'number', decimal };
}

function typedObject(fields: Readonly<Record<string, OrderedJson>>): OrderedJson {
  return { value_type: 'object', entries: Object.entries(fields).map(([key, value]) => ({ key, value })) };
}

async function digest(sha256: Sha256, chunks: readonly Uint8Array[]): Promise<string> {
  try {
    const value = await sha256(chunks);
    if (typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/u.test(value)) return value;
  } catch {
    // Native SHA errors are not a channel for provider error descriptions.
  }
  throw new AppleV8StepsJsonPlanFailure('hash_unavailable');
}

/** Create one inline historical Apple v8 plan with no destination or persisted authority. */
export async function planAppleV8StepsJson(
  configBytes: Uint8Array,
  batchBytes: Uint8Array,
  requestId: string,
  folder: string,
  sha256: Sha256,
): Promise<{ readonly plan: AppleV8StepsJsonPlan; readonly artifactBytes: Uint8Array }> {
  if (folder !== 'Health') throw new AppleV8StepsJsonPlanFailure('invalid_request');
  const requestIdBytes = identifier(requestId, 'invalid_request');

  // Own the bounded batch before running the configuration's asynchronous parse.
  if (configBytes.byteLength + batchBytes.byteLength > maximumCaptureBytes) {
    throw new AppleV8StepsJsonPlanFailure('request_too_large');
  }
  const batch = new Uint8Array(batchBytes);
  const session = await createAppleV8StepsSemanticSession(configBytes, dependencies);
  const result = await session.processBatch(batch, { isCancelled: () => false });
  if (text(result, '/state') !== 'completed' || text(result, '/profile') !== profile) {
    throw new AppleV8StepsJsonPlanFailure('invalid_semantic_result');
  }
  const sessionId = text(result, '/session_id');
  const sessionIdBytes = identifier(sessionId, 'invalid_semantic_result');
  const day = one(result, '/days');
  const metric = one(day, '/values');
  const date = text(day, '/owner_date');
  const outputKey = text(metric, '/output_key');
  if (outputKey !== 'steps' || text(metric, '/value/unit/id') !== 'count' ||
      text(metric, '/value/number/representation') !== 'unsigned_integer') {
    throw new AppleV8StepsJsonPlanFailure('invalid_semantic_result');
  }
  const steps = text(metric, '/value/number/decimal');

  const request = {
    profile,
    semantic_output_keys: [outputKey],
    document: typedObject({
      activity: typedObject({ steps: typedNumber(steps) }),
      date: typedString(date),
      raw_capture_status: typedString('not_requested'),
      schema: typedString('healthmd.health_data'),
      schema_version: typedNumber('8'),
      time_context: typedObject({
        calendar_timezone: typedString('UTC'),
        timestamp_timezone: typedString('UTC'),
      }),
      type: typedString('health-data'),
      unit_system: typedString('metric'),
      units: typedObject({ steps: typedString('steps') }),
    }),
  };
  const artifactBytes = await renderAppleV8DailyJsonShadow(encodeUtf8(JSON.stringify(request))!);
  const relativePath = `${folder}/${date}.json`;
  const contentDigest = await digest(sha256, [new Uint8Array(artifactBytes)]);

  const identity = [encodeUtf8('healthmd.artifact_id.v1\0')!];
  const fields = [requestIdBytes, sessionIdBytes,
    ...[profile, relativePath, mediaType, writeMode, contentDigest].map(field => encodeUtf8(field)!)];
  for (const field of fields) {
    const length = new Uint8Array(8);
    // Every field is below 2^32 bytes, so the leading four bytes of Rust's u64 remain zero.
    new DataView(length.buffer).setUint32(4, field.byteLength, false);
    identity.push(length, field);
  }
  const artifactId = await digest(sha256, identity);
  const byteCount = artifactBytes.byteLength;
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: requestId,
      session_id: sessionId,
      profile,
      items: [{
        artifact_id: artifactId,
        relative_path: relativePath,
        media_type: mediaType,
        write_mode: writeMode,
        byte_count: byteCount,
        sha256: contentDigest,
      }],
      total_byte_count: byteCount,
    },
    artifactBytes,
  };
}
