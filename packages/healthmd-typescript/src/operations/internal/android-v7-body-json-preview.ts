import { parseAgentDataStoredDate } from '../../domain/agent-data-time.js';
import { losslessJson } from '../../encoding/json.js';
import type { JsonEntry, JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';

type Fields = ReadonlyMap<string, JsonValue>;
type ObjectValue = Extract<JsonValue, { kind: 'object' }>;

const maximumRequestBytes = 16_384;
const maximumSamplesPerMetric = 32;
const summaryKeys = ['weight', 'height', 'bmi', 'bodyFatPercentage', 'leanBodyMass', 'bodyWaterMass', 'boneMass'];
const detailKeys = ['weightSamples', 'heightSamples', 'bodyFatSamples', 'leanBodyMassSamples', 'boneMassSamples', 'bodyWaterMassSamples'];
const savedSettings = {
  exportFormat: 'JSON',
  exportFormats: ['JSON'],
  includeMetadata: false,
  formatCustomization: { includeAndroidNativeFields: true, compatibilitySchemaProfile: 'ANDROID_ANALYTICAL_V5' },
  detailOverrides: { body: 'detailed' },
};

export class AndroidV7BodyJsonPreviewFailure extends Error {
  constructor() {
    super('unsupported_body_preview');
    this.name = 'AndroidV7BodyJsonPreviewFailure';
  }
}

function invalid(): never { throw new AndroidV7BodyJsonPreviewFailure(); }
function string(value: string): JsonValue { return { kind: 'string', value }; }
function object(entries: readonly JsonEntry[]): ObjectValue { return { kind: 'object', entries }; }
function entry(key: string, value: JsonValue): JsonEntry { return { key, value }; }

function fields(value: JsonValue | undefined, allowed?: readonly string[]): Fields {
  if (value?.kind !== 'object') invalid();
  const result = new Map<string, JsonValue>();
  for (const { key, value: member } of value.entries) {
    if (result.has(key) || (allowed && !allowed.includes(key))) invalid();
    result.set(key, member);
  }
  return result;
}

function text(value: JsonValue | undefined): string {
  if (value?.kind !== 'string') invalid();
  return value.value;
}

function date(value: JsonValue | undefined): string {
  const candidate = text(value);
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(candidate) ||
      parseAgentDataStoredDate(candidate)?.text !== candidate) invalid();
  return candidate;
}

function localDateTime(value: JsonValue | undefined): string {
  const candidate = text(value);
  const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,9}))?)?$/u.exec(candidate);
  if (!match) invalid();
  const ownerDate = date(string(match[1]!));
  const fraction = match[5]?.replace(/0+$/u, '') ?? '';
  return `${ownerDate}T${match[2]}:${match[3]}:${match[4] ?? '00'}${fraction ? '.' + fraction : ''}`;
}

function integer(value: JsonValue | undefined, minimum: number, maximum: number): number {
  if (value?.kind !== 'number' || !/^(?:0|-?[1-9]\d*)$/u.test(value.lexeme)) invalid();
  const number = Number(value.lexeme);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) invalid();
  return number;
}

function double(value: JsonValue | undefined): Extract<JsonValue, { kind: 'number' }> {
  // The captured primitive already has Kotlin's exact lexical form. The private projection
  // admits ordinary finite Body values as encoded by the native serializer.
  if (value?.kind !== 'number' || !/^-?(?:0|[1-9]\d{0,3})\.\d{1,17}$/u.test(value.lexeme)) invalid();
  return value;
}

function aliasPercent(fraction: Extract<JsonValue, { kind: 'number' }>): JsonValue {
  const percent = Number(fraction.lexeme) * 100;
  if (percent < 0 || percent > 100 || percent !== Math.round(percent * 1000) / 1000) invalid();
  return { kind: 'number', lexeme: Number.isInteger(percent) ? `${percent}.0` : String(percent) };
}

function exactTimestamp(value: JsonValue | undefined): ObjectValue {
  const instant = fields(value, ['epochSecond', 'nano', 'offset']);
  const seconds = integer(instant.get('epochSecond'), -62_135_596_800, 253_402_300_799);
  const nanos = integer(instant.get('nano'), 0, 999_999_999);
  const savedOffset = instant.get('offset');
  const offset = savedOffset === undefined || savedOffset.kind === 'null' ? null : text(savedOffset);
  let offsetSeconds = 0;
  if (offset !== null && offset !== 'Z') {
    const match = /^([+-])(0\d|1[0-8]):([0-5]\d)$/u.exec(offset);
    if (!match || (match[2] === '18' && match[3] !== '00') || offset === '+00:00' || offset === '-00:00') invalid();
    offsetSeconds = (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 3600 + Number(match[3]) * 60);
  }
  const offsetDate = new Date((seconds + offsetSeconds) * 1000).toISOString().slice(0, -5);
  if (!/^(?!0000)\d{4}-/u.test(offsetDate)) invalid();
  const precision = nanos % 1_000_000 === 0 ? 3 : nanos % 1000 === 0 ? 6 : 9;
  const suffix = nanos === 0 ? '' : '.' + String(nanos).padStart(9, '0').slice(0, precision);
  const local = offset !== null && nanos === 0 && offsetDate.endsWith(':00') ? offsetDate.slice(0, -3) : offsetDate;
  return object([
    entry('iso8601', string(local + suffix + (offset ?? 'Z'))),
    entry('epochSecond', instant.get('epochSecond')!),
    entry('nano', instant.get('nano')!),
    entry('offset', offset === null ? { kind: 'null' } : string(offset)),
  ]);
}

function sortedStringMap(value: JsonValue): ObjectValue {
  const map = fields(value);
  return object([...map.keys()].sort().map(key => entry(key, string(text(map.get(key))))));
}

function exactIdentity(value: JsonValue): ObjectValue {
  const source = fields(value, ['nativeId', 'clientRecordId', 'clientRecordVersion', 'origin', 'isSynthetic', 'syntheticId', 'lastModified']);
  const entries: JsonEntry[] = [];
  for (const key of ['nativeId', 'clientRecordId', 'clientRecordVersion', 'origin']) {
    const item = source.get(key);
    if (item === undefined) continue;
    if (key === 'clientRecordVersion') integer(item, 0, Number.MAX_SAFE_INTEGER);
    else text(item);
    entries.push(entry(key, item));
  }
  const synthetic = source.get('isSynthetic') ?? { kind: 'boolean', value: false };
  if (synthetic.kind !== 'boolean') invalid();
  entries.push(entry('isSynthetic', synthetic));
  const syntheticId = source.get('syntheticId');
  if (syntheticId !== undefined) entries.push(entry('syntheticId', string(text(syntheticId))));
  if (source.has('lastModified')) entries.push(entry('lastModified', exactTimestamp(source.get('lastModified'))));
  return object(entries);
}

function sample(value: JsonValue, allowEndTime = false, wholeValue = false, readNumber = double): ObjectValue {
  const allowed = ['time', 'value', 'source', 'context', 'metadata', 'exactTime', 'identity'];
  if (allowEndTime) allowed.push('exactEndTime');
  const record = fields(value, allowed);
  const number = readNumber(record.get('value'));
  const rendered = wholeValue
    ? { kind: 'number' as const, lexeme: String(Math.trunc(Number(number.lexeme))) }
    : number;
  const entries = [entry('timestamp', string(localDateTime(record.get('time')))), entry('value', rendered)];
  if (record.has('source')) entries.push(entry('source', string(text(record.get('source')))));
  for (const key of ['context', 'metadata']) {
    const value = record.get(key);
    if (value === undefined) continue;
    const ordered = sortedStringMap(value);
    if (ordered.entries.length) entries.push(entry(key, ordered));
  }
  if (record.has('exactTime')) entries.push(entry('exactTime', exactTimestamp(record.get('exactTime'))));
  if (record.has('exactEndTime')) entries.push(entry('exactEndTime', exactTimestamp(record.get('exactEndTime'))));
  if (record.has('identity')) entries.push(entry('identity', exactIdentity(record.get('identity')!)));
  return object(entries);
}

function pretty(value: JsonValue, depth = 0): string {
  const pad = '    '.repeat(depth);
  const format = (open: string, members: readonly string[], close: string) => members.length
    ? `${open}\n${members.map(member => pad + '    ' + member).join(',\n')}\n${pad}${close}`
    : open + close;
  switch (value.kind) {
    case 'array': return format('[', value.items.map(member => pretty(member, depth + 1)), ']');
    case 'object': return format('{', value.entries.map(({ key, value: member }) =>
      JSON.stringify(key) + ': ' + pretty(member, depth + 1)), '}');
    case 'number': return value.lexeme;
    case 'string':
    case 'boolean': return JSON.stringify(value.value);
    case 'null': return 'null';
  }
}

async function parse(bytes: Uint8Array, maximumBytes = maximumRequestBytes): Promise<JsonValue> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maximumBytes) invalid();
  const decoded = await losslessJson.parse(new Uint8Array(bytes), { maximumBytes, yieldToHost: async () => {} });
  if (!decoded.ok) invalid();
  return decoded.value;
}

function bodyPreview(value: JsonValue | undefined, requireRecords: boolean, detailed = true): ObjectValue {
  const body = fields(value, [...summaryKeys, ...detailKeys]);
  const values: JsonEntry[] = [];
  for (const key of summaryKeys) {
    const value = body.get(key);
    if (value === undefined) continue;
    const number = double(value);
    values.push(entry(key, number));
    if (key === 'bodyFatPercentage') values.push(entry('bodyFatPercent', aliasPercent(number)));
  }
  let records = 0;
  if (detailed) for (const key of detailKeys) {
    const detail = body.get(key);
    if (detail === undefined) continue;
    if (detail.kind !== 'array' || detail.items.length > maximumSamplesPerMetric) invalid();
    if (detail.items.length) {
      records += detail.items.length;
      values.push(entry(key, { kind: 'array', items: detail.items.map(value => sample(value)) }));
    }
  }
  if (requireRecords && records === 0) invalid();
  return object(values);
}

function previewDocument(ownerDate: string, sections: readonly JsonEntry[], maximumOutputBytes: number, units = 'metric'): Uint8Array {
  const bytes = encodeUtf8(pretty(object([
    entry('date', string(ownerDate)),
    entry('type', string('health-data')),
    entry('units', string(units)),
    entry('schemaProfile', string('android-analytical-v7')),
    entry('schemaVersion', { kind: 'number', lexeme: '7' }),
    ...sections,
  ])));
  if (!bytes || bytes.byteLength > maximumOutputBytes) invalid();
  return bytes;
}

/** Private output comparison for a metadata-off metric Body preview. It has no pin or destination input. */
export async function renderAndroidV7BodyJsonPreview(settings: Uint8Array, capture: Uint8Array): Promise<Uint8Array> {
  const parsedSettings = await parse(settings);
  // Native saved defaults serialize by omission. This version compares the observed scope only.
  if (pretty(parsedSettings) !== JSON.stringify(savedSettings, null, 4)) invalid();
  const captured = fields(await parse(capture), ['date', 'body']);
  const body = bodyPreview(captured.get('body'), true);
  return previewDocument(date(captured.get('date')), [entry('body', body)], maximumRequestBytes);
}

export {
  bodyPreview, date, double, entry, exactIdentity, exactTimestamp, fields, integer, invalid,
  localDateTime, object, parse, pretty, previewDocument, sample, savedSettings, sortedStringMap, string, text,
};
export type { Fields, ObjectValue };
