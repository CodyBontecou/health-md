import { losslessJson } from '../encoding/json.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { decodeDirectBinaryChunk, maximumDirectBinaryFrameBytes } from './direct-transfer-binary-frame.js';
import { fields, label, type Fields } from './direct-v2-json-shape.js';
import { matchesDirectV2ChunkAppend, matchesDirectV2PartitionCommit, planDirectV2PartitionAppend, planDirectV2PartitionCompletion, type DirectV2PendingProgress } from './direct-v2-partition-progress.js';
import { canonicalizeDirectV2TransferAcknowledgement } from './direct-v2-transfer-acknowledgement.js';
import { canonicalizeDirectV2SourceTransferControl } from './direct-v2-transfer-source.js';

export interface DirectV2PartitionPorts {
  yieldToHost(): Promise<void>;
  sha256(ownedPayload: Uint8Array): Promise<string>;
  /** Native authenticates the full descriptor, checks the journal and reserves or reuses the spool. */
  prepare(ownedOpen: Uint8Array): Promise<'needed' | 'already_committed'>;
  /** Native appends the verified frame to the exact prepared partition or rejects. */
  append(ownedFrame: Uint8Array): Promise<void | { readonly chunkAppend: unknown }>;
  /** Resolves only after the native owner verifies the partition digest and durably commits it. */
  commit(ownedCompletion: Uint8Array): Promise<void | { readonly partitionCommit: unknown }>;
}

export interface DirectV2PartitionReceiver {
  open(input: Uint8Array): Promise<Uint8Array>;
  chunk(input: Uint8Array): Promise<Uint8Array>;
  complete(input: Uint8Array): Promise<Uint8Array>;
  /** Suppresses further acknowledgements. The native owner retires its spool independently. */
  close(): void;
}

interface Partition {
  readonly jobId: string;
  readonly sessionId: string;
  readonly index: string;
  readonly hash: string;
  readonly transferId: string;
  readonly byteCount: bigint;
  readonly chunkCount: bigint;
  received: bigint;
  nextSequence: number;
}

export class DirectV2PartitionUnavailable extends Error {
  constructor() {
    super('Private Direct v2 partition receiver is unavailable.');
    this.name = 'DirectV2PartitionUnavailable';
  }
}

function unavailable(): never {
  throw new DirectV2PartitionUnavailable();
}

function objectAt(source: Fields, key: string): Fields {
  const value = source.get(key);
  return (value && fields(value)) ?? unavailable();
}

function textAt(source: Fields, key: string): string {
  return label(source, key) ?? unavailable();
}

function decimalAt(source: Fields, key: string): string {
  const value = source.get(key);
  return value?.kind === 'number' ? value.lexeme : unavailable();
}

/** One authenticated single-partition attempt, with state and durable writes held by native ports. */
export function createDirectV2PartitionReceiver(ports: DirectV2PartitionPorts): DirectV2PartitionReceiver {
  let phase: 'idle' | 'receiving' | 'done' = 'idle';
  let closed = false;
  let busy = false;
  let partition: Partition | undefined;
  const yieldToHost = () => ports.yieldToHost();

  function requireActive(): void {
    if (closed) unavailable();
  }

  async function run<T>(operation: () => Promise<T>): Promise<T> {
    if (closed || busy) return unavailable();
    busy = true;
    try {
      const result = await operation();
      requireActive();
      return result;
    } catch {
      closed = true;
      return unavailable();
    } finally {
      busy = false;
    }
  }

  async function control(input: Uint8Array, kind: string): Promise<{ bytes: Uint8Array; payload: Fields }> {
    const maximumBytes = 4096;
    if (input.length > maximumBytes) return unavailable();
    const bytes = await canonicalizeDirectV2SourceTransferControl(input, yieldToHost);
    const parsed = await losslessJson.parse(bytes, { maximumBytes, yieldToHost });
    const envelope = parsed.ok ? fields(parsed.value) : undefined;
    if (!envelope || label(envelope, 'type') !== kind) return unavailable();
    return { bytes, payload: objectAt(envelope, 'payload') };
  }

  // Every interpolated string was already validated as a UUID, a digest, or an enum.
  const acknowledgement = (kind: string, body: string) => canonicalizeDirectV2TransferAcknowledgement(
    encodeUtf8(`{"protocol_version":2,"type":"${kind}","payload":{${body}}}`)!, yieldToHost,
  );
  const identity = (p: Partition) =>
    `"session_id":"${p.sessionId}","job_id":"${p.jobId}","partition_index":${p.index},"partition_sha256":"${p.hash}"`;

  const progress = (p: Partition): DirectV2PendingProgress => ({
    transfer: p.transferId, index: p.index, bytes: p.byteCount.toString(), chunks: p.chunkCount.toString(),
    sha256: p.hash, received: p.received.toString(), nextSequence: p.nextSequence,
  });

  return {
    open(input) {
      return run(async () => {
        if (phase !== 'idle') return unavailable();
        const { bytes, payload } = await control(input, 'transfer_open');
        const session = objectAt(payload, 'session');
        const descriptor = objectAt(payload, 'partition');
        const proposed: Partition = {
          jobId: textAt(session, 'job_id'), sessionId: textAt(session, 'session_id'),
          index: decimalAt(descriptor, 'index'), hash: textAt(descriptor, 'sha256'),
          transferId: textAt(descriptor, 'transfer_id'),
          byteCount: BigInt(decimalAt(descriptor, 'byte_count')),
          chunkCount: BigInt(decimalAt(descriptor, 'chunk_count')),
          received: 0n, nextSequence: 1,
        };
        requireActive();
        const disposition = await ports.prepare(bytes);
        if (disposition !== 'needed' && disposition !== 'already_committed') return unavailable();
        partition = proposed;
        phase = disposition === 'needed' ? 'receiving' : 'done';
        return acknowledgement('transfer_disposition', `${identity(proposed)},"disposition":"${disposition}"`);
      });
    },
    chunk(input) {
      return run(async () => {
        if (phase !== 'receiving' || !partition || input.length > maximumDirectBinaryFrameBytes) return unavailable();
        const active = partition;
        const frame = new Uint8Array(input);
        const chunk = await decodeDirectBinaryChunk(frame, bytes => ports.sha256(bytes));
        const decision = planDirectV2PartitionAppend(progress(active), {
          transfer: chunk.transferId, sequence: String(chunk.sequence), bytes: String(chunk.payload.length),
          sha256: chunk.sha256, measuredSha256: chunk.sha256,
        });
        // The deployed Android acknowledgement decoder uses a signed Int.
        if (decision.action !== 'append' || decision.sequence > 0x7fff_ffff) return unavailable();
        requireActive();
        const appended = await ports.append(frame);
        if (appended !== undefined && !matchesDirectV2ChunkAppend({
          job: active.jobId, session: active.sessionId, index: active.index, transfer: active.transferId,
          sha256: chunk.sha256, sequence: decision.sequence, received: decision.nextBytes,
        }, appended.chunkAppend)) return unavailable();
        active.received = BigInt(decision.nextBytes);
        active.nextSequence = decision.sequence + 1;
        return acknowledgement('transfer_chunk_acknowledgement',
          `"transfer_id":"${active.transferId}","sequence":${chunk.sequence},"accepted":true,"sha256":"${chunk.sha256}"`);
      });
    },
    complete(input) {
      return run(async () => {
        if (phase !== 'receiving' || !partition) return unavailable();
        const active = partition;
        const { bytes, payload } = await control(input, 'transfer_partition_complete');
        const decision = planDirectV2PartitionCompletion(active.jobId, active.sessionId, progress(active), {
          job: textAt(payload, 'job_id'), session: textAt(payload, 'session_id'), index: decimalAt(payload, 'partition_index'),
          transfer: textAt(payload, 'transfer_id'), sha256: textAt(payload, 'partition_sha256'),
        });
        if (decision.action !== 'inspect') return unavailable();
        requireActive();
        const committed = await ports.commit(bytes);
        if (committed !== undefined &&
            !matchesDirectV2PartitionCommit(active.jobId, active.sessionId, progress(active), committed.partitionCommit)) {
          return unavailable();
        }
        phase = 'done';
        return acknowledgement('transfer_partition_acknowledgement',
          `${identity(active)},"transfer_id":"${active.transferId}","accepted":true`);
      });
    },
    close() {
      closed = true;
    },
  };
}
