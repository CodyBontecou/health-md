import { parseAgentDataStoredInstant } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';

const maximumEnvelopeBytes = 2 * 1024 * 1024;
const envelopePrefix = encodeUtf8('{"payload":')!;
const envelopeSuffix = encodeUtf8(',"protocol_version":2,"type":"export_request"}')!;
const maximumPayloadBytes = maximumEnvelopeBytes - envelopePrefix.length - envelopeSuffix.length;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const utcSecond = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-6]\dZ$/;

export class DirectV2ExportRequestUnsupported extends Error {
  constructor() {
    super('Private Direct v2 export request is unavailable.');
    this.name = 'DirectV2ExportRequestUnsupported';
  }
}

type Fields = ReadonlyMap<string, JsonValue>;
type Check = (value: JsonValue) => boolean;
type Shape = Readonly<Record<string, Check>>;

function fields(value: JsonValue): Fields | undefined {
  if (value.kind !== 'object') return undefined;
  const entries = new Map(value.entries.map(({ key, value }) => [key, value]));
  return entries.size === value.entries.length ? entries : undefined;
}

function matches(entries: Fields | undefined, required: Shape, optional: Shape = {}): boolean {
  if (!entries) return false;
  for (const [key, value] of entries) {
    const check = Object.hasOwn(required, key) ? required[key] :
      Object.hasOwn(optional, key) ? optional[key] : undefined;
    if (!check?.(value)) return false;
  }
  return Object.keys(required).every(key => entries.has(key));
}

const text: Check = value => value.kind === 'string';
const textArray: Check = value => value.kind === 'array' && value.items.every(text);
const identifier: Check = value => value.kind === 'string' && value.value.length === 36 && uuid.test(value.value);
const timestamp: Check = value => value.kind === 'string' && value.value.length === 20 &&
  utcSecond.test(value.value) && parseAgentDataStoredInstant(value.value) !== undefined;
const oneOf = (...options: string[]): Check => value => value.kind === 'string' && options.includes(value.value);
const boolean: Check = value => value.kind === 'boolean';
const label = (entries: Fields | undefined, key: string): string | undefined => {
  const field = entries?.get(key);
  return field?.kind === 'string' ? field.value : undefined;
};

function dateSelection(value: JsonValue): boolean {
  const entries = fields(value);
  return label(entries, 'type') === 'exact'
    ? matches(entries, { type: text, start_date: text, end_date: text })
    : matches(entries, { type: oneOf('all_available') });
}

function rawScope(value: JsonValue): boolean {
  const entries = fields(value);
  return label(entries, 'type') === 'selected_record_types'
    ? matches(entries, { type: text, selected_metric_ids: textArray })
    : matches(entries, { type: oneOf('all_authorized_supported_data') });
}

function product(value: JsonValue): boolean {
  const entries = fields(value);
  switch (label(entries, 'product_id')) {
    case 'android_provider_native_snapshot_v1':
      return matches(entries, {
        product_id: text, provider_id: text, format: oneOf('json', 'ndjson'),
        scope: rawScope, include_exercise_routes: boolean,
      });
    case 'generated_files_v1':
      return matches(entries, {
        product_id: text, settings_policy: oneOf('requested_scope', 'saved_device_settings', 'profile'),
      }, { profile_reference: value => matches(fields(value), { profile_id: text }, { name: text }) });
    case 'android_daily_records_v1':
      return matches(entries, { product_id: text, metric_ids: textArray, field_pointers: textArray });
    default:
      return false;
  }
}

/**
 * Prepares the v2 envelope and fingerprint from an immutable canonical request payload.
 * The authenticated native owner still decides whether the request may run.
 */
export async function encodeDirectV2ExportRequest(
  input: Uint8Array,
  sha256: (ownedPayload: Uint8Array) => Promise<string>,
  yieldToHost: () => Promise<void>,
): Promise<{ envelope: Uint8Array; fingerprint: string }> {
  if (input.length === 0 || input.length > maximumPayloadBytes) throw new DirectV2ExportRequestUnsupported();
  const payload = new Uint8Array(input);
  const yieldSafely = async () => {
    try {
      await yieldToHost();
    } catch {
      throw new DirectV2ExportRequestUnsupported();
    }
  };
  const parsed = await losslessJson.parse(payload, { maximumBytes: maximumPayloadBytes, yieldToHost: yieldSafely });
  if (!parsed.ok || !matches(fields(parsed.value), {
    job_id: identifier, created_at: timestamp, expires_at: timestamp,
    source_installation_id: identifier, date_selection: dateSelection, product,
  }, { destination: value => matches(fields(value), { binding_sha256: text, display_name: text }) })) {
    throw new DirectV2ExportRequestUnsupported();
  }
  let offset = 0;
  await losslessJson.writeCanonical(parsed.value, {
    async write(bytes) {
      if (!bytes.every((byte, index) => byte === payload[offset + index])) {
        throw new DirectV2ExportRequestUnsupported();
      }
      offset += bytes.length;
    },
  }, yieldSafely);
  if (offset !== payload.length) throw new DirectV2ExportRequestUnsupported();

  const envelope = new Uint8Array(envelopePrefix.length + payload.length + envelopeSuffix.length);
  envelope.set(envelopePrefix);
  envelope.set(payload, envelopePrefix.length);
  envelope.set(envelopeSuffix, envelopePrefix.length + payload.length);
  let fingerprint: string;
  try {
    fingerprint = await sha256(payload);
  } catch {
    throw new DirectV2ExportRequestUnsupported();
  }
  if (typeof fingerprint !== 'string' || fingerprint.length !== 64 || !/^[0-9a-f]+$/.test(fingerprint)) {
    throw new DirectV2ExportRequestUnsupported();
  }
  return { envelope, fingerprint };
}
