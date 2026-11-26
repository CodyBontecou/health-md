import { exactScalars } from '../encoding/numbers.js';
import { maximumRawOutput, rawQueryStatuses, type RawDay } from './direct-v1-raw-metadata.js';
import { isDirectV1SourceDate } from './direct-v1-transfer-session.js';

interface RawManifest extends RawDay {
  readonly jobID: string;
  readonly documentSHA256?: string;
}

interface RawAdmissionJournal {
  readonly jobID: string;
  readonly dates: readonly string[];
  readonly manifests: readonly RawManifest[];
}

const statuses = new Set(['complete', 'complete_empty', 'complete_with_warnings', 'partial', 'failed', 'cancelled', 'missing']);
const queries = new Set<string>(rawQueryStatuses);
const machineCode = /^[a-z0-9_-]{1,128}$/;
const digest = /^[0-9a-f]{64}$/;

function count(text: string): bigint | undefined {
  const value = exactScalars.parseI64(text);
  return value !== undefined && value >= 0n && value.toString() === text ? value : undefined;
}

function codeList(values: readonly string[]): boolean {
  return values.length <= 256 && values.every(value => machineCode.test(value));
}

function validManifest(manifest: RawManifest, size: bigint): boolean {
  return isDirectV1SourceDate(manifest.date, false) && statuses.has(manifest.status) &&
    [manifest.sampleCount, manifest.recordCount, manifest.integrityWarningCount, manifest.partialFailureCount]
      .every(value => count(value) !== undefined) &&
    Object.entries(manifest.queryStatusCounts).every(([code, value]) => queries.has(code) && count(value) !== undefined) &&
    codeList(manifest.integrityWarningCodes) && codeList(manifest.partialFailureTypes) &&
    (manifest.captureStatus === undefined || machineCode.test(manifest.captureStatus)) &&
    (manifest.failureCode === undefined || machineCode.test(manifest.failureCode)) &&
    (size === 0n ? manifest.documentSHA256 === undefined :
      manifest.documentSHA256 !== undefined && digest.test(manifest.documentSHA256));
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameManifest(a: RawManifest, b: RawManifest): boolean {
  const facts = ['jobID', 'date', 'status', 'captureStatus', 'sampleCount', 'recordCount', 'integrityWarningCount',
    'partialFailureCount', 'failureCode', 'documentByteCount', 'documentSHA256'] as const;
  const counts = Object.entries(a.queryStatusCounts);
  return facts.every(key => a[key] === b[key]) &&
    sameList(a.integrityWarningCodes, b.integrityWarningCodes) && sameList(a.partialFailureTypes, b.partialFailureTypes) &&
    counts.length === Object.keys(b.queryStatusCounts).length &&
    counts.every(([code, value]) => Object.hasOwn(b.queryStatusCounts, code) && b.queryStatusCounts[code] === value);
}

/** Check a decoded day manifest before native persistence. */
export function planDirectV1RawAdmission(
  manifest: RawManifest, journal: RawAdmissionJournal | undefined,
): 'store' | 'invalid_transfer' {
  const size = count(manifest.documentByteCount);
  if (size === undefined || !validManifest(manifest, size) || !journal ||
    manifest.jobID !== journal.jobID || !journal.dates.includes(manifest.date)) return 'invalid_transfer';
  let total = size;
  for (const saved of journal.manifests) {
    if (saved.date === manifest.date) {
      if (!sameManifest(saved, manifest)) return 'invalid_transfer';
    } else {
      const bytes = count(saved.documentByteCount);
      if (bytes === undefined) return 'invalid_transfer';
      total += bytes;
      if (total > maximumRawOutput) return 'invalid_transfer';
    }
  }
  return total <= maximumRawOutput ? 'store' : 'invalid_transfer';
}
