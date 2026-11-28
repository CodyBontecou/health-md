import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';

const maximumByteCount = (1n << 64n) - 1n;
const maximumReadBytes = 128 * 1024;
const separator = Uint8Array.of(0x0a, 0x0a);
const separatorBytes = BigInt(separator.length);

type ReadAt = (offset: bigint, length: number) => Promise<Uint8Array>;

interface AppendInput {
  readonly destinationBytes: bigint | null;
  readonly sourceBytes: bigint;
}

interface AppendPorts {
  readonly readDestination: ReadAt;
  readonly readSource: ReadAt;
}

interface AppendDecision {
  readonly action: 'create' | 'keep' | 'append';
  readonly outputBytes: bigint;
}

function validByteCount(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= 0n && value <= maximumByteCount;
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** Plan a file-backed Apple Append using byte observations from the native owner.
 * A null destination is absent. An observed empty file remains a destination.
 * Native callers still own publication and validate that the observation is current.
 */
export async function planAppleFileBackedAppend(
  input: AppendInput, ports: AppendPorts, cancellation: CancellationProbe,
): Promise<AppendDecision> {
  function checkpoint() {
    if (cancellation.isCancelled()) throw Error('cancelled');
  }

  async function readExact(read: ReadAt, offset: bigint, length: number): Promise<Uint8Array> {
    checkpoint();
    const bytes = await read(offset, length);
    checkpoint();
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length) throw Error('invalid_append_read');
    // Own the observation before another native call can reuse its buffer.
    return new Uint8Array(bytes);
  }

  async function sourceMatches(offset: bigint, sourceBytes: bigint): Promise<boolean> {
    for (let compared = 0n; compared < sourceBytes;) {
      const remaining = sourceBytes - compared;
      const length = Number(remaining < maximumReadBytes ? remaining : maximumReadBytes);
      const left = await readExact(ports.readDestination, offset + compared, length);
      const right = await readExact(ports.readSource, compared, length);
      if (!equalBytes(left, right)) return false;
      compared += BigInt(length);
    }
    return true;
  }

  checkpoint();
  const { destinationBytes, sourceBytes } = input;
  if (!validByteCount(sourceBytes) || (destinationBytes !== null && !validByteCount(destinationBytes))) {
    throw Error('invalid_append_byte_count');
  }
  if (destinationBytes === null) return { action: 'create', outputBytes: sourceBytes };

  const appendedBlockBytes = sourceBytes + separatorBytes;
  let duplicate = false;
  if (destinationBytes === sourceBytes) {
    duplicate = await sourceMatches(0n, sourceBytes);
  } else if (destinationBytes >= appendedBlockBytes) {
    const start = destinationBytes - appendedBlockBytes;
    const marker = await readExact(ports.readDestination, start, separator.length);
    duplicate = equalBytes(marker, separator) && await sourceMatches(start + separatorBytes, sourceBytes);
  }
  checkpoint();
  if (duplicate) return { action: 'keep', outputBytes: destinationBytes };

  const outputBytes = destinationBytes + appendedBlockBytes;
  if (outputBytes > maximumByteCount) throw Error('append_size_overflow');
  return { action: 'append', outputBytes };
}
