import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { planDirectV1FileAdmission } from '../../protocol/direct-v1-file-admission.js';
import { planDirectV1FileCommit } from '../../protocol/direct-v1-file-commit.js';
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

const sha = value => text(value) && /^[0-9a-f]{64}$/.test(value);

export function replayDirectV1FileCommit(frame) {
  if (!fields(frame, ['version', 'role', 'input']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_file_commit_compare') throw Error('invalid native file commit frame');
  const input = frame.input;
  if (fields(input, ['disposition']) && input.disposition === 'frozen_skip') {
    return { action: planDirectV1FileCommit(input) };
  }
  if (!fields(input, ['disposition', 'beforeSha256', 'afterSha256', 'currentSha256', 'committed', 'stage']) ||
      input.disposition !== 'retained' || typeof input.committed !== 'boolean' ||
      !sha(input.afterSha256) || (input.beforeSha256 !== null && !sha(input.beforeSha256)) ||
      (input.currentSha256 !== null && !sha(input.currentSha256))) throw Error('invalid native commit input');
  const stage = input.stage;
  const verified = fields(stage, ['status', 'byteCount', 'sha256']) && stage.status === 'verified' &&
    text(stage.byteCount) && sha(stage.sha256);
  const failed = fields(stage, ['status']) && ['storage_error', 'invalid_transfer'].includes(stage.status);
  if (!verified && !failed) throw Error('invalid native stage observation');
  return { action: planDirectV1FileCommit(input) };
}

function manifestShape(manifest) {
  if (!fields(manifest, ['jobID', 'fileID', 'relativePath', 'byteCount', 'sha256', 'writeMode'],
    ['scopedNotePolicy']) ||
    !['jobID', 'fileID', 'relativePath', 'byteCount', 'sha256', 'writeMode'].every(key => text(manifest[key]))) return false;
  const note = manifest.scopedNotePolicy;
  return note === undefined || (fields(note, ['version', 'record_profile', 'owner_date', 'calendar_timezone',
    'create_if_missing', 'inject_sections']) &&
    Number.isSafeInteger(note.version) && [note.record_profile, note.owner_date, note.calendar_timezone].every(text) &&
    typeof note.create_if_missing === 'boolean' && typeof note.inject_sections === 'boolean');
}

function admissionJournalShape(journal) {
  return fields(journal, ['jobID', 'history', 'acceptedDates', 'timeZone', 'manifests'],
    ['exactDates', 'scopedNoteVersion', 'retainedDisposition']) &&
    text(journal.jobID) && typeof journal.history === 'boolean' && text(journal.timeZone) &&
    Array.isArray(journal.acceptedDates) && journal.acceptedDates.length <= 36_600 && journal.acceptedDates.every(text) &&
    Array.isArray(journal.manifests) && journal.manifests.length <= 100_000 && journal.manifests.every(manifestShape) &&
    (journal.exactDates === undefined || (fields(journal.exactDates, ['start', 'end']) &&
      text(journal.exactDates.start) && text(journal.exactDates.end))) &&
    (journal.scopedNoteVersion === undefined || Number.isSafeInteger(journal.scopedNoteVersion)) &&
    (journal.retainedDisposition === undefined || ['commit_plan', 'frozen_skip'].includes(journal.retainedDisposition));
}

function destinationShape(destination) {
  if (fields(destination, ['status']) && ['invalid_transfer', 'storage_error'].includes(destination.status)) return true;
  if (!fields(destination, ['status', 'matchesJournal'], ['stage']) || destination.status !== 'opened' ||
    typeof destination.matchesJournal !== 'boolean') return false;
  const stage = destination.stage;
  return stage === undefined ||
    (fields(stage, ['status']) && ['no_parent', 'invalid_transfer', 'storage_error'].includes(stage.status)) ||
    (fields(stage, ['status', 'existingBytes']) && stage.status === 'inspected' && text(stage.existingBytes));
}

export function replayDirectV1FileAdmission(frame) {
  if (!fields(frame, ['version', 'role', 'manifest', 'journal', 'destination']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_file_admission_compare' || !manifestShape(frame.manifest) ||
      (frame.journal !== null && !admissionJournalShape(frame.journal)) ||
      (frame.destination !== null && !destinationShape(frame.destination))) {
    throw Error('invalid native manifest admission frame');
  }
  return { action: planDirectV1FileAdmission(frame.manifest, frame.journal ?? undefined, frame.destination ?? undefined) };
}
