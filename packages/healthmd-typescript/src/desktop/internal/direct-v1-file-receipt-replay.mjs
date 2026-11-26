import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { writeDirectV1FileReceipt } from '../../protocol/direct-v1-file-receipt.js';

function fields(value, required, optional = []) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

const text = value => typeof value === 'string';

function fileShape(file) {
  return fields(file, ['path', 'generatedByteCount', 'generatedSHA256', 'writeMode', 'skipped'], ['commit']) &&
    [file.path, file.generatedByteCount, file.generatedSHA256, file.writeMode].every(text) &&
    typeof file.skipped === 'boolean' &&
    (file.commit === undefined || (fields(file.commit, ['path', 'committed', 'sha256']) &&
      text(file.commit.path) && typeof file.commit.committed === 'boolean' && text(file.commit.sha256)));
}

function hashSink() {
  const hash = createHash('sha256');
  return {
    async write(bytes) { hash.update(bytes); },
    async sha256() { return hash.digest('hex'); },
  };
}

export async function replayDirectV1FileReceipt(frame) {
  if (!fields(frame, ['version', 'role', 'input']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_file_receipt_compare') throw Error('invalid native file receipt frame');
  const input = frame.input;
  if (!fields(input, ['jobID', 'destination', 'status', 'successCount', 'totalCount', 'failedDates', 'files'],
    ['historyObservationJSON']) ||
      ![input.jobID, input.destination, input.status, input.successCount, input.totalCount].every(text) ||
      (input.historyObservationJSON !== undefined && !text(input.historyObservationJSON)) ||
      !Array.isArray(input.failedDates) || input.failedDates.length > 36_600 || !input.failedDates.every(text) ||
      !Array.isArray(input.files) || input.files.length > 100_000 || !input.files.every(fileShape)) {
    throw Error('invalid native file receipt input');
  }
  const receipt = hashSink();
  const result = await writeDirectV1FileReceipt(input, receipt, hashSink(), yieldToHost);
  return result.status === 'written' ? { ...result, sha256: await receipt.sha256() } : result;
}
