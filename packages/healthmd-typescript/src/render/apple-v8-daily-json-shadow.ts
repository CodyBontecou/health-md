import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';

export const APPLE_V8_DAILY_JSON_MAX_REQUEST_BYTES = 4096;

type FailureCode = 'invalid_request' | 'request_too_large' | 'unsupported_profile';

export class AppleV8DailyJsonShadowFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AppleV8DailyJsonShadowFailure';
  }
}

function invalidRequest(): never {
  throw new AppleV8DailyJsonShadowFailure('invalid_request');
}

const stepCount = Symbol('step count');

interface ObjectContract {
  readonly [key: string]: ValueContract;
}

type ValueContract = ObjectContract | string | 8 | typeof stepCount;

// Fixed vocabulary and render order for the witnessed UTC slice.
const documentContract: ObjectContract = {
  activity: { steps: stepCount },
  date: '2026-03-15',
  raw_capture_status: 'not_requested',
  schema: 'healthmd.health_data',
  schema_version: 8,
  time_context: { calendar_timezone: 'UTC', timestamp_timezone: 'UTC' },
  type: 'health-data',
  unit_system: 'metric',
  units: { steps: 'steps' },
};

function exactFields(value: JsonValue, keys: readonly string[]): ReadonlyMap<string, JsonValue> {
  if (value.kind !== 'object' || value.entries.length !== keys.length) invalidRequest();
  const fields = new Map(value.entries.map(entry => [entry.key, entry.value] as const));
  if (!keys.every(key => fields.has(key))) invalidRequest();
  return fields;
}

function text(value: JsonValue | undefined): string {
  if (value?.kind !== 'string') invalidRequest();
  return value.value;
}

function renderValue(value: JsonValue, contract: ValueContract, depth = 0): string {
  if (typeof contract === 'string') {
    const fields = exactFields(value, ['value_type', 'value']);
    const actual = text(fields.get('value'));
    if (text(fields.get('value_type')) !== 'string' || actual !== contract) invalidRequest();
    return JSON.stringify(actual);
  }
  if (typeof contract !== 'object') {
    const fields = exactFields(value, ['value_type', 'decimal']);
    if (text(fields.get('value_type')) !== 'number') invalidRequest();
    const decimal = text(fields.get('decimal'));
    if (contract === stepCount) {
      // ActivityData.steps is an Apple Int. Validate its range without allowing
      // JS binary64 to round the original decimal digits.
      const count = exactScalars.parseI64(decimal);
      if (count === undefined || count < 0n || count.toString() !== decimal) invalidRequest();
    } else if (decimal !== String(contract)) {
      invalidRequest();
    }
    return decimal;
  }

  const fields = exactFields(value, ['value_type', 'entries']);
  const entries = fields.get('entries');
  const keys = Object.keys(contract);
  if (text(fields.get('value_type')) !== 'object' ||
      entries?.kind !== 'array' || entries.items.length !== keys.length) invalidRequest();

  const values = new Map<string, JsonValue>();
  for (const entry of entries.items) {
    const member = exactFields(entry, ['key', 'value']);
    const key = text(member.get('key'));
    const memberValue = member.get('value')!;
    values.set(key, memberValue);
  }

  const indent = '  '.repeat(depth);
  const lines = Object.entries(contract).map(([key, child]) => {
    const member = values.get(key);
    if (member === undefined) invalidRequest();
    return `${indent}  ${JSON.stringify(key)} : ${renderValue(member, child, depth + 1)}`;
  });
  return `{\n${lines.join(',\n')}\n${indent}}`;
}

/** Render the private, already-captured Apple v8 steps-only shadow document. */
export async function renderAppleV8DailyJsonShadow(request: Uint8Array): Promise<Uint8Array> {
  const parsed = await losslessJson.parse(request, {
    maximumBytes: APPLE_V8_DAILY_JSON_MAX_REQUEST_BYTES,
    yieldToHost: async () => {},
  });
  if (!parsed.ok) {
    throw new AppleV8DailyJsonShadowFailure(
      parsed.reason === 'too_large' ? 'request_too_large' : 'invalid_request',
    );
  }

  const fields = exactFields(parsed.value, ['profile', 'semantic_output_keys', 'document']);
  if (text(fields.get('profile')) !== 'apple_health_data_v8') {
    throw new AppleV8DailyJsonShadowFailure('unsupported_profile');
  }
  const keys = fields.get('semantic_output_keys');
  if (keys?.kind !== 'array' || keys.items.length !== 1 || text(keys.items[0]) !== 'steps') {
    invalidRequest();
  }
  const rendered = encodeUtf8(renderValue(fields.get('document')!, documentContract));
  if (rendered === undefined) invalidRequest();
  return rendered;
}
