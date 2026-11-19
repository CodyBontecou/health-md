import { losslessJson } from '../../encoding/json.js';
import type { JsonValue } from '../../encoding/types.js';

// Private desktop ownership primitives. Profile adapters sanitize these failures.
const unavailable = (): never => { throw new Error('Private native query boundary unavailable.'); };
const tick = async (): Promise<void> => {};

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

export async function canonical(value: JsonValue): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  await losslessJson.writeCanonical(value, {
    async write(chunk) { chunks.push(chunk); length += chunk.length; },
  }, tick);
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  return bytes;
}
