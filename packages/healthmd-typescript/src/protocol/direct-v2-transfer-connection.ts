import { losslessJson } from '../encoding/json.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { createDirectV2CompletionReceiver, type DirectV2CompletionPorts } from './direct-v2-completion-receiver.js';
import { encodeDirectV2ExportRequest } from './direct-v2-export-request.js';
import { admitDirectV2ExportAcceptance } from './direct-v2-export-acceptance.js';
import { matchesDirectV2ExportControl, matchesDirectV2TerminalOutcome, type DirectV2TerminalObservation } from './direct-v2-export-control.js';
import { readAdmittedDirectV2FinalizationArtifacts, type DirectV2Finalize } from './direct-v2-finalization.js';
import { fields, identifier, label } from './direct-v2-json-shape.js';
import { createDirectV2PartitionReceiver, type DirectV2PartitionPorts, type DirectV2PartitionReceiver } from './direct-v2-partition-receiver.js';
import { canonicalizeDirectV2SourceTransferControl } from './direct-v2-transfer-source.js';
import type { GeneratedFilePaths } from '../operations/internal/generated-file-path.js';

export interface DirectV2AuthenticatedFrame {
  readonly kind: 'control' | 'chunk';
  readonly bytes: Uint8Array;
  readonly finalizationInventory?: true;
  readonly generatedCommitInventory?: true;
  readonly manifestAdmission?: true;
  readonly sessionAdmission?: true;
  readonly exportAcceptance?: true;
  readonly destinationAdmission?: true;
}

type ExportControlObservation = void | { readonly exportControl: unknown };

export interface DirectV2TransferConnectionPorts extends DirectV2PartitionPorts, DirectV2CompletionPorts {
  /** Native may report idle when it can retry a read without losing bytes. Undefined is transport EOF. */
  receive(): Promise<DirectV2AuthenticatedFrame | { readonly kind: 'idle' } | undefined>;
  send(ownedControl: Uint8Array): Promise<void>;
  cancellationRequested(): Promise<boolean>;
  cancelAcknowledged(ownedControl: Uint8Array): Promise<DirectV2TerminalObservation>;
  recordProgress(ownedProgress: Uint8Array): Promise<ExportControlObservation>;
  acceptExport(ownedAcceptance: Uint8Array): Promise<void>;
  readExportAcceptance?(ownedAcceptance: Uint8Array): Promise<unknown>;
  recordRejection(ownedRejection: Uint8Array): Promise<ExportControlObservation>;
  admitSession(ownedSession: Uint8Array, checkAdmission?: true): Promise<true | void>;
  readGeneratedPathPage(offset: number): Promise<unknown>;
  storeManifest(ownedManifest: Uint8Array, checkAdmission?: true, destinationBinding?: string): Promise<void>;
  readFinalizationInventoryPage?(offset: number): Promise<unknown>;
}

export class DirectV2TransferConnectionUnavailable extends Error {
  constructor() {
    super('Private Direct v2 transfer connection is unavailable.');
    this.name = 'DirectV2TransferConnectionUnavailable';
  }
}

/** Dispatches a native-approved request over an authenticated connection. Native code owns admission and deadlines. */
export async function receiveDirectV2TransferConnection(
  canonicalRequest: Uint8Array,
  ports: DirectV2TransferConnectionPorts,
  awaitingPeerConfirmation = false,
): Promise<'confirmed' | 'disconnected' | 'cancelled' | 'rejected'> {
  let completion: Awaited<ReturnType<typeof createDirectV2CompletionReceiver>> | undefined;
  let partition: DirectV2PartitionReceiver | undefined;
  let finalized = awaitingPeerConfirmation;
  let finalizedHere = false;
  let cancellationSent = false;
  let accepted = false;
  let previousAcceptance: { bytes: Uint8Array; nanos: number } | undefined;
  let generatedPaths: GeneratedFilePaths | undefined;
  let generatedPathPages = false;
  const maximumBytes = 2 * 1024 * 1024;
  const yieldToHost = () => ports.yieldToHost();
  try {
    if (canonicalRequest.length > maximumBytes) throw new DirectV2TransferConnectionUnavailable();
    const requestBody = new Uint8Array(canonicalRequest);
    const request = await encodeDirectV2ExportRequest(requestBody, bytes => ports.sha256(bytes), yieldToHost);
    const parsedRequest = await losslessJson.parse(request.envelope, { maximumBytes, yieldToHost });
    const requestPayload = parsedRequest.ok ? fields(parsedRequest.value)?.get('payload') : undefined;
    const admittedRequest = requestPayload && fields(requestPayload);
    const admittedJobId = label(admittedRequest, 'job_id');
    const destination = admittedRequest?.get('destination');
    const boundDestination = label(destination && fields(destination), 'binding_sha256');
    if (!admittedJobId) throw new DirectV2TransferConnectionUnavailable();
    await ports.send(request.envelope);
    for (;;) {
      if (!cancellationSent && await ports.cancellationRequested()) {
        const cancel = encodeUtf8(`{"payload":{"job_id":"${admittedJobId}"},"protocol_version":2,"type":"cancel"}`)!;
        await ports.send(cancel);
        cancellationSent = true;
      }
      const frame = await ports.receive();
      if (!frame) return 'disconnected';
      if (frame.kind === 'idle') continue;
      if (frame.kind === 'chunk' && partition) {
        await ports.send(await partition.chunk(frame.bytes));
        continue;
      }
      if (frame.kind !== 'control') throw new DirectV2TransferConnectionUnavailable();
      const bytes = await canonicalizeDirectV2SourceTransferControl(frame.bytes, yieldToHost);
      const parsed = await losslessJson.parse(bytes, { maximumBytes, yieldToHost });
      const envelope = parsed.ok ? fields(parsed.value) : undefined;
      const kind = label(envelope, 'type');
      const value = envelope?.get('payload');
      const payload = value && fields(value);
      const jobId = label(payload, 'job_id');
      if (frame.destinationAdmission && !boundDestination) throw new DirectV2TransferConnectionUnavailable();
      const destinationBinding = frame.destinationAdmission ? boundDestination : undefined;
      if (kind === 'ping') {
        await ports.send(encodeUtf8('{"payload":{},"protocol_version":2,"type":"pong"}')!);
      } else if (kind === 'export_accepted' && jobId === admittedJobId &&
          label(payload, 'request_fingerprint') === request.fingerprint) {
        if (frame.exportAcceptance) {
          const facts = await ports.readExportAcceptance?.(bytes);
          const nanos = admitDirectV2ExportAcceptance(admittedRequest, payload, facts);
          const previous = previousAcceptance;
          if (nanos === undefined || (previous &&
              (previous.nanos !== nanos || previous.bytes.length !== bytes.length ||
              !bytes.every((byte, index) => byte === previous.bytes[index])))) {
            throw new DirectV2TransferConnectionUnavailable();
          }
          previousAcceptance = { bytes, nanos };
        }
        await ports.acceptExport(bytes);
        accepted = true;
      } else if (kind === 'export_rejected' && !finalized && (jobId === undefined || jobId === admittedJobId)) {
        const observed = await ports.recordRejection(bytes);
        if (observed !== undefined && !matchesDirectV2ExportControl(kind, admittedJobId, payload, observed.exportControl)) {
          throw new DirectV2TransferConnectionUnavailable();
        }
        return label(payload, 'code') === 'cancelled' ? 'cancelled' : 'rejected';
      } else if (kind === 'export_progress' && jobId === admittedJobId) {
        const observed = await ports.recordProgress(bytes);
        if (observed !== undefined && !matchesDirectV2ExportControl(kind, admittedJobId, payload, observed.exportControl)) {
          throw new DirectV2TransferConnectionUnavailable();
        }
      } else if (kind === 'cancel_acknowledged' && cancellationSent && label(payload, 'job_id') === admittedJobId) {
        const observed = await ports.cancelAcknowledged(bytes);
        if (observed !== undefined && !matchesDirectV2TerminalOutcome('cancelled', admittedJobId, observed.exportTerminal)) {
          throw new DirectV2TransferConnectionUnavailable();
        }
        return 'cancelled';
      } else if (kind === 'transfer_session' && accepted && !completion && jobId === admittedJobId) {
        completion = await createDirectV2CompletionReceiver(bytes, ports);
        generatedPathPages = await ports.admitSession(bytes, frame.sessionAdmission) === true;
      } else if (kind === 'artifact_manifest' && completion && !partition) {
        if (label(payload, 'kind') === 'generated_file') {
          if (!generatedPaths) {
            const { GeneratedFilePaths } = await import('../operations/internal/generated-file-path.js');
            generatedPaths = new GeneratedFilePaths();
            if (generatedPathPages) {
              await loadRetainedGeneratedPaths(generatedPaths, ports);
            }
          }
          const id = label(payload, 'artifact_id');
          const path = label(payload, 'relative_path');
          if (!id || path === undefined || !generatedPaths.admit(id, path)) {
            throw new DirectV2TransferConnectionUnavailable();
          }
        }
        await ports.storeManifest(bytes, frame.manifestAdmission, destinationBinding);
      } else if (kind === 'transfer_open' && completion && !partition) {
        let replay = false;
        partition = createDirectV2PartitionReceiver({
          yieldToHost,
          sha256: payload => ports.sha256(payload),
          async prepare(open) {
            const disposition = await ports.prepare(open);
            replay = disposition === 'already_committed';
            if (finalized && !replay) throw new DirectV2TransferConnectionUnavailable();
            return disposition;
          },
          append: chunk => ports.append(chunk),
          commit: complete => ports.commit(complete),
        });
        await ports.send(await partition.open(bytes));
        if (replay) {
          partition.close();
          partition = undefined;
        }
      } else if (kind === 'transfer_partition_complete' && partition) {
        await ports.send(await partition.complete(bytes));
        partition.close();
        partition = undefined;
      } else if (kind === 'transfer_finalize' && completion && !partition) {
        if (frame.generatedCommitInventory && (!frame.finalizationInventory || !destinationBinding)) {
          throw new DirectV2TransferConnectionUnavailable();
        }
        const admit = frame.finalizationInventory
          ? async (finalize: DirectV2Finalize) => {
              const artifacts = await readAdmittedDirectV2FinalizationArtifacts(
                finalize, requestBody,
                offset => ports.readFinalizationInventoryPage?.(offset) ?? Promise.resolve(undefined),
                payload => ports.sha256(payload),
              );
              return artifacts && { artifacts, requireGeneratedCommits: frame.generatedCommitInventory === true };
            }
          : undefined;
        await ports.send(await completion.finalize(bytes, admit, destinationBinding));
        finalized = true;
        finalizedHere = true;
      } else if (kind === 'completion_confirmed' && finalized && jobId === admittedJobId) {
        if (finalizedHere && completion) {
          await completion.confirm(bytes);
        } else {
          const observed = await ports.confirm(bytes);
          if (observed !== undefined && !matchesDirectV2TerminalOutcome('confirmed', admittedJobId, observed.exportTerminal)) {
            throw new DirectV2TransferConnectionUnavailable();
          }
        }
        return 'confirmed';
      } else {
        throw new DirectV2TransferConnectionUnavailable();
      }
    }
  } catch {
    throw new DirectV2TransferConnectionUnavailable();
  } finally {
    partition?.close();
    completion?.close();
  }
}

async function loadRetainedGeneratedPaths(paths: GeneratedFilePaths, ports: DirectV2TransferConnectionPorts): Promise<void> {
  const pageSize = 32;
  const limit = 4096;
  const ids = new Set<string>();
  for (let offset = 0; offset <= limit; offset += pageSize) {
    const page = await ports.readGeneratedPathPage(offset);
    if (!Array.isArray(page) || page.length > pageSize || offset + page.length > limit) {
      throw new DirectV2TransferConnectionUnavailable();
    }
    for (const row of page) {
      if (!Array.isArray(row) || row.length !== 2 ||
          typeof row[0] !== 'string' || !identifier({ kind: 'string', value: row[0] }) ||
          typeof row[1] !== 'string' || ids.has(row[0]) || !paths.admit(row[0], row[1])) {
        throw new DirectV2TransferConnectionUnavailable();
      }
      ids.add(row[0]);
    }
    if (page.length < pageSize) return;
    await ports.yieldToHost();
  }
}
