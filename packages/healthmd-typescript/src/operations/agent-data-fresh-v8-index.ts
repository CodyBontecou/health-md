import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';

/** Private scope rejection; never an incumbent ingest receipt or fallback decision. */
export class FreshAppleV8IndexScope extends Error {
  constructor() { super('Private fresh Apple-v8 index scope'); }
}
export class FreshAppleV8IndexNativeFailure extends Error {
  constructor() { super('Native fresh index hash unavailable'); }
}
type FreshCaptureStatus = 'complete' | 'partial';

export interface FreshAppleV8Index<Status extends FreshCaptureStatus = 'complete'> {
  readonly artifact: Readonly<{
    artifact_id: string; relative_path: string; byte_count_decimal: string;
    media_type: 'application/json'; physical_format: 'json'; capture_status: Status;
    schemas: readonly Readonly<{ schema: string; schema_version_decimal: string }>[];
    detail_levels: readonly ['common']; record_count_decimal: '1';
  }>;
  readonly records: readonly Readonly<{
    record_id: string; artifact_id: string;
    locator: Readonly<{ type: 'json_pointer'; pointer: string }>;
    metric_ids: readonly string[]; source_id: string; source_schema: string;
    source_schema_version_decimal: string; detail_level: 'common';
    owner_date: string; start_time: null; end_time: null; capture_status: Status;
  }>[];
}
function scope(condition: unknown): asserts condition { if (!condition) throw new FreshAppleV8IndexScope(); }
function object(value: JsonValue): Map<string, JsonValue> {
  scope(value.kind === 'object');
  // Serde Value replaces duplicate keys, unlike the lossless parser AST.
  return new Map(value.entries.map(entry => [entry.key, entry.value]));
}
function keys(value: Map<string, JsonValue>, wanted: readonly string[]): void {
  scope(value.size === wanted.length && wanted.every(key => value.has(key)));
}
function field(value: Map<string, JsonValue>, key: string): JsonValue { const result = value.get(key); scope(result); return result; }
function string(value: JsonValue): string { scope(value.kind === 'string'); return value.value; }
function utf8(value: string): Uint8Array { const result = exactScalars.encodeUtf8(value); scope(result); return result; }
function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let at = 0; for (const chunk of chunks) { result.set(chunk, at); at += chunk.length; } return result;
}
async function json(value: JsonValue, pause: () => Promise<void>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  await losslessJson.writeCanonical(value, { async write(chunk) { chunks.push(new Uint8Array(chunk)); } }, pause);
  return concat(chunks);
}
function copyVerified(value: { ownerDate: string; byteCountDecimal: string; sha256: string }) {
  scope(typeof value === 'object' && value !== null);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  scope(Object.keys(descriptors).length === 3);
  const names = ['ownerDate', 'byteCountDecimal', 'sha256'] as const;
  for (const name of names) { const d = descriptors[name]; scope(d && 'value' in d && typeof d.value === 'string'); }
  return { ownerDate: descriptors.ownerDate!.value as string, byteCountDecimal: descriptors.byteCountDecimal!.value as string, sha256: descriptors.sha256!.value as string };
}
/**
 * Source: data_backend.rs index_daily_record/index_common_value/finalize_parsed_artifact.
 * Private conformance scope only: one complete or one finalized-partial v8 scalar shape.
 * Source extension identity `.json` and native upload ownership are caller prerequisites.
 * No expected record identity/row enters this function, and no public fallback is decided here.
 */
async function deriveScalarV8Index<Status extends FreshCaptureStatus>(
  bytes: Uint8Array,
  verified: { ownerDate: string; byteCountDecimal: string; sha256: string },
  hash: (bytes: Uint8Array) => Promise<string>,
  yieldToHost: () => Promise<void>,
  captureStatus: Status,
): Promise<FreshAppleV8Index<Status>> {
  const maximum = captureStatus === 'complete' ? 186 : 184;
  const identity = copyVerified(verified);
  scope(bytes instanceof Uint8Array && ArrayBuffer.isView(bytes));
  const prototype = Object.getPrototypeOf(Uint8Array.prototype);
  const byteLength = Object.getOwnPropertyDescriptor(prototype, 'byteLength')?.get;
  const buffer = Object.getOwnPropertyDescriptor(prototype, 'buffer')?.get;
  scope(byteLength && buffer && byteLength.call(bytes) === maximum);
  const actualBuffer: unknown = buffer.call(bytes);
  scope(typeof SharedArrayBuffer === 'undefined' || !(actualBuffer instanceof SharedArrayBuffer));
  scope(identity.ownerDate.length === 10 && identity.byteCountDecimal.length <= 20 && identity.sha256.length === 64);
  scope(exactScalars.parseU64(identity.byteCountDecimal) === BigInt(maximum) && identity.byteCountDecimal === String(maximum));
  scope(/^[0-9a-f]{64}$/.test(identity.sha256));
  const owned = new Uint8Array(maximum); owned.set(bytes); // Both bytes and metadata are owned before the first await.
  await yieldToHost();
  const actual = await hash(new Uint8Array(owned));
  if (typeof actual !== 'string' || !/^[0-9a-f]{64}$/.test(actual)) throw new FreshAppleV8IndexNativeFailure();
  scope(actual === identity.sha256);
  const parsed = await losslessJson.parse(owned, { maximumBytes: maximum, yieldToHost }); scope(parsed.ok);
  const daily = object(parsed.value);
  keys(daily, ['schema', 'schema_version', 'date', 'type', 'raw_capture_status', 'unit_system', 'units', 'activity']);
  const schema = string(field(daily, 'schema'));
  scope(schema === 'healthmd.health_data' && string(field(daily, 'type')) === 'health-data');
  scope(string(field(daily, 'raw_capture_status')) === captureStatus && string(field(daily, 'unit_system')) === 'metric');
  const version = field(daily, 'schema_version'); scope(version.kind === 'number');
  const exactVersion = exactScalars.parseSerdeNumber(version.lexeme);
  scope(exactVersion && exactVersion.representation !== 'binary64' && exactScalars.parseU64(exactVersion.decimal) === 8n);
  const date = string(field(daily, 'date')); scope(date === identity.ownerDate && parseAgentDataStoredDate(date) !== undefined);
  keys(object(field(daily, 'units')), []);
  const groupKey = 'activity'; const group = object(field(daily, groupKey)); keys(group, ['steps']);
  const metricKey = [...group.keys()][0]; scope(metricKey !== undefined);
  const leaf = field(group, metricKey); scope(leaf.kind === 'number');
  const scalar = exactScalars.parseSerdeNumber(leaf.lexeme); scope(scalar && scalar.representation !== 'binary64');
  const escape = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');
  const pointer = `/${escape(groupKey)}/${escape(metricKey)}`;
  const metrics = [...new Set([`${schema}#${pointer}`])].sort(exactScalars.compareStrings);
  // Serde's internally tagged enum writes tag FIRST; generic canonical object sorting is WRONG here.
  const locatorBytes = concat([utf8('{"type":'), await json({ kind: 'string', value: 'json_pointer' }, yieldToHost),
    utf8(',"pointer":'), await json({ kind: 'string', value: pointer }, yieldToHost), utf8('}')]);
  const metricBytes = await json({ kind: 'array', items: metrics.map(value => ({ kind: 'string', value })) }, yieldToHost);
  const transcript = concat([utf8('healthmd.agent-data.record.v1\n'), utf8(actual), locatorBytes, metricBytes]);
  const recordId = await hash(new Uint8Array(transcript));
  if (typeof recordId !== 'string' || !/^[0-9a-f]{64}$/.test(recordId)) throw new FreshAppleV8IndexNativeFailure();
  const record = Object.freeze({ record_id: recordId, artifact_id: actual,
    locator: Object.freeze({ type: 'json_pointer' as const, pointer }), metric_ids: Object.freeze(metrics),
    source_id: schema, source_schema: schema, source_schema_version_decimal: exactVersion.decimal,
    detail_level: 'common' as const, owner_date: date, start_time: null, end_time: null, capture_status: captureStatus });
  return Object.freeze({ artifact: Object.freeze({ artifact_id: actual, relative_path: `ingest/${actual}`,
    byte_count_decimal: identity.byteCountDecimal, media_type: 'application/json' as const, physical_format: 'json' as const,
    capture_status: captureStatus, schemas: Object.freeze([Object.freeze({ schema, schema_version_decimal: exactVersion.decimal })]),
    detail_levels: Object.freeze(['common'] as const), record_count_decimal: '1' as const }), records: Object.freeze([record]) });
}

export async function deriveFreshAppleV8Index(
  bytes: Uint8Array, verified: { ownerDate: string; byteCountDecimal: string; sha256: string },
  hash: (bytes: Uint8Array) => Promise<string>, yieldToHost: () => Promise<void>,
): Promise<FreshAppleV8Index> {
  return deriveScalarV8Index(bytes, verified, hash, yieldToHost, 'complete');
}

export async function deriveFreshFinalizedPartialAppleV8Index(
  bytes: Uint8Array, verified: { ownerDate: string; byteCountDecimal: string; sha256: string },
  hash: (bytes: Uint8Array) => Promise<string>, yieldToHost: () => Promise<void>,
): Promise<FreshAppleV8Index<'partial'>> {
  return deriveScalarV8Index(bytes, verified, hash, yieldToHost, 'partial');
}
