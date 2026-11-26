import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { SerdeRawJson } from '../../encoding/serde-raw-json.js';
import { writeDirectV1ExtractionJson, writeDirectV1ExtractionJsonl } from '../../protocol/direct-v1-extraction.js';
import { exactScalars } from '../../encoding/numbers.js';
import { planDirectV1RawAdmission } from '../../protocol/direct-v1-raw-admission.js';
import { writeDirectV1RawResponse } from '../../protocol/direct-v1-raw-response.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';

const maximumFrameBytes = 65_536;
const maximumSyntheticBytes = 2 * 1024 * 1024;
const maximumStagedExtractionBytes = 4 * 1024 * 1024;
class NativeReadFailure extends Error {}
const text = value => typeof value === 'string';
const texts = value => Array.isArray(value) && value.every(text);
const signed = value => text(value) && exactScalars.parseI64(value)?.toString() === value;

function fields(value, required, optional = []) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

const counts = ['sampleCount', 'recordCount', 'integrityWarningCount', 'partialFailureCount', 'documentByteCount'];
function dayShape(day) {
  const lists = ['integrityWarningCodes', 'partialFailureTypes'];
  const optional = ['captureStatus', 'failureCode'];
  return fields(day, ['date', 'status', 'queryStatusCounts', ...counts, ...lists], optional) &&
    text(day.date) && day.date.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(day.date) && text(day.status) &&
    counts.every(key => signed(day[key])) && lists.every(key => texts(day[key]) && day[key].length <= 256) &&
    optional.every(key => day[key] === undefined || text(day[key])) &&
    day.queryStatusCounts !== null && typeof day.queryStatusCounts === 'object' && !Array.isArray(day.queryStatusCounts) &&
    Object.values(day.queryStatusCounts).every(signed);
}

function inputShape(input) {
  if (!fields(input, ['jobID', 'profile', 'createdAtMillis', 'sourceDeviceName', 'days'],
    ['historyObservationJSON', 'selection']) || !text(input.jobID) || input.jobID.length !== 36 ||
      !/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/.test(input.jobID) ||
      !['canonical_source_records_v1', 'health_data_projection'].includes(input.profile) ||
      !text(input.createdAtMillis) || !text(input.sourceDeviceName) ||
      !Array.isArray(input.days) || input.days.length > 36_600 || !input.days.every(dayShape)) return false;
  if (input.historyObservationJSON !== undefined) {
    if (!text(input.historyObservationJSON)) return false;
    const history = JSON.parse(input.historyObservationJSON);
    if (history === null || typeof history !== 'object' || Array.isArray(history)) return false;
  }
  const selection = input.selection;
  const lists = ['metricIDs', 'sourceIDs', 'objectPaths', 'fieldPointers', 'categories'];
  return selection === undefined || (fields(selection, ['detailLevel', 'allMetrics', ...lists]) &&
    ['summary', 'lossless'].includes(selection.detailLevel) && typeof selection.allMetrics === 'boolean' &&
    lists.every(key => texts(selection[key])));
}

export async function replayDirectV1RawResponse(frame, receive) {
  if (!fields(frame, ['version', 'role', 'input']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_raw_response_compare' || !inputShape(frame.input)) {
    throw Error('invalid native raw response frame');
  }
  return replaySpool(frame.input, receive, readDay => writeJson(frame.input, readDay));
}

export async function replayDirectV1Extraction(frame, receive) {
  if (!fields(frame, ['version', 'role', 'input']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_extraction_compare' ||
      !fields(frame.input, ['metadata', 'pointers', 'sourceVersions', 'jsonl'])) {
    throw Error('invalid native extraction frame');
  }
  const { metadata, pointers, sourceVersions, jsonl } = frame.input;
  if (!inputShape(metadata) || !texts(pointers) || typeof jsonl !== 'boolean' ||
      !Array.isArray(sourceVersions) || !sourceVersions.every(pair =>
        Array.isArray(pair) && pair.length === 2 && text(pair[0]) && [7, 8].includes(pair[1]))) {
    throw Error('invalid native extraction input');
  }
  const input = { ...metadata, pointers, sourceVersions };
  return replaySpool(metadata, receive, readDay => jsonl
    ? writeJsonl(input, readDay)
    : writeJson(input, readDay, writeDirectV1ExtractionJson));
}

async function writeJson(input, readDay, write = writeDirectV1RawResponse) {
  const hash = createHash('sha256');
  const result = await write(input, {
    async write(bytes) { hash.update(bytes); },
  }, readDay, yieldToHost);
  return result.status === 'written' ? { ...result, sha256: hash.digest('hex') } : result;
}

async function writeJsonl(input, readDay) {
  const chunks = [];
  let length = 0;
  let exceedsStage = false;
  const source = await writeDirectV1ExtractionJson(input, {
    async write(bytes) {
      length += bytes.length;
      if (length > maximumStagedExtractionBytes) {
        exceedsStage = true;
        throw Error('synthetic extraction exceeds stage limit');
      }
      chunks.push(bytes);
    },
  }, readDay, yieldToHost);
  if (exceedsStage) throw Error('synthetic extraction exceeds stage limit');
  if (source.status !== 'written') return source;

  const options = { maximumBytes: length, yieldToHost };
  const envelope = await new SerdeRawJson(Buffer.concat(chunks, length), options).object();
  const body = envelope.get(input.pointers.length ? 'projections' : 'health_data');
  const receipt = envelope.get('receipt');
  if (!body || !receipt) throw Error('missing staged extraction sections');
  const entries = [];
  await new SerdeRawJson(body, options).array(async entry => { entries.push(entry); });
  const dataHash = createHash('sha256');
  const receiptHash = createHash('sha256');
  const result = await writeDirectV1ExtractionJsonl({
    byteCount: source.byteCount,
    documentByteCounts: input.days.map(day => day.documentByteCount),
    entries: (async function* () { yield* entries; })(),
    async readReceipt() { return receipt; },
  }, {
    async write(bytes) { dataHash.update(bytes); },
  }, {
    async write(bytes) { receiptHash.update(bytes); },
  }, yieldToHost);
  return result.status === 'written' ? {
    ...result,
    responseStatus: source.responseStatus,
    dataSha256: dataHash.digest('hex'),
    receiptSha256: receiptHash.digest('hex'),
  } : result;
}

async function replaySpool(input, receive, render) {
  const expectedBytes = new Map(input.days.map(day => [day.date, BigInt(day.documentByteCount)]));
  if (expectedBytes.size !== input.days.length) throw Error('duplicate native raw response date');
  let total = 0;
  let crossed = false;
  async function* readDay(date) {
    try {
      let received = 0n;
      const expected = expectedBytes.get(date);
      for (;;) {
        const next = await receive();
        if (next.date !== date) throw Error('crossed native raw response date');
        if (fields(next, ['date', 'end']) && next.end === true && received === expected) return;
        if (fields(next, ['date', 'failed']) && next.failed === true) throw new NativeReadFailure();
        if (!fields(next, ['date', 'chunk'])) throw Error('invalid native raw spool frame');
        const bytes = decodePrivateBase64(next.chunk, maximumFrameBytes);
        total += bytes.length;
        received += BigInt(bytes.length);
        if (bytes.length === 0 || total > maximumSyntheticBytes || received > expected) {
          throw Error('native raw spool exceeds reservation');
        }
        yield bytes;
      }
    } catch (error) {
      crossed = !(error instanceof NativeReadFailure);
      throw error;
    }
  }
  const result = await render(readDay);
  if (crossed) throw Error('unmatched native raw spool stream');
  return result;
}

function rawAdmissionManifest(value) {
  const lists = ['integrityWarningCodes', 'partialFailureTypes'];
  const optional = ['captureStatus', 'failureCode', 'documentSHA256'];
  return fields(value, ['jobID', 'date', 'status', 'queryStatusCounts', ...counts, ...lists], optional) &&
    [value.jobID, value.date, value.status].every(text) && counts.every(key => signed(value[key])) &&
    optional.every(key => value[key] === undefined || text(value[key])) && lists.every(key => texts(value[key])) &&
    value.queryStatusCounts !== null && typeof value.queryStatusCounts === 'object' &&
    !Array.isArray(value.queryStatusCounts) && Object.values(value.queryStatusCounts).every(signed);
}

export function replayDirectV1RawAdmission(frame) {
  if (!fields(frame, ['version', 'role', 'manifest', 'journal']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_raw_admission_compare' || !rawAdmissionManifest(frame.manifest)) {
    throw Error('invalid native raw admission frame');
  }
  const journal = frame.journal;
  if (journal !== null && (!fields(journal, ['jobID', 'dates', 'manifests']) || !text(journal.jobID) ||
    !texts(journal.dates) || journal.dates.length > 36_600 || !Array.isArray(journal.manifests) ||
    journal.manifests.length > 36_600 || !journal.manifests.every(rawAdmissionManifest))) {
    throw Error('invalid native raw admission journal');
  }
  return { action: planDirectV1RawAdmission(frame.manifest, journal ?? undefined) };
}
