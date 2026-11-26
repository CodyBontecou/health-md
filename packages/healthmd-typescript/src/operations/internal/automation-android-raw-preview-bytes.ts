import { utf8Scalar } from '../../encoding/utf8.js';

const maximumFrameBytes = 4096;
const maximumNativeInt = 2147483647;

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
