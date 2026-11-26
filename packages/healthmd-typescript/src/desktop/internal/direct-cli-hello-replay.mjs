import { createHash } from 'node:crypto';
import { prepareDirectCliHello } from '../../protocol/direct-cli-hello.js';

function hasFields(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key));
}

function versions(value) {
  return Array.isArray(value) && value.length <= 32 && value.every(
    version => Number.isInteger(version) && version >= -2_147_483_648 && version <= 2_147_483_647,
  );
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
