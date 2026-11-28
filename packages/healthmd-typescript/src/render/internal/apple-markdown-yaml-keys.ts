import { continuesAppleAsciiMarker } from './apple-markdown-marker-boundaries.js';

export interface AppleYamlPropertyHeader {
  readonly domain: 'string' | 'implicit';
  readonly key: string;
  readonly value: string;
}

const horizontalSpace = /[\u0009\u0020\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]/u;
const leadingSpace = /^[\u0009\u0020\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]+/u;
const trailingSpace = /[\u0009\u0020\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]+$/u;
// Swift joins these scalars to the ASCII punctuation that follows them.
const prepends = new Set([
  0x0600, 0x0601, 0x0602, 0x0603, 0x0604, 0x0605, 0x06dd, 0x070f, 0x0890, 0x0891,
  0x08e2, 0x0d4e, 0x110bd, 0x110cd, 0x111c2, 0x111c3, 0x113d1, 0x1193f, 0x11941,
  0x11a84, 0x11a85, 0x11a86, 0x11a87, 0x11a88, 0x11a89, 0x11d46, 0x11f02,
]);
const implicitKeywords = new Set([
  '~', 'null', 'y', 'n', 'true', 'false', 'yes', 'no', 'on', 'off', '.nan', '.inf', '+.inf', '-.inf',
]);
const implicitNumbers = [
  /^[+-]?[0-9][0-9_]*$/u,
  /^[+-]?0[bB][01][01_]*$/u,
  /^[+-]?0[oO][0-7][0-7_]*$/u,
  /^[+-]?0[xX][0-9a-fA-F][0-9a-fA-F_]*$/u,
  /^[+-]?(?:(?:[0-9][0-9_]*)?\.[0-9][0-9_]*|[0-9][0-9_]*\.)(?:[eE][+-]?[0-9]+)?$/u,
  /^[+-]?[0-9][0-9_]*[eE][+-]?[0-9]+$/u,
  /^[+-]?[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9][0-9_]*)?$/u,
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:$|[Tt \t])/u,
];
const simpleEscapes = new Map([
  ['0', '\0'], ['a', '\x07'], ['b', '\b'], ['t', '\t'], ['\t', '\t'], ['n', '\n'],
  ['v', '\v'], ['f', '\f'], ['r', '\r'], ['e', '\x1b'], [' ', ' '], ['"', '"'],
  ['/', '/'], ['\\', '\\'], ['N', '\u0085'], ['_', '\u00a0'], ['L', '\u2028'], ['P', '\u2029'],
]);

function previousScalar(text: string, offset: number): number {
  const previous = text.charCodeAt(offset - 1);
  return previous >= 0xdc00 && previous <= 0xdfff ? offset - 2 : offset - 1;
}

export function isAppleYamlMarkerAt(text: string, offset: number, marker: string): boolean {
  if (text[offset] !== marker) return false;
  if (marker === '\t') return true;
  const previous = text.codePointAt(previousScalar(text, offset));
  return (previous === undefined || !prepends.has(previous)) && !continuesAppleAsciiMarker(text, offset + 1);
}

export function isAppleYamlWhitespaceAt(text: string, offset: number): boolean {
  const character = text.charAt(offset);
  if (!horizontalSpace.test(character)) return false;
  return character === '\u200b' || isAppleYamlMarkerAt(text, offset, character);
}

export function trimAppleYamlWhitespace(text: string): string {
  return text.replace(leadingSpace, '').replace(trailingSpace, '');
}

function permitsPlainKey(key: string): boolean {
  const first = key[0];
  if (first === undefined) return false;
  if ('[]{},&*#!|>%@\x60'.includes(first) && isAppleYamlMarkerAt(key, 0, first)) return false;
  if ((first === '-' || first === '?') && (key.length === 1
    || isAppleYamlMarkerAt(key, 1, ' ') || isAppleYamlMarkerAt(key, 1, '\t'))) return false;
  for (let offset = key.indexOf('#'); offset >= 0; offset = key.indexOf('#', offset + 1)) {
    if (isAppleYamlMarkerAt(key, offset, '#') && isAppleYamlWhitespaceAt(key, previousScalar(key, offset))) return false;
  }
  return true;
}

function parsePlainKey(key: string, value: string): AppleYamlPropertyHeader | undefined {
  if (!permitsPlainKey(key)) return undefined;
  const normalized = key.normalize('NFC');
  const lower = normalized.toLowerCase();
  if (implicitKeywords.has(lower)) return { domain: 'implicit', key: lower, value };
  const domain = implicitNumbers.some(pattern => pattern.test(normalized)) ? 'implicit' : 'string';
  return { domain, key: normalized, value };
}

function decodeQuotedKey(line: string, quote: string) {
  const chunks: string[] = [];
  let start = 1;
  for (let offset = start; offset < line.length; offset++) {
    if (isAppleYamlMarkerAt(line, offset, quote)) {
      chunks.push(line.slice(start, offset));
      if (quote === "'" && isAppleYamlMarkerAt(line, offset + 1, "'")) {
        chunks.push("'");
        start = offset + 2;
        offset++;
        continue;
      }
      return { key: chunks.join('').normalize('NFC'), end: offset + 1 };
    }
    if (quote === "'" || !isAppleYamlMarkerAt(line, offset, '\\')) continue;
    chunks.push(line.slice(start, offset));
    const escape = line.charAt(++offset);
    if (escape === '' || !isAppleYamlMarkerAt(line, offset, escape)) return undefined;
    const simple = simpleEscapes.get(escape);
    if (simple !== undefined) {
      chunks.push(simple);
    } else {
      const width = escape === 'x' ? 2 : escape === 'u' ? 4 : escape === 'U' ? 8 : 0;
      if (width === 0) return undefined;
      const digits = line.slice(offset + 1, offset + 1 + width);
      if (digits.length !== width || /[^0-9a-fA-F]/u.test(digits)
        || continuesAppleAsciiMarker(line, offset + 1 + width)) return undefined;
      const codePoint = Number.parseInt(digits, 16);
      if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return undefined;
      chunks.push(String.fromCodePoint(codePoint));
      offset += width;
    }
    start = offset + 1;
  }
  return undefined;
}

function endsKeyAt(line: string, offset: number): boolean {
  return isAppleYamlMarkerAt(line, offset, ':')
    && (offset + 1 === line.length || isAppleYamlWhitespaceAt(line, offset + 1));
}

/** Identifies a top-level YAML property without altering its original value text. */
export function parseAppleYamlPropertyHeader(line: string): AppleYamlPropertyHeader | undefined {
  if (isAppleYamlWhitespaceAt(line, 0) || isAppleYamlMarkerAt(line, 0, '#')
    || isAppleYamlMarkerAt(line, 0, '%') || /^---[ \t]*$/u.test(line)) return undefined;

  const quote = line[0];
  if ((quote === "'" || quote === '"') && isAppleYamlMarkerAt(line, 0, quote)) {
    const decoded = decodeQuotedKey(line, quote);
    if (decoded === undefined) return undefined;
    let offset = decoded.end;
    while (isAppleYamlMarkerAt(line, offset, ' ') || isAppleYamlMarkerAt(line, offset, '\t')) offset++;
    return endsKeyAt(line, offset)
      ? { domain: 'string', key: decoded.key, value: line.slice(offset + 1) }
      : undefined;
  }
  for (let offset = line.indexOf(':'); offset >= 0; offset = line.indexOf(':', offset + 1)) {
    if (endsKeyAt(line, offset)) {
      return parsePlainKey(trimAppleYamlWhitespace(line.slice(0, offset)), line.slice(offset + 1));
    }
  }
  return undefined;
}
