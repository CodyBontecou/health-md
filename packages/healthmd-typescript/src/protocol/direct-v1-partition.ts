import { exactScalars } from '../encoding/numbers.js';

interface Session {
  readonly protocolVersion: number;
  readonly sessionID: string;
  readonly jobID: string;
  readonly requestFingerprint: { readonly version: number; readonly sha256: string };
  readonly peerBinding: { readonly sourceInstallationID: string; readonly destinationInstallationID: string };
  readonly partitionTargetBytes: string;
  /** Full decoded UTC instant, including nanoseconds. */
  readonly createdAt: string;
}

interface Segment {
  readonly itemID: string;
  readonly offset: string;
  readonly itemByteCount: string;
  readonly isFinalSegment: boolean;
}

interface Partition {
  readonly index: string;
  readonly transferID: string;
  readonly sourceDates: readonly string[];
  readonly byteCount: string;
  readonly chunkCount: string;
  readonly sha256: string;
  readonly previousSHA256?: string;
  readonly itemSegment?: Segment;
}

interface Journal {
  readonly session: Session;
  readonly committedCount: number;
  readonly previousSHA256?: string;
  readonly manifest: (id: string) => { readonly byteCount: string; readonly hasDigest: boolean } | undefined;
  readonly retained: (index: number) => Partition | undefined;
  readonly verifyRetained: (index: number) => 'verified' | 'stale' | 'storage_error';
}

type Disposition =
  | { readonly status: 'needed'; readonly rewindFrom?: number }
  | { readonly status: 'already_committed' | 'invalid_transfer' | 'storage_error' };

const maximumPartitions = 16_384n;
const maximumPartitionBytes = 64n * 1024n * 1024n;
const chunkBytes = 512n * 1024n;
const sha256 = (value: string) => value.length === 64 && /^[a-f0-9]+$/.test(value);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function signed(value: string): bigint | undefined {
  const parsed = exactScalars.parseI64(value);
  return parsed?.toString() === value ? parsed : undefined;
}

/** File manifests are keyed by decoded UUID. The ordered descriptor still retains the original spelling. */
function fileId(value: string): string | undefined {
  if (value.length === 32 && /^[0-9a-f]+$/i.test(value)) {
    return [value.slice(0, 8), value.slice(8, 12), value.slice(12, 16), value.slice(16, 20), value.slice(20)]
      .join('-').toLowerCase();
  }
  if (value.length === 38 && value.startsWith('{') && value.endsWith('}')) value = value.slice(1, -1);
  if (value.length === 45 && value.startsWith('urn:uuid:')) value = value.slice(9);
  return value.length === 36 && uuid.test(value) ? value.toLowerCase() : undefined;
}

function sameSession(a: Session, b: Session): boolean {
  return a.protocolVersion === b.protocolVersion && a.sessionID === b.sessionID && a.jobID === b.jobID &&
    a.requestFingerprint.version === b.requestFingerprint.version && a.requestFingerprint.sha256 === b.requestFingerprint.sha256 &&
    a.peerBinding.sourceInstallationID === b.peerBinding.sourceInstallationID &&
    a.peerBinding.destinationInstallationID === b.peerBinding.destinationInstallationID &&
    a.partitionTargetBytes === b.partitionTargetBytes && a.createdAt === b.createdAt;
}

function samePartition(a: Partition, b: Partition): boolean {
  const left = a.itemSegment;
  const right = b.itemSegment;
  return a.index === b.index && a.transferID === b.transferID && a.byteCount === b.byteCount &&
    a.chunkCount === b.chunkCount && a.sha256 === b.sha256 && a.previousSHA256 === b.previousSHA256 &&
    a.sourceDates.length === b.sourceDates.length && a.sourceDates.every((date, index) => date === b.sourceDates[index]) &&
    left !== undefined && right !== undefined && left.itemID === right.itemID && left.offset === right.offset &&
    left.itemByteCount === right.itemByteCount && left.isFinalSegment === right.isFinalSegment;
}

/** Plan the receiver's disposition. Reservations, spool reads and journal changes stay with the host. */
export function planDirectV1Partition(
  mode: 'raw' | 'file', open: { readonly session: Session; readonly partition: Partition }, journal: Journal,
): Disposition {
  const descriptor = open.partition;
  const index = signed(descriptor.index);
  const bytes = signed(descriptor.byteCount);
  const chunks = signed(descriptor.chunkCount);
  const segment = descriptor.itemSegment;
  if (index === undefined || index < 0n || index >= maximumPartitions || bytes === undefined ||
      bytes < 0n || bytes > maximumPartitionBytes || !segment || !sameSession(open.session, journal.session) ||
      chunks !== (bytes + chunkBytes - 1n) / chunkBytes || !sha256(descriptor.sha256) ||
      (mode === 'raw' && descriptor.previousSHA256 !== undefined && !sha256(descriptor.previousSHA256)) ||
      descriptor.sourceDates.length !== 1 || descriptor.sourceDates[0] !== segment.itemID) {
    return { status: 'invalid_transfer' };
  }

  const offset = signed(segment.offset);
  const itemBytes = signed(segment.itemByteCount);
  const itemKey = mode === 'raw' ? segment.itemID : fileId(segment.itemID);
  if (offset === undefined || offset < 0n || itemBytes === undefined || itemKey === undefined || offset + bytes > itemBytes ||
      segment.isFinalSegment !== (offset + bytes === itemBytes)) return { status: 'invalid_transfer' };
  const manifest = journal.manifest(itemKey);
  if (!manifest || manifest.byteCount !== segment.itemByteCount || (mode === 'raw' && !manifest.hasDigest)) {
    return { status: 'invalid_transfer' };
  }

  const position = Number(index);
  if (position === journal.committedCount) {
    return descriptor.previousSHA256 === journal.previousSHA256 ? { status: 'needed' } : { status: 'invalid_transfer' };
  }
  if (position > journal.committedCount) return { status: 'invalid_transfer' };
  const retained = journal.retained(position);
  if (!retained || !samePartition(descriptor, retained)) return { status: 'invalid_transfer' };
  switch (journal.verifyRetained(position)) {
    case 'verified': return { status: 'already_committed' };
    case 'stale': return { status: 'needed', rewindFrom: position };
    case 'storage_error': return { status: 'storage_error' };
  }
}
