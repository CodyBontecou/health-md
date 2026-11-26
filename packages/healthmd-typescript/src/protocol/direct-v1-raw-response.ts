import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { ByteSink, JsonValue } from '../encoding/types.js';

interface RawDay {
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

interface Selection {
  readonly metricIDs: readonly string[];
  readonly sourceIDs: readonly string[];
  readonly detailLevel: 'summary' | 'lossless';
  readonly objectPaths: readonly string[];
  readonly fieldPointers: readonly string[];
}

interface RawResponseInput {
  readonly jobID: string;
  readonly profile: 'canonical_source_records_v1' | 'health_data_projection';
  readonly createdAtMillis: string;
  readonly sourceDeviceName: string;
  /** The bound admission record in its established native field order. */
  readonly historyObservationJSON?: string;
  readonly selection?: Selection;
  readonly days: readonly RawDay[];
}

type ResponseStatus = 'success' | 'partial_success';
type ResponseResult =
  | { readonly status: 'written'; readonly responseStatus: ResponseStatus; readonly byteCount: string }
  | { readonly status: 'invalid_transfer' | 'storage_error' };

const outputAllowance = 64n * 1024n ** 2n;
const maximumOutput = 64n * 1024n ** 3n;
const chunkBytes = 65_536;
const partialStatuses = new Set(['partial', 'failed', 'cancelled', 'missing']);
const queryStatuses = ['success', 'failure', 'unsupported', 'skipped', 'cancelled'];

class InvalidResponse extends Error {}

const str = (value: string): JsonValue => ({ kind: 'string', value });
const strings = (values: readonly string[]): JsonValue => ({ kind: 'array', items: values.map(str) });
const num = (value: string | bigint): JsonValue => ({ kind: 'number', lexeme: value.toString() });
const object = (fields: Record<string, JsonValue>): JsonValue => ({
  kind: 'object', entries: Object.entries(fields).map(([key, value]) => ({ key, value })),
});

function signed(text: string): bigint {
  const value = exactScalars.parseI64(text);
  if (value === undefined || value.toString() !== text) throw new InvalidResponse();
  return value;
}

function sum(left: bigint, right: bigint): bigint {
  return signed((left + right).toString());
}

function dayFields(day: RawDay): Record<string, JsonValue> {
  const queryCounts = Object.fromEntries(Object.entries(day.queryStatusCounts).map(([key, value]) => [key, num(signed(value))]));
  return {
    date: str(day.date),
    status: str(day.status),
    ...(day.captureStatus === undefined ? {} : { capture_status: str(day.captureStatus) }),
    sample_count: num(signed(day.sampleCount)),
    record_count: num(signed(day.recordCount)),
    query_status_counts: object(queryCounts),
    integrity_warning_count: num(signed(day.integrityWarningCount)),
    integrity_warning_codes: strings(day.integrityWarningCodes),
    partial_failure_count: num(signed(day.partialFailureCount)),
    partial_failure_types: strings(day.partialFailureTypes),
    ...(day.failureCode === undefined ? {} : { failure_code: str(day.failureCode) }),
  };
}

function captureSummary(days: readonly RawDay[]): JsonValue {
  const statuses = new Map<string, bigint>();
  const queries = new Map(queryStatuses.map(status => [status, 0n]));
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

function selectionValue(selection: Selection): JsonValue {
  return object({
    metric_ids: strings(selection.metricIDs), source_ids: strings(selection.sourceIDs),
    detail_level: str(selection.detailLevel), object_paths: strings(selection.objectPaths),
    field_pointers: strings(selection.fieldPointers),
  });
}

/** Write a verified corpus to the host's staged sink. The host validates and publishes the finished file. */
export async function writeDirectV1RawResponse(
  input: RawResponseInput,
  sink: ByteSink,
  readDay: (date: string) => AsyncIterable<Uint8Array>,
  yieldToHost: () => Promise<void>,
): Promise<ResponseResult> {
  const { jobID, profile, createdAtMillis, sourceDeviceName, historyObservationJSON } = input;
  if (input.days.length > 36_600) return { status: 'invalid_transfer' };
  const selection = profile === 'health_data_projection' && input.selection ? selectionValue(input.selection) : undefined;
  const days = input.days.map(day => ({
    ...day, queryStatusCounts: { ...day.queryStatusCounts },
    integrityWarningCodes: [...day.integrityWarningCodes], partialFailureTypes: [...day.partialFailureTypes],
  }));
  const responseStatus = days.some(day => partialStatuses.has(day.status)) ? 'partial_success' : 'success';
  let written = 0n;
  let budget = outputAllowance;
  const emit = async (bytes: Uint8Array) => {
    if (written + BigInt(bytes.length) > budget) throw Error('raw response exceeds native output budget');
    for (let start = 0; start < bytes.length; start += chunkBytes) {
      const chunk = bytes.slice(start, start + chunkBytes);
      await sink.write(chunk);
      written += BigInt(chunk.length);
      if (chunk.length === chunkBytes) await yieldToHost();
    }
  };
  const text = (value: string) => {
    const bytes = exactScalars.encodeUtf8(value);
    if (!bytes) throw new InvalidResponse();
    return emit(bytes);
  };
  const canonical = (value: JsonValue) => losslessJson.writeCanonical(value, { write: emit }, yieldToHost);
  // The incumbent footer maps each encoded byte through a Unicode scalar before writing it.
  const footer = (value: JsonValue) => losslessJson.writeCanonical(value, {
    async write(bytes) {
      let legacy = '';
      for (const byte of bytes) legacy += String.fromCharCode(byte);
      await text(legacy);
    },
  }, yieldToHost);

  try {
    for (const day of days) {
      const count = signed(day.documentByteCount);
      if (count < 0n) throw new InvalidResponse();
      budget += count;
      if (budget > maximumOutput) throw new InvalidResponse();
    }
    await text(`{"job_id":${JSON.stringify(jobID.toLowerCase())},"message":"iPhone direct raw export completed.","status":"${responseStatus}"`);
    if (historyObservationJSON !== undefined) await text(`,"history_observation":${historyObservationJSON}`);
    await text(`,"raw_result":{"schema":"healthmd.raw_result","schema_version":1,"profile":${JSON.stringify(profile)}`);
    if (selection) {
      await text(',"canonical_selection":');
      await canonical(selection);
    }
    await text(`,"created_at":${JSON.stringify(createdAtMillis)},"source_device_name":${JSON.stringify(sourceDeviceName)}` +
      `,"date_range":{"start":${JSON.stringify(days[0]?.date ?? '')},"end":${JSON.stringify(days.at(-1)?.date ?? '')}}` +
      `,"total_requested_days":${days.length},"days":[`);

    for (const [index, day] of days.entries()) {
      if (index > 0) await text(',');
      const fields = dayFields(day);
      if (signed(day.documentByteCount) === 0n) {
        await canonical(object(fields));
        continue;
      }

      // Only manifest metadata is buffered. The verified document remains an opaque stream.
      fields.health_data = { kind: 'null' };
      const chunks: Uint8Array[] = [];
      let length = 0;
      await losslessJson.writeCanonical(object(fields), {
        async write(bytes) {
          length += bytes.length;
          if (BigInt(length) > outputAllowance) throw new InvalidResponse();
          chunks.push(bytes);
        },
      }, yieldToHost);
      const metadata = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        metadata.set(chunk, offset);
        offset += chunk.length;
      }
      const serialized = exactScalars.decodeUtf8(metadata);
      const marker = '"health_data":null';
      const insertion = serialized?.indexOf(marker) ?? -1;
      if (serialized === undefined || insertion < 0) throw new InvalidResponse();
      await text(serialized.slice(0, insertion) + '"health_data":');
      for await (const bytes of readDay(day.date)) await emit(bytes);
      await text(serialized.slice(insertion + marker.length));
    }

    await text('],"capture_summary":');
    await footer(captureSummary(days));
    await text(',"missing_dates":');
    await footer(strings(days.filter(day => day.status === 'missing').map(day => day.date)));
    await text('}}');
    return { status: 'written', responseStatus, byteCount: written.toString() };
  } catch (error) {
    return { status: error instanceof InvalidResponse ? 'invalid_transfer' : 'storage_error' };
  }
}
