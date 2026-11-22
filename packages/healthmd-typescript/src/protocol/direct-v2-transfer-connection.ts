import { losslessJson } from '../encoding/json.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { createDirectV2CompletionReceiver, type DirectV2CompletionPorts } from './direct-v2-completion-receiver.js';
import { fields, identifier, label } from './direct-v2-json-shape.js';
import { createDirectV2PartitionReceiver, type DirectV2PartitionPorts, type DirectV2PartitionReceiver } from './direct-v2-partition-receiver.js';
import { canonicalizeDirectV2SourceTransferControl } from './direct-v2-transfer-source.js';

export interface DirectV2AuthenticatedFrame {
  readonly kind: 'control' | 'chunk';
  readonly bytes: Uint8Array;
}

export interface DirectV2TransferConnectionPorts extends DirectV2PartitionPorts, DirectV2CompletionPorts {
  /** Native may report idle when it can retry a read without losing bytes. Undefined is transport EOF. */
  receive(): Promise<DirectV2AuthenticatedFrame | { readonly kind: 'idle' } | undefined>;
  send(ownedControl: Uint8Array): Promise<void>;
  cancellationRequested(): Promise<boolean>;
  cancelAcknowledged(ownedControl: Uint8Array): Promise<void>;
  recordProgress(ownedProgress: Uint8Array): Promise<void>;
  admitSession(ownedSession: Uint8Array): Promise<void>;
  storeManifest(ownedManifest: Uint8Array): Promise<void>;
}

export class DirectV2TransferConnectionUnavailable extends Error {
  constructor() {
    super('Private Direct v2 transfer connection is unavailable.');
    this.name = 'DirectV2TransferConnectionUnavailable';
  }
}

/** Runs the transfer phase after native export admission. Native code owns deadlines and the durable receiver. */
export async function receiveDirectV2TransferConnection(
  admittedJobId: string,
  ports: DirectV2TransferConnectionPorts,
): Promise<'confirmed' | 'disconnected' | 'cancelled'> {
  let completion: Awaited<ReturnType<typeof createDirectV2CompletionReceiver>> | undefined;
  let partition: DirectV2PartitionReceiver | undefined;
  let finalized = false;
  let cancellationSent = false;
  const maximumBytes = 2 * 1024 * 1024;
  const yieldToHost = () => ports.yieldToHost();
  try {
    if (!identifier({ kind: 'string', value: admittedJobId })) throw new DirectV2TransferConnectionUnavailable();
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
      if (kind === 'export_progress' && label(payload, 'job_id') === admittedJobId) {
        await ports.recordProgress(bytes);
      } else if (kind === 'cancel_acknowledged' && cancellationSent && label(payload, 'job_id') === admittedJobId) {
        await ports.cancelAcknowledged(bytes);
        return 'cancelled';
      } else if (kind === 'transfer_session' && !completion && label(payload, 'job_id') === admittedJobId) {
        completion = await createDirectV2CompletionReceiver(bytes, ports);
        await ports.admitSession(bytes);
      } else if (kind === 'artifact_manifest' && completion && !partition && !finalized) {
        await ports.storeManifest(bytes);
      } else if (kind === 'transfer_open' && completion && !partition && !finalized) {
        let replay = false;
        partition = createDirectV2PartitionReceiver({
          yieldToHost,
          sha256: payload => ports.sha256(payload),
          async prepare(open) {
            const disposition = await ports.prepare(open);
            replay = disposition === 'already_committed';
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
      } else if (kind === 'transfer_finalize' && completion && !partition && !finalized) {
        await ports.send(await completion.finalize(bytes));
        finalized = true;
      } else if (kind === 'completion_confirmed' && completion && finalized) {
        await completion.confirm(bytes);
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
