import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { planDirectV2Finalization, projectDirectV2FinalAcknowledgement } from '../../protocol/direct-v2-finalization.js';
import { planDirectV2PartitionAppend, planDirectV2PartitionCompletion, planDirectV2PartitionSpool } from '../../protocol/direct-v2-partition-progress.js';
import { planDirectV2PartitionAdmission } from '../../protocol/direct-v2-partition-admission.js';
import { assessDirectV2SessionBinding } from '../../protocol/direct-v2-session-binding.js';
import { planDirectV2DestinationIdentity, writeDirectV2DestinationIdentity } from '../../operations/direct-v2-destination-identity.js';
import { planDirectV2ExportBinding } from '../../operations/direct-v2-export-binding.js';
import { planDirectDurableExportOpen } from '../../operations/direct-durable-export-open.js';
import { planDirectV1JobAdmission } from '../../operations/direct-v1-job-admission.js';
import { planDirectV1TerminalControl } from '../../protocol/direct-v1-terminal-control.js';
import { planDirectV1ExportControl } from '../../protocol/direct-v1-export-control.js';
import { planDirectV1Finalization, projectDirectV1FinalAcknowledgement } from '../../protocol/direct-v1-finalization.js';
import { verifyDirectV1Corpus } from '../../protocol/direct-v1-corpus.js';
import { verifyDirectV1RetainedResult } from '../../protocol/direct-v1-retained-result.js';
import { encodeDirectV1ExportRequest } from '../../protocol/direct-v1-export-request.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';
import { planDirectV1Chunk, planDirectV1PartitionCompletion } from '../../protocol/direct-v1-partition-progress.js';
import { maximumDirectBinaryPayloadBytes } from '../../protocol/direct-transfer-binary-frame.js';
import { planDirectV1Partition } from '../../protocol/direct-v1-partition.js';
import { assessDirectV1TransferSession } from '../../protocol/direct-v1-transfer-session.js';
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

export async function replayDirectV1ExportRequestWire(frame) {
  if (!hasFields(frame, ['version', 'role', 'body']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_export_request_wire_compare') {
    throw Error('invalid native Direct export request');
  }
  const body = decodePrivateBase64(frame.body, 2 * 1024 * 1024);
  const { envelope, fingerprint } = await encodeDirectV1ExportRequest(
    body, async bytes => createHash('sha256').update(bytes).digest('hex'), yieldToHost,
  );
  return { fingerprint, wireBytes: envelope.length, wireSha256: createHash('sha256').update(envelope).digest('hex') };
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function projection(value, required, optional = []) {
  return isObject(value) && required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
const text = value => typeof value === 'string';
const texts = value => Array.isArray(value) && value.every(text);
const signedBytes = value => text(value) && exactScalars.parseI64(value)?.toString() === value;
const uuid = value => text(value) && /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/.test(value) && value.length === 36;
const digest = value => text(value) && /^[0-9a-f]{64}$/.test(value) && value.length === 64;
const peerShape = value => hasFields(value, ['sourceInstallationID', 'destinationInstallationID']) &&
  uuid(value.sourceInstallationID) && uuid(value.destinationInstallationID);

function sessionRequest(value) {
  return projection(value, ['jobID', 'responseMode', 'dateSelection', 'fingerprint'], ['rawProfile']) &&
    uuid(value.jobID) && ['raw_json', 'write_files'].includes(value.responseMode) && digest(value.fingerprint) &&
    (value.rawProfile === undefined || ['canonical_source_records_v1', 'health_data_projection'].includes(value.rawProfile)) &&
    ((hasFields(value.dateSelection, ['allAvailable']) && hasFields(value.dateSelection.allAvailable, [])) ||
     (hasFields(value.dateSelection, ['exact']) && hasFields(value.dateSelection.exact, ['start', 'end']) &&
      text(value.dateSelection.exact.start) && text(value.dateSelection.exact.end)));
}

function sessionAcceptance(value) {
  if (value === null) return true;
  if (!projection(value, ['jobID', 'peerBinding', 'resolvedDateIdentifiers', 'sourceDeviceName', 'sourceTimeZoneIdentifier'],
    ['resolvedCanonicalSelection', 'historyObservation']) || !uuid(value.jobID) || !peerShape(value.peerBinding) ||
    !texts(value.resolvedDateIdentifiers) || !text(value.sourceDeviceName) || !text(value.sourceTimeZoneIdentifier)) return false;
  const selection = value.resolvedCanonicalSelection;
  if (selection !== undefined && (!hasFields(selection, ['metricIDs']) || !texts(selection.metricIDs))) return false;
  const history = value.historyObservation;
  const strings = ['operation_id', 'request_binding_sha256', 'time_zone_identifier', 'range_semantics', 'requested_start', 'requested_end'];
  const optional = ['source_installation_id', 'destination_installation_id'];
  return history === undefined ||
    (projection(history, [...strings, 'metric_ids', 'all_available'], optional) &&
      strings.every(key => text(history[key])) && optional.every(key => history[key] === undefined || text(history[key])) &&
      texts(history.metric_ids) && typeof history.all_available === 'boolean');
}

export function replayDirectV1SessionBinding(frame) {
  if (!hasFields(frame, ['version', 'role', 'input', 'calendar']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_session_binding_compare') throw Error('invalid native Direct session frame');
  const { input, calendar } = frame;
  if (!hasFields(input, ['mode', 'request', 'accepted', 'session', 'authenticatedPeer', 'historyVersion', 'partitionTargetBytes']) ||
      !['raw', 'file'].includes(input.mode) || !sessionRequest(input.request) || !sessionAcceptance(input.accepted) ||
      !peerShape(input.authenticatedPeer) || (input.historyVersion !== null && !i32(input.historyVersion)) ||
      !signedBytes(input.partitionTargetBytes)) throw Error('invalid native Direct session context');
  const session = input.session;
  if (!hasFields(session, ['jobID', 'peerBinding', 'requestFingerprint', 'partitionTargetBytes']) ||
      !uuid(session.jobID) || !peerShape(session.peerBinding) || !signedBytes(session.partitionTargetBytes) ||
      !hasFields(session.requestFingerprint, ['version', 'sha256']) || !i32(session.requestFingerprint.version) ||
      !text(session.requestFingerprint.sha256)) throw Error('invalid native Direct session projection');
  const history = input.accepted?.historyObservation;
  if (!hasFields(calendar, ['zone', 'recognized', 'ownerDates']) ||
      calendar.zone !== (input.accepted?.sourceTimeZoneIdentifier ?? null) || typeof calendar.recognized !== 'boolean' ||
      !projection(calendar.ownerDates, [], history ? [history.requested_start, history.requested_end] : []) ||
      !Object.values(calendar.ownerDates).every(value => text(value))) throw Error('invalid native Direct calendar facts');
  return { verdict: assessDirectV1TransferSession(input, {
    recognizes: zone => calendar.recognized && zone === calendar.zone,
    ownerDate: (zone, instant) => zone === calendar.zone && Object.hasOwn(calendar.ownerDates, instant)
      ? calendar.ownerDates[instant] : undefined,
  }) };
}

function partitionSession(value) {
  return hasFields(value, ['protocolVersion', 'sessionID', 'jobID', 'requestFingerprint', 'peerBinding', 'partitionTargetBytes', 'createdAt']) &&
    i32(value.protocolVersion) && uuid(value.sessionID) && uuid(value.jobID) && peerShape(value.peerBinding) &&
    signedBytes(value.partitionTargetBytes) && text(value.createdAt) &&
    hasFields(value.requestFingerprint, ['version', 'sha256']) &&
    i32(value.requestFingerprint.version) && text(value.requestFingerprint.sha256);
}

function partitionDescriptor(value) {
  if (!projection(value, ['index', 'transferID', 'sourceDates', 'byteCount', 'chunkCount', 'sha256'], ['previousSHA256', 'itemSegment']) ||
      !signedBytes(value.index) || !uuid(value.transferID) || !texts(value.sourceDates) || !signedBytes(value.byteCount) ||
      !signedBytes(value.chunkCount) || !text(value.sha256) ||
      (value.previousSHA256 !== undefined && !text(value.previousSHA256))) return false;
  const segment = value.itemSegment;
  return segment === undefined || (
    hasFields(segment, ['itemID', 'offset', 'itemByteCount', 'isFinalSegment']) && text(segment.itemID) &&
    signedBytes(segment.offset) && signedBytes(segment.itemByteCount) && typeof segment.isFinalSegment === 'boolean'
  );
}

export function replayDirectV1PartitionDisposition(frame) {
  if (!hasFields(frame, ['version', 'role', 'mode', 'open', 'journal']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_partition_disposition_compare' || !['raw', 'file'].includes(frame.mode)) {
    throw Error('invalid native Direct partition frame');
  }
  const { mode, open, journal } = frame;
  if (!hasFields(open, ['session', 'partition']) || !partitionSession(open.session) || !partitionDescriptor(open.partition) ||
      !hasFields(journal, ['session', 'committedCount', 'previousSHA256', 'retained', 'manifest', 'integrity']) ||
      !partitionSession(journal.session) || !Number.isInteger(journal.committedCount) ||
      journal.committedCount < 0 || journal.committedCount > 16_384 ||
      (journal.previousSHA256 !== null && !text(journal.previousSHA256)) ||
      (journal.retained !== null && !partitionDescriptor(journal.retained)) ||
      ![null, 'verified', 'stale', 'storage_error'].includes(journal.integrity)) throw Error('invalid native Direct partition projection');
  const manifest = journal.manifest;
  if (manifest !== null && (!hasFields(manifest, ['key', 'byteCount', 'hasDigest']) || !text(manifest.key) ||
      !signedBytes(manifest.byteCount) || typeof manifest.hasDigest !== 'boolean')) throw Error('invalid native Direct partition manifest');
  return planDirectV1Partition(mode, open, {
    session: journal.session,
    committedCount: journal.committedCount,
    previousSHA256: journal.previousSHA256 ?? undefined,
    manifest: key => manifest?.key === key ? manifest : undefined,
    retained: index => journal.retained?.index === String(index) ? journal.retained : undefined,
    verifyRetained: () => {
      if (journal.integrity === null) throw Error('missing native Direct spool verification');
      return journal.integrity;
    },
  });
}

function pendingProgress(value) {
  if (value === null) return true;
  if (!hasFields(value, ['sessionID', 'jobID', 'partition', 'nextSequence', 'receivedBytes']) ||
      !uuid(value.sessionID) || !uuid(value.jobID) || !signedBytes(value.nextSequence) || !signedBytes(value.receivedBytes)) return false;
  const partition = value.partition;
  return hasFields(partition, ['index', 'transferID', 'sha256', 'byteCount', 'chunkCount']) &&
    signedBytes(partition.index) && uuid(partition.transferID) && digest(partition.sha256) &&
    signedBytes(partition.byteCount) && signedBytes(partition.chunkCount);
}

const hashPayload = bytes => createHash('sha256').update(bytes).digest('hex');

export async function replayDirectV1PartitionProgress(frame) {
  const common = ['version', 'role', 'mode', 'kind', 'pending'];
  if (!projection(frame, common, ['chunk', 'completion', 'spool']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_partition_progress_compare' || !['raw', 'file'].includes(frame.mode) ||
      !pendingProgress(frame.pending)) throw Error('invalid native Direct partition progress');

  if (frame.kind === 'append' && hasFields(frame, [...common, 'chunk'])) {
    const chunk = frame.chunk;
    if (!hasFields(chunk, ['transferID', 'sequence', 'sha256', 'payload']) || !uuid(chunk.transferID) ||
        !signedBytes(chunk.sequence) || !digest(chunk.sha256)) throw Error('invalid native Direct chunk');
    const payload = decodePrivateBase64(chunk.payload, maximumDirectBinaryPayloadBytes);
    const result = await planDirectV1Chunk(frame.pending, { ...chunk, payload }, async bytes => hashPayload(bytes));
    if (result.status !== 'append') return result;
    const { bytes, ...receipt } = result;
    return { ...receipt, appendBytes: bytes.length, appendSHA256: hashPayload(bytes) };
  }
  if (frame.kind !== 'complete' || !hasFields(frame, [...common, 'completion', 'spool'])) {
    throw Error('invalid native Direct partition action');
  }
  const { completion, spool } = frame;
  if (!hasFields(completion, ['sessionID', 'jobID', 'partitionIndex', 'transferID', 'partitionSHA256']) ||
      !uuid(completion.sessionID) || !uuid(completion.jobID) || !signedBytes(completion.partitionIndex) ||
      !uuid(completion.transferID) || !text(completion.partitionSHA256) ||
      (spool !== null && spool !== 'storage_error' &&
        (!hasFields(spool, ['byteCount', 'sha256']) || !signedBytes(spool.byteCount) || !digest(spool.sha256)))) {
    throw Error('invalid native Direct completion');
  }
  let inspected = false;
  const result = await planDirectV1PartitionCompletion(frame.pending, completion, async () => {
    inspected = true;
    if (spool === null || spool === 'storage_error') throw Error('unavailable native Direct spool facts');
    return spool;
  });
  if (inspected !== (spool !== null)) throw Error('crossed native Direct spool inspection');
  return result;
}

function finalizationFingerprint(value) {
  return hasFields(value, ['version', 'sha256']) && i32(value.version) && text(value.sha256);
}

function finalizationJournal(value) {
  if (value === null) return true;
  const fields = ['mode', 'sessionID', 'jobID', 'requestFingerprint', 'partitionByteCounts'];
  if (value?.mode === 'file') fields.push('resolvedDates', 'historyPathConflict');
  return projection(value, fields, ['finalPartitionSHA256']) && ['raw', 'file'].includes(value.mode) &&
    uuid(value.sessionID) && uuid(value.jobID) && finalizationFingerprint(value.requestFingerprint) &&
    Array.isArray(value.partitionByteCounts) && value.partitionByteCounts.length <= 16_384 &&
    value.partitionByteCounts.every(signedBytes) &&
    (value.finalPartitionSHA256 === undefined || digest(value.finalPartitionSHA256)) &&
    (value.mode === 'raw' || (texts(value.resolvedDates) && value.resolvedDates.length <= 36_600 &&
      typeof value.historyPathConflict === 'boolean'));
}

function finalizationRequest(value) {
  if (!projection(value, ['sessionID', 'jobID', 'requestFingerprint', 'totalPartitions', 'totalBytes'],
    ['finalPartitionSHA256', 'outcome']) || !uuid(value.sessionID) || !uuid(value.jobID) ||
      !finalizationFingerprint(value.requestFingerprint) || !signedBytes(value.totalPartitions) ||
      !signedBytes(value.totalBytes) || (value.finalPartitionSHA256 !== undefined && !text(value.finalPartitionSHA256))) return false;
  const outcome = value.outcome;
  return outcome === undefined || (
    hasFields(outcome, ['status', 'successCount', 'totalCount', 'failedDateIdentifiers']) && text(outcome.status) &&
    signedBytes(outcome.successCount) && signedBytes(outcome.totalCount) && texts(outcome.failedDateIdentifiers)
  );
}

function finalizationDurable(value) {
  if (value === null) return true;
  const fields = ['mode', 'byteCount', 'sha256'];
  if (value?.mode === 'file') fields.push('skippedNotes');
  return hasFields(value, fields) && signedBytes(value.byteCount) && digest(value.sha256) &&
    (value.mode === 'raw' || (value.mode === 'file' && typeof value.skippedNotes === 'boolean'));
}

export async function replayDirectV1Finalization(frame) {
  if (!hasFields(frame, ['version', 'role', 'journal', 'request', 'inspection', 'durable']) ||
      frame.version !== 1 || frame.role !== 'direct_v1_finalization_compare' ||
      !finalizationJournal(frame.journal) || !finalizationRequest(frame.request) ||
      ![null, 'verified', 'invalid_transfer', 'storage_error'].includes(frame.inspection) ||
      !finalizationDurable(frame.durable)) throw Error('invalid native Direct finalization frame');

  let inspected = false;
  const plan = await planDirectV1Finalization(frame.journal, frame.request, async () => {
    inspected = true;
    if (frame.inspection === null) throw Error('missing native Direct corpus inspection');
    return frame.inspection;
  });
  if (inspected !== (frame.inspection !== null)) throw Error('crossed native Direct corpus inspection');
  if (plan.status === 'assemble_raw' || plan.status === 'commit_files') {
    if (frame.durable === null) throw Error('missing native Direct durable result');
    const acknowledgement = projectDirectV1FinalAcknowledgement(plan, frame.durable);
    if (!acknowledgement) throw Error('crossed native Direct durable result');
    return plan.status === 'commit_files'
      ? { status: plan.status, acknowledgement, outcome: plan.outcome }
      : { status: plan.status, acknowledgement };
  }
  if (frame.durable !== null) throw Error('unexpected native Direct durable result');
  return plan;
}

function corpusInput(value) {
  const common = ['mode', 'manifests', 'partitions'];
  const raw = value?.mode === 'raw';
  if (!hasFields(value, raw ? [...common, 'resolvedDates', 'expectsArchive'] : common) ||
      (!raw && value.mode !== 'file') ||
      (raw && (!texts(value.resolvedDates) || value.resolvedDates.length > 36_600 || typeof value.expectsArchive !== 'boolean')) ||
      !Array.isArray(value.manifests) || value.manifests.length > (raw ? 36_600 : 100_000) ||
      !Array.isArray(value.partitions) || value.partitions.length > 16_384) return false;
  return value.manifests.every(manifest => projection(manifest, ['itemID', 'byteCount'], ['sha256']) &&
    text(manifest.itemID) && signedBytes(manifest.byteCount) &&
    (manifest.sha256 === undefined || digest(manifest.sha256))) &&
    value.partitions.every(part => {
      if (!projection(part, ['index', 'byteCount'], ['itemSegment']) ||
          !signedBytes(part.index) || !signedBytes(part.byteCount)) return false;
      const segment = part.itemSegment;
      return segment === undefined || (hasFields(segment, ['itemID', 'offset', 'itemByteCount', 'isFinalSegment']) &&
        text(segment.itemID) && signedBytes(segment.offset) && signedBytes(segment.itemByteCount) &&
        typeof segment.isFinalSegment === 'boolean');
    });
}

function corpusIdentity(value) {
  return projection(value, ['schema', 'schemaVersion', 'date'], ['archive']) && text(value.schema) &&
    Number.isInteger(value.schemaVersion) && text(value.date) &&
    (value.archive === undefined || (hasFields(value.archive, ['schema', 'schemaVersion']) &&
      text(value.archive.schema) && Number.isInteger(value.archive.schemaVersion)));
}

function corpusFact(fact) {
  switch (fact?.op) {
    case 'open':
      return hasFields(fact, ['op', 'itemID', 'ok']) && text(fact.itemID) && typeof fact.ok === 'boolean';
    case 'append':
      return hasFields(fact, ['op', 'index', 'ok']) && signedBytes(fact.index) && typeof fact.ok === 'boolean';
    case 'digest':
      return hasFields(fact, ['op', 'sha256']) && (fact.sha256 === null || digest(fact.sha256));
    case 'identity':
      return hasFields(fact, ['op', 'ok', 'value']) && typeof fact.ok === 'boolean' &&
        (fact.value === null || (fact.ok && corpusIdentity(fact.value)));
    default:
      return false;
  }
}

export async function replayDirectV1Corpus(frame) {
  if (!hasFields(frame, ['version', 'role', 'corpus', 'facts']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_corpus_compare' || !corpusInput(frame.corpus) ||
      !Array.isArray(frame.facts) || frame.facts.length > 4 * 16_384 + 3 ||
      !frame.facts.every(corpusFact)) throw Error('invalid native Direct corpus frame');

  let position = 0;
  let crossed = false;
  const take = (op, key, value) => {
    const fact = frame.facts[position++];
    if (fact?.op !== op || (key !== undefined && fact[key] !== value)) {
      crossed = true;
      throw Error('crossed native Direct corpus fact');
    }
    if (fact.ok === false || fact.sha256 === null) throw Error('native Direct corpus storage failed');
    return fact;
  };
  const result = await verifyDirectV1Corpus(frame.corpus, async item => {
    take('open', 'itemID', item.itemID);
    return {
      async append(index) { take('append', 'index', index); },
      async digest() { return take('digest').sha256; },
      async rawIdentity() { return take('identity').value; },
    };
  });
  if (crossed || position !== frame.facts.length) throw Error('unmatched native Direct corpus facts');
  return result;
}

function retainedIntegrity(value) {
  return hasFields(value, ['byteCount', 'sha256']) && signedBytes(value.byteCount) && digest(value.sha256);
}

function retainedJob(value) {
  if (!projection(value, ['mode', 'jobID', 'requestSHA256'], ['artifact', 'rawProfile']) ||
      !['raw', 'file'].includes(value.mode) || !uuid(value.jobID) || !digest(value.requestSHA256) ||
      (value.rawProfile !== undefined &&
        (value.mode !== 'raw' || !['canonical_source_records_v1', 'health_data_projection'].includes(value.rawProfile)))) return false;
  const saved = value.artifact;
  return saved === undefined || (projection(saved, ['byteCount', 'sha256'], ['historySHA256']) &&
    signedBytes(saved.byteCount) && digest(saved.sha256) && (saved.historySHA256 === undefined || text(saved.historySHA256)));
}

function retainedMetadata(value, journal) {
  const fields = ['jobID', 'skippedPathTags'];
  if (journal) fields.push('requestSHA256', 'manifestStatuses');
  if (!projection(value, fields, ['historySHA256', 'sidecar']) || !uuid(value.jobID) ||
      !Array.isArray(value.skippedPathTags) || value.skippedPathTags.length > 100_000 ||
      !value.skippedPathTags.every(digest) || (value.historySHA256 !== undefined && !digest(value.historySHA256)) ||
      (journal && (!digest(value.requestSHA256) || !texts(value.manifestStatuses) || value.manifestStatuses.length > 36_600))) return false;
  const sidecar = value.sidecar;
  return sidecar === undefined || (hasFields(sidecar, ['byteCount', 'sha256', 'pathTag']) &&
    signedBytes(sidecar.byteCount) && text(sidecar.sha256) && digest(sidecar.pathTag));
}

const retainedOperations = ['inspectArtifact', 'readReceipt', 'readJournal', 'inspectSidecar'];

function retainedFact(fact) {
  if (!hasFields(fact, ['op', 'result']) || !retainedOperations.includes(fact.op)) return false;
  const { op, result } = fact;
  if (hasFields(result, ['status'])) return ['invalid_transfer', 'storage_error'].includes(result.status);
  if (!hasFields(result, ['status', 'value']) || result.status !== 'read') return false;
  if (op === 'readReceipt' || op === 'readJournal') return retainedMetadata(result.value, op === 'readJournal');
  return retainedIntegrity(result.value);
}

export async function replayDirectV1RetainedResult(frame) {
  if (!hasFields(frame, ['version', 'role', 'job', 'facts']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_retained_result_compare' || !retainedJob(frame.job) ||
      !Array.isArray(frame.facts) || frame.facts.length > retainedOperations.length ||
      !frame.facts.every(retainedFact)) throw Error('invalid native retained-result frame');

  let position = 0;
  let crossed = false;
  const reader = Object.fromEntries(retainedOperations.map(op => [op, async () => {
    const fact = frame.facts[position++];
    if (fact?.op !== op) {
      crossed = true;
      throw Error('crossed native retained-result fact');
    }
    return fact.result;
  }]));
  const verdict = await verifyDirectV1RetainedResult(frame.job, reader);
  if (crossed || position !== frame.facts.length) throw Error('unmatched native retained-result facts');
  return verdict;
}

export function replayDirectV1ExportControl(frame) {
  if (!hasFields(frame, ['version', 'role', 'jobID', 'event', 'record']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_export_control_compare' || !uuid(frame.jobID)) {
    throw Error('invalid native export control frame');
  }
  const { event, record } = frame;
  const counters = ['processedDays', 'committedPartitions', 'committedBytes'];
  const progress = hasFields(event, ['kind', 'jobID', 'message', 'totalDays', ...counters]) &&
    event.kind === 'progress' && uuid(event.jobID) && [event.totalDays, ...counters.map(key => event[key])].every(signedBytes);
  const rejection = hasFields(event, ['kind', 'jobID', 'message', 'reason']) &&
    event.kind === 'rejection' && (event.jobID === null || uuid(event.jobID)) &&
    ['unsupported_peer', 'invalid_request', 'healthkit_unavailable', 'healthkit_not_authorized',
      'protected_data_unavailable', 'export_limit_reached', 'request_in_progress', 'cancelled', 'internal_failure'].includes(event.reason);
  if ((!progress && !rejection) || !text(event.message) ||
      (record !== null && (!progress || !hasFields(record, ['totalDays', ...counters]) ||
        (record.totalDays !== null && !signedBytes(record.totalDays)) || !counters.every(key => signedBytes(record[key]))))) {
    throw Error('invalid native export control input');
  }
  return planDirectV1ExportControl(frame.jobID, event, record ?? undefined);
}

export function replayDirectV1TerminalControl(frame) {
  if (!hasFields(frame, ['version', 'role', 'input']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_terminal_control_compare' ||
      !hasFields(frame.input, ['jobID', 'finalized', 'message']) || !uuid(frame.input.jobID) ||
      (frame.input.finalized !== null && typeof frame.input.finalized !== 'boolean')) {
    throw Error('invalid native terminal control frame');
  }
  const message = frame.input.message;
  const plain = hasFields(message, ['kind']) && ['binary', 'ping', 'other'].includes(message.kind);
  const bound = hasFields(message, ['kind', 'jobID']) &&
    ['finalize', 'completion_confirmed', 'cancel_acknowledged'].includes(message.kind) && uuid(message.jobID);
  if (!plain && !bound) throw Error('invalid native terminal control message');
  return { action: planDirectV1TerminalControl(frame.input) };
}

export function replayDirectV1JobAdmission(frame) {
  if (!hasFields(frame, ['version', 'role', 'input']) || frame.version !== 1 ||
      frame.role !== 'direct_v1_job_admission_compare' ||
      !hasFields(frame.input, ['operation', 'state', 'cancellationRequested', 'pinnedDevice', 'requestedDevice']) ||
      !['resume', 'cancel'].includes(frame.input.operation) ||
      typeof frame.input.cancellationRequested !== 'boolean' ||
      ![frame.input.pinnedDevice, frame.input.requestedDevice].every(value => value === null || uuid(value))) {
    throw Error('invalid native v1 job admission frame');
  }
  return planDirectV1JobAdmission(frame.input);
}

export function replayDirectDurableExportOpen(frame) {
  if (!hasFields(frame, ['version', 'role', 'reads']) || frame.version !== 1 ||
      frame.role !== 'direct_durable_export_open_compare' ||
      !Array.isArray(frame.reads) || frame.reads.length === 0 || frame.reads.length > 32) {
    throw Error('invalid native durable export open frame');
  }
  return { actions: frame.reads.map(input => {
    if (!hasFields(input, ['phase', 'canCreate', 'read']) ||
        !['probe', 'locked'].includes(input.phase) || typeof input.canCreate !== 'boolean') {
      throw Error('invalid native durable export open input');
    }
    const { read } = input;
    const body = value => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 1024 * 1024;
    const destination = value => value === null || typeof value === 'string' && Buffer.byteLength(value) <= 32_767;
    const plain = hasFields(read, ['kind']) && ['missing', 'read_failed'].includes(read.kind);
    const retained = hasFields(read, [
      'kind', 'completed', 'savedRequest', 'requestedRequest', 'savedDestination', 'requestedDestination',
    ]) && read.kind === 'retained' && typeof read.completed === 'boolean' &&
      body(read.savedRequest) && body(read.requestedRequest) &&
      destination(read.savedDestination) && destination(read.requestedDestination);
    if (!plain && !retained) throw Error('invalid native durable export read facts');
    return planDirectDurableExportOpen(input);
  }) };
}

export function replayDirectV2ExportBinding(frame) {
  if (!hasFields(frame, ['version', 'role', 'checks']) || frame.version !== 1 ||
      frame.role !== 'direct_v2_export_binding_compare' ||
      !Array.isArray(frame.checks) || frame.checks.length === 0 || frame.checks.length > 64) {
    throw Error('invalid native v2 export binding frame');
  }
  const id = value => text(value) && value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
  return { actions: frame.checks.map(input => {
    const resume = hasFields(input, ['phase', 'source', 'requested']) && input.phase === 'resume' &&
      id(input.source) && (input.requested === null || id(input.requested));
    const request = hasFields(input, ['phase', 'source', 'selected', 'generated', 'wireDestination', 'localDestination']) &&
      input.phase === 'request' && id(input.source) && id(input.selected) &&
      typeof input.generated === 'boolean' && typeof input.wireDestination === 'boolean' &&
      ['absent', 'utf8', 'invalid_encoding'].includes(input.localDestination);
    const retained = hasFields(input, ['phase', 'selected', 'local', 'saved']) &&
      input.phase === 'retained' && id(input.selected) && id(input.local) &&
      (input.saved === null || (hasFields(input.saved, ['source_installation_id', 'destination_installation_id']) &&
        id(input.saved.source_installation_id) && id(input.saved.destination_installation_id)));
    if (!resume && !request && !retained) throw Error('invalid native v2 export binding facts');
    return planDirectV2ExportBinding(input);
  }) };
}

export async function replayDirectV2DestinationIdentity(frame) {
  if (!hasFields(frame, ['version', 'role', 'checks']) || frame.version !== 1 ||
      frame.role !== 'direct_v2_destination_identity_compare' ||
      !Array.isArray(frame.checks) || frame.checks.length === 0 || frame.checks.length > 64) {
    throw Error('invalid native v2 destination identity frame');
  }
  const actions = [];
  for (const input of frame.checks) {
    if (!hasFields(input, ['phase', 'observation']) || !['fresh_manifest', 'retained_manifest', 'finalize'].includes(input.phase)) {
      throw Error('invalid native v2 destination phase');
    }
    const fact = input.observation;
    const unavailable = hasFields(fact, ['kind']) && ['missing_root', 'root_unavailable', 'missing_binding'].includes(fact.kind);
    if (!unavailable) {
      if (!hasFields(fact, ['kind', 'identity', 'expectedSha256']) || fact.kind !== 'opened' ||
          !text(fact.expectedSha256) || !/^[a-f0-9]{64}$/.test(fact.expectedSha256)) {
        throw Error('invalid native v2 destination observation');
      }
      const value = fact.identity;
      const unix = hasFields(value, ['platform', 'canonicalPath', 'device', 'inode']) && value.platform === 'unix' &&
        text(value.device) && text(value.inode);
      const windows = hasFields(value, ['platform', 'canonicalPath', 'volumeSerialNumber', 'fileIndex']) &&
        value.platform === 'windows' && text(value.volumeSerialNumber) && text(value.fileIndex);
      if ((!unix && !windows) || !text(value.canonicalPath) || !value.canonicalPath ||
          Buffer.byteLength(value.canonicalPath) > 65_536) {
        throw Error('invalid native v2 destination identity');
      }
    }
    actions.push(await planDirectV2DestinationIdentity(input, async identity => {
      const hash = createHash('sha256');
      await writeDirectV2DestinationIdentity(identity, { async write(bytes) { hash.update(bytes); } }, yieldToHost);
      return hash.digest('hex');
    }));
  }
  return { actions };
}

export async function replayDirectV2SessionBinding(frame) {
  if (!hasFields(frame, ['version', 'role', 'checks']) || frame.version !== 1 ||
      frame.role !== 'direct_v2_session_binding_compare' ||
      !Array.isArray(frame.checks) || frame.checks.length === 0 || frame.checks.length > 64) {
    throw Error('invalid native v2 session binding frame');
  }
  const id = value => text(value) && value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
  const scope = value => value === null || value === 1;
  const product = value => ['generated_files_v1', 'android_provider_native_snapshot_v1', 'android_daily_records_v1'].includes(value);
  const body = value => text(value) && value.length > 0 && Buffer.byteLength(value) <= 128 * 1024;
  const peer = value => hasFields(value, ['source_installation_id', 'destination_installation_id']) &&
    id(value.source_installation_id) && id(value.destination_installation_id);
  const exact = value => hasFields(value, ['request', 'accepted', 'session', 'nanos']) &&
    [value.request, value.accepted, value.session].every(body) &&
    Array.isArray(value.nanos) && value.nanos.length === 4 &&
    value.nanos.every(n => Number.isInteger(n) && n >= 0 && n < 2_000_000_000);
  const actions = [];
  for (const input of frame.checks) {
    let valid = false;
    if (hasFields(input, ['phase', 'scope', 'requestBody', 'job', 'source', 'product', 'accepted', 'session']) &&
        input.phase === 'initial' && scope(input.scope) && body(input.requestBody) &&
        id(input.job) && id(input.source) && product(input.product)) {
      const { accepted, session } = input;
      valid = hasFields(accepted, ['job', 'product', 'peer', 'fingerprint']) &&
        id(accepted.job) && product(accepted.product) && peer(accepted.peer) && text(accepted.fingerprint) &&
        hasFields(session, ['job', 'peer', 'fingerprint', 'targetBytes']) &&
        id(session.job) && peer(session.peer) && text(session.fingerprint) &&
        typeof session.targetBytes === 'string' && exactScalars.parseU64(session.targetBytes) !== undefined;
    } else if (hasFields(input, ['phase', 'scope', 'candidate', 'saved']) &&
        input.phase === 'reopen' && scope(input.scope) && exact(input.candidate)) {
      const saved = input.saved;
      valid = hasFields(saved, ['scope', 'version', 'exact']) && scope(saved.scope) &&
        Number.isInteger(saved.version) && saved.version >= 0 && saved.version <= 65_535 && exact(saved.exact);
    }
    if (!valid) throw Error('invalid native v2 session binding facts');
    actions.push(await assessDirectV2SessionBinding(input, async bytes => createHash('sha256').update(bytes).digest('hex')));
  }
  return { actions };
}

export function replayDirectV2PartitionAdmission(frame) {
  if (!hasFields(frame, ['version', 'role', 'checks']) || frame.version !== 1 ||
      frame.role !== 'direct_v2_partition_admission_compare' ||
      !Array.isArray(frame.checks) || frame.checks.length === 0 || frame.checks.length > 64) {
    throw Error('invalid native v2 partition admission frame');
  }
  const count = value => text(value) && exactScalars.parseU64(value) !== undefined;
  const id = value => text(value) && value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
  const session = value => hasFields(value, ['body', 'nanos', 'targetBytes']) &&
    text(value.body) && value.body.length > 0 && Buffer.byteLength(value.body) <= 32 * 1024 &&
    Number.isInteger(value.nanos) && value.nanos >= 0 && value.nanos < 2_000_000_000 && count(value.targetBytes);
  const partitionFields = ['index', 'transfer', 'artifact', 'offset', 'bytes', 'chunks', 'sha256', 'previous'];
  const partition = value => hasFields(value, partitionFields) && id(value.transfer) && id(value.artifact) &&
    [value.index, value.offset, value.bytes, value.chunks].every(count) &&
    text(value.sha256) && (value.previous === null || text(value.previous));
  const journal = value => value === null || (hasFields(value, ['session', 'manifestBytes', 'committed']) &&
    session(value.session) && (value.manifestBytes === null || count(value.manifestBytes)) &&
    Array.isArray(value.committed) && value.committed.length <= 16_384 && value.committed.every(partition));
  return { actions: frame.checks.map(input => {
    if (!hasFields(input, ['session', 'partition', 'journal', 'pending', 'spool']) ||
        !session(input.session) || !partition(input.partition) || !journal(input.journal) ||
        typeof input.pending !== 'boolean' || !['unobserved', 'verified', 'stale', 'storage_error'].includes(input.spool)) {
      throw Error('invalid native v2 partition admission facts');
    }
    return planDirectV2PartitionAdmission(input);
  }) };
}

export function replayDirectV2PartitionProgress(frame) {
  if (!hasFields(frame, ['version', 'role', 'checks']) || frame.version !== 1 ||
      frame.role !== 'direct_v2_partition_progress_compare' ||
      !Array.isArray(frame.checks) || frame.checks.length === 0 || frame.checks.length > 64) {
    throw Error('invalid native v2 partition progress frame');
  }
  const count = value => text(value) && exactScalars.parseU64(value) !== undefined;
  const id = value => text(value) && value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
  const pending = value => hasFields(value, ['transfer', 'index', 'bytes', 'chunks', 'sha256', 'received', 'nextSequence']) &&
    id(value.transfer) && [value.index, value.bytes, value.chunks, value.received].every(count) &&
    text(value.sha256) && Number.isInteger(value.nextSequence) && value.nextSequence >= 1 && value.nextSequence <= 0xffff_ffff;
  return { actions: frame.checks.map(input => {
    const common = ['kind', 'pending'];
    if (hasFields(input, [...common, 'chunk']) && input.kind === 'append' &&
        (input.pending === null || pending(input.pending))) {
      const value = input.chunk;
      if (value === null || (hasFields(value, ['transfer', 'sequence', 'bytes', 'sha256', 'measuredSha256']) &&
          id(value.transfer) && text(value.sequence) && exactScalars.parseI64(value.sequence) !== undefined &&
          count(value.bytes) && text(value.sha256) && text(value.measuredSha256))) {
        return planDirectV2PartitionAppend(input.pending, value);
      }
    }
    if (hasFields(input, [...common, 'job', 'session', 'completion']) && input.kind === 'complete' &&
        id(input.job) && id(input.session) && (input.pending === null || pending(input.pending))) {
      const value = input.completion;
      if (hasFields(value, ['job', 'session', 'index', 'transfer', 'sha256']) &&
          id(value.job) && id(value.session) && count(value.index) && id(value.transfer) && text(value.sha256)) {
        return planDirectV2PartitionCompletion(input.job, input.session, input.pending, value);
      }
    }
    if (hasFields(input, [...common, 'spool']) && input.kind === 'spool' && pending(input.pending) &&
        (input.spool === 'storage_error' || (hasFields(input.spool, ['bytes', 'sha256']) &&
          count(input.spool.bytes) && text(input.spool.sha256)))) {
      return planDirectV2PartitionSpool(input.pending, input.spool);
    }
    throw Error('invalid native v2 partition progress facts');
  }) };
}

export async function replayDirectV2Finalization(frame) {
  if (!hasFields(frame, ['version', 'role', 'checks']) || frame.version !== 1 ||
      frame.role !== 'direct_v2_finalization_compare' ||
      !Array.isArray(frame.checks) || frame.checks.length === 0 || frame.checks.length > 64) {
    throw Error('invalid native v2 finalization frame');
  }
  const count = value => text(value) && exactScalars.parseU64(value) !== undefined;
  const id = value => text(value) && value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
  const finalize = value => hasFields(value, ['job', 'session', 'fingerprint', 'partitions', 'bytes', 'terminalDigest']) &&
    id(value.job) && id(value.session) && text(value.fingerprint) && count(value.partitions) && count(value.bytes) &&
    (value.terminalDigest === null || text(value.terminalDigest));
  const item = value => hasFields(value, ['artifact', 'bytes']) && id(value.artifact) && count(value.bytes);
  const partition = value => hasFields(value, ['artifact', 'bytes', 'sha256']) &&
    id(value.artifact) && count(value.bytes) && text(value.sha256);
  const actions = [];
  for (const input of frame.checks) {
    if (hasFields(input, ['kind', 'finalize', 'journal']) && input.kind === 'admission' && finalize(input.finalize)) {
      const journal = input.journal;
      if (hasFields(journal, ['job', 'session', 'requestBody', 'partitions', 'manifests']) &&
          id(journal.job) && id(journal.session) && text(journal.requestBody) &&
          journal.requestBody.length > 0 && Buffer.byteLength(journal.requestBody) <= 128 * 1024 &&
          Array.isArray(journal.partitions) && journal.partitions.length <= 16_384 && journal.partitions.every(partition) &&
          Array.isArray(journal.manifests) && journal.manifests.length <= 4096 && journal.manifests.every(item)) {
        actions.push(await planDirectV2Finalization(input.finalize, journal, async bytes => createHash('sha256').update(bytes).digest('hex')));
        continue;
      }
    }
    if (hasFields(input, ['kind', 'finalize', 'job', 'session', 'responseBytes', 'responseSha256', 'skipped']) &&
        input.kind === 'acknowledgement' && finalize(input.finalize) &&
        id(input.job) && id(input.session) && count(input.responseBytes) &&
        digest(input.responseSha256) && typeof input.skipped === 'boolean') {
      actions.push(projectDirectV2FinalAcknowledgement(input.finalize, input));
      continue;
    }
    throw Error('invalid native v2 finalization facts');
  }
  return { actions };
}
