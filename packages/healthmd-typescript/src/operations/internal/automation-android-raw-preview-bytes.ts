import { encodeBase64UrlNoPad } from '../../encoding/base64-url.js';
import { decodeBase64 } from '../../encoding/base64-standard-decode.js';
import { encodeUtf8, utf8Scalar } from '../../encoding/utf8.js';

const maximumFrameBytes = 4096;
const maximumNativeInt = 2147483647;
const maximumPreviewBytes = 60 * 1024;

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isByteList(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= maximumFrameBytes &&
    value.every(byte => isNonnegativeInteger(byte) && byte <= 255);
}

function decodeWindow(bytes: Uint8Array) {
  let text = '';
  let retainedBytes = 0;
  for (let offset = 0; offset < bytes.length;) {
    const decoded = utf8Scalar(bytes, offset);
    if (!decoded) {
      // Invalid scalar prefixes and isolated continuation bytes contribute no text.
      offset++;
      continue;
    }
    text += String.fromCodePoint(decoded.scalar);
    retainedBytes += decoded.next - offset;
    offset = decoded.next;
  }
  return { text, retainedBytes };
}

function readPreviewWindows(request: readonly unknown[], chunk: string) {
  if (request.length !== 7) return undefined;
  const [, total, maximum, headLimit, tailLimit, headSize, tailSize] = request;
  if (!isNonnegativeInteger(total) || !isNonnegativeInteger(maximum) || maximum === 0 || maximum > maximumPreviewBytes ||
      !isNonnegativeInteger(headLimit) || !isNonnegativeInteger(tailLimit) || headLimit + tailLimit > maximum ||
      !isNonnegativeInteger(headSize) || (tailSize !== null && !isNonnegativeInteger(tailSize))) return undefined;
  if (total <= maximum ? tailSize !== null || headSize !== total : headSize !== headLimit || tailSize !== tailLimit) return undefined;

  const bytes = decodeBase64(chunk, maximumPreviewBytes);
  if (!bytes || bytes.length !== headSize + (tailSize ?? 0)) return undefined;
  return { total, head: bytes.subarray(0, headSize), tail: tailSize === null ? null : bytes.subarray(headSize) };
}

/** Full Android windows travel in the native byte channel. The reply stays bounded even for controls. */
export function compareAndroidRawPreviewWindow(request: readonly unknown[], chunk: string): string | undefined {
  const windows = readPreviewWindows(request, chunk);
  if (!windows) return undefined;
  const head = decodeWindow(windows.head);
  const tail = decodeWindow(windows.tail ?? new Uint8Array());
  const omitted = windows.tail === null ? 0
    : Math.min(maximumNativeInt, windows.total - head.retainedBytes - tail.retainedBytes);
  const encodedHead = encodeUtf8(head.text);
  const encodedTail = encodeUtf8(tail.text);
  if (!encodedHead || !encodedTail) return undefined;
  return JSON.stringify([encodeBase64UrlNoPad(encodedHead), encodeBase64UrlNoPad(encodedTail), omitted]);
}

function isContinuation(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

function incompleteScalar(bytes: Uint8Array, start: number): boolean {
  const first = bytes[start]!;
  const length = first >= 0xc2 && first <= 0xdf ? 2
    : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0;
  if (bytes.length - start >= length) return false;
  const second = bytes[start + 1];
  if (second !== undefined && (
    (first === 0xe0 && second < 0xa0) || (first === 0xed && second > 0x9f) ||
    (first === 0xf0 && second < 0x90) || (first === 0xf4 && second > 0x8f)
  )) return false;
  for (let at = start + 1; at < bytes.length; at++) {
    if (!isContinuation(bytes[at]!)) return false;
  }
  return true;
}

function retainedEnd(bytes: Uint8Array, start: number, allowIncompleteEnd: boolean): number | undefined {
  let at = start;
  while (at < bytes.length) {
    const scalar = utf8Scalar(bytes, at);
    if (!scalar) return allowIncompleteEnd && incompleteScalar(bytes, at) ? at : undefined;
    at = scalar.next;
  }
  return at;
}

/** Select contiguous windows into a canonical native artifact. Kotlin retains the actual bytes. */
export function planAndroidRawPreviewWindows(request: readonly unknown[], chunk: string): string | undefined {
  const windows = readPreviewWindows(request, chunk);
  if (!windows) return undefined;
  const { head, tail, total } = windows;
  const end = retainedEnd(head, 0, tail !== null);
  if (end === undefined) return undefined;
  if (tail === null) return JSON.stringify([end, 0, 0]);
  let start = 0;
  while (start < tail.length && isContinuation(tail[start]!)) start++;
  if (start > 3 || retainedEnd(tail, start, false) === undefined) return undefined;
  return JSON.stringify([end, start, Math.min(maximumNativeInt, total - end - (tail.length - start))]);
}

/** Decode the two raw preview windows separately and preserve native omitted-byte accounting. */
export function compareAndroidRawPreviewBytes(request: readonly unknown[]): string | undefined {
  if (request.length !== 7) return undefined;
  const [, total, maximum, headLimit, tailLimit, head, tail] = request;
  if (!isNonnegativeInteger(total) || !isNonnegativeInteger(maximum) || maximum === 0 || maximum > maximumNativeInt ||
      !isNonnegativeInteger(headLimit) || !isNonnegativeInteger(tailLimit) || headLimit + tailLimit > maximum ||
      !isByteList(head) || (tail !== null && !isByteList(tail)) ||
      head.length + (tail?.length ?? 0) > maximumFrameBytes) return undefined;

  if (total <= maximum) {
    if (tail !== null || head.length !== total) return undefined;
    return JSON.stringify([decodeWindow(Uint8Array.from(head)).text, '', 0]);
  }
  if (tail === null || head.length !== headLimit || tail.length !== tailLimit) return undefined;
  const first = decodeWindow(Uint8Array.from(head));
  const last = decodeWindow(Uint8Array.from(tail));
  const omitted = Math.min(maximumNativeInt, total - first.retainedBytes - last.retainedBytes);
  return JSON.stringify([first.text, last.text, omitted]);
}
