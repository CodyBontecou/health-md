import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { boolean, fields, identifier, label, matches, oneOf, text, type Check } from './direct-v2-json-shape.js';

const maximumBytes = 2 * 1024 * 1024;
const integer = (maximum: bigint): Check => value => {
  if (value.kind !== 'number' || !/^(0|[1-9]\d*)$/.test(value.lexeme)) return false;
  const parsed = exactScalars.parseU64(value.lexeme);
  return parsed !== undefined && parsed <= maximum;
};
// Android reads these fields as signed Kotlin Long and Int.
const count = integer(9_223_372_036_854_775_807n);
const sequence = integer(2_147_483_647n);
const digest: Check = value => value.kind === 'string' && value.value.length === 64 && /^[0-9a-f]+$/.test(value.value);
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
export async function canonicalizeDirectV2TransferAcknowledgement(
  input: Uint8Array,
  yieldToHost: () => Promise<void>,
): Promise<Uint8Array> {
  if (input.length === 0 || input.length > maximumBytes) throw new DirectV2TransferAcknowledgementUnsupported();
  const yieldSafely = async () => {
    try {
      await yieldToHost();
    } catch {
      throw new DirectV2TransferAcknowledgementUnsupported();
    }
  };
  const parsed = await losslessJson.parse(new Uint8Array(input), { maximumBytes, yieldToHost: yieldSafely });
  const envelope = parsed.ok ? fields(parsed.value) : undefined;
  if (!parsed.ok || !matches(envelope, {
    protocol_version: value => value.kind === 'number' && value.lexeme === '2',
    type: text,
    payload: value => validPayload(label(envelope, 'type'), value),
  })) {
    throw new DirectV2TransferAcknowledgementUnsupported();
  }

  // Compact canonical output for these shapes never exceeds the input: only integer tokens,
  // fixed ASCII keys, strings, and booleans are admitted.
  const output = new Uint8Array(input.length);
  let size = 0;
  await losslessJson.writeCanonical(parsed.value, {
    async write(bytes) {
      if (size + bytes.length > output.length) throw new DirectV2TransferAcknowledgementUnsupported();
      output.set(bytes, size);
      size += bytes.length;
    },
  }, yieldSafely);
  return output.slice(0, size);
}
