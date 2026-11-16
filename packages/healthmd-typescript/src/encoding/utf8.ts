/** Strict Unicode scalar operations; no ambient decoder/locale/normalization authority. */
export function scalarAt(value: string, index: number): { scalar: number; next: number } | undefined {
  const first = value.charCodeAt(index);
  if (first >= 0xd800 && first <= 0xdbff) {
    const second = value.charCodeAt(index + 1);
    return second >= 0xdc00 && second <= 0xdfff
      ? { scalar: 0x10000 + (first - 0xd800) * 0x400 + second - 0xdc00, next: index + 2 } : undefined;
  }
  return first >= 0xdc00 && first <= 0xdfff || !Number.isFinite(first) ? undefined : { scalar: first, next: index + 1 };
}

export function utf8Scalar(bytes: Uint8Array, index: number): { scalar: number; next: number } | undefined {
  const first = bytes[index];
  if (first === undefined) return undefined;
  if (first < 0x80) return { scalar: first, next: index + 1 };
  const count = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0;
  if (count === 0 || index + count > bytes.length) return undefined;
  let scalar = first & (count === 2 ? 31 : count === 3 ? 15 : 7);
  for (let at = 1; at < count; at++) {
    const byte = bytes[index + at]!;
    if ((byte & 0xc0) !== 0x80) return undefined;
    scalar = scalar * 64 + (byte & 63);
  }
  if (scalar < (count === 2 ? 0x80 : count === 3 ? 0x800 : 0x10000)
      || scalar > 0x10ffff || scalar >= 0xd800 && scalar <= 0xdfff) return undefined;
  return { scalar, next: index + count };
}

export function scalarBytes(scalar: number): number[] {
  if (scalar < 0x80) return [scalar];
  if (scalar < 0x800) return [0xc0 | scalar >> 6, 0x80 | scalar & 63];
  if (scalar < 0x10000) return [0xe0 | scalar >> 12, 0x80 | scalar >> 6 & 63, 0x80 | scalar & 63];
  return [0xf0 | scalar >> 18, 0x80 | scalar >> 12 & 63, 0x80 | scalar >> 6 & 63, 0x80 | scalar & 63];
}
export function encodeUtf8(value: string): Uint8Array | undefined {
  let length = 0;
  for (let at = 0; at < value.length;) {
    const next = scalarAt(value, at);
    if (!next) return undefined;
    length += next.scalar < 0x80 ? 1 : next.scalar < 0x800 ? 2 : next.scalar < 0x10000 ? 3 : 4;
    at = next.next;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (let at = 0; at < value.length;) {
    const next = scalarAt(value, at)!;
    for (const byte of scalarBytes(next.scalar)) bytes[offset++] = byte;
    at = next.next;
  }
  return bytes;
}
export function decodeUtf8(bytes: Uint8Array): string | undefined {
  let value = '';
  for (let at = 0; at < bytes.length;) {
    const next = utf8Scalar(bytes, at);
    if (!next) return undefined;
    value += String.fromCodePoint(next.scalar);
    at = next.next;
  }
  return value;
}
export function compareStrings(left: string, right: string): -1 | 0 | 1 {
  let a = 0; let b = 0; let result: -1 | 0 | 1 = 0;
  // Validate both complete inputs even when an earlier scalar already decides ordering.
  while (a < left.length || b < right.length) {
    const x = a < left.length ? scalarAt(left, a) : undefined;
    const y = b < right.length ? scalarAt(right, b) : undefined;
    if (a < left.length && !x || b < right.length && !y) throw Error('invalid_unicode_scalar');
    if (result === 0) result = !x ? -1 : !y ? 1 : x.scalar < y.scalar ? -1 : x.scalar > y.scalar ? 1 : 0;
    if (x) a = x.next;
    if (y) b = y.next;
  }
  return result;
}
