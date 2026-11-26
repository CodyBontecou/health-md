import { exactScalars } from '../encoding/numbers.js';
import { maximumRawDates, maximumRawOutput } from './direct-v1-raw-metadata.js';

interface JobProgress {
  readonly processedDays: string;
  readonly totalDays: string | null;
  readonly committedPartitions: string;
  readonly committedBytes: string;
}

interface ExportProgress {
  readonly kind: 'progress';
  readonly jobID: string;
  readonly processedDays: string;
  readonly totalDays: string;
  readonly committedPartitions: string;
  readonly committedBytes: string;
  readonly message: string;
}

type RejectionReason = 'unsupported_peer' | 'invalid_request' | 'healthkit_unavailable' |
  'healthkit_not_authorized' | 'protected_data_unavailable' | 'export_limit_reached' |
  'request_in_progress' | 'cancelled' | 'internal_failure';

interface ExportRejection {
  readonly kind: 'rejection';
  readonly jobID: string | null;
  readonly reason: RejectionReason;
  readonly message: string;
}

const maximumPartitions = 16_384n;
const rejectionMessage = 'The iPhone rejected the direct export.';
const progressMessage = 'iPhone direct export is progressing.';
const unexpected = { action: 'unexpected_message' } as const;

function safePeerMessage(message: string): boolean {
  const bytes = exactScalars.encodeUtf8(message);
  return bytes !== undefined && bytes.length > 0 && bytes.length <= 512 && !/\p{Cc}/u.test(message);
}

function signed(value: string): bigint | undefined {
  const number = exactScalars.parseI64(value);
  return number?.toString() === value ? number : undefined;
}

function count(value: string, limit: bigint): bigint | undefined {
  const number = signed(value);
  return number !== undefined && number >= 0n && number <= limit ? number : undefined;
}

/** Project the native export-control transition from the bound job and decoded peer event. */
export function planDirectV1ExportControl(
  jobID: string, event: ExportProgress | ExportRejection, record?: JobProgress,
) {
  if (!safePeerMessage(event.message)) return unexpected;
  if (event.kind === 'rejection') {
    if (event.jobID !== null && event.jobID !== jobID) return unexpected;
    return {
      action: 'reject' as const,
      state: event.reason === 'cancelled' ? 'cancelled' as const : 'failed' as const,
      failure: { jobID: event.jobID, reason: event.reason, message: rejectionMessage },
      message: rejectionMessage,
    };
  }

  const total = count(event.totalDays, BigInt(maximumRawDates));
  const processed = total === undefined ? undefined : count(event.processedDays, total);
  const peerPartitions = count(event.committedPartitions, maximumPartitions);
  if (event.jobID !== jobID || processed === undefined || peerPartitions === undefined ||
      count(event.committedBytes, maximumRawOutput) === undefined) return unexpected;
  if (!record) return { action: 'unobserved' } as const;
  if (record.totalDays !== null && record.totalDays !== event.totalDays) return unexpected;
  const localProcessed = signed(record.processedDays);
  const localPartitions = signed(record.committedPartitions);
  if (localProcessed === undefined || localPartitions === undefined || signed(record.committedBytes) === undefined) {
    return { action: 'unobserved' } as const;
  }
  return {
    action: 'update_progress' as const,
    state: localPartitions > 0n || peerPartitions > 0n ? 'transferring' as const : 'preparing' as const,
    processedDays: (processed > localProcessed ? processed : localProcessed).toString(),
    totalDays: event.totalDays,
    committedPartitions: record.committedPartitions,
    committedBytes: record.committedBytes,
    message: progressMessage,
  };
}
