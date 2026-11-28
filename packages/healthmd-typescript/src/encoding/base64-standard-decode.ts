import { decodeBase64UrlNoPad } from './base64-url-decode.js';

/** Decode standard padded Base64 within a caller-provided byte bound. */
export function decodeBase64(text: string, maximumBytes: number): Uint8Array | undefined {
  if (typeof text !== 'string' || text.length > Math.ceil(maximumBytes / 3) * 4 ||
      text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  const compact = text.replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_');
  if (text.length !== Math.ceil(compact.length / 4) * 4) return undefined;
  const bytes = decodeBase64UrlNoPad(compact);
  return bytes && bytes.length <= maximumBytes ? bytes : undefined;
}
