import { losslessJson } from '../encoding/json.js';
import { lookupJsonPointer } from '../encoding/json-pointer.js';
import { exactScalars } from '../encoding/numbers.js';
import type { ByteSink, JsonValue } from '../encoding/types.js';
import {
  captureSummary, copyRawDays, InvalidRawMetadata, maximumRawDates, maximumRawOutput, num, object,
  rawChunkBytes, rawMetadataBytes, rawOutputBudget, rawResponseStatus, selectionValue, signed, str, strings,
} from './direct-v1-raw-metadata.js';
import type { RawDay, ResponseStatus, Selection } from './direct-v1-raw-metadata.js';

interface ExtractionInput {
  readonly profile: 'canonical_source_records_v1' | 'health_data_projection';
  readonly selection?: Selection;
  readonly historyObservationJSON?: string;
  readonly days: readonly RawDay[];
  readonly sourceVersions: readonly (readonly [date: string, version: 7 | 8])[];
  readonly pointers: readonly string[];
}

type Failure = { readonly status: 'invalid_transfer' | 'storage_error' };
type ReadDay = (date: string) => AsyncIterable<Uint8Array>;
type Yield = () => Promise<void>;

const nil: JsonValue = { kind: 'null' };
const bool = (value: boolean): JsonValue => ({ kind: 'boolean', value });
const array = (items: readonly JsonValue[]): JsonValue => ({ kind: 'array', items });
const completeStatuses = new Set(['complete', 'complete_empty', 'complete_with_warnings']);

function validPointer(pointer: string): boolean {
  const encoded = exactScalars.encodeUtf8(pointer);
  return encoded !== undefined && encoded.length <= 1_024 && pointer.startsWith('/') &&
    !/[\x00-\x1f\x7f]/.test(pointer) && !/~(?![01])/.test(pointer);
}

function stageSink(sink: ByteSink, budget: bigint, yieldToHost: Yield) {
  let written = 0n;
  return {
    async write(bytes: Uint8Array) {
      if (written + BigInt(bytes.length) > budget) throw Error('extraction output budget exceeded');
      for (let offset = 0; offset < bytes.length; offset += rawChunkBytes) {
        const chunk = bytes.slice(offset, offset + rawChunkBytes);
        await sink.write(chunk);
        written += BigInt(chunk.length);
        if (chunk.length === rawChunkBytes) await yieldToHost();
      }
    },
    byteCount() { return written.toString(); },
  };
}

async function parse(bytes: Uint8Array, yieldToHost: Yield): Promise<JsonValue> {
  const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost });
  if (!parsed.ok) throw new InvalidRawMetadata();
  return parsed.value;
}

async function projectedDay(
  day: RawDay, pointers: readonly string[], sourceVersion: 7 | 8 | undefined, readDay: ReadDay, yieldToHost: Yield,
): Promise<JsonValue> {
  const length = signed(day.documentByteCount);
  if (length > BigInt(rawMetadataBytes)) throw new InvalidRawMetadata();
  const bytes = new Uint8Array(Number(length));
  let at = 0;
  for await (const chunk of readDay(day.date)) {
    if (at + chunk.length > bytes.length) throw new InvalidRawMetadata();
    bytes.set(chunk, at);
    at += chunk.length;
  }
  if (at !== bytes.length) throw new InvalidRawMetadata();
  const source = await parse(bytes, yieldToHost);
  const selections: JsonValue[] = [];
  let selectionBytes = 0;
  const measured = {
    async write(chunk: Uint8Array) {
      selectionBytes += chunk.length;
      if (selectionBytes > rawMetadataBytes) throw new InvalidRawMetadata();
    },
  };
  for (const pointer of pointers) {
    const value = lookupJsonPointer(source, pointer);
    const selection = value === undefined ? object({
      pointer: str(pointer), status: str(completeStatuses.has(day.status) ? 'complete_empty' : day.status),
    }) : object({ pointer: str(pointer), status: str('available'), value });
    await losslessJson.writeCanonical(selection, measured, yieldToHost);
    selections.push(selection);
  }
  const version = lookupJsonPointer(source, '/schema_version');
  if (sourceVersion === undefined || version?.kind !== 'number' ||
      exactScalars.parseI64(version.lexeme) !== BigInt(sourceVersion)) throw new InvalidRawMetadata();
  return object({
    source: object({
      schema: lookupJsonPointer(source, '/schema') ?? nil,
      schema_version: num(sourceVersion),
      date: lookupJsonPointer(source, '/date') ?? nil,
      raw_capture_status: lookupJsonPointer(source, '/raw_capture_status') ?? nil,
    }),
    selections: array(selections),
  });
}

function receiptDay(day: RawDay, version: 7 | 8 | undefined): JsonValue {
  const queryCounts = Object.entries(day.queryStatusCounts);
  return object({
    health_data_retained: bool(signed(day.documentByteCount) > 0n),
    date: str(day.date), status: str(day.status),
    ...(version === undefined ? {} : { source_schema: str('healthmd.health_data'), source_schema_version: num(version) }),
    ...(day.failureCode === undefined ? {} : { failure_code: str(day.failureCode) }),
    sample_count: num(signed(day.sampleCount)), record_count: num(signed(day.recordCount)),
    ...(queryCounts.length === 0 ? {} : {
      query_status_counts: object(Object.fromEntries(queryCounts.map(([code, count]) => [code, num(signed(count))]))),
    }),
    integrity_warning_count: num(signed(day.integrityWarningCount)),
    ...(day.integrityWarningCodes.length === 0 ? {} : { integrity_warning_codes: strings(day.integrityWarningCodes) }),
    partial_failure_count: num(signed(day.partialFailureCount)),
    ...(day.partialFailureTypes.length === 0 ? {} : { partial_failure_types: strings(day.partialFailureTypes) }),
  });
}

async function receipt(
  days: readonly RawDay[], versions: ReadonlyMap<string, 7 | 8>, selection: JsonValue,
  status: ResponseStatus, history: string | undefined, yieldToHost: Yield,
): Promise<JsonValue> {
  const distinct = [...new Set(versions.values())].sort();
  let historyValue: JsonValue | undefined;
  if (history !== undefined) {
    const bytes = exactScalars.encodeUtf8(history);
    if (!bytes) throw new InvalidRawMetadata();
    historyValue = await parse(bytes, yieldToHost);
  }
  return object({
    protocol: str('healthmd.extract_receipt'), protocol_version: num(1), status: str(status),
    source_schema: str('healthmd.health_data'), source_schema_version: num(distinct[0] ?? 7),
    source_schema_versions: array(distinct.map(num)), selection,
    days: array(days.map(day => receiptDay(day, versions.get(day.date)))),
    missing_dates: strings(days.filter(day => day.status === 'missing').map(day => day.date)),
    capture_summary: captureSummary(days),
    date_range: object({ start: str(days[0]?.date ?? ''), end: str(days.at(-1)?.date ?? '') }),
    total_requested_days: num(days.length),
    ...(historyValue === undefined ? {} : { history_observation: historyValue }),
  });
}

/** Render JSON from a verified corpus. The host owns staged writes and validation before publication. */
export async function writeDirectV1ExtractionJson(
  input: ExtractionInput, sink: ByteSink, readDay: ReadDay, yieldToHost: Yield,
): Promise<Failure | { readonly status: 'written'; readonly responseStatus: ResponseStatus; readonly byteCount: string }> {
  const { historyObservationJSON } = input;
  if (input.profile !== 'health_data_projection' || input.pointers.length > 256 ||
      input.days.length > maximumRawDates || !input.pointers.every(validPointer)) return { status: 'invalid_transfer' };
  const days = copyRawDays(input.days);
  const status = rawResponseStatus(days);
  const pointers = [...input.pointers];
  const versions = new Map(input.sourceVersions);
  const selection = input.selection && selectionValue(input.selection);

  try {
    const output = stageSink(sink, rawOutputBudget(days), yieldToHost);
    const text = (value: string) => output.write(exactScalars.encodeUtf8(value)!);
    const key = pointers.length === 0 ? 'health_data' : 'projections';
    await text(`{"protocol":"healthmd.extract_result","protocol_version":1,"${key}":[`);
    let emitted = false;
    for (const day of days) {
      if (signed(day.documentByteCount) === 0n) continue;
      if (emitted) await text(',');
      if (pointers.length === 0) {
        for await (const bytes of readDay(day.date)) await output.write(bytes);
      } else {
        const value = await projectedDay(day, pointers, versions.get(day.date), readDay, yieldToHost);
        await losslessJson.writeCanonical(value, output, yieldToHost);
      }
      emitted = true;
    }
    if (!selection) throw new InvalidRawMetadata();
    const result = await receipt(days, versions, selection, status, historyObservationJSON, yieldToHost);
    await text('],"receipt":');
    await losslessJson.writeCanonical(result, output, yieldToHost);
    await text('}\n');
    return { status: 'written', responseStatus: status, byteCount: output.byteCount() };
  } catch (error) {
    return { status: error instanceof InvalidRawMetadata ? 'invalid_transfer' : 'storage_error' };
  }
}

interface StagedExtraction {
  readonly documentByteCounts: readonly string[];
  readonly byteCount: string;
  /** The host yields the raw values from the staged extraction array one at a time. */
  readonly entries: AsyncIterable<Uint8Array>;
  /** Exact receipt span from the same staged extraction. */
  readReceipt(): Promise<Uint8Array>;
}

/** Convert a staged extraction to canonical JSONL and preserve its receipt bytes in the sidecar. */
export async function writeDirectV1ExtractionJsonl(
  source: StagedExtraction, dataSink: ByteSink, receiptSink: ByteSink, yieldToHost: Yield,
): Promise<Failure | { readonly status: 'written'; readonly dataByteCount: string; readonly receiptByteCount: string }> {
  const newline = Uint8Array.of(10);
  let budget: bigint;
  try {
    if (source.documentByteCounts.some(value => signed(value) > BigInt(rawMetadataBytes))) {
      return { status: 'invalid_transfer' };
    }
    const sourceBytes = signed(source.byteCount);
    budget = sourceBytes + BigInt(rawMetadataBytes);
    if (sourceBytes < 0n || budget > maximumRawOutput) return { status: 'invalid_transfer' };
  } catch {
    return { status: 'invalid_transfer' };
  }
  const data = stageSink(dataSink, budget, yieldToHost);
  const receipt = stageSink(receiptSink, BigInt(rawMetadataBytes), yieldToHost);
  let receiptBytes: Uint8Array;
  try {
    for await (const entry of source.entries) {
      await losslessJson.writeCanonical(await parse(entry, yieldToHost), data, yieldToHost);
      await data.write(newline);
    }
    receiptBytes = await source.readReceipt();
  } catch {
    return { status: 'invalid_transfer' };
  }
  try {
    await receipt.write(receiptBytes);
    await receipt.write(newline);
    return { status: 'written', dataByteCount: data.byteCount(), receiptByteCount: receipt.byteCount() };
  } catch {
    return { status: 'storage_error' };
  }
}
