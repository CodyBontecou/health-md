import type { JsonEntry, JsonValue } from '../../encoding/types.js';
import { entry, exactIdentity, exactTimestamp, invalid, localDateTime, sortedStringMap, text } from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';

export function nativeDouble(value: number): string {
  const magnitude = Math.abs(value);
  if (!Number.isFinite(value) || magnitude >= 10_000_000 || (magnitude > 0 && magnitude < 0.001)) invalid();
  return Object.is(value, -0) ? '-0.0' : Number.isInteger(value) ? `${value}.0` : String(value);
}

/** Android's String.format formats decimal digits with half-up rounding. */
export function fixed(value: number, precision: number): string {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/u.exec(String(Math.abs(value)));
  if (!match) invalid();
  const fraction = match[2] ?? '';
  const shift = precision + Number(match[3] ?? '0') - fraction.length;
  let whole = BigInt(match[1]! + fraction);
  if (shift < 0) {
    const scale = 10n ** BigInt(-shift);
    whole = (whole + scale / 2n) / scale;
  } else {
    whole *= 10n ** BigInt(shift);
  }
  const digits = String(whole).padStart(precision + 1, '0');
  const prefix = value < 0 || Object.is(value, -0) ? '-' : '';
  if (precision === 0) return prefix + digits;
  return prefix + digits.slice(0, -precision) + '.' + digits.slice(-precision);
}

export function timestamp(record: Fields, local = 'time', exact = 'exactTime'): string {
  const fallback = localDateTime(record.get(local));
  const value = record.get(exact);
  if (value === undefined) return fallback;
  return text(exactTimestamp(value).entries[0]!.value);
}

export type V7Clock = (local: string) => string;

export const defaultV7Clock: V7Clock = local => local.slice(11, 16);

export function items(value: JsonValue | undefined): readonly JsonValue[] {
  if (value === undefined) return [];
  if (value.kind !== 'array' || value.items.length > 32) invalid();
  return value.items;
}

export function intervalFields(record: Fields, detailed = true): JsonEntry[] {
  const entries: JsonEntry[] = [];
  const metadata = record.get('metadata');
  if (metadata !== undefined) {
    const values = sortedStringMap(metadata);
    if (values.entries.length) entries.push(entry('metadata', values));
  }
  if (!detailed) return entries;
  for (const key of ['exactStartTime', 'exactEndTime']) {
    const value = record.get(key);
    if (value !== undefined) entries.push(entry(key, exactTimestamp(value)));
  }
  const identity = record.get('identity');
  if (identity !== undefined) entries.push(entry('identity', exactIdentity(identity)));
  return entries;
}

export const intervalKeys = ['startTime', 'endTime', 'source', 'metadata', 'exactStartTime', 'exactEndTime', 'identity'];
export function durationSeconds(value: JsonValue | undefined): number {
  if (value === undefined) return 0;
  if (value.kind !== 'number') invalid();
  const seconds = Number(value.lexeme);
  if (!Number.isFinite(seconds) || Math.abs(seconds) >= 10_000_000) invalid();
  return seconds;
}

export function formatDuration(seconds: number): string {
  const hours = Math.trunc(seconds / 3600);
  const minutes = Math.trunc(seconds / 60) % 60;
  if (!hours) return minutes + 'm';
  return hours + 'h' + (minutes ? ' ' + minutes + 'm' : '');
}
