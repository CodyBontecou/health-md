import { encodeUtf8 } from '../encoding/utf8.js';

// These fields come from the native decoder after authentication. The trusted
// platform comes from the native trust store, independently of the peer hello.
interface PeerOffer {
  readonly protocolVersions: readonly number[];
  readonly exportHistoryObservationVersions?: readonly number[] | null;
  readonly scopedDailyNoteVersions?: readonly number[] | null;
  readonly wake?: { readonly supported: boolean } | null;
}

type TrustedPlatform = 'ios' | 'android' | 'macos_cli' | null;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const protocolVersions = [1, 2, 3];

export const directQueryMaximumPageItems = 1_000;
export const directQueryMaximumPageBytes = 1_048_576;

/** Prepare the CLI hello and compute the offers for native transport and admission. */
export function prepareDirectCliHello(installationId: string, trustedPlatform: TrustedPlatform, peer: PeerOffer) {
  if (installationId.length !== 36 || !uuid.test(installationId)) return undefined;
  const offerHistory = trustedPlatform === 'ios';
  const offerNotes = peer.scopedDailyNoteVersions?.includes(1) === true;
  const protocolVersion = Math.max(0, ...protocolVersions.filter(version => peer.protocolVersions.includes(version)));

  // All keys have fixed ASCII names in canonical order. The only dynamic text
  // is a validated UUID. Every number in the serialized object is a constant.
  const hello = {
    ...(offerHistory ? { exportHistoryObservationVersions: [1] } : {}),
    installationID: installationId.toUpperCase(),
    platform: 'macos_cli',
    protocolVersions,
    query: {
      detailLevels: ['lossless', 'summary'],
      maximumPageBytes: directQueryMaximumPageBytes,
      maximumPageItems: directQueryMaximumPageItems,
      operations: [
        'coverage', 'derive_packet', 'metric_series', 'period_comparison', 'sleep_session_listing',
        'source_record_listing', 'workout_listing', 'workout_sleep_alignment',
      ],
      schemaVersions: [1],
      supportsEvidenceValues: true,
    },
    ...(offerNotes ? { scopedDailyNoteVersions: [1] } : {}),
    supportedRawProfiles: ['canonical_source_records_v1', 'health_data_projection'],
    supportsCanonicalExtraction: true,
    supportsDurableJobs: true,
    transfer: {
      binaryFrameVersions: [1],
      maximumInFlightChunks: 4,
      maximumPartitionBytes: 64 * 1_048_576,
      minimumPartitionBytes: 32 * 1_048_576,
      preferredPartitionBytes: 48 * 1_048_576,
      protocolVersions: [1],
    },
    wake: { supported: true },
  };
  return {
    wire: encodeUtf8(JSON.stringify({ hello: { _0: hello } }))!,
    protocolVersion: protocolVersion || null,
    historyObservationVersion: offerHistory && peer.exportHistoryObservationVersions?.includes(1) ? 1 : null,
    scopedDailyNoteVersion: offerNotes ? 1 : null,
    expectsWakeEnrollment: peer.wake?.supported === true,
  };
}
