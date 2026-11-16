/*
 * Default decimal parser adapted from serde_json 1.0.151 src/de.rs (Serde project),
 * https://github.com/serde-rs/json/tree/v1.0.151. Selected license: MIT.
 * It intentionally preserves the non-float_roundtrip checked-u64/truncated-digit
 * algorithm and pre-rounded POW10 arithmetic. Number(raw) is not equivalent.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
 * of the Software, and to permit persons to whom the Software is furnished to do
 * so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { ExactNumber, ExactScalarCodec } from './types.js';
import { compareStrings, decodeUtf8, encodeUtf8 } from './utf8.js';

const U64_MAX = 18446744073709551615n;
const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;
const powers = Array.from({ length: 309 }, (_, exponent) => Number('1e' + exponent));
const digit = (code: number): boolean => code >= 48 && code <= 57;
function parseInteger(decimal: string, signed: boolean, bits: 64 | 128 = 64): bigint | undefined {
  if (decimal.length > (bits === 64 ? 20 : 40) || !/^(?:0|[1-9][0-9]*|-[1-9][0-9]*)$/.test(decimal)) return undefined;
  const value = BigInt(decimal);
  const minimum = bits === 64 ? I64_MIN : -(1n << 127n);
  const maximum = bits === 64 ? I64_MAX : (1n << 127n) - 1n;
  const unsignedMaximum = bits === 64 ? U64_MAX : (1n << 128n) - 1n;
  return signed ? value >= minimum && value <= maximum ? value : undefined
    : value >= 0n && value <= unsignedMaximum ? value : undefined;
}
function binary64Bits(value: number): string | undefined {
  if (!Number.isFinite(value)) return undefined;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value, false);
  return view.getUint32(0, false).toString(16).padStart(8, '0') + view.getUint32(4, false).toString(16).padStart(8, '0');
}
function binary64FromBits(bits: string): number | undefined {
  if (!/^[0-9a-f]{16}$/.test(bits)) return undefined;
  const view = new DataView(new ArrayBuffer(8));
  view.setUint32(0, parseInt(bits.slice(0, 8), 16), false);
  view.setUint32(4, parseInt(bits.slice(8), 16), false);
  const value = view.getFloat64(0, false);
  return Number.isFinite(value) ? value : undefined;
}
function fromParts(positive: boolean, significand: bigint, exponent: number): ExactNumber | undefined {
  let value = Number(significand);
  while (true) {
    const power = powers[Math.abs(exponent)];
    if (power !== undefined) {
      value = exponent >= 0 ? value * power : value / power;
      break;
    }
    if (value === 0) break;
    if (exponent >= 0) return undefined;
    value /= 1e308;
    exponent += 308;
  }
  const bits = binary64Bits(positive ? value : -value);
  return bits === undefined ? undefined : { representation: 'binary64', bits };
}

/** Internal cooperative engine: each pause bounds number-token scanning to 65,536 code units. */
export function* serdeNumberSteps(text: string): Generator<void, ExactNumber | undefined> {
  let at = 0; let work = 0;
  const positive = text.charCodeAt(0) !== 45;
  if (!positive) at++;
  let significand = 0n;
  let exponent = 0;
  let overflow = false;
  const first = text.charCodeAt(at);
  if (!digit(first)) return undefined;
  if (first === 48 && digit(text.charCodeAt(at + 1))) return undefined;
  while (digit(text.charCodeAt(at))) {
    const next = BigInt(text.charCodeAt(at) - 48);
    if (!overflow && significand <= (U64_MAX - next) / 10n) significand = significand * 10n + next;
    else { overflow = true; exponent++; }
    at++;
    if (++work === 65520) { work = 0; yield; }
  }
  let floating = overflow;
  if (text.charCodeAt(at) === 46) {
    floating = true; at++;
    const begin = at;
    // Integer overflow retains its exponent, and decimal overflow discards all subsequent
    // fraction digits without changing the exponent, matching Serde's two separate paths.
    let decimalOverflow = false;
    while (digit(text.charCodeAt(at))) {
      const next = BigInt(text.charCodeAt(at) - 48);
      if (!decimalOverflow && significand <= (U64_MAX - next) / 10n) {
        significand = significand * 10n + next; exponent--;
      } else decimalOverflow = true;
      at++;
      if (++work === 65520) { work = 0; yield; }
    }
    if (at === begin) return undefined;
  }
  let exponentOverflow = false;
  let exponentPositive = true;
  if (text.charCodeAt(at) === 101 || text.charCodeAt(at) === 69) {
    floating = true; at++;
    if (text.charCodeAt(at) === 43 || text.charCodeAt(at) === 45) exponentPositive = text.charCodeAt(at++) !== 45;
    const begin = at;
    let magnitude = 0;
    while (digit(text.charCodeAt(at))) {
      const next = text.charCodeAt(at) - 48;
      if (magnitude > Math.floor((2147483647 - next) / 10)) exponentOverflow = true;
      else if (!exponentOverflow) magnitude = magnitude * 10 + next;
      at++;
      if (++work === 65520) { work = 0; yield; }
    }
    if (at === begin) return undefined;
    exponent = Math.max(-2147483648, Math.min(2147483647, exponent + (exponentPositive ? magnitude : -magnitude)));
  }
  if (at !== text.length) return undefined;
  if (exponentOverflow) return significand !== 0n && exponentPositive ? undefined : fromParts(positive, 0n, 0);
  if (!floating) {
    if (positive) return { representation: 'unsigned_integer', decimal: significand.toString() };
    if (significand !== 0n && -significand >= I64_MIN) return { representation: 'signed_integer', decimal: (-significand).toString() };
  }
  return fromParts(positive, significand, exponent);
}
function parseSerdeNumber(text: string): ExactNumber | undefined {
  const steps = serdeNumberSteps(text);
  let result = steps.next();
  while (!result.done) result = steps.next();
  return result.value;
}

function formatSerdeNumber(value: ExactNumber): string | undefined {
  if (value.representation === 'signed_integer') return parseInteger(value.decimal, true)?.toString();
  if (value.representation === 'unsigned_integer') return parseInteger(value.decimal, false)?.toString();
  const number = binary64FromBits(value.bits);
  if (number === undefined) return undefined;
  if (number === 0) return Object.is(number, -0) ? '-0.0' : '0.0';
  // ECMAScript provides shortest correctly rounded decimal digits. Select the locked zmij1.0.23
  // f64 notation window (-5..15), explicit positive exponent and float-integer suffix separately.
  // This is independently differential-tested against the locked Rust serializer, not JSON.stringify.
  const negative = number < 0;
  const shortest = Math.abs(number).toString();
  const [mantissa = '', rawExponent] = shortest.split('e');
  const point = mantissa.indexOf('.');
  const wholeDigits = point < 0 ? mantissa.length : point;
  let digits = mantissa.replace('.', '');
  let exponent = (rawExponent === undefined ? 0 : Number(rawExponent)) + wholeDigits - 1;
  while (digits.startsWith('0')) { digits = digits.slice(1); exponent--; }
  while (digits.endsWith('0')) digits = digits.slice(0, -1);
  let output: string;
  if (exponent >= -5 && exponent <= 15) {
    const place = exponent + 1;
    output = place <= 0 ? '0.' + '0'.repeat(-place) + digits
      : place >= digits.length ? digits + '0'.repeat(place - digits.length) + '.0'
      : digits.slice(0, place) + '.' + digits.slice(place);
  } else output = digits[0] + (digits.length > 1 ? '.' + digits.slice(1) : '') + 'e' + (exponent >= 0 ? '+' : '') + exponent;
  return (negative ? '-' : '') + output;
}
export const exactScalars: ExactScalarCodec = {
  encodeUtf8, decodeUtf8, compareStrings,
  parseI64: decimal => parseInteger(decimal, true), parseU64: decimal => parseInteger(decimal, false),
  parseI128: decimal => parseInteger(decimal, true, 128), parseU128: decimal => parseInteger(decimal, false, 128),
  binary64Bits, binary64FromBits, parseSerdeNumber, formatSerdeNumber,
};
