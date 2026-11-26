import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { exactScalars } from '../encoding/numbers.js';
import {
  admitGeneratedFilePath, generatedFilePathKey, generatedFilePathKeysConflict,
} from '../operations/internal/generated-file-path.js';

type WriteMode = 'overwrite' | 'append' | 'merge_markdown' | 'merge_markdown_preserving_preamble';
type Failure = 'invalid_transfer' | 'storage_error';

interface ScopedNotePolicy {
  readonly version: number;
  readonly record_profile: string;
  readonly owner_date: string;
  readonly calendar_timezone: string;
  readonly create_if_missing: boolean;
  readonly inject_sections: boolean;
}

interface FileManifest {
  readonly jobID: string;
  readonly fileID: string;
  readonly relativePath: string;
  readonly byteCount: string;
  readonly sha256: string;
  readonly writeMode: WriteMode;
  readonly scopedNotePolicy?: ScopedNotePolicy;
}

interface FileAdmissionJournal {
  readonly jobID: string;
  readonly history: boolean;
  readonly acceptedDates: readonly string[];
  /** Native validated the accepted zone when binding the session. */
  readonly timeZone: string;
  readonly exactDates?: { readonly start: string; readonly end: string };
  readonly scopedNoteVersion?: number;
  readonly manifests: readonly FileManifest[];
  /** Native validated the retained disposition against the journal and candidate ID. */
  readonly retainedDisposition?: 'commit_plan' | 'frozen_skip';
}

type StageInspection =
  | { readonly status: 'no_parent' }
  | { readonly status: 'inspected'; readonly existingBytes: string }
  | { readonly status: Failure };

type DestinationInspection =
  | { readonly status: Failure }
  | { readonly status: 'opened'; readonly matchesJournal: boolean; readonly stage?: StageInspection };

type Admission = 'store' | 'replay' | 'unobserved' | Failure;

const maximumJobBytes = 64n * 1024n ** 3n;
const maximumNoteBytes = 8n * 1024n ** 2n;
const maximumExistingNoteBytes = 64n * 1024n ** 2n;
const maximumFiles = 100_000;
const historyDirectory = '.healthmd/history-observations';
const preamble = 'merge_markdown_preserving_preamble';
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && parseAgentDataStoredDate(value) !== undefined;
const isDigest = (value: string) => /^[0-9a-f]{64}$/.test(value);
const modes = new Set<WriteMode>(['overwrite', 'append', 'merge_markdown', preamble]);

function signedBytes(text: string): bigint | undefined {
  const count = exactScalars.parseI64(text);
  return count !== undefined && count >= 0n && count.toString() === text ? count : undefined;
}

function noteAllowed(manifest: FileManifest, bytes: bigint, journal: FileAdmissionJournal): boolean {
  const note = manifest.scopedNotePolicy;
  if (!note) return journal.scopedNoteVersion === undefined || manifest.writeMode !== preamble;
  if (journal.scopedNoteVersion !== 1 || note.version !== 1 || bytes === 0n || bytes > maximumNoteBytes ||
      manifest.writeMode !== preamble || (note.record_profile !== 'apple-v8' && note.record_profile !== 'apple-v11') ||
      !isDate(note.owner_date) || note.owner_date.startsWith('0000') ||
      !journal.acceptedDates.includes(note.owner_date) || note.calendar_timezone !== journal.timeZone ||
      !/\.[mM][dD]$/.test(manifest.relativePath)) return false;
  const exact = journal.exactDates;
  return !exact || (isDate(exact.start) && isDate(exact.end) && note.owner_date >= exact.start && note.owner_date <= exact.end);
}

function sameManifest(left: FileManifest, right: FileManifest): boolean {
  if (left.jobID !== right.jobID || left.fileID !== right.fileID || left.relativePath !== right.relativePath ||
      left.byteCount !== right.byteCount || left.sha256 !== right.sha256 || left.writeMode !== right.writeMode) return false;
  const a = left.scopedNotePolicy;
  const b = right.scopedNotePolicy;
  return a === undefined || b === undefined ? a === b :
    a.version === b.version && a.record_profile === b.record_profile && a.owner_date === b.owner_date &&
    a.calendar_timezone === b.calendar_timezone && a.create_if_missing === b.create_if_missing &&
    a.inject_sections === b.inject_sections;
}

function admitFreshStage(mode: WriteMode, source: bigint, stage: StageInspection | undefined): Admission {
  if (!stage) return 'unobserved';
  if (stage.status === 'no_parent') return 'store';
  if (stage.status !== 'inspected') return stage.status;
  const existing = exactScalars.parseU64(stage.existingBytes);
  if (existing === undefined || existing.toString() !== stage.existingBytes) return 'invalid_transfer';
  if (mode === preamble && existing > maximumExistingNoteBytes) return 'invalid_transfer';
  if (mode !== preamble && mode !== 'overwrite' && existing > source) return 'invalid_transfer';

  const separator = mode === 'append' && existing > 0n ? 2n : 0n;
  const overhead = mode === preamble ? 1_024n : 0n;
  const bound = source + (mode === 'overwrite' ? 0n : existing) + separator + overhead;
  return bound <= maximumJobBytes ? 'store' : 'invalid_transfer';
}

/** Decide admission from decoded manifests and bounded native filesystem observations. */
export function planDirectV1FileAdmission(
  manifest: FileManifest, journal: FileAdmissionJournal | undefined, destination?: DestinationInspection,
): Admission {
  const key = admitGeneratedFilePath(manifest.relativePath);
  const bytes = signedBytes(manifest.byteCount);
  if (key === undefined || bytes === undefined || !journal || !isDigest(manifest.sha256) || !modes.has(manifest.writeMode) ||
      !noteAllowed(manifest, bytes, journal) || manifest.jobID !== journal.jobID ||
      (journal.history && generatedFilePathKeysConflict(key, historyDirectory))) return 'invalid_transfer';

  let saved: FileManifest | undefined;
  let total = bytes;
  for (const other of journal.manifests) {
    if (other.fileID === manifest.fileID) {
      if (!sameManifest(other, manifest)) return 'invalid_transfer';
      saved = other;
    } else {
      const size = signedBytes(other.byteCount);
      if (size === undefined || generatedFilePathKeysConflict(key, generatedFilePathKey(other.relativePath))) return 'invalid_transfer';
      total += size;
    }
  }
  if ((!saved && journal.manifests.length >= maximumFiles) || total > maximumJobBytes) return 'invalid_transfer';
  if (!destination) return 'unobserved';
  if (destination.status !== 'opened') return destination.status;
  if (journal.retainedDisposition !== undefined) {
    return saved && destination.matchesJournal ? 'replay' : 'invalid_transfer';
  }
  return admitFreshStage(manifest.writeMode, bytes, destination.stage);
}
