/** Locked base64 URL_SAFE_NO_PAD rules, including canonical unused trailing bits. */
export function decodeBase64UrlNoPad(text: string): Uint8Array | undefined {
  if (typeof text !== 'string' || text.length % 4 === 1) return undefined;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const bytes = new Uint8Array(Math.floor(text.length * 6 / 8));
  let bits = 0, count = 0, at = 0;
  for (let i = 0; i < text.length; i++) {
    const digit = alphabet.indexOf(text[i]!);
    if (digit < 0) return undefined;
    bits = (bits << 6) | digit; count += 6;
    if (count >= 8) { count -= 8; bytes[at++] = (bits >> count) & 255; }
    bits &= (1 << count) - 1;
  }
  return bits === 0 ? bytes : undefined;
}
