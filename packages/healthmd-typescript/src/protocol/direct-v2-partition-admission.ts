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

/** Decide a v2 partition offer from typed journal facts and the native spool observation. */
export function planDirectV2PartitionAdmission({ session, partition, journal, pending, spool }: AdmissionInput) {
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
      journal.manifestBytes === null ||
      journal.committed.some(saved => saved.transfer === partition.transfer && saved.index !== partition.index)) {
    return refuse('v2 transfer partition is invalid');
  }

  const position = Number(index);
  const previous = position === 0 ? null : journal.committed[position - 1]?.sha256 ?? null;
  if (partition.previous !== previous) return refuse('v2 partition digest chain changed');

  let offset = 0n;
  for (const saved of journal.committed) {
    if (saved.artifact !== partition.artifact || BigInt(saved.index) >= index) continue;
    offset += BigInt(saved.bytes);
    if (offset > u64Max) return refuse('artifact offset overflow');
  }
  if (parsed(partition.offset) !== offset || offset + bytes > BigInt(journal.manifestBytes)) {
    return refuse('v2 partition artifact range is invalid');
  }

  const retained = journal.committed[position];
  if (retained) {
    if (!equalDescriptor(retained, partition)) return refuse('committed v2 partition changed');
    if (spool === 'verified') return { action: 'already_committed' };
    if (spool === 'storage_error') return { action: 'storage_error' };
    if (spool !== 'stale') throw Error('missing native retained partition observation');
  }
  if ((!retained && position !== journal.committed.length) || pending) return refuse('v2 partitions must be globally contiguous');
  return { action: 'needed', replace: retained ? position : null };
}
