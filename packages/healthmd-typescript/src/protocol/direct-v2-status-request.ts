import { parseAgentDataStoredInstant } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';

const wholeUtcSecond = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-5][0-9]Z$/;
const statusRequestBytes = 96;

export class DirectV2StatusRequestUnsupported extends Error {
  constructor() {
    super('Private Direct v2 status request is unavailable.');
    this.name = 'DirectV2StatusRequestUnsupported';
  }
}

/** Encodes the instant supplied by the native clock for this closed status request. */
export async function encodeDirectV2StatusRequest(requestedAtUtcSeconds: unknown): Promise<Uint8Array> {
  if (
    typeof requestedAtUtcSeconds !== 'string' ||
    requestedAtUtcSeconds.length !== 20 ||
    requestedAtUtcSeconds.startsWith('0000') ||
    !wholeUtcSecond.test(requestedAtUtcSeconds) ||
    !parseAgentDataStoredInstant(requestedAtUtcSeconds)
  ) {
    throw new DirectV2StatusRequestUnsupported();
  }

  const envelope: JsonValue = {
    kind: 'object',
    entries: [
      { key: 'protocol_version', value: { kind: 'number', lexeme: '2' } },
      { key: 'type', value: { kind: 'string', value: 'status_request' } },
      {
        key: 'payload',
        value: {
          kind: 'object',
          entries: [{ key: 'requested_at', value: { kind: 'string', value: requestedAtUtcSeconds } }],
        },
      },
    ],
  };
  const output = new Uint8Array(statusRequestBytes);
  let size = 0;
  await losslessJson.writeCanonical(envelope, {
    async write(bytes) {
      output.set(bytes, size);
      size += bytes.length;
    },
  }, async () => {});
  if (size !== output.length) throw new DirectV2StatusRequestUnsupported();
  return output;
}
