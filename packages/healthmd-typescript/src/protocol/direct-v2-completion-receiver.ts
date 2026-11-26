import { losslessJson } from '../encoding/json.js';
import { matchesDirectV2TerminalOutcome, type DirectV2ReceiptBinding, type DirectV2TerminalObservation } from './direct-v2-export-control.js';
import { fields, label, type Fields } from './direct-v2-json-shape.js';
import { matchesDirectV2FinalAcknowledgement, projectDirectV2FinalAcknowledgement, type DirectV2Finalize } from './direct-v2-finalization.js';
import { canonicalizeDirectV2TransferAcknowledgement } from './direct-v2-transfer-acknowledgement.js';
import { canonicalizeDirectV2SourceTransferControl } from './direct-v2-transfer-source.js';

interface FinalizationInventory {
  readonly artifacts: ReadonlySet<string>;
  readonly requireGeneratedCommits: boolean;
}

export interface DirectV2CompletionPorts {
  yieldToHost(): Promise<void>;
  /** Native verifies the complete journal and publishes the durable response before resolving. */
  finalize(ownedRequest: Uint8Array, destinationBinding?: string, inventory?: FinalizationInventory): Promise<Uint8Array | {
    readonly acknowledgement: Uint8Array;
    readonly publishedFinalization: unknown;
  }>;
  /** Native records peer confirmation and retires its own spool. */
  confirm(ownedConfirmation: Uint8Array): Promise<DirectV2TerminalObservation>;
}

export class DirectV2CompletionUnavailable extends Error {
  constructor() {
    super('Private Direct v2 transfer completion is unavailable.');
    this.name = 'DirectV2CompletionUnavailable';
  }
}

const maximumControlBytes = 4096;
function unavailable(): never {
  throw new DirectV2CompletionUnavailable();
}

function numberToken(payload: Fields, key: string): string | undefined {
  const value = payload.get(key);
  return value?.kind === 'number' ? value.lexeme : undefined;
}

function finalIdentity(payload: Fields) {
  return {
    job: label(payload, 'job_id') ?? unavailable(),
    session: label(payload, 'session_id') ?? unavailable(),
    partitions: numberToken(payload, 'total_partitions') ?? unavailable(),
    bytes: numberToken(payload, 'total_bytes') ?? unavailable(),
    terminalDigest: label(payload, 'final_partition_sha256') ?? null,
  };
}

function matchesPublishedReceipt(request: DirectV2Finalize, acknowledgement: Fields, published: unknown): boolean {
  if (!published || typeof published !== 'object' || Array.isArray(published)) return false;
  const { job, session, responseBytes, responseSha256, skipped } = published as Record<string, unknown>;
  if (job !== request.job || session !== request.session || typeof responseBytes !== 'string' ||
      typeof responseSha256 !== 'string' || typeof skipped !== 'boolean') return false;
  const expected = projectDirectV2FinalAcknowledgement(request, { job, session, responseBytes, responseSha256, skipped });
  return numberToken(acknowledgement, 'response_byte_count') === expected.response_byte_count &&
    label(acknowledgement, 'response_sha256') === expected.response_sha256 &&
    label(acknowledgement, 'message') === expected.message;
}

/** Binds finalization and its replay to the admitted source session. */
export async function createDirectV2CompletionReceiver(admittedSession: Uint8Array, ports: DirectV2CompletionPorts) {
  const yieldToHost = () => ports.yieldToHost();
  async function control(input: Uint8Array, kind: string, source = true) {
    if (input.length > maximumControlBytes) return unavailable();
    const canonicalize = source
      ? canonicalizeDirectV2SourceTransferControl
      : canonicalizeDirectV2TransferAcknowledgement;
    const bytes = await canonicalize(input, yieldToHost);
    const parsed = await losslessJson.parse(bytes, { maximumBytes: maximumControlBytes, yieldToHost });
    const envelope = parsed.ok ? fields(parsed.value) : undefined;
    const value = envelope?.get('payload');
    const payload = value && fields(value);
    if (!payload || label(envelope, 'type') !== kind) return unavailable();
    return { bytes, payload };
  }

  let session: Fields;
  try {
    session = (await control(admittedSession, 'transfer_session')).payload;
  } catch {
    return unavailable();
  }
  const jobId = label(session, 'job_id') ?? unavailable();
  const sessionId = label(session, 'session_id');
  const fingerprint = label(session, 'request_fingerprint') ?? unavailable();
  let phase: 'awaiting_finalize' | 'awaiting_confirmation' | 'completed' = 'awaiting_finalize';
  let publishedReceipt: DirectV2ReceiptBinding | undefined;
  let closed = false;
  let busy = false;

  async function run<T>(operation: () => Promise<T>): Promise<T> {
    if (closed || busy) return unavailable();
    busy = true;
    try {
      const result = await operation();
      if (closed) return unavailable();
      return result;
    } catch {
      closed = true;
      return unavailable();
    } finally {
      busy = false;
    }
  }

  return {
    finalize(input: Uint8Array, admit?: (request: DirectV2Finalize) => Promise<FinalizationInventory | undefined>, destinationBinding?: string): Promise<Uint8Array> {
      return run(async () => {
        if (phase === 'completed') return unavailable();
        const request = await control(input, 'transfer_finalize');
        if (closed || label(request.payload, 'job_id') !== jobId || label(request.payload, 'session_id') !== sessionId ||
            label(request.payload, 'request_fingerprint') !== fingerprint) return unavailable();
        const identity = { ...finalIdentity(request.payload), fingerprint };
        const inventory = await admit?.(identity);
        if ((admit && !inventory) || closed) return unavailable();

        const result = await ports.finalize(request.bytes, destinationBinding, inventory);
        const nativeBytes = result instanceof Uint8Array ? result : result.acknowledgement;
        const acknowledgement = await control(nativeBytes, 'transfer_final_acknowledgement', false);
        const accepted = acknowledgement.payload.get('accepted');
        if (accepted?.kind !== 'boolean' || !accepted.value ||
            !matchesDirectV2FinalAcknowledgement(identity, finalIdentity(acknowledgement.payload)) ||
            (!(result instanceof Uint8Array) &&
              !matchesPublishedReceipt(identity, acknowledgement.payload, result.publishedFinalization))) {
          return unavailable();
        }
        const bytes = numberToken(acknowledgement.payload, 'response_byte_count');
        const sha256 = label(acknowledgement.payload, 'response_sha256');
        publishedReceipt = bytes !== undefined && sha256 !== undefined ? { bytes, sha256 } : undefined;
        phase = 'awaiting_confirmation';
        return acknowledgement.bytes;
      });
    },
    confirm(input: Uint8Array): Promise<void> {
      return run(async () => {
        if (phase !== 'awaiting_confirmation') return unavailable();
        const confirmation = await control(input, 'completion_confirmed');
        if (closed || label(confirmation.payload, 'job_id') !== jobId) return unavailable();
        const observed = await ports.confirm(confirmation.bytes);
        if (observed !== undefined && !matchesDirectV2TerminalOutcome('confirmed', jobId, observed.exportTerminal, publishedReceipt)) {
          return unavailable();
        }
        phase = 'completed';
      });
    },
    close(): void {
      closed = true;
    },
  };
}
