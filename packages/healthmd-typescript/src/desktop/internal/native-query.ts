import { decodeUtf8 } from '../../encoding/utf8.js';
import { losslessJson } from '../../encoding/json.js';
import type { JsonValue } from '../../encoding/types.js';
import { normalizeQueryInvocation } from '../../operations/internal/query-invocation.js';

// Private desktop ownership primitives. Profile adapters sanitize these failures.
const unavailable = (): never => { throw new Error('Private native query boundary unavailable.'); };
const tick = async (): Promise<void> => {};

/** The caller retains its existing profile guard and native capability admission. */
export function nativeQueryRequest(tool: string, argumentsValue: JsonValue): JsonValue {
  const result = normalizeQueryInvocation(tool, argumentsValue);
  return result.ok ? result.invocation.query : unavailable();
}

export function dataFields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return unavailable();
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) return unavailable();
  const copied: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return unavailable();
    copied[key] = descriptor.value;
  }
  return copied;
}

const typedArrayPrototype: object = Object.getPrototypeOf(Uint8Array.prototype);
const byteLengthGetter = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength')!.get!;
const bufferGetter = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')!.get!;
const arrayBufferLengthGetter = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!;

export function ownedBytes(value: unknown, maximum: number): Uint8Array {
  if (!(value instanceof Uint8Array)) return unavailable();
  const length: unknown = Reflect.apply(byteLengthGetter, value, []);
  if (typeof length !== 'number' || length > maximum) return unavailable();
  // The ArrayBuffer intrinsic rejects SharedArrayBuffer; do not snapshot concurrent writers.
  Reflect.apply(arrayBufferLengthGetter, Reflect.apply(bufferGetter, value, []), []);
  const copied = new Uint8Array(length);
  Reflect.apply(Uint8Array.prototype.set, copied, [value]);
  return copied;
}

export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let at = 0; at < left.length; at += 1) if (left[at] !== right[at]) return false;
  return true;
}

/** Decode a page from the native owner and bind it to the exact request bytes. */
export async function readNativeQueryPage(
  raw: unknown, request: Uint8Array, maximumPageBytes: number, allowHistoryDisclosure = false,
): Promise<{ page: JsonValue; historyDisclosure?: string }> {
  const keys = ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8'];
  if (allowHistoryDisclosure && raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'historyDisclosure')) {
    keys.push('historyDisclosure');
  }
  const reply = dataFields(raw, keys);
  if (reply.schema !== 'healthmd.native_validated_query_page' || reply.schemaVersion !== 1 ||
      !sameBytes(ownedBytes(reply.queryJsonUtf8, request.length), request)) return unavailable();

  const response = ownedBytes(reply.responseJsonUtf8, maximumPageBytes);
  const parsed = await losslessJson.parse(response, { maximumBytes: maximumPageBytes, yieldToHost: tick });
  if (!parsed.ok) return unavailable();
  if (Object.hasOwn(reply, 'historyDisclosure')) {
    if (typeof reply.historyDisclosure !== 'string') return unavailable();
    return { page: parsed.value, historyDisclosure: reply.historyDisclosure };
  }
  return { page: parsed.value };
}

/** The single-page scopes use an independently bound native capability and an 8 KiB query limit. */
export function bindScopedQueryPage(capability: unknown, schema: string, maximumPageBytes: number) {
  const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedPage']);
  const queryValidatedPage = native.queryValidatedPage;
  if (!Object.isFrozen(capability) || native.schema !== schema ||
      native.schemaVersion !== 1 || typeof queryValidatedPage !== 'function') return unavailable();
  return async (query: Uint8Array): Promise<JsonValue> => {
    const raw = await Reflect.apply(queryValidatedPage, capability, [ownedBytes(query, 8192)]);
    const { page } = await readNativeQueryPage(raw, query, maximumPageBytes);
    return page;
  };
}

export async function canonical(value: JsonValue, yieldToHost = tick): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  await losslessJson.writeCanonical(value, {
    async write(chunk) { chunks.push(chunk); length += chunk.length; },
  }, yieldToHost);
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  return bytes;
}

/** Insert only Serde pretty whitespace into already canonical, string-escaped scalar tokens. */
export async function prettyNativePage(value: JsonValue): Promise<string> {
  const compact = decodeUtf8(await canonical(value));
  if (compact === undefined) return unavailable();
  let result = '';
  let depth = 0;
  let quoted = false;
  let escaped = false;
  const indent = () => '  '.repeat(depth);
  for (let at = 0; at < compact.length; at += 1) {
    const char = compact[at]!;
    if (quoted) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') {
      quoted = true;
      result += char;
    } else if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']';
      result += char;
      if (compact[at + 1] === close) { result += close; at += 1; }
      else { depth += 1; result += '\n' + indent(); }
    } else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth < 0) return unavailable();
      result += '\n' + indent() + char;
    } else if (char === ',') result += ',\n' + indent();
    else if (char === ':') result += ': ';
    else result += char;
  }
  if (quoted || escaped || depth !== 0) return unavailable();
  return result + '\n';
}
