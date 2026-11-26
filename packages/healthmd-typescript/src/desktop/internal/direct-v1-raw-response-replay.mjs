import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { exactScalars } from '../../encoding/numbers.js';
import { writeDirectV1RawResponse } from '../../protocol/direct-v1-raw-response.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';

const maximumFrameBytes = 65_536;
const maximumSyntheticBytes = 2 * 1024 * 1024;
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
  const expectedBytes = new Map(frame.input.days.map(day => [day.date, BigInt(day.documentByteCount)]));
  if (expectedBytes.size !== frame.input.days.length) throw Error('duplicate native raw response date');
  const hash = createHash('sha256');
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
  const result = await writeDirectV1RawResponse(frame.input, {
    async write(bytes) { hash.update(bytes); },
  }, readDay, yieldToHost);
  if (crossed) throw Error('unmatched native raw spool stream');
  return result.status === 'written' ? { ...result, sha256: hash.digest('hex') } : result;
}
