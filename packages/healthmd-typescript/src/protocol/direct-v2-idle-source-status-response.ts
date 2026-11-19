import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';

export class DirectV2IdleSourceStatusResponseUnsupported extends Error {
  constructor() {
    super('Private Direct v2 idle source status response is unavailable.');
    this.name = 'DirectV2IdleSourceStatusResponseUnsupported';
  }
}

const string = (value: string): JsonValue => ({ kind: 'string', value });
const object = (entries: readonly (readonly [string, JsonValue])[]): JsonValue => ({
  kind: 'object', entries: entries.map(([key, value]) => ({ key, value })),
});

const syntheticAndroidSource = object([
  ['installation_id', string('11111111-2222-4333-8444-555555555555')],
  ['platform', string('android')],
  ['display_name', string('Android')],
  ['app_version', string('3.5.2')],
]);
const availableProducts: JsonValue = {
  kind: 'array',
  items: [string('android_provider_native_snapshot_v1'), string('generated_files_v1')],
};

/** Encodes the fixed idle synthetic Android context using the native protected-data state. */
export async function encodeDirectV2IdleSourceStatusResponse(protectedDataAvailable: unknown): Promise<Uint8Array> {
  if (arguments.length !== 1 || typeof protectedDataAvailable !== 'boolean') {
    throw new DirectV2IdleSourceStatusResponseUnsupported();
  }

  const envelope = object([
    ['protocol_version', { kind: 'number', lexeme: '2' }],
    ['type', string('status_response')],
    ['payload', object([
      ['source', syntheticAndroidSource],
      ['app_active', { kind: 'boolean', value: true }],
      ['protected_data_available', { kind: 'boolean', value: protectedDataAvailable }],
      ['export_in_progress', { kind: 'boolean', value: false }],
      ['available_products', availableProducts],
    ])],
  ]);
  const output = new Uint8Array(protectedDataAvailable ? 354 : 355);
  let size = 0;
  await losslessJson.writeCanonical(envelope, {
    async write(bytes) {
      if (size + bytes.length > output.length) throw new DirectV2IdleSourceStatusResponseUnsupported();
      output.set(bytes, size);
      size += bytes.length;
    },
  }, async () => {});
  if (size !== output.length) throw new DirectV2IdleSourceStatusResponseUnsupported();
  return output;
}
