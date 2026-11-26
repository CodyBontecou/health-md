const magic = Uint8Array.of(72, 77, 68, 68, 73, 82, 67, 84); // HMDDIRCT
const version = 1;
const headerBytes = 66;
export const maximumDirectBinaryPayloadBytes = 512 * 1024;
export const maximumDirectBinaryFrameBytes = headerBytes + maximumDirectBinaryPayloadBytes;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hexadecimal = /^[0-9a-f]+$/;

export interface DirectBinaryChunk {
  readonly transferId: string;
  readonly sequence: number;
  readonly sha256: string;
  readonly payload: Uint8Array;
}

type Hash = (ownedPayload: Uint8Array) => Promise<string>;
type Failure = 'invalid_frame' | 'unsupported_version' | 'invalid_chunk' | 'too_large' | 'hash_unavailable';

export class DirectBinaryFrameError extends Error {
  constructor(readonly reason: Failure) {
    super('Private Direct binary transfer frame is unavailable.');
    this.name = 'DirectBinaryFrameError';
  }
}

function hexBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number.parseInt(text.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function identifier(bytes: Uint8Array): string {
  const text = hex(bytes);
  return [text.slice(0, 8), text.slice(8, 12), text.slice(12, 16), text.slice(16, 20), text.slice(20)].join('-');
}

async function verifyDigest(payload: Uint8Array, expected: string, sha256: Hash): Promise<void> {
  let actual: string;
  try {
    actual = await sha256(payload.slice());
  } catch {
    throw new DirectBinaryFrameError('hash_unavailable');
  }
  if (actual !== expected) throw new DirectBinaryFrameError('invalid_chunk');
}

/** Encodes the deployed inner frame. The caller owns encryption and negotiated peer limits. */
export async function encodeDirectBinaryChunk(chunk: DirectBinaryChunk, sha256: Hash): Promise<Uint8Array> {
  const { transferId, sequence, payload, sha256: digest } = chunk;
  if (payload.length > maximumDirectBinaryPayloadBytes) throw new DirectBinaryFrameError('too_large');
  if (transferId.length !== 36 || !uuid.test(transferId) || !Number.isInteger(sequence) ||
      sequence < 1 || sequence > 0xffff_ffff || digest.length !== 64 || !hexadecimal.test(digest)) {
    throw new DirectBinaryFrameError('invalid_chunk');
  }

  const frame = new Uint8Array(headerBytes + payload.length);
  frame.set(magic);
  frame.set(hexBytes(transferId.replace(/-/g, '')), 10);
  frame.set(hexBytes(digest), 34);
  frame.set(payload, headerBytes);
  const header = new DataView(frame.buffer);
  header.setUint16(8, version);
  header.setUint32(26, sequence);
  header.setUint32(30, payload.length);
  await verifyDigest(frame.subarray(headerBytes), digest, sha256);
  return frame;
}

/** Verifies layout and payload digest without interpreting the payload or advancing a transfer. */
export async function decodeDirectBinaryChunk(input: Uint8Array, sha256: Hash): Promise<DirectBinaryChunk> {
  if (input.length > maximumDirectBinaryFrameBytes) throw new DirectBinaryFrameError('too_large');
  if (input.length < headerBytes) throw new DirectBinaryFrameError('invalid_frame');
  const frame = new Uint8Array(input);
  if (!magic.every((byte, index) => byte === frame[index])) throw new DirectBinaryFrameError('invalid_frame');
  const header = new DataView(frame.buffer);
  if (header.getUint16(8) !== version) throw new DirectBinaryFrameError('unsupported_version');
  const sequence = header.getUint32(26);
  if (sequence === 0 || header.getUint32(30) !== frame.length - headerBytes) {
    throw new DirectBinaryFrameError('invalid_frame');
  }
  const digest = hex(frame.subarray(34, headerBytes));
  const payload = frame.subarray(headerBytes);
  await verifyDigest(payload, digest, sha256);
  return { transferId: identifier(frame.subarray(10, 26)), sequence, sha256: digest, payload };
}
