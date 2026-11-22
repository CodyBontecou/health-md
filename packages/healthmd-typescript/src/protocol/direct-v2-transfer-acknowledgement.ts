import type { JsonValue } from '../encoding/types.js';
import { boolean, fields, identifier, matches, oneOf, text } from './direct-v2-json-shape.js';
import { canonicalizeDirectV2TransferEnvelope, count, digest, integer } from './direct-v2-transfer-envelope.js';

const sequence = integer(2_147_483_647n);
const session = { job_id: identifier, session_id: identifier };
const partition = { ...session, partition_index: count, partition_sha256: digest };
const message = { message: text };

export class DirectV2TransferAcknowledgementUnsupported extends Error {
  constructor() {
    super('Private Direct v2 transfer acknowledgement is unavailable.');
    this.name = 'DirectV2TransferAcknowledgementUnsupported';
  }
}

function validPayload(kind: string | undefined, value: JsonValue): boolean {
  const payload = fields(value);
  switch (kind) {
    case 'transfer_disposition':
      return matches(payload, { ...partition, disposition: oneOf('needed', 'already_committed', 'rejected') }, message);
    case 'transfer_chunk_acknowledgement':
      return matches(payload, { transfer_id: identifier, sequence, accepted: boolean, sha256: digest }, message);
    case 'transfer_partition_acknowledgement':
      return matches(payload, { ...partition, transfer_id: identifier, accepted: boolean }, message);
    case 'transfer_final_acknowledgement':
      return matches(payload, {
        ...session, accepted: boolean, total_partitions: count, total_bytes: count,
      }, { ...message, final_partition_sha256: digest, response_byte_count: count, response_sha256: digest });
    default:
      return false;
  }
}

/** Canonicalizes only CLI-to-Android transfer control metadata. The native receiver owns all decisions. */
export function canonicalizeDirectV2TransferAcknowledgement(
  input: Uint8Array,
  yieldToHost: () => Promise<void>,
): Promise<Uint8Array> {
  return canonicalizeDirectV2TransferEnvelope(input, yieldToHost, validPayload,
    () => new DirectV2TransferAcknowledgementUnsupported());
}
