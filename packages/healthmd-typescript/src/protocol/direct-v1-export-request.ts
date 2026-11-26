import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { boolean, fields, matches, oneOf, text, textArray, timestamp } from './direct-v2-json-shape.js';

const maximumControlBytes = 2 * 1024 * 1024;
const prefix = encodeUtf8('{"exportRequest":{"_0":')!;
const suffix = encodeUtf8('}}')!;
const maximumBodyBytes = maximumControlBytes - prefix.length - suffix.length;
const uuid = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

export class DirectV1ExportRequestUnsupported extends Error {
  constructor() {
    super('Private Direct v1 export request is unavailable.');
    this.name = 'DirectV1ExportRequestUnsupported';
  }
}

function dateSelection(value: JsonValue): boolean {
  const selection = fields(value);
  return matches(selection, { exact: value => matches(fields(value), { start: text, end: text }) }) ||
    matches(selection, { allAvailable: value => matches(fields(value), {}) });
}

function exportRequest(value: JsonValue): boolean {
  return matches(fields(value), {
    protocolVersion: value => value.kind === 'number' && value.lexeme === '1',
    jobID: value => value.kind === 'string' && value.value.length === 36 && uuid.test(value.value),
    createdAt: timestamp,
    dateSelection,
    settingsPolicy: oneOf('requested_dates_only', 'current_iphone_settings', 'profile'),
    responseMode: oneOf('raw_json', 'write_files'),
  }, {
    profileReference: value => matches(fields(value), { profileID: text }, { name: text }),
    canonicalSelection: value => matches(fields(value), {
      metricIDs: textArray, categories: textArray, sourceIDs: textArray, objectPaths: textArray,
      fieldPointers: textArray, allMetrics: boolean, detailLevel: oneOf('summary', 'lossless'),
    }),
    rawProfile: oneOf('canonical_source_records_v1', 'health_data_projection'),
    destination: value => matches(fields(value), { rootPath: text }),
  });
}

/** Wrap a canonical v1 body that fits the control limit. Native owns admission and transfer. */
export async function encodeDirectV1ExportRequest(
  input: Uint8Array,
  sha256: (ownedBody: Uint8Array) => Promise<string>,
  yieldToHost: () => Promise<void>,
): Promise<{ envelope: Uint8Array; fingerprint: string }> {
  if (input.length === 0 || input.length > maximumBodyBytes) throw new DirectV1ExportRequestUnsupported();
  const body = new Uint8Array(input);
  try {
    const parsed = await losslessJson.parse(body, { maximumBytes: maximumBodyBytes, yieldToHost });
    if (!parsed.ok || !exportRequest(parsed.value)) throw new DirectV1ExportRequestUnsupported();

    let offset = 0;
    await losslessJson.writeCanonical(parsed.value, {
      async write(bytes) {
        if (!bytes.every((byte, index) => byte === body[offset + index])) {
          throw new DirectV1ExportRequestUnsupported();
        }
        offset += bytes.length;
      },
    }, yieldToHost);
    if (offset !== body.length) throw new DirectV1ExportRequestUnsupported();

    const envelope = new Uint8Array(prefix.length + body.length + suffix.length);
    envelope.set(prefix);
    envelope.set(body, prefix.length);
    envelope.set(suffix, prefix.length + body.length);
    const fingerprint = await sha256(body);
    if (typeof fingerprint !== 'string' || fingerprint.length !== 64 || !/^[0-9a-f]+$/.test(fingerprint)) {
      throw new DirectV1ExportRequestUnsupported();
    }
    return { envelope, fingerprint };
  } catch {
    throw new DirectV1ExportRequestUnsupported();
  }
}
