import { exactScalars } from '../encoding/numbers.js';

interface Fingerprint {
  readonly version: number;
  readonly sha256: string;
}

interface Outcome {
  readonly status: string;
  readonly successCount: string;
  readonly totalCount: string;
  readonly failedDateIdentifiers: readonly string[];
}

interface Finalize {
  readonly sessionID: string;
  readonly jobID: string;
  readonly requestFingerprint: Fingerprint;
  readonly totalPartitions: string;
  readonly totalBytes: string;
  readonly finalPartitionSHA256?: string;
  readonly outcome?: Outcome;
}

interface Frontier {
  readonly sessionID: string;
  readonly jobID: string;
  readonly requestFingerprint: Fingerprint;
  readonly partitionByteCounts: readonly string[];
  readonly finalPartitionSHA256?: string;
}

type Journal = Frontier & (
  { readonly mode: 'raw' } |
  { readonly mode: 'file'; readonly resolvedDates: readonly string[]; readonly historyPathConflict: boolean }
);

type CorpusVerification = 'verified' | 'invalid_transfer' | 'storage_error';
type AcknowledgementBinding = Pick<Finalize, 'sessionID' | 'jobID' | 'totalPartitions' | 'totalBytes' | 'finalPartitionSHA256'>;
type FinalizationPlan = { readonly acknowledgement: AcknowledgementBinding } & (
  { readonly status: 'assemble_raw' } |
  { readonly status: 'commit_files'; readonly outcome: Outcome }
);

type DurableResult = { readonly byteCount: string; readonly sha256: string } & (
  { readonly mode: 'raw' } |
  { readonly mode: 'file'; readonly skippedNotes: boolean }
);

const maximumJobBytes = 64n * 1024n ** 3n;
const maximumDates = 36_600;
const maximumPartitions = 16_384;

function signed(value: string): bigint | undefined {
  const parsed = exactScalars.parseI64(value);
  return parsed?.toString() === value ? parsed : undefined;
}

function corpusBytes(counts: readonly string[]): bigint | undefined {
  if (counts.length > maximumPartitions) return;
  let total = 0n;
  for (const count of counts) {
    const bytes = signed(count);
    if (bytes === undefined || bytes < 0n) return;
    total += bytes;
    if (total > maximumJobBytes) return;
  }
  return total;
}

function resolveFileOutcome(dates: ReadonlySet<string>, dateCount: number, outcome?: Outcome): Outcome | undefined {
  if (!outcome) {
    const count = String(dateCount);
    return { status: 'success', successCount: count, totalCount: count, failedDateIdentifiers: [] };
  }
  const success = signed(outcome.successCount);
  const failed = outcome.failedDateIdentifiers;
  if (outcome.totalCount !== String(dateCount) || success === undefined || success < 0n ||
      failed.length > maximumDates || success + BigInt(failed.length) !== BigInt(dateCount) ||
      (failed.length === 0 ? outcome.status !== 'success' : outcome.status !== 'partial_success') ||
      new Set(failed).size !== failed.length || failed.some(day => !dates.has(day))) return;
  return outcome;
}

/** Bind finalization to the durable frontier before requesting native corpus verification. */
export async function planDirectV1Finalization(
  journal: Journal | null,
  request: Finalize,
  verifyCorpus: () => Promise<CorpusVerification>,
): Promise<FinalizationPlan | { readonly status: 'invalid_transfer' | 'storage_error' }> {
  const { sessionID, jobID, requestFingerprint, totalPartitions, totalBytes, finalPartitionSHA256 } = request;
  if (!journal || sessionID !== journal.sessionID || jobID !== journal.jobID ||
      requestFingerprint.version !== journal.requestFingerprint.version ||
      requestFingerprint.sha256 !== journal.requestFingerprint.sha256 ||
      totalPartitions !== String(journal.partitionByteCounts.length) ||
      finalPartitionSHA256 !== journal.finalPartitionSHA256) return { status: 'invalid_transfer' };

  const bytes = corpusBytes(journal.partitionByteCounts);
  if (bytes === undefined || totalBytes !== bytes.toString() ||
      (journal.mode === 'file' && journal.historyPathConflict)) return { status: 'invalid_transfer' };

  const acknowledgement = {
    sessionID, jobID, totalPartitions, totalBytes,
    ...(finalPartitionSHA256 === undefined ? {} : { finalPartitionSHA256 }),
  };
  const mode = journal.mode;
  const dateCount = journal.mode === 'file' ? journal.resolvedDates.length : 0;
  if (dateCount > maximumDates) return { status: 'invalid_transfer' };
  const dates = journal.mode === 'file' ? new Set(journal.resolvedDates) : new Set<string>();
  const outcome = mode === 'file' && request.outcome && {
    ...request.outcome,
    // One entry beyond the limit is enough to preserve rejection without copying an unbounded list.
    failedDateIdentifiers: request.outcome.failedDateIdentifiers.slice(0, maximumDates + 1),
  };

  let verification: CorpusVerification;
  try {
    verification = await verifyCorpus();
  } catch {
    return { status: 'storage_error' };
  }
  if (verification !== 'verified') return { status: verification };
  if (mode === 'raw') return { status: 'assemble_raw', acknowledgement };

  const resolved = resolveFileOutcome(dates, dateCount, outcome || undefined);
  return resolved
    ? { status: 'commit_files', acknowledgement, outcome: resolved }
    : { status: 'invalid_transfer' };
}

/** Project a final acknowledgement from the result durably committed by the native host. */
export function projectDirectV1FinalAcknowledgement(plan: FinalizationPlan, result: DurableResult) {
  const bytes = signed(result.byteCount);
  if (bytes === undefined || bytes < 0n || !/^[0-9a-f]{64}$/.test(result.sha256) || result.sha256.length !== 64) return;
  if ((plan.status === 'assemble_raw') !== (result.mode === 'raw')) return;
  const message = result.mode === 'raw'
    ? 'CLI durably validated and assembled the strict raw response.'
    : result.skippedNotes
      ? 'CLI processed the export with skipped notes.'
      : 'CLI committed generated files to the explicit destination.';
  return {
    ...plan.acknowledgement, accepted: true,
    responseByteCount: result.byteCount, responseSHA256: result.sha256, message,
  };
}
