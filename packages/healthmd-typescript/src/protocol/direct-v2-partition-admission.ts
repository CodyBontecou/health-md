import { exactScalars } from '../encoding/numbers.js';

interface Session {
  readonly body: string;
  readonly nanos: number;
  readonly targetBytes: string;
}

interface Partition {
  readonly index: string;
  readonly transfer: string;
  readonly artifact: string;
  readonly offset: string;
  readonly bytes: string;
  readonly chunks: string;
  readonly sha256: string;
  readonly previous: string | null;
}

interface AdmissionInput {
  readonly session: Session;
  readonly partition: Partition;
  readonly journal: {
    readonly session: Session;
    readonly manifestBytes: string | null;
    readonly committed: readonly Partition[];
  } | null;
  readonly pending: boolean;
  readonly spool: 'unobserved' | 'verified' | 'stale' | 'storage_error';
}

interface JournalFacts {
  readonly session: Session;
  readonly manifestBytes: string | null;
  readonly committedCount: number;
  readonly transferReused: boolean;
  readonly previous: string | null;
  readonly artifactOffset: string | null;
  readonly retained: Partition | null;
}

type ObservedAdmissionInput = Omit<AdmissionInput, 'journal'> & { readonly journal: JournalFacts | null };

const maximumPartitions = 16_384n;
const frameBytes = 512n * 1024n;
const u64Max = (1n << 64n) - 1n;
const nil = '00000000-0000-0000-0000-000000000000';
const digest = (value: string) => value.length === 64 && /^[a-f0-9]{64}$/.test(value);
const parsed = exactScalars.parseU64;
const refuse = (reason: string) => ({ action: 'refuse', reason });

function equalDescriptor(left: Partition, right: Partition): boolean {
  return left.index === right.index && left.transfer === right.transfer && left.artifact === right.artifact &&
    left.offset === right.offset && left.bytes === right.bytes && left.chunks === right.chunks &&
    left.sha256 === right.sha256 && left.previous === right.previous;
}

function decide({ session, partition, journal, pending, spool }: ObservedAdmissionInput) {
  if (!journal) return refuse('v2 receiver is not prepared');
  const index = parsed(partition.index);
  const bytes = parsed(partition.bytes);
  const chunks = parsed(partition.chunks);
  const target = parsed(journal.session.targetBytes);
  if (session.body !== journal.session.body || session.nanos !== journal.session.nanos ||
      session.targetBytes !== journal.session.targetBytes ||
      index === undefined || index >= maximumPartitions || partition.transfer === nil || partition.artifact === nil ||
      bytes === undefined || bytes === 0n || target === undefined || bytes > target ||
      chunks !== (bytes + frameBytes - 1n) / frameBytes ||
      !digest(partition.sha256) || (partition.previous !== null && !digest(partition.previous)) ||
      journal.manifestBytes === null || journal.transferReused) {
    return refuse('v2 transfer partition is invalid');
  }

  const position = Number(index);
  if (partition.previous !== journal.previous) return refuse('v2 partition digest chain changed');
  if (journal.artifactOffset === null) return refuse('artifact offset overflow');
  const offset = BigInt(journal.artifactOffset);
  if (parsed(partition.offset) !== offset || offset + bytes > BigInt(journal.manifestBytes)) {
    return refuse('v2 partition artifact range is invalid');
  }

  const retained = journal.retained;
  if (retained) {
    if (!equalDescriptor(retained, partition)) return refuse('committed v2 partition changed');
    if (spool === 'verified') return { action: 'already_committed' };
    if (spool === 'storage_error') return { action: 'storage_error' };
    if (spool !== 'stale') throw Error('missing native retained partition observation');
  }
  if ((!retained && position !== journal.committedCount) || pending) return refuse('v2 partitions must be globally contiguous');
  return { action: 'needed', replace: retained ? position : null };
}

/** Decide a v2 partition offer from a complete journal snapshot. */
export function planDirectV2PartitionAdmission(input: AdmissionInput) {
  if (!input.journal) return decide({ ...input, journal: null });
  const { journal, partition } = input;
  const index = parsed(partition.index);
  const position = index !== undefined && index < maximumPartitions ? Number(index) : -1;
  let offset = 0n;
  if (position >= 0 && index !== undefined) {
    for (const saved of journal.committed) {
      if (saved.artifact === partition.artifact && BigInt(saved.index) < index) offset += BigInt(saved.bytes);
    }
  }
  return decide({
    ...input,
    journal: {
      session: journal.session, manifestBytes: journal.manifestBytes, committedCount: journal.committed.length,
      transferReused: journal.committed.some(saved => saved.transfer === partition.transfer && saved.index !== partition.index),
      previous: journal.committed[position - 1]?.sha256 ?? null,
      artifactOffset: offset > u64Max ? null : offset.toString(),
      retained: journal.committed[position] ?? null,
    },
  });
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function count(value: unknown): value is string {
  return typeof value === 'string' && parsed(value) !== undefined;
}

function sessionFacts(value: unknown): value is Session {
  const item = object(value);
  return !!item && typeof item.body === 'string' && typeof item.nanos === 'number' &&
    Number.isInteger(item.nanos) && item.nanos >= 0 && item.nanos < 1_000_000_000 && count(item.targetBytes);
}

function partitionFacts(value: unknown): value is Partition {
  const item = object(value);
  return !!item && count(item.index) && typeof item.transfer === 'string' && typeof item.artifact === 'string' &&
    count(item.offset) && count(item.bytes) && count(item.chunks) && typeof item.sha256 === 'string' &&
    (item.previous === null || typeof item.previous === 'string');
}

/** Compare the acknowledgement decision using bounded observations from the held native offer. */
export function matchesDirectV2PartitionDisposition(value: unknown, disposition: 'needed' | 'already_committed'): boolean {
  const input = object(value);
  const journal = object(input?.journal);
  if (!input || !journal || !sessionFacts(input.session) || !partitionFacts(input.partition) ||
      typeof input.pending !== 'boolean' ||
      (input.spool !== 'verified' && input.spool !== 'stale' && input.spool !== 'unobserved') ||
      !sessionFacts(journal.session) || (journal.manifestBytes !== null && !count(journal.manifestBytes)) ||
      typeof journal.committedCount !== 'number' || !Number.isInteger(journal.committedCount) ||
      journal.committedCount < 0 || journal.committedCount > Number(maximumPartitions) ||
      typeof journal.transferReused !== 'boolean' || (journal.previous !== null && typeof journal.previous !== 'string') ||
      (journal.artifactOffset !== null && !count(journal.artifactOffset)) ||
      (journal.retained !== null && !partitionFacts(journal.retained))) return false;
  if ((journal.retained === null) !== (input.spool === 'unobserved')) return false;
  return decide({
    session: input.session, partition: input.partition, pending: input.pending, spool: input.spool,
    journal: {
      session: journal.session, manifestBytes: journal.manifestBytes, committedCount: journal.committedCount,
      transferReused: journal.transferReused, previous: journal.previous, artifactOffset: journal.artifactOffset, retained: journal.retained,
    },
  }).action === disposition;
}
