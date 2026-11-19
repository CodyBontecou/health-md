import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';

export class DirectV2SourceHelloUnsupported extends Error {
  constructor() {
    super('Private Direct v2 source hello is unavailable.');
    this.name = 'DirectV2SourceHelloUnsupported';
  }
}

function unsupported(): never {
  throw new DirectV2SourceHelloUnsupported();
}

/** Copy only own data fields, never invoking accessors or retaining native objects. */
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return unsupported();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return unsupported();
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) return unsupported();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return unsupported();
    result[key] = descriptor.value;
  }
  return result;
}

function list(value: unknown, size: number): unknown[] {
  if (!Array.isArray(value)) return unsupported();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Array.prototype) return unsupported();
  const length = Object.getOwnPropertyDescriptor(value, 'length');
  if (!length || !Object.hasOwn(length, 'value') || length.value !== size) return unsupported();
  const keys = Reflect.ownKeys(value);
  if (keys.length !== size + 1 || keys.some(key => key !== 'length' &&
      (typeof key !== 'string' || !Array.from({ length: size }, (_, index) => String(index)).includes(key)))) return unsupported();
  const result: unknown[] = [];
  for (let index = 0; index < size; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return unsupported();
    result.push(descriptor.value);
  }
  return result;
}

const string = (value: string): JsonValue => ({ kind: 'string', value });
const number = (lexeme: string): JsonValue => ({ kind: 'number', lexeme });
const object = (entries: readonly (readonly [string, JsonValue])[]): JsonValue => ({
  kind: 'object', entries: entries.map(([key, value]) => ({ key, value })),
});

function exact(value: unknown, expected: string): string {
  return value === expected ? expected : unsupported();
}

function metadata(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > maximum || /[^\x20-\x7e]/.test(value) || !/[\x21-\x7e]/.test(value)) return unsupported();
  return value;
}

function orderedStrings(value: unknown, expected: readonly string[]): JsonValue {
  return { kind: 'array', items: list(value, expected.length).map((item, index) => string(exact(item, expected[index]!))) };
}

function capability(value: unknown, product: string, schemaId: string, formats: readonly string[], providers: readonly string[], policies: readonly string[]): JsonValue {
  const entry = record(value, ['product_id', 'artifact_schema', 'formats', 'providers', 'settings_policies', 'supports_resume']);
  const schema = record(entry.artifact_schema, ['id', 'major']);
  if (entry.supports_resume !== true) return unsupported();
  return object([
    ['product_id', string(exact(entry.product_id, product))],
    ['artifact_schema', object([['id', string(exact(schema.id, schemaId))], ['major', number(exact(schema.major, '1'))]])],
    ['formats', orderedStrings(entry.formats, formats)],
    ['providers', orderedStrings(entry.providers, providers)],
    ['settings_policies', orderedStrings(entry.settings_policies, policies)],
    ['supports_resume', { kind: 'boolean', value: true }],
  ]);
}

function envelope(input: unknown): JsonValue {
  const payload = record(input, ['source', 'products', 'limits']);
  const source = record(payload.source, ['installation_id', 'platform', 'display_name', 'app_version']);
  const id = source.installation_id;
  if (typeof id !== 'string' || id.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ||
      id === '00000000-0000-0000-0000-000000000000') return unsupported();
  const products = list(payload.products, 2);
  const limits = record(payload.limits, ['maximum_control_bytes', 'maximum_chunk_bytes', 'preferred_partition_bytes']);
  return object([
    ['protocol_version', number('2')],
    ['type', string('source_hello')],
    ['payload', object([
      ['source', object([
        ['installation_id', string(id)], ['platform', string(exact(source.platform, 'android'))],
        ['display_name', string(metadata(source.display_name, 128))], ['app_version', string(metadata(source.app_version, 64))],
      ])],
      ['products', { kind: 'array', items: [
        capability(products[0], 'android_provider_native_snapshot_v1', 'healthmd.raw-snapshot', ['json', 'ndjson'], ['health_connect'], []),
        capability(products[1], 'generated_files_v1', 'healthmd.generated-files', ['markdown', 'json', 'csv', 'obsidian_bases'], [], ['saved_device_settings', 'profile']),
      ] }],
      ['limits', object([
        ['maximum_control_bytes', number(exact(limits.maximum_control_bytes, '262144'))],
        ['maximum_chunk_bytes', number(exact(limits.maximum_chunk_bytes, '524288'))],
        ['preferred_partition_bytes', number(exact(limits.preferred_partition_bytes, '50331648'))],
      ])],
    ])],
  ]);
}

/** Private current-capability encoder. Native owns identity, fallback and capability selection. */
export async function encodeDirectV2SourceHello(input: unknown): Promise<Uint8Array> {
  let value: JsonValue;
  try {
    value = envelope(input);
  } catch {
    // Proxy/reflection failures and malformed closed DTOs carry no diagnostic text.
    return unsupported();
  }
  const output = new Uint8Array(2_048);
  let size = 0;
  await losslessJson.writeCanonical(value, {
    async write(bytes) {
      if (size + bytes.length > output.length) return unsupported();
      output.set(bytes, size);
      size += bytes.length;
    },
  }, async () => {});
  return output.slice(0, size);
}
