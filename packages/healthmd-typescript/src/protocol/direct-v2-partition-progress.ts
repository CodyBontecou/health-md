import { exactScalars } from '../encoding/numbers.js';
import { maximumDirectBinaryPayloadBytes } from './direct-transfer-binary-frame.js';

export interface DirectV2PendingProgress {
  readonly transfer: string;
  readonly index: string;
  readonly bytes: string;
  readonly chunks: string;
  readonly sha256: string;
  readonly received: string;
  readonly nextSequence: number;
}

interface DecodedChunk {
  readonly transfer: string;
  readonly sequence: string;
  readonly bytes: string;
  readonly sha256: string;
  readonly measuredSha256: string;
}

interface Completion {
  readonly job: string;
  readonly session: string;
  readonly index: string;
  readonly transfer: string;
  readonly sha256: string;
}

const u64Max = (1n << 64n) - 1n;
const refuse = (reason: string) => ({ action: 'refuse' as const, reason });

/** Decide whether a verified decoded frame may append. Count equality is checked at completion. */
export function planDirectV2PartitionAppend(pending: DirectV2PendingProgress | null, chunk: DecodedChunk | null) {
  if (!chunk) return refuse('Android binary transfer frame is invalid');
  if (!pending) return refuse('no v2 partition is open');
  const sequence = exactScalars.parseI64(chunk.sequence);
  if (sequence === undefined || sequence < 0n || sequence > 0xffff_ffffn) return refuse('binary chunk sequence is invalid');
  const bytes = BigInt(chunk.bytes);
  if (chunk.transfer !== pending.transfer || Number(sequence) !== pending.nextSequence ||
      bytes > BigInt(maximumDirectBinaryPayloadBytes) || chunk.sha256 !== chunk.measuredSha256) {
    return refuse('Android binary chunk changed or is out of order');
  }
  const received = BigInt(pending.received) + bytes;
  if (received > u64Max) return refuse('partition byte count overflow');
  if (received > BigInt(pending.bytes)) return refuse('binary chunk exceeds partition byte count');
  return { action: 'append' as const, sequence: Number(sequence), nextBytes: received.toString() };
}

/** Check the native append result before advancing the private receiver's byte and sequence counters. */
export function matchesDirectV2ChunkAppend(
  expected: Completion & { readonly sequence: number; readonly received: string },
  observation: unknown,
): boolean {
  if (!observation || typeof observation !== 'object' || Array.isArray(observation)) return false;
  const facts = observation as Record<string, unknown>;
  return facts.accepted === true && facts.job === expected.job && facts.session === expected.session &&
    facts.index === expected.index && facts.transfer === expected.transfer && facts.sha256 === expected.sha256 &&
    facts.sequence === expected.sequence && facts.nextSequence === expected.sequence + 1 && facts.received === expected.received;
}

export function planDirectV2PartitionCompletion(
  job: string, session: string, pending: DirectV2PendingProgress | null, message: Completion,
) {
  if (!pending) return refuse('no v2 partition is open');
  if (job !== message.job || session !== message.session || pending.index !== message.index ||
      pending.transfer !== message.transfer || pending.sha256 !== message.sha256 ||
      pending.received !== pending.bytes || BigInt(pending.nextSequence - 1) !== BigInt(pending.chunks)) {
    return refuse('v2 partition completion does not match pending bytes');
  }
  return { action: 'inspect' as const };
}

/** Inspect only a native file observation. The native owner handles sync, rename and journaling. */
export function planDirectV2PartitionSpool(
  pending: DirectV2PendingProgress, spool: { readonly bytes: string; readonly sha256: string } | 'storage_error',
) {
  if (spool === 'storage_error') return { action: 'storage_error' as const };
  if (spool.bytes !== pending.bytes || spool.sha256 !== pending.sha256) return refuse('v2 partition digest mismatch');
  return { action: 'publish' as const };
}

/** Bind the measured spool and the saved frontier to the partition being acknowledged. */
export function matchesDirectV2PartitionCommit(
  job: string, session: string, pending: DirectV2PendingProgress, observation: unknown,
): boolean {
  if (!observation || typeof observation !== 'object' || Array.isArray(observation)) return false;
  const facts = observation as Record<string, unknown>;
  if (facts.job !== job || facts.session !== session || facts.index !== pending.index ||
      facts.transfer !== pending.transfer || typeof facts.bytes !== 'string' || typeof facts.sha256 !== 'string' ||
      typeof facts.committedPartitions !== 'string' || typeof facts.committedBytes !== 'string') return false;
  const count = exactScalars.parseU64(facts.committedPartitions);
  const bytes = exactScalars.parseU64(facts.committedBytes);
  return count !== undefined && count <= 16_384n && BigInt(pending.index) < count &&
    bytes !== undefined && bytes >= BigInt(pending.bytes) && bytes <= 64n * 1024n ** 3n &&
    planDirectV2PartitionSpool(pending, { bytes: facts.bytes, sha256: facts.sha256 }).action === 'publish';
}
