import { createHash } from 'node:crypto';
import { exactScalars } from '../../encoding/numbers.js';
import { negotiateDirectV1Transfer } from '../../protocol/direct-v1-transfer-negotiation.js';
import { prepareDirectCliHello } from '../../protocol/direct-cli-hello.js';

function hasFields(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key));
}

const i32 = value => Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647;

function versions(value) {
  return Array.isArray(value) && value.length <= 32 && value.every(i32);
}

export function replayDirectCliHello(frame) {
  if (!hasFields(frame, ['version', 'role', 'installationId', 'trustedPlatform', 'peer']) ||
      frame.version !== 1 || frame.role !== 'direct_cli_hello_compare' ||
      typeof frame.installationId !== 'string' || ![null, 'ios', 'android', 'macos_cli'].includes(frame.trustedPlatform)) {
    throw Error('invalid native Direct hello');
  }
  const { installationId, trustedPlatform, peer } = frame;
  if (!hasFields(peer, ['protocolVersions', 'exportHistoryObservationVersions', 'scopedDailyNoteVersions', 'wake']) ||
      !versions(peer.protocolVersions) ||
      (peer.exportHistoryObservationVersions !== null && !versions(peer.exportHistoryObservationVersions)) ||
      (peer.scopedDailyNoteVersions !== null && !versions(peer.scopedDailyNoteVersions)) ||
      (peer.wake !== null && (!hasFields(peer.wake, ['supported']) || typeof peer.wake.supported !== 'boolean'))) {
    throw Error('invalid native Direct offer');
  }
  const prepared = prepareDirectCliHello(installationId, trustedPlatform, peer);
  if (!prepared) throw Error('invalid native Direct installation');
  const { wire, ...offer } = prepared;
  return { ...offer, wireBytes: wire.length, wireSha256: createHash('sha256').update(wire).digest('hex') };
}

const partitionFields = ['minimumPartitionBytes', 'preferredPartitionBytes', 'maximumPartitionBytes'];

function transferOffer(value) {
  return hasFields(value, ['protocolVersions', 'binaryFrameVersions', 'maximumInFlightChunks', ...partitionFields]) &&
    versions(value.protocolVersions) && versions(value.binaryFrameVersions) && i32(value.maximumInFlightChunks) &&
    partitionFields.every(key => typeof value[key] === 'string' && exactScalars.parseI64(value[key])?.toString() === value[key]);
}

export function replayDirectV1TransferNegotiation(frame) {
  if (!hasFields(frame, ['version', 'role', 'local', 'peer']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_transfer_negotiation_compare' || !transferOffer(frame.local) || !transferOffer(frame.peer)) {
    throw Error('invalid native Direct transfer offer');
  }
  return { negotiated: negotiateDirectV1Transfer(frame.local, frame.peer) ?? null };
}
