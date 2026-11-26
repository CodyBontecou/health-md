import { exactScalars } from '../encoding/numbers.js';
import { maximumDirectBinaryPayloadBytes } from './direct-transfer-binary-frame.js';

interface PendingPartition {
  readonly sessionID: string;
  readonly jobID: string;
  readonly partition: {
    readonly index: string;
    readonly transferID: string;
    readonly sha256: string;
    readonly byteCount: string;
    readonly chunkCount: string;
  };
  readonly nextSequence: string;
  readonly receivedBytes: string;
}

interface Chunk {
  readonly transferID: string;
  readonly sequence: string;
  readonly sha256: string;
  readonly payload: Uint8Array;
}

interface PartitionCompletion {
  readonly sessionID: string;
  readonly jobID: string;
  readonly partitionIndex: string;
  readonly transferID: string;
  readonly partitionSHA256: string;
}

interface VerifiedSpool {
  readonly byteCount: string;
  readonly sha256: string;
}

function signed(value: string): bigint | undefined {
  const parsed = exactScalars.parseI64(value);
  return parsed?.toString() === value ? parsed : undefined;
}

/** Plan one append. Apply the cursor and acknowledge only after the host durably writes the bytes. */
export async function planDirectV1Chunk(
  pending: PendingPartition | null, chunk: Chunk, hash: (ownedPayload: Uint8Array) => Promise<string>,
) {
  if (!pending) return { status: 'invalid_transfer' as const };
  const { transferID, sequence, sha256, payload } = chunk;
  const position = signed(pending.nextSequence);
  const received = signed(pending.receivedBytes);
  const limit = signed(pending.partition.byteCount);
  if (transferID !== pending.partition.transferID || sequence !== pending.nextSequence ||
      position === undefined || position < 1n || position >= 9_223_372_036_854_775_807n ||
      received === undefined || received < 0n || limit === undefined ||
      payload.length > maximumDirectBinaryPayloadBytes || received + BigInt(payload.length) > limit) {
    return { status: 'invalid_transfer' as const };
  }
  const bytes = new Uint8Array(payload);
  const cursor = {
    nextSequence: (position + 1n).toString(),
    receivedBytes: (received + BigInt(bytes.length)).toString(),
  };
  let actual: string;
  try {
    actual = await hash(bytes.slice());
  } catch {
    return { status: 'hash_unavailable' as const };
  }
  if (actual !== sha256) return { status: 'invalid_transfer' as const };
  return {
    status: 'append' as const, bytes, cursor,
    acknowledgement: { transferID, sequence, accepted: true, sha256 },
  };
}

/** Verify the completed spool before planning commit. The host retains rename and receipt authority. */
export async function planDirectV1PartitionCompletion(
  pending: PendingPartition | null, complete: PartitionCompletion, inspectSpool: () => Promise<VerifiedSpool>,
) {
  if (!pending) return { status: 'invalid_transfer' as const };
  const { sessionID, jobID, partitionIndex, transferID, partitionSHA256 } = complete;
  const { partition, nextSequence, receivedBytes } = pending;
  const byteCount = partition.byteCount;
  const sequence = signed(nextSequence);
  const chunks = signed(partition.chunkCount);
  const expectedBytes = signed(byteCount);
  if (sessionID !== pending.sessionID || jobID !== pending.jobID || partitionIndex !== partition.index ||
      transferID !== partition.transferID || partitionSHA256 !== partition.sha256 ||
      sequence === undefined || sequence < 1n || chunks === undefined || sequence - 1n !== chunks ||
      expectedBytes === undefined || expectedBytes < 0n || receivedBytes !== byteCount) {
    return { status: 'invalid_transfer' as const };
  }

  let verified: VerifiedSpool;
  try {
    verified = await inspectSpool();
  } catch {
    return { status: 'storage_error' as const };
  }
  if (verified.byteCount !== byteCount || verified.sha256 !== partitionSHA256) return { status: 'invalid_transfer' as const };
  return {
    status: 'commit' as const,
    acknowledgement: { sessionID, jobID, partitionIndex, transferID, partitionSHA256, accepted: true },
  };
}
