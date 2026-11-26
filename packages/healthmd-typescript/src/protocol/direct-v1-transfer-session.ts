import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { exactScalars } from '../encoding/numbers.js';
import { compareStrings, encodeUtf8 } from '../encoding/utf8.js';

interface PeerBinding {
  readonly sourceInstallationID: string;
  readonly destinationInstallationID: string;
}

interface RequestBinding {
  readonly jobID: string;
  readonly responseMode: 'raw_json' | 'write_files';
  readonly rawProfile?: string;
  readonly dateSelection: { readonly exact: { readonly start: string; readonly end: string } } |
    { readonly allAvailable: Record<string, never> };
  readonly fingerprint: string;
}

interface HistoryBinding {
  readonly operation_id: string;
  readonly request_binding_sha256: string;
  readonly source_installation_id?: string;
  readonly destination_installation_id?: string;
  readonly time_zone_identifier: string;
  readonly range_semantics: string;
  readonly metric_ids: readonly string[];
  readonly requested_start: string;
  readonly requested_end: string;
  readonly all_available: boolean;
}

interface Acceptance {
  readonly jobID: string;
  readonly peerBinding: PeerBinding;
  readonly resolvedDateIdentifiers: readonly string[];
  readonly sourceDeviceName: string;
  readonly sourceTimeZoneIdentifier: string;
  readonly resolvedCanonicalSelection?: { readonly metricIDs: readonly string[] };
  /** The native decoder has already validated the independently versioned observation. */
  readonly historyObservation?: HistoryBinding;
}

interface TransferSession {
  readonly jobID: string;
  readonly peerBinding: PeerBinding;
  readonly requestFingerprint: { readonly version: number; readonly sha256: string };
  readonly partitionTargetBytes: string;
}

interface SessionInput {
  readonly mode: 'raw' | 'file';
  readonly request: RequestBinding;
  readonly authenticatedPeer: PeerBinding;
  readonly historyVersion: number | null;
  readonly partitionTargetBytes: string;
  readonly accepted: Acceptance | null;
  readonly session: TransferSession;
}

/** Calendar facts supplied by the native timezone database. */
interface OwnerCalendar {
  recognizes(zone: string): boolean;
  ownerDate(zone: string, instant: string): string | undefined;
}

const maxDatesPerJob = 36_600;
const lastChronoDay = parseAgentDataStoredDate('+262142-12-31')!.days;
const samePeer = (a: PeerBinding, b: PeerBinding) =>
  a.sourceInstallationID === b.sourceInstallationID && a.destinationInstallationID === b.destinationInstallationID;

function requestDatesMatch(selection: RequestBinding['dateSelection'], dates: readonly string[]): boolean {
  if ('allAvailable' in selection) return true;
  const start = parseAgentDataStoredDate(selection.exact.start);
  const end = parseAgentDataStoredDate(selection.exact.end);
  if (!start || !end || end.days === lastChronoDay || end.days - start.days + 1n !== BigInt(dates.length)) return false;
  return dates.every((value, index) => {
    const date = parseAgentDataStoredDate(value);
    return date?.text === value && date.days === start.days + BigInt(index);
  });
}

function historyMatches(
  request: RequestBinding, accepted: Acceptance, session: TransferSession,
  history: HistoryBinding, calendar: OwnerCalendar,
): boolean {
  const zone = accepted.sourceTimeZoneIdentifier;
  const metrics = accepted.resolvedCanonicalSelection?.metricIDs;
  if (history.operation_id !== request.jobID.toLowerCase() ||
      history.request_binding_sha256 !== session.requestFingerprint.sha256 ||
      history.source_installation_id !== session.peerBinding.sourceInstallationID.toLowerCase() ||
      history.destination_installation_id !== session.peerBinding.destinationInstallationID.toLowerCase() ||
      history.time_zone_identifier !== zone || history.range_semantics !== 'owner_dates' ||
      !metrics || metrics.length !== history.metric_ids.length ||
      [...metrics].sort(compareStrings).some((metric, index) => metric !== history.metric_ids[index])) return false;
  const start = calendar.ownerDate(zone, history.requested_start);
  const end = calendar.ownerDate(zone, history.requested_end);
  if (start === undefined || end === undefined) return false;
  if ('exact' in request.dateSelection) {
    const exact = request.dateSelection.exact;
    return !history.all_available && start === exact.start && end === exact.end;
  }
  const dates = accepted.resolvedDateIdentifiers;
  return history.all_available && start === dates[0] && end === dates.at(-1);
}

export function isDirectV1SourceDate(value: string, requireCanonical: boolean): boolean {
  const date = parseAgentDataStoredDate(value);
  return date !== undefined && encodeUtf8(value)?.length === 10 && (!requireCanonical || date.text === value);
}

function sourceDates(mode: SessionInput['mode'], dates: readonly string[]): boolean {
  return dates.length <= maxDatesPerJob && dates.every((value, index) =>
    isDirectV1SourceDate(value, mode === 'file') &&
    (index === 0 || compareStrings(dates[index - 1]!, value) < 0));
}

const signedBytes = (value: string) => exactScalars.parseI64(value)?.toString() === value;

/** Mirror the decoded v1 admission and session checks before the native journal is opened. */
export function assessDirectV1TransferSession(
  input: SessionInput, calendar: OwnerCalendar,
): 'admitted' | 'unexpected_message' | 'invalid_transfer' {
  const { accepted, authenticatedPeer, historyVersion, mode, request, session, partitionTargetBytes } = input;
  if (!accepted || accepted.jobID !== request.jobID || !samePeer(accepted.peerBinding, authenticatedPeer) ||
      accepted.resolvedDateIdentifiers.length === 0 || !requestDatesMatch(request.dateSelection, accepted.resolvedDateIdentifiers) ||
      (accepted.historyObservation !== undefined && historyVersion !== 1) ||
      !signedBytes(partitionTargetBytes) || session.partitionTargetBytes !== partitionTargetBytes) return 'unexpected_message';

  const name = accepted.sourceDeviceName;
  const zone = accepted.sourceTimeZoneIdentifier;
  const nameBytes = encodeUtf8(name);
  const zoneBytes = encodeUtf8(zone);
  const raw = mode === 'raw';
  if (request.responseMode !== (raw ? 'raw_json' : 'write_files') ||
      (request.rawProfile !== undefined) !== raw ||
      session.jobID !== request.jobID || !samePeer(session.peerBinding, accepted.peerBinding) ||
      !sourceDates(mode, accepted.resolvedDateIdentifiers) ||
      !nameBytes || nameBytes.length > 128 || /^\p{White_Space}*$/u.test(name) || /\p{Cc}/u.test(name) ||
      !zoneBytes || zoneBytes.length > 64 || !calendar.recognizes(zone) ||
      session.requestFingerprint.version !== 1 || session.requestFingerprint.sha256 !== request.fingerprint ||
      (accepted.historyObservation !== undefined && !historyMatches(request, accepted, session, accepted.historyObservation, calendar))) {
    return 'invalid_transfer';
  }
  return 'admitted';
}
