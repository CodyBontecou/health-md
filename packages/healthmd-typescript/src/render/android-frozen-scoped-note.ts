import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { fail } from './android-frozen-v4-errors.js';

const MAXIMUM_BYTES = 8 * 1024 * 1024;
const RESERVED = new Set([
  'healthmd_injection_kind',
  'healthmd_daily_injection_v1',
  'healthmd_daily_injection_v2',
]);
const AUTHORITY_KEYS = new Set([
  'schema', 'schema_version', 'schema_profile', 'time_context', 'timeContext',
  'schemaVersion', 'schemaProfile', 'healthkit_record_archive',
]);

export interface AndroidFrozenNightNoteInput {
  readonly profile: 'android-frozen-v4';
  readonly recordJson: string;
  readonly calendarTimezone: 'UTC';
  readonly bases: string;
  readonly markdown: string;
  readonly selectedProperties: readonly string[];
  readonly injectSections: boolean;
}

function documentBytes(text: string): Uint8Array {
  if (text.length > MAXIMUM_BYTES || text.includes('\0')) fail('artifact_too_large');
  const bytes = exactScalars.encodeUtf8(text);
  if (bytes === undefined) fail('host_scope_unsupported');
  if (bytes.length > MAXIMUM_BYTES) fail('artifact_too_large');
  return bytes;
}

function string(value: string): JsonValue {
  return { kind: 'string', value };
}

function object(values: Readonly<Record<string, JsonValue>>): JsonValue {
  return { kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })) };
}

async function canonical(value: JsonValue, yieldToHost: () => Promise<void>): Promise<string> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  await losslessJson.writeCanonical(value, {
    async write(bytes): Promise<void> {
      if (length + bytes.length > MAXIMUM_BYTES) fail('artifact_too_large');
      length += bytes.length;
      chunks.push(bytes.slice());
    },
  }, yieldToHost);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  // A codec chunk may split a UTF8 scalar. Decode only after joining all bytes.
  const result = exactScalars.decodeUtf8(bytes);
  if (result === undefined) fail('render_serialization_failed');
  return result;
}

function canonicalDate(value: string): boolean {
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= monthDays[month - 1]!;
}

async function validateCapture(bytes: Uint8Array, yieldToHost: () => Promise<void>): Promise<void> {
  const parsed = await losslessJson.parse(bytes, { maximumBytes: MAXIMUM_BYTES, yieldToHost });
  // The scoped first profile requires ordinary scalar-valid JSON. Rust's IgnoredAny
  // accepts additional skipped representations; those are outside this admission.
  if (!parsed.ok) fail('host_scope_unsupported');
  if (parsed.value.kind !== 'object') fail('render_presentation_mismatch');
  const seen = new Set<string>();
  let type: JsonValue | undefined;
  let date: JsonValue | undefined;
  for (const entry of parsed.value.entries) {
    if (seen.has(entry.key) || AUTHORITY_KEYS.has(entry.key)) fail('render_presentation_mismatch');
    seen.add(entry.key);
    if (entry.key === 'type') type = entry.value;
    if (entry.key === 'date') date = entry.value;
  }
  if (type?.kind !== 'string' || type.value !== 'health-data'
      || date?.kind !== 'string' || !canonicalDate(date.value)) fail('render_presentation_mismatch');
}

function plainKey(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)
    && !/^(?:null|true|false|yes|no|on|off)$/i.test(key);
}

function selectedRows(bases: string, selected: readonly string[]): string[] {
  const names = new Set(selected);
  if (names.size !== selected.length || names.size > 512) fail('render_presentation_mismatch');
  for (const name of names) {
    const bytes = exactScalars.encodeUtf8(name);
    if (bytes === undefined || bytes.length === 0 || bytes.length > 128 || RESERVED.has(name)) {
      fail('render_presentation_mismatch');
    }
  }
  if (bases.includes('\r') || !bases.startsWith('---\n') || !bases.endsWith('---\n')) {
    fail('host_scope_unsupported');
  }
  const lines = bases.slice(4, -4).split('\n');
  if (lines[lines.length - 1] !== '') fail('host_scope_unsupported');
  lines.pop();
  const emitted = new Set<string>();
  const rows: string[] = [];
  for (const line of lines) {
    const colon = line.indexOf(': ');
    if (colon < 1) fail('host_scope_unsupported');
    const key = line.slice(0, colon);
    const value = line.slice(colon + 2);
    // No general YAML parser or interpretation is added. Copy native single-line
    // plain scalar rows exactly, including their original decimal spelling.
    if (!plainKey(key) || !/^[A-Za-z0-9_+.-]+$/.test(value) || value === '-') {
      fail('host_scope_unsupported');
    }
    if (!names.has(key)) continue;
    if (emitted.has(key)) fail('render_presentation_mismatch');
    emitted.add(key);
    rows.push(line + '\n');
  }
  // Names absent from Bases are allowed. Output follows Bases order, not Set order.
  return rows;
}

/**
 * Private first Android frozen-v4/UTC native-note patch projection. No existing
 * note, merge policy, path, destination, create flag or native authority is accepted.
 */
export async function prepareAndroidFrozenNightNotePatch(
  input: AndroidFrozenNightNoteInput,
  yieldToHost: () => Promise<void>,
): Promise<string> {
  const recordBytes = documentBytes(input.recordJson);
  documentBytes(input.bases);
  documentBytes(input.markdown);
  if (input.profile !== 'android-frozen-v4' || input.calendarTimezone !== 'UTC') {
    fail('host_scope_unsupported');
  }
  await validateCapture(recordBytes, yieldToHost);
  const rows = selectedRows(input.bases, input.selectedProperties);
  if (input.markdown.includes('\r') || input.markdown.startsWith('\ufeff')
      || input.markdown.startsWith('---')) fail('host_scope_unsupported');

  const envelope = object({
    kind: string('healthmd_daily_capture'),
    version: { kind: 'number', lexeme: '2' },
    record_profile: string('android-frozen-v4'),
    record_json: string(input.recordJson),
    time_context: object({ calendar_timezone: string('UTC'), timestamp_timezone: string('UTC') }),
  });
  const encodedEnvelope = await canonical(envelope, yieldToHost);
  const quotedEnvelope = await canonical(string(encodedEnvelope), yieldToHost);
  const body = input.injectSections ? input.markdown : '';
  const parts = [
    '---\n', ...rows,
    'healthmd_injection_kind: daily_capture_v2\n',
    'healthmd_daily_injection_v2: ', quotedEnvelope, '\n',
    'healthmd_daily_injection_v1: null\n---\n', body,
  ];
  let outputBytes = 0;
  for (const part of parts) {
    if (part.length > MAXIMUM_BYTES - outputBytes) fail('artifact_too_large');
    outputBytes += documentBytes(part).length;
    if (outputBytes > MAXIMUM_BYTES) fail('artifact_too_large');
  }
  return parts.join('');
}
