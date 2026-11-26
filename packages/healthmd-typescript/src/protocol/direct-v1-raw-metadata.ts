import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';

export interface RawDay {
  readonly date: string;
  readonly status: string;
  readonly captureStatus?: string;
  readonly sampleCount: string;
  readonly recordCount: string;
  readonly queryStatusCounts: Readonly<Record<string, string>>;
  readonly integrityWarningCount: string;
  readonly integrityWarningCodes: readonly string[];
  readonly partialFailureCount: string;
  readonly partialFailureTypes: readonly string[];
  readonly failureCode?: string;
  readonly documentByteCount: string;
}

export interface Selection {
  readonly metricIDs: readonly string[];
  readonly sourceIDs: readonly string[];
  readonly detailLevel: 'summary' | 'lossless';
  readonly objectPaths: readonly string[];
  readonly fieldPointers: readonly string[];
}

export type ResponseStatus = 'success' | 'partial_success';

export const rawMetadataBytes = 64 * 1024 ** 2;
export const maximumRawOutput = 64n * 1024n ** 3n;
export const maximumRawDates = 36_600;
export const rawChunkBytes = 65_536;
const partialStatuses = new Set(['partial', 'failed', 'cancelled', 'missing']);
export const rawQueryStatuses = ['success', 'failure', 'unsupported', 'skipped', 'cancelled'] as const;

export class InvalidRawMetadata extends Error {}

export const str = (value: string): JsonValue => ({ kind: 'string', value });
export const strings = (values: readonly string[]): JsonValue => ({ kind: 'array', items: values.map(str) });
export const num = (value: string | bigint | number): JsonValue => ({ kind: 'number', lexeme: value.toString() });
export const object = (fields: Record<string, JsonValue>): JsonValue => ({
  kind: 'object', entries: Object.entries(fields).map(([key, value]) => ({ key, value })),
});

export function signed(text: string): bigint {
  const value = exactScalars.parseI64(text);
  if (value === undefined || value.toString() !== text) throw new InvalidRawMetadata();
  return value;
}

function sum(left: bigint, right: bigint): bigint {
  return signed((left + right).toString());
}

export function rawResponseStatus(days: readonly RawDay[]): ResponseStatus {
  return days.some(day => partialStatuses.has(day.status)) ? 'partial_success' : 'success';
}

export function rawOutputBudget(days: readonly RawDay[]): bigint {
  let budget = BigInt(rawMetadataBytes);
  for (const day of days) {
    const count = signed(day.documentByteCount);
    if (count < 0n) throw new InvalidRawMetadata();
    budget += count;
    if (budget > maximumRawOutput) throw new InvalidRawMetadata();
  }
  return budget;
}

export function copyRawDays(days: readonly RawDay[]): RawDay[] {
  return days.map(day => ({
    ...day, queryStatusCounts: { ...day.queryStatusCounts },
    integrityWarningCodes: [...day.integrityWarningCodes], partialFailureTypes: [...day.partialFailureTypes],
  }));
}

export function captureSummary(days: readonly RawDay[]): JsonValue {
  const statuses = new Map<string, bigint>();
  const queries = new Map<string, bigint>(rawQueryStatuses.map(status => [status, 0n]));
  let retained = 0n;
  let samples = 0n;
  let records = 0n;
  let warnings = 0n;
  let failures = 0n;
  for (const day of days) {
    statuses.set(day.status, (statuses.get(day.status) ?? 0n) + 1n);
    if (signed(day.documentByteCount) > 0n) retained++;
    samples = sum(samples, signed(day.sampleCount));
    records = sum(records, signed(day.recordCount));
    warnings = sum(warnings, signed(day.integrityWarningCount));
    failures = sum(failures, signed(day.partialFailureCount));
    for (const [status, count] of Object.entries(day.queryStatusCounts)) {
      queries.set(status, sum(queries.get(status) ?? 0n, signed(count)));
    }
  }
  const status = (key: string) => num(statuses.get(key) ?? 0n);
  return object({
    retained_day_count: num(retained),
    complete_day_count: status('complete'),
    complete_empty_day_count: status('complete_empty'),
    warning_day_count: status('complete_with_warnings'),
    partial_day_count: status('partial'),
    failed_day_count: status('failed'),
    cancelled_day_count: status('cancelled'),
    missing_day_count: status('missing'),
    sample_count: num(samples),
    record_count: num(records),
    query_status_counts: object(Object.fromEntries([...queries].map(([key, value]) => [key, num(value)]))),
    integrity_warning_count: num(warnings),
    partial_failure_count: num(failures),
    day_status_counts: object(Object.fromEntries([...statuses].map(([key, value]) => [key, num(value)]))),
  });
}

export function selectionValue(selection: Selection): JsonValue {
  return object({
    metric_ids: strings(selection.metricIDs), source_ids: strings(selection.sourceIDs),
    detail_level: str(selection.detailLevel), object_paths: strings(selection.objectPaths),
    field_pointers: strings(selection.fieldPointers),
  });
}
