import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { fields, label, matches, text, type Check } from './direct-v2-json-shape.js';

const maximumBytes = 2 * 1024 * 1024;
export const integer = (maximum: bigint): Check => value => {
  if (value.kind !== 'number' || !/^(0|[1-9]\d*)$/.test(value.lexeme)) return false;
  const parsed = exactScalars.parseU64(value.lexeme);
  return parsed !== undefined && parsed <= maximum;
};
// Android reads these fields as signed Kotlin Long and Int.
export const count = integer(9_223_372_036_854_775_807n);
export const digest: Check = value => value.kind === 'string' && value.value.length === 64 && /^[0-9a-f]+$/.test(value.value);

export async function canonicalizeDirectV2TransferEnvelope(
  input: Uint8Array,
  yieldToHost: () => Promise<void>,
  validPayload: (kind: string | undefined, payload: JsonValue) => boolean,
  unavailable: () => Error,
): Promise<Uint8Array> {
  if (input.length === 0 || input.length > maximumBytes) throw unavailable();
  const yieldSafely = async () => {
    try {
      await yieldToHost();
    } catch {
      throw unavailable();
    }
  };
  const parsed = await losslessJson.parse(new Uint8Array(input), { maximumBytes, yieldToHost: yieldSafely });
  const envelope = parsed.ok ? fields(parsed.value) : undefined;
  if (!parsed.ok || !matches(envelope, {
    protocol_version: value => value.kind === 'number' && value.lexeme === '2',
    type: text,
    payload: value => validPayload(label(envelope, 'type'), value),
  })) {
    throw unavailable();
  }

  // Compact canonical output for these shapes never exceeds the input: only integer tokens,
  // fixed ASCII keys, strings, and booleans are admitted.
  const output = new Uint8Array(input.length);
  let size = 0;
  await losslessJson.writeCanonical(parsed.value, {
    async write(bytes) {
      if (size + bytes.length > output.length) throw unavailable();
      output.set(bytes, size);
      size += bytes.length;
    },
  }, yieldSafely);
  return output.slice(0, size);
}
