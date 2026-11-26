import { exactScalars } from '../encoding/numbers.js';

interface TransferOffer {
  readonly protocolVersions: readonly number[];
  readonly binaryFrameVersions: readonly number[];
  readonly minimumPartitionBytes: number | string;
  readonly preferredPartitionBytes: number | string;
  readonly maximumPartitionBytes: number | string;
  readonly maximumInFlightChunks: number;
}

/** The current CLI offer. Keep the fields in canonical Direct JSON key order. */
export function directV1TransferOffer() {
  return {
    binaryFrameVersions: [1],
    maximumInFlightChunks: 4,
    maximumPartitionBytes: 64 * 1_048_576,
    minimumPartitionBytes: 32 * 1_048_576,
    preferredPartitionBytes: 48 * 1_048_576,
    protocolVersions: [1],
  };
}

function signedLong(value: number | string): bigint | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : undefined;
  const parsed = exactScalars.parseI64(value);
  return parsed?.toString() === value ? parsed : undefined;
}

function signedInt(value: number): boolean {
  return Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647;
}

function sharedVersion(local: readonly number[], peer: readonly number[]): number | undefined {
  if (!local.every(signedInt) || !peer.every(signedInt)) return;
  const peerVersions = new Set(peer);
  let selected: number | undefined;
  for (const version of local) {
    if (peerVersions.has(version) && (selected === undefined || version > selected)) selected = version;
  }
  return selected;
}

/** Negotiate two decoded Direct v1 offers. Byte counts above JS's safe range use decimal strings. */
export function negotiateDirectV1Transfer(local: TransferOffer, peer: TransferOffer) {
  const protocolVersion = sharedVersion(local.protocolVersions, peer.protocolVersions);
  const binaryFrameVersion = sharedVersion(local.binaryFrameVersions, peer.binaryFrameVersions);
  if (protocolVersion === undefined || binaryFrameVersion === undefined ||
      !signedInt(local.maximumInFlightChunks) || !signedInt(peer.maximumInFlightChunks)) return;

  const localMinimum = signedLong(local.minimumPartitionBytes);
  const peerMinimum = signedLong(peer.minimumPartitionBytes);
  const localMaximum = signedLong(local.maximumPartitionBytes);
  const peerMaximum = signedLong(peer.maximumPartitionBytes);
  const localPreferred = signedLong(local.preferredPartitionBytes);
  const peerPreferred = signedLong(peer.preferredPartitionBytes);
  if (localMinimum === undefined || peerMinimum === undefined ||
      localMaximum === undefined || peerMaximum === undefined ||
      localPreferred === undefined || peerPreferred === undefined) return;

  const minimum = localMinimum > peerMinimum ? localMinimum : peerMinimum;
  const maximum = localMaximum < peerMaximum ? localMaximum : peerMaximum;
  if (minimum > maximum) return;
  const preferred = localPreferred > peerPreferred ? localPreferred : peerPreferred;
  const partitionTarget = preferred < minimum ? minimum : preferred > maximum ? maximum : preferred;

  return {
    protocolVersion,
    binaryFrameVersion,
    partitionTargetBytes: partitionTarget.toString(),
    maximumInFlightChunks: Math.max(1, Math.min(8, local.maximumInFlightChunks, peer.maximumInFlightChunks)),
  };
}
