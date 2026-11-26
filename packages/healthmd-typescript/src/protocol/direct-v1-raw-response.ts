import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { ByteSink, JsonValue } from '../encoding/types.js';

import {
  captureSummary, copyRawDays, InvalidRawMetadata, maximumRawDates, num, object, rawChunkBytes,
  rawMetadataBytes, rawOutputBudget, rawResponseStatus, selectionValue, signed, str, strings,
} from './direct-v1-raw-metadata.js';
import type { RawDay, ResponseStatus, Selection } from './direct-v1-raw-metadata.js';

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

type ResponseResult =
  | { readonly status: 'written'; readonly responseStatus: ResponseStatus; readonly byteCount: string }
  | { readonly status: 'invalid_transfer' | 'storage_error' };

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

/** Write a verified corpus to the host's staged sink. The host validates and publishes the finished file. */
export async function writeDirectV1RawResponse(
  input: RawResponseInput,
  sink: ByteSink,
  readDay: (date: string) => AsyncIterable<Uint8Array>,
  yieldToHost: () => Promise<void>,
): Promise<ResponseResult> {
  const { jobID, profile, createdAtMillis, sourceDeviceName, historyObservationJSON } = input;
  if (input.days.length > maximumRawDates) return { status: 'invalid_transfer' };
  const selection = profile === 'health_data_projection' && input.selection ? selectionValue(input.selection) : undefined;
  const days = copyRawDays(input.days);
  const responseStatus = rawResponseStatus(days);
  let written = 0n;
  let budget = 0n;
  const emit = async (bytes: Uint8Array) => {
    if (written + BigInt(bytes.length) > budget) throw Error('raw response exceeds native output budget');
    for (let start = 0; start < bytes.length; start += rawChunkBytes) {
      const chunk = bytes.slice(start, start + rawChunkBytes);
      await sink.write(chunk);
      written += BigInt(chunk.length);
      if (chunk.length === rawChunkBytes) await yieldToHost();
    }
  };
  const text = (value: string) => {
    const bytes = exactScalars.encodeUtf8(value);
    if (!bytes) throw new InvalidRawMetadata();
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
    budget = rawOutputBudget(days);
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
          if (length > rawMetadataBytes) throw new InvalidRawMetadata();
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
      if (serialized === undefined || insertion < 0) throw new InvalidRawMetadata();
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
    return { status: error instanceof InvalidRawMetadata ? 'invalid_transfer' : 'storage_error' };
  }
}
