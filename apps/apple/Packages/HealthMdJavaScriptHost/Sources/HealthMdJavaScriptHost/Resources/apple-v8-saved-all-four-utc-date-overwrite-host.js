globalThis.HealthMdAppleV8SavedAllFourOverwriteUTCDateProbe = (() => {
"use strict";
const modules = Object.create(null);
modules["domain/agent-data-time.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseAgentDataStoredInstant = exports.parseAgentDataGrantInstant = exports.parseAgentDataStoredDate = exports.parseAgentDataGrantDate = void 0;
exports.compareAgentDataInstants = compareAgentDataInstants;
exports.formatAgentDataUtcInstant = formatAgentDataUtcInstant;
/* Source-adapted parsing rules from Chrono 0.4.45 format/parse.rs,
 * format/scan.rs and naive/date/mod.rs. Selected MIT license:
 * Copyright (c) 2014, Kang Seonghoon.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
const MIN_YEAR = -262143, MAX_YEAR = 262142;
const leap = (year) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const lengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function floor(a, b) { const q = a / b; return a % b < 0n ? q - 1n : q; }
function yearDays(year) {
    const y = BigInt(year);
    return 365n * y + floor(y + 3n, 4n) - floor(y + 99n, 100n) + floor(y + 399n, 400n) - 719528n;
}
const MIN_SECONDS = yearDays(MIN_YEAR) * 86400n;
const MAX_SECONDS = yearDays(MAX_YEAR + 1) * 86400n - 1n;
function canonicalYear(year) {
    return year < 0 ? '-' + String(-year).padStart(4, '0') : year > 9999 ? '+' + String(year) : String(year).padStart(4, '0');
}
function civil(year, month, day) {
    if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > lengths[month - 1] + (month === 2 && leap(year) ? 1 : 0))
        return undefined;
    let ordinal = day - 1;
    for (let m = 1; m < month; m++)
        ordinal += lengths[m - 1] + (m === 2 && leap(year) ? 1 : 0);
    return { days: yearDays(year) + BigInt(ordinal), text: `${canonicalYear(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` };
}
// Rust char::is_whitespace, deliberately not ECMAScript trim (which includes BOM).
function whitespace(c) {
    return (c >= 9 && c <= 13) || c === 32 || c === 0x85 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
}
function validScalars(s) {
    for (const c of s) {
        const cp = c.codePointAt(0);
        if (cp >= 0xd800 && cp <= 0xdfff)
            return false;
    }
    return true;
}
class Scan {
    s;
    at = 0;
    constructor(s) {
        this.s = s;
    }
    space() { while (this.at < this.s.length && whitespace(this.s.charCodeAt(this.at)))
        this.at++; }
    literal(c) { if (!this.s.startsWith(c, this.at))
        return false; this.at += c.length; return true; }
    number(max, trim = true) {
        if (trim)
            this.space();
        const first = this.at;
        let n = 0n;
        while (this.at - first < max && this.at < this.s.length) {
            const d = this.s.charCodeAt(this.at) - 48;
            if (d < 0 || d > 9)
                break;
            n = n * 10n + BigInt(d);
            this.at++;
            if (n > 9223372036854775807n)
                return undefined;
        }
        return this.at === first ? undefined : Number(n);
    }
    year() {
        this.space();
        let sign = 1, signed = false;
        if (this.literal('-')) {
            sign = -1;
            signed = true;
        }
        else if (this.literal('+'))
            signed = true;
        const n = this.number(signed ? this.s.length : 4, false);
        return n === undefined ? undefined : n * sign;
    }
}
function dateParts(p, spaces) {
    const y = p.year();
    if (spaces)
        p.space();
    if (!p.literal('-'))
        return undefined;
    const m = p.number(2);
    if (spaces)
        p.space();
    if (!p.literal('-'))
        return undefined;
    const d = p.number(2);
    return y === undefined || m === undefined || d === undefined ? undefined : civil(y, m, d);
}
function parseDate(input, relaxed) {
    if (!validScalars(input))
        return undefined;
    const p = new Scan(input), date = dateParts(p, relaxed);
    if (relaxed)
        p.space();
    return p.at === input.length ? date : undefined;
}
const parseAgentDataGrantDate = (input) => parseDate(input, true);
exports.parseAgentDataGrantDate = parseAgentDataGrantDate;
const parseAgentDataStoredDate = (input) => parseDate(input, false);
exports.parseAgentDataStoredDate = parseAgentDataStoredDate;
function fraction(p) {
    if (!p.literal('.'))
        return 0;
    const first = p.at;
    let n = 0, used = 0;
    while (p.at < p.s.length) {
        const d = p.s.charCodeAt(p.at) - 48;
        if (d < 0 || d > 9)
            break;
        if (used < 9) {
            n = n * 10 + d;
            used++;
        }
        p.at++;
    }
    if (p.at === first)
        return undefined;
    while (used++ < 9)
        n *= 10;
    return n;
}
function offset(p, relaxed) {
    if (p.literal('Z') || p.literal('z'))
        return 0;
    if (relaxed && /^(?:UTC|utc|Utc|UTc|uTC|uTc|utC|UtC)/.test(p.s.slice(p.at, p.at + 3))) {
        p.at += 3;
        return 0;
    }
    let sign = 1;
    if (p.literal('-') || p.literal('−'))
        sign = -1;
    else if (!p.literal('+'))
        return undefined;
    // Chrono offset hours and minutes are exactly TWO ASCII digits even in relaxed mode.
    const two = () => { const start = p.at, n = p.number(2, false); return p.at - start === 2 ? n : undefined; };
    const h = two();
    if (relaxed) {
        while (p.at < p.s.length && (p.s[p.at] === ':' || whitespace(p.s.charCodeAt(p.at))))
            p.at++;
    }
    else if (!p.literal(':'))
        return undefined;
    const m = two();
    return h === undefined || m === undefined || h > 23 || m > 59 ? undefined : sign * (h * 3600 + m * 60);
}
function parseInstant(input, relaxed) {
    if (!validScalars(input))
        return undefined;
    const p = new Scan(input);
    let date;
    if (relaxed)
        date = dateParts(p, true);
    else {
        if (input.length < 19 || !/^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}/.test(input))
            return undefined;
        date = civil(Number(input.slice(0, 4)), Number(input.slice(5, 7)), Number(input.slice(8, 10)));
        p.at = 10;
    }
    if (!date || !(p.literal('T') || p.literal('t') || p.literal(' ')))
        return undefined;
    const hour = p.number(2, relaxed);
    if (relaxed)
        p.space();
    if (!p.literal(':'))
        return undefined;
    const minute = p.number(2, relaxed);
    if (relaxed)
        p.space();
    if (!p.literal(':'))
        return undefined;
    const second = p.number(2, relaxed), nanos = fraction(p);
    if (hour === undefined || minute === undefined || second === undefined || nanos === undefined || hour > 23 || minute > 59 || second > 60)
        return undefined;
    if (relaxed)
        p.space();
    const zone = offset(p, relaxed);
    if (relaxed)
        p.space();
    if (zone === undefined || p.at !== input.length)
        return undefined;
    const seconds = date.days * 86400n + BigInt(hour * 3600 + minute * 60 + Math.min(second, 59) - zone);
    if (seconds < MIN_SECONDS || seconds > MAX_SECONDS)
        return undefined;
    return { seconds, nanos: nanos + (second === 60 ? 1000000000 : 0) };
}
const parseAgentDataGrantInstant = (input) => parseInstant(input, true);
exports.parseAgentDataGrantInstant = parseAgentDataGrantInstant;
const parseAgentDataStoredInstant = (input) => parseInstant(input, false);
exports.parseAgentDataStoredInstant = parseAgentDataStoredInstant;
function compareAgentDataInstants(a, b) {
    return a.seconds < b.seconds ? -1 : a.seconds > b.seconds ? 1 : a.nanos < b.nanos ? -1 : a.nanos > b.nanos ? 1 : 0;
}
function formatAgentDataUtcInstant(instant) {
    const { seconds, nanos } = instant;
    if (typeof seconds !== 'bigint' || seconds < MIN_SECONDS || seconds > MAX_SECONDS || !Number.isInteger(nanos) || nanos < 0 || nanos >= 2000000000 || (nanos >= 1000000000 && ((seconds % 60n + 60n) % 60n !== 59n)))
        throw Error('Invalid Agent Data instant');
    const days = floor(seconds, 86400n);
    let rem = Number(seconds - days * 86400n);
    const z = days + 719528n, era = floor(z, 146097n);
    let y = Number(era * 400n), d = Number(z - era * 146097n);
    while (d >= (leap(y) ? 366 : 365)) {
        d -= leap(y) ? 366 : 365;
        y++;
    }
    let m = 1;
    while (d >= lengths[m - 1] + (m === 2 && leap(y) ? 1 : 0)) {
        d -= lengths[m - 1] + (m === 2 && leap(y) ? 1 : 0);
        m++;
    }
    const date = civil(y, m, d + 1);
    const h = Math.floor(rem / 3600);
    rem %= 3600;
    const min = Math.floor(rem / 60), sec = rem % 60 + (nanos >= 1000000000 ? 1 : 0), sub = nanos % 1000000000;
    const f = sub === 0 ? '' : '.' + String(sub).padStart(9, '0').slice(0, sub % 1000000 === 0 ? 3 : sub % 1000 === 0 ? 6 : 9);
    return `${date.text}T${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}${f}Z`;
}

return Object.freeze(exports);
})();
modules["encoding/utf8.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scalarAt = scalarAt;
exports.utf8Scalar = utf8Scalar;
exports.scalarBytes = scalarBytes;
exports.encodeUtf8 = encodeUtf8;
exports.decodeUtf8 = decodeUtf8;
exports.compareStrings = compareStrings;
/** Strict Unicode scalar operations; no ambient decoder/locale/normalization authority. */
function scalarAt(value, index) {
    const first = value.charCodeAt(index);
    if (first >= 0xd800 && first <= 0xdbff) {
        const second = value.charCodeAt(index + 1);
        return second >= 0xdc00 && second <= 0xdfff
            ? { scalar: 0x10000 + (first - 0xd800) * 0x400 + second - 0xdc00, next: index + 2 } : undefined;
    }
    return first >= 0xdc00 && first <= 0xdfff || !Number.isFinite(first) ? undefined : { scalar: first, next: index + 1 };
}
function utf8Scalar(bytes, index) {
    const first = bytes[index];
    if (first === undefined)
        return undefined;
    if (first < 0x80)
        return { scalar: first, next: index + 1 };
    const count = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 0;
    if (count === 0 || index + count > bytes.length)
        return undefined;
    let scalar = first & (count === 2 ? 31 : count === 3 ? 15 : 7);
    for (let at = 1; at < count; at++) {
        const byte = bytes[index + at];
        if ((byte & 0xc0) !== 0x80)
            return undefined;
        scalar = scalar * 64 + (byte & 63);
    }
    if (scalar < (count === 2 ? 0x80 : count === 3 ? 0x800 : 0x10000)
        || scalar > 0x10ffff || scalar >= 0xd800 && scalar <= 0xdfff)
        return undefined;
    return { scalar, next: index + count };
}
function scalarBytes(scalar) {
    if (scalar < 0x80)
        return [scalar];
    if (scalar < 0x800)
        return [0xc0 | scalar >> 6, 0x80 | scalar & 63];
    if (scalar < 0x10000)
        return [0xe0 | scalar >> 12, 0x80 | scalar >> 6 & 63, 0x80 | scalar & 63];
    return [0xf0 | scalar >> 18, 0x80 | scalar >> 12 & 63, 0x80 | scalar >> 6 & 63, 0x80 | scalar & 63];
}
function encodeUtf8(value) {
    let length = 0;
    for (let at = 0; at < value.length;) {
        const next = scalarAt(value, at);
        if (!next)
            return undefined;
        length += next.scalar < 0x80 ? 1 : next.scalar < 0x800 ? 2 : next.scalar < 0x10000 ? 3 : 4;
        at = next.next;
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (let at = 0; at < value.length;) {
        const next = scalarAt(value, at);
        for (const byte of scalarBytes(next.scalar))
            bytes[offset++] = byte;
        at = next.next;
    }
    return bytes;
}
function decodeUtf8(bytes) {
    let value = '';
    for (let at = 0; at < bytes.length;) {
        const next = utf8Scalar(bytes, at);
        if (!next)
            return undefined;
        value += String.fromCodePoint(next.scalar);
        at = next.next;
    }
    return value;
}
function compareStrings(left, right) {
    let a = 0;
    let b = 0;
    let result = 0;
    // Validate both complete inputs even when an earlier scalar already decides ordering.
    while (a < left.length || b < right.length) {
        const x = a < left.length ? scalarAt(left, a) : undefined;
        const y = b < right.length ? scalarAt(right, b) : undefined;
        if (a < left.length && !x || b < right.length && !y)
            throw Error('invalid_unicode_scalar');
        if (result === 0)
            result = !x ? -1 : !y ? 1 : x.scalar < y.scalar ? -1 : x.scalar > y.scalar ? 1 : 0;
        if (x)
            a = x.next;
        if (y)
            b = y.next;
    }
    return result;
}

return Object.freeze(exports);
})();
modules["encoding/numbers.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.exactScalars = void 0;
exports.serdeNumberSteps = serdeNumberSteps;
const utf8_js_1 = require("./utf8.js");
const U64_MAX = 18446744073709551615n;
const I64_MIN = -9223372036854775808n;
const I64_MAX = 9223372036854775807n;
const powers = Array.from({ length: 309 }, (_, exponent) => Number('1e' + exponent));
const digit = (code) => code >= 48 && code <= 57;
function parseInteger(decimal, signed, bits = 64) {
    if (decimal.length > (bits === 64 ? 20 : 40) || !/^(?:0|[1-9][0-9]*|-[1-9][0-9]*)$/.test(decimal))
        return undefined;
    const value = BigInt(decimal);
    const minimum = bits === 64 ? I64_MIN : -(1n << 127n);
    const maximum = bits === 64 ? I64_MAX : (1n << 127n) - 1n;
    const unsignedMaximum = bits === 64 ? U64_MAX : (1n << 128n) - 1n;
    return signed ? value >= minimum && value <= maximum ? value : undefined
        : value >= 0n && value <= unsignedMaximum ? value : undefined;
}
function binary64Bits(value) {
    if (!Number.isFinite(value))
        return undefined;
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value, false);
    return view.getUint32(0, false).toString(16).padStart(8, '0') + view.getUint32(4, false).toString(16).padStart(8, '0');
}
function binary64FromBits(bits) {
    if (!/^[0-9a-f]{16}$/.test(bits))
        return undefined;
    const view = new DataView(new ArrayBuffer(8));
    view.setUint32(0, parseInt(bits.slice(0, 8), 16), false);
    view.setUint32(4, parseInt(bits.slice(8), 16), false);
    const value = view.getFloat64(0, false);
    return Number.isFinite(value) ? value : undefined;
}
function fromParts(positive, significand, exponent) {
    let value = Number(significand);
    while (true) {
        const power = powers[Math.abs(exponent)];
        if (power !== undefined) {
            value = exponent >= 0 ? value * power : value / power;
            break;
        }
        if (value === 0)
            break;
        if (exponent >= 0)
            return undefined;
        value /= 1e308;
        exponent += 308;
    }
    const bits = binary64Bits(positive ? value : -value);
    return bits === undefined ? undefined : { representation: 'binary64', bits };
}
/** Internal cooperative engine: each pause bounds number-token scanning to 65,536 code units. */
function* serdeNumberSteps(text) {
    let at = 0;
    let work = 0;
    const positive = text.charCodeAt(0) !== 45;
    if (!positive)
        at++;
    let significand = 0n;
    let exponent = 0;
    let overflow = false;
    const first = text.charCodeAt(at);
    if (!digit(first))
        return undefined;
    if (first === 48 && digit(text.charCodeAt(at + 1)))
        return undefined;
    while (digit(text.charCodeAt(at))) {
        const next = BigInt(text.charCodeAt(at) - 48);
        if (!overflow && significand <= (U64_MAX - next) / 10n)
            significand = significand * 10n + next;
        else {
            overflow = true;
            exponent++;
        }
        at++;
        if (++work === 65520) {
            work = 0;
            yield;
        }
    }
    let floating = overflow;
    if (text.charCodeAt(at) === 46) {
        floating = true;
        at++;
        const begin = at;
        // Integer overflow retains its exponent, and decimal overflow discards all subsequent
        // fraction digits without changing the exponent, matching Serde's two separate paths.
        let decimalOverflow = false;
        while (digit(text.charCodeAt(at))) {
            const next = BigInt(text.charCodeAt(at) - 48);
            if (!decimalOverflow && significand <= (U64_MAX - next) / 10n) {
                significand = significand * 10n + next;
                exponent--;
            }
            else
                decimalOverflow = true;
            at++;
            if (++work === 65520) {
                work = 0;
                yield;
            }
        }
        if (at === begin)
            return undefined;
    }
    let exponentOverflow = false;
    let exponentPositive = true;
    if (text.charCodeAt(at) === 101 || text.charCodeAt(at) === 69) {
        floating = true;
        at++;
        if (text.charCodeAt(at) === 43 || text.charCodeAt(at) === 45)
            exponentPositive = text.charCodeAt(at++) !== 45;
        const begin = at;
        let magnitude = 0;
        while (digit(text.charCodeAt(at))) {
            const next = text.charCodeAt(at) - 48;
            if (magnitude > Math.floor((2147483647 - next) / 10))
                exponentOverflow = true;
            else if (!exponentOverflow)
                magnitude = magnitude * 10 + next;
            at++;
            if (++work === 65520) {
                work = 0;
                yield;
            }
        }
        if (at === begin)
            return undefined;
        exponent = Math.max(-2147483648, Math.min(2147483647, exponent + (exponentPositive ? magnitude : -magnitude)));
    }
    if (at !== text.length)
        return undefined;
    if (exponentOverflow)
        return significand !== 0n && exponentPositive ? undefined : fromParts(positive, 0n, 0);
    if (!floating) {
        if (positive)
            return { representation: 'unsigned_integer', decimal: significand.toString() };
        if (significand !== 0n && -significand >= I64_MIN)
            return { representation: 'signed_integer', decimal: (-significand).toString() };
    }
    return fromParts(positive, significand, exponent);
}
function parseSerdeNumber(text) {
    const steps = serdeNumberSteps(text);
    let result = steps.next();
    while (!result.done)
        result = steps.next();
    return result.value;
}
function formatSerdeNumber(value) {
    if (value.representation === 'signed_integer')
        return parseInteger(value.decimal, true)?.toString();
    if (value.representation === 'unsigned_integer')
        return parseInteger(value.decimal, false)?.toString();
    const number = binary64FromBits(value.bits);
    if (number === undefined)
        return undefined;
    if (number === 0)
        return Object.is(number, -0) ? '-0.0' : '0.0';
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
    while (digits.startsWith('0')) {
        digits = digits.slice(1);
        exponent--;
    }
    while (digits.endsWith('0'))
        digits = digits.slice(0, -1);
    let output;
    if (exponent >= -5 && exponent <= 15) {
        const place = exponent + 1;
        output = place <= 0 ? '0.' + '0'.repeat(-place) + digits
            : place >= digits.length ? digits + '0'.repeat(place - digits.length) + '.0'
                : digits.slice(0, place) + '.' + digits.slice(place);
    }
    else
        output = digits[0] + (digits.length > 1 ? '.' + digits.slice(1) : '') + 'e' + (exponent >= 0 ? '+' : '') + exponent;
    return (negative ? '-' : '') + output;
}
exports.exactScalars = {
    encodeUtf8: utf8_js_1.encodeUtf8,
    decodeUtf8: utf8_js_1.decodeUtf8,
    compareStrings: utf8_js_1.compareStrings,
    parseI64: decimal => parseInteger(decimal, true), parseU64: decimal => parseInteger(decimal, false),
    parseI128: decimal => parseInteger(decimal, true, 128), parseU128: decimal => parseInteger(decimal, false, 128),
    binary64Bits, binary64FromBits, parseSerdeNumber, formatSerdeNumber,
};

return Object.freeze(exports);
})();
modules["encoding/json.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./numbers.js": return modules["encoding/numbers.js"];
case "./utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.losslessJson = void 0;
const numbers_js_1 = require("./numbers.js");
const utf8_js_1 = require("./utf8.js");
const QUANTUM = 65536;
const PARSED_ESCAPES = { 34: '"', 92: '\\', 47: '/', 98: '\b', 102: '\f', 110: '\n', 114: '\r', 116: '\t' };
const WRITTEN_ESCAPES = { 34: '\\"', 92: '\\\\', 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r' };
class Malformed extends Error {
}
class Work {
    yieldToHost;
    used = 0;
    constructor(yieldToHost) {
        this.yieldToHost = yieldToHost;
    }
    async take(amount) {
        while (amount > 0) {
            if (this.used === QUANTUM)
                await this.pause();
            const piece = Math.min(amount, QUANTUM - this.used);
            this.used += piece;
            amount -= piece;
        }
        if (this.used === QUANTUM)
            await this.pause();
    }
    async beforeAtomic(amount) {
        // Reserve a bounded synchronous scan as one unit; do not yield midway through
        // accounting and then perform the entire scan after that yield.
        if (this.used + amount > QUANTUM)
            await this.pause();
        this.used += amount;
    }
    async pause() { this.used = 0; await this.yieldToHost(); }
}
async function numberValue(raw, work) {
    if (raw.length <= 65520) {
        await work.beforeAtomic(raw.length);
        return numbers_js_1.exactScalars.parseSerdeNumber(raw);
    }
    // The shared scalar engine pauses every65,520 digits, leaving room for the four numeric
    // punctuation/sign bytes. Do not scan a huge token synchronously after lexical parsing.
    await work.pause();
    const steps = (0, numbers_js_1.serdeNumberSteps)(raw);
    let scanned = 0;
    let next = steps.next();
    while (!next.done) {
        scanned += 65520;
        await work.pause();
        next = steps.next();
    }
    await work.take(Math.max(0, raw.length - scanned));
    return next.value;
}
class Parser {
    bytes;
    work;
    limits;
    at = 0;
    values = 0;
    constructor(bytes, work, limits) {
        this.bytes = bytes;
        this.work = work;
        this.limits = limits;
    }
    peek() { return this.bytes[this.at] ?? -1; }
    async byte() {
        if (this.at === this.bytes.length)
            throw new Malformed();
        await this.work.take(1);
        return this.bytes[this.at++];
    }
    async whitespace() {
        while ([9, 10, 13, 32].includes(this.peek()))
            await this.byte();
    }
    async parse() {
        await this.whitespace();
        const result = await this.value(0);
        await this.whitespace();
        if (this.at !== this.bytes.length)
            throw new Malformed();
        return result;
    }
    async hex4() {
        let code = 0;
        for (let digit = 0; digit < 4; digit++) {
            const byte = await this.byte();
            const value = byte >= 48 && byte <= 57 ? byte - 48 : byte >= 65 && byte <= 70 ? byte - 55 : byte >= 97 && byte <= 102 ? byte - 87 : -1;
            if (value < 0)
                throw new Malformed();
            code = code * 16 + value;
        }
        return code;
    }
    async string() {
        if (await this.byte() !== 34)
            throw new Malformed();
        let value = '';
        let remaining = this.limits?.maximumStringScalars ?? Infinity;
        while (true) {
            const code = this.peek();
            if (code < 0 || code < 32)
                throw new Malformed();
            if (code === 34) {
                await this.byte();
                return value;
            }
            if (remaining-- === 0)
                throw new Malformed();
            if (code === 92) {
                await this.byte();
                const escape = await this.byte();
                if (escape === 117) {
                    let scalar = await this.hex4();
                    if (scalar >= 0xd800 && scalar <= 0xdbff) {
                        if (await this.byte() !== 92 || await this.byte() !== 117)
                            throw new Malformed();
                        const low = await this.hex4();
                        if (low < 0xdc00 || low > 0xdfff)
                            throw new Malformed();
                        scalar = 0x10000 + (scalar - 0xd800) * 0x400 + low - 0xdc00;
                    }
                    else if (scalar >= 0xdc00 && scalar <= 0xdfff)
                        throw new Malformed();
                    value += String.fromCodePoint(scalar);
                }
                else {
                    const decoded = PARSED_ESCAPES[escape];
                    if (decoded === undefined)
                        throw new Malformed();
                    value += decoded;
                }
            }
            else if (code < 128)
                value += String.fromCharCode(await this.byte());
            else {
                const count = code < 0xe0 ? 2 : code < 0xf0 ? 3 : 4;
                await this.work.take(count);
                const decoded = (0, utf8_js_1.utf8Scalar)(this.bytes, this.at);
                if (!decoded)
                    throw new Malformed();
                this.at = decoded.next;
                value += String.fromCodePoint(decoded.scalar);
            }
        }
    }
    async number() {
        let lexeme = '';
        const digit = () => this.peek() >= 48 && this.peek() <= 57;
        const append = async () => { lexeme += String.fromCharCode(await this.byte()); };
        if (this.peek() === 45)
            await append();
        if (!digit())
            throw new Malformed();
        if (this.peek() === 48) {
            await append();
            if (digit())
                throw new Malformed();
        }
        else
            while (digit())
                await append();
        if (this.peek() === 46) {
            await append();
            if (!digit())
                throw new Malformed();
            while (digit())
                await append();
        }
        if (this.peek() === 69 || this.peek() === 101) {
            await append();
            if (this.peek() === 43 || this.peek() === 45)
                await append();
            if (!digit())
                throw new Malformed();
            while (digit())
                await append();
        }
        if (await numberValue(lexeme, this.work) === undefined)
            throw new Malformed();
        return { kind: 'number', lexeme };
    }
    async value(depth) {
        if (this.limits && (depth > this.limits.maximumDepth || ++this.values > this.limits.maximumValues)) {
            throw new Malformed();
        }
        await this.whitespace();
        const byte = this.peek();
        if (byte === 34)
            return { kind: 'string', value: await this.string() };
        for (const [text, value] of [['null', { kind: 'null' }], ['true', { kind: 'boolean', value: true }], ['false', { kind: 'boolean', value: false }]]) {
            if (byte === text.charCodeAt(0)) {
                for (let index = 0; index < text.length; index++)
                    if (await this.byte() !== text.charCodeAt(index))
                        throw new Malformed();
                return value;
            }
        }
        if (byte === 45 || byte >= 48 && byte <= 57)
            return this.number();
        if (byte !== 91 && byte !== 123 || depth >= 127)
            throw new Malformed();
        await this.byte();
        await this.whitespace();
        const maximumEntries = this.limits?.maximumContainerEntries ?? Infinity;
        if (byte === 91) {
            const items = [];
            if (this.peek() === 93) {
                await this.byte();
                return { kind: 'array', items };
            }
            while (true) {
                if (items.length >= maximumEntries)
                    throw new Malformed();
                items.push(await this.value(depth + 1));
                await this.whitespace();
                const separator = await this.byte();
                if (separator === 93)
                    return { kind: 'array', items };
                if (separator !== 44)
                    throw new Malformed();
            }
        }
        const entries = [];
        if (this.peek() === 125) {
            await this.byte();
            return { kind: 'object', entries };
        }
        while (true) {
            if (entries.length >= maximumEntries)
                throw new Malformed();
            await this.whitespace();
            const key = await this.string();
            await this.whitespace();
            if (await this.byte() !== 58)
                throw new Malformed();
            entries.push({ key, value: await this.value(depth + 1) });
            await this.whitespace();
            const separator = await this.byte();
            if (separator === 125)
                return { kind: 'object', entries };
            if (separator !== 44)
                throw new Malformed();
        }
    }
}
class Output {
    sink;
    work;
    buffer = new Uint8Array(QUANTUM);
    used = 0;
    constructor(sink, work) {
        this.sink = sink;
        this.work = work;
    }
    async byte(byte) {
        await this.work.take(1);
        this.buffer[this.used++] = byte;
        if (this.used === QUANTUM)
            await this.flush();
    }
    async ascii(text) { for (let at = 0; at < text.length; at++)
        await this.byte(text.charCodeAt(at)); }
    async flush() {
        if (this.used > 0) {
            const owned = this.buffer.slice(0, this.used);
            this.used = 0;
            await this.sink.write(owned);
        }
    }
}
async function validateScalarString(text, work) {
    for (let at = 0; at < text.length;) {
        const next = (0, utf8_js_1.scalarAt)(text, at);
        if (!next)
            throw Error('invalid_json');
        await work.take((0, utf8_js_1.scalarBytes)(next.scalar).length);
        at = next.next;
    }
}
async function sortedKeys(keys, work) {
    async function compare(left, right) {
        let a = 0;
        let b = 0;
        while (a < left.length && b < right.length) {
            const x = (0, utf8_js_1.scalarAt)(left, a);
            const y = (0, utf8_js_1.scalarAt)(right, b);
            await work.take((0, utf8_js_1.scalarBytes)(x.scalar).length + (0, utf8_js_1.scalarBytes)(y.scalar).length);
            if (x.scalar !== y.scalar)
                return x.scalar < y.scalar ? -1 : 1;
            a = x.next;
            b = y.next;
        }
        return a === left.length ? b === right.length ? 0 : -1 : 1;
    }
    let source = keys;
    for (let width = 1; width < keys.length; width *= 2) {
        const target = new Array(keys.length);
        for (let start = 0; start < keys.length; start += 2 * width) {
            let left = start;
            let right = Math.min(start + width, keys.length);
            const middle = right;
            const end = Math.min(start + 2 * width, keys.length);
            for (let out = start; out < end; out++) {
                await work.take(1);
                target[out] = right >= end || left < middle && await compare(source[left], source[right]) <= 0 ? source[left++] : source[right++];
            }
        }
        source = target;
    }
    return source;
}
async function canonical(value, output, work, active) {
    await work.take(1);
    if (active.has(value))
        throw Error('invalid_json');
    switch (value.kind) {
        case 'null': return output.ascii('null');
        case 'boolean': return output.ascii(value.value ? 'true' : 'false');
        case 'number': {
            const parsed = await numberValue(value.lexeme, work);
            const text = parsed === undefined ? undefined : numbers_js_1.exactScalars.formatSerdeNumber(parsed);
            if (text === undefined)
                throw Error('invalid_json');
            return output.ascii(text);
        }
        case 'string': return quoted(value.value, output, work);
        case 'array': {
            active.add(value);
            await output.byte(91);
            for (let at = 0; at < value.items.length; at++) {
                if (at > 0)
                    await output.byte(44);
                await canonical(value.items[at], output, work, active);
            }
            await output.byte(93);
            active.delete(value);
            return;
        }
        case 'object': {
            active.add(value);
            const last = new Map();
            for (const entry of value.entries) {
                await work.take(1);
                await validateScalarString(entry.key, work);
                last.set(entry.key, entry.value);
            }
            const keys = [];
            for (const key of last.keys()) {
                await work.take(1);
                keys.push(key);
            }
            const ordered = await sortedKeys(keys, work);
            await output.byte(123);
            for (let index = 0; index < ordered.length; index++) {
                const key = ordered[index];
                if (index > 0)
                    await output.byte(44);
                await quoted(key, output, work);
                await output.byte(58);
                await canonical(last.get(key), output, work, active);
            }
            await output.byte(125);
            active.delete(value);
            return;
        }
        default: throw Error('invalid_json');
    }
}
async function quoted(text, output, work) {
    await output.byte(34);
    for (let at = 0; at < text.length;) {
        const next = (0, utf8_js_1.scalarAt)(text, at);
        if (!next)
            throw Error('invalid_json');
        await work.take((0, utf8_js_1.scalarBytes)(next.scalar).length);
        const escape = WRITTEN_ESCAPES[next.scalar];
        if (escape !== undefined)
            await output.ascii(escape);
        else if (next.scalar < 32)
            await output.ascii('\\u' + next.scalar.toString(16).padStart(4, '0'));
        else
            for (const byte of (0, utf8_js_1.scalarBytes)(next.scalar))
                await output.byte(byte);
        at = next.next;
    }
    await output.byte(34);
}
exports.losslessJson = {
    async parse(bytes, options) {
        if (bytes.length > options.maximumBytes)
            return { ok: false, reason: 'too_large' };
        try {
            return { ok: true, value: await new Parser(bytes, new Work(options.yieldToHost), options.limits).parse() };
        }
        catch (error) {
            if (error instanceof Malformed)
                return { ok: false, reason: 'malformed' };
            throw error;
        }
    },
    async writeCanonical(value, sink, yieldToHost) {
        const work = new Work(yieldToHost);
        const output = new Output(sink, work);
        await canonical(value, output, work, new Set());
        await output.flush();
    },
};

return Object.freeze(exports);
})();
modules["encoding/json-pointer.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.lookupJsonPointer = lookupJsonPointer;
/* Source-adapted from serde_json 1.0.151 src/value/mod.rs:259–264,779–797.
 * Upstream crate authors: Erick Tryzelaar <erick.tryzelaar@gmail.com>,
 * David Tolnay <dtolnay@gmail.com>. Selected MIT license (verbatim text below).
 * The owning LICENSE-MIT file contains no separate copyright line.
 *
 * Permission is hereby granted, free of charge, to any
 * person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the
 * Software without restriction, including without
 * limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software
 * is furnished to do so, subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice
 * shall be included in all copies or substantial portions
 * of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
 * ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
 * TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
 * PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
 * SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
 * CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
 * OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
 * IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */
// Input values and pointer strings contain Unicode scalars, as produced by the
// owning lossless JSON parser. No normalization, coercion or mutation is performed.
const MAXIMUM_USIZE = 18446744073709551615n;
function arrayIndex(token) {
    // usize::from_str accepts only ASCII unsigned decimal here; the source
    // explicitly excludes '+' and a non-single-digit leading zero first.
    if (!token.length || token[0] === '+' || token[0] === '0' && token.length !== 1)
        return undefined;
    // Any canonical decimal beyond20 digits overflows a64-bit usize. Bound the
    // work before conversion, even for a pointer containing a very long token.
    if (token.length > 20)
        return undefined;
    let index = 0n;
    for (let at = 0; at < token.length; at++) {
        const digit = token.charCodeAt(at) - 48;
        if (digit < 0 || digit > 9)
            return undefined;
        index = index * 10n + BigInt(digit);
        if (index > MAXIMUM_USIZE)
            return undefined;
    }
    return index;
}
/** Source-equivalent Value::pointer for the locked64-bit owning Rust targets. */
function lookupJsonPointer(value, pointer) {
    if (pointer === '')
        return value;
    if (!pointer.startsWith('/'))
        return undefined;
    let target = value;
    for (const part of pointer.split('/').slice(1)) {
        // These are sequential replacements, not a strict RFC escape validator:
        // '~2' is an ordinary literal and '~01' decodes once to '~1'.
        const token = part.replaceAll('~1', '/').replaceAll('~0', '~');
        if (target?.kind === 'object') {
            const entries = target.entries;
            target = undefined;
            // Raw parser AST objects retain duplicates; generic Serde Value has
            // already resolved them with the last occurrence owning the value.
            for (let at = entries.length - 1; at >= 0; at--) {
                const entry = entries[at];
                if (entry.key === token) {
                    target = entry.value;
                    break;
                }
            }
        }
        else if (target?.kind === 'array') {
            const index = arrayIndex(token);
            // Convert to Number only AFTER proving the exact integer fits the actual
            // JS array. Native usize overflows and huge in-range indices both miss.
            target = index !== undefined && index < BigInt(target.items.length)
                ? target.items[Number(index)] : undefined;
        }
        else
            return undefined;
        if (target === undefined)
            return undefined;
    }
    return target;
}

return Object.freeze(exports);
})();
modules["render/apple-v8-steps-markdown.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../encoding/numbers.js": return modules["encoding/numbers.js"];
case "../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AppleV8StepsMarkdownFailure = void 0;
exports.prepareAppleV8StepsMarkdownBody = prepareAppleV8StepsMarkdownBody;
exports.renderAppleV8StepsMarkdown = renderAppleV8StepsMarkdown;
const numbers_js_1 = require("../encoding/numbers.js");
const utf8_js_1 = require("../encoding/utf8.js");
const maximumBytes = 4_096;
class AppleV8StepsMarkdownFailure extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
        this.name = 'AppleV8StepsMarkdownFailure';
    }
}
exports.AppleV8StepsMarkdownFailure = AppleV8StepsMarkdownFailure;
/** Own the native body before crossing an asynchronous semantic or hash boundary. */
function prepareAppleV8StepsMarkdownBody(document) {
    if (typeof document !== 'object' || document === null) {
        throw new AppleV8StepsMarkdownFailure('invalid_request');
    }
    const fields = Object.keys(document);
    const { lines: sourceLines, trailing_newline: trailing } = document;
    if (fields.length !== 2 || !fields.includes('lines') || !fields.includes('trailing_newline') ||
        !Array.isArray(sourceLines) || typeof trailing !== 'boolean') {
        throw new AppleV8StepsMarkdownFailure('invalid_request');
    }
    const count = sourceLines.length;
    let size = Math.max(0, count - 1) + Number(trailing);
    if (size > maximumBytes)
        throw new AppleV8StepsMarkdownFailure('request_too_large');
    const lines = [];
    for (let index = 0; index < count; index++) {
        const line = sourceLines[index];
        if (typeof line !== 'string')
            throw new AppleV8StepsMarkdownFailure('invalid_request');
        if (line.length > maximumBytes - size)
            throw new AppleV8StepsMarkdownFailure('request_too_large');
        const bytes = (0, utf8_js_1.encodeUtf8)(line);
        if (bytes === undefined || line.includes('\n') || line.includes('\0')) {
            throw new AppleV8StepsMarkdownFailure('invalid_request');
        }
        size += bytes.length;
        if (size > maximumBytes)
            throw new AppleV8StepsMarkdownFailure('request_too_large');
        lines.push(bytes);
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const [index, line] of lines.entries()) {
        if (index > 0)
            body[offset++] = 10;
        body.set(line, offset);
        offset += line.byteLength;
    }
    if (trailing)
        body[offset] = 10;
    return body;
}
/** Render the bounded historical v8 steps witness with default metadata in UTC. */
function renderAppleV8StepsMarkdown(ownerDate, steps, body) {
    const count = typeof steps === 'string' && steps.length <= 19 ? numbers_js_1.exactScalars.parseI64(steps) : undefined;
    if (ownerDate !== '2026-03-15' || count === undefined || count < 0n || count.toString() !== steps) {
        throw new AppleV8StepsMarkdownFailure('invalid_request');
    }
    const header = [
        '---',
        'schema: healthmd.health_data',
        'schema_version: 8',
        'time_context:',
        '  calendar_timezone: UTC',
        '  timestamp_timezone: UTC',
        `date: ${ownerDate}`,
        'type: health-data',
        'raw_capture_status: not_requested',
        'raw_record_count: 0',
        'raw_query_failure_count: 0',
        'raw_integrity_warning_count: 0',
        `steps: ${steps}`,
        'units:',
        '  raw_integrity_warning_count: warnings',
        '  raw_query_failure_count: queries',
        '  raw_record_count: records',
        '  steps: steps',
        '---',
        '',
        '',
    ].join('\n');
    const size = header.length + body.byteLength;
    if (size > maximumBytes)
        throw new AppleV8StepsMarkdownFailure('request_too_large');
    const output = new Uint8Array(size);
    output.set((0, utf8_js_1.encodeUtf8)(header));
    output.set(body, header.length);
    return output;
}

return Object.freeze(exports);
})();
modules["operations/internal/apple-archived-artifact-frame.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.appleArchivedIdentifier = appleArchivedIdentifier;
exports.identifyAppleArchivedArtifact = identifyAppleArchivedArtifact;
const utf8_js_1 = require("../../encoding/utf8.js");
function appleArchivedIdentifier(value, invalid) {
    const bytes = value.length <= 128 ? (0, utf8_js_1.encodeUtf8)(value) : undefined;
    if (!bytes?.length || bytes.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value))
        invalid();
    return bytes;
}
async function hash(sha256, chunks, unavailable) {
    try {
        const digest = await sha256(chunks);
        if (typeof digest === 'string' && digest.length === 64 && /^[0-9a-f]{64}$/u.test(digest))
            return digest;
    }
    catch {
        // Treat diagnostics from the native SHA capability as private.
    }
    return unavailable();
}
/** Shared by the two archived fallback Bases routes, after separate admission. */
async function identifyAppleArchivedArtifact(authority, relativePath, mediaType, writeMode, bytes, sha256) {
    const contentDigest = await hash(sha256, [new Uint8Array(bytes)], authority.unavailable);
    const fields = [authority.requestIdBytes, authority.sessionIdBytes,
        ...[authority.profile, relativePath, mediaType, writeMode, contentDigest].map(value => (0, utf8_js_1.encodeUtf8)(value))];
    const identity = [(0, utf8_js_1.encodeUtf8)('healthmd.artifact_id.v1\0')];
    for (const field of fields) {
        const length = new Uint8Array(8);
        // Profile admission bounds every field below 2^32; preserve Rust's u64 width.
        new DataView(length.buffer).setUint32(4, field.byteLength, false);
        identity.push(length, field);
    }
    return {
        artifact_id: await hash(sha256, identity, authority.unavailable),
        relative_path: relativePath,
        media_type: mediaType,
        write_mode: writeMode,
        byte_count: bytes.byteLength,
        sha256: contentDigest,
    };
}

return Object.freeze(exports);
})();
modules["operations/internal/apple-fallback-bases.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.matchesAppleFallbackPresentation = matchesAppleFallbackPresentation;
exports.renderAppleFallbackBases = renderAppleFallbackBases;
const utf8_js_1 = require("../../encoding/utf8.js");
function matchesAppleFallbackPresentation(value, expected) {
    if (expected === null)
        return value?.kind === 'null';
    if (typeof expected === 'string')
        return value?.kind === 'string' && value.value === expected;
    if (typeof expected === 'number' || typeof expected === 'bigint') {
        return value?.kind === 'number' && value.lexeme === String(expected);
    }
    if (typeof expected === 'boolean')
        return value?.kind === 'boolean' && value.value === expected;
    if (Array.isArray(expected)) {
        return value?.kind === 'array' && value.items.length === expected.length &&
            expected.every((member, index) => matchesAppleFallbackPresentation(value.items[index], member));
    }
    if (value?.kind !== 'object')
        return false;
    const fields = new Map(value.entries.map(({ key, value: field }) => [key, field]));
    const members = Object.entries(expected);
    return fields.size === value.entries.length && fields.size === members.length &&
        members.every(([key, member]) => matchesAppleFallbackPresentation(fields.get(key), member));
}
/** The common bounded historical grammar after profile-specific admission. */
function renderAppleFallbackBases(schemaVersion, data) {
    const { steps, bodyFat } = data;
    // The admitted metrics render and receive unit rows in output-key order.
    return (0, utf8_js_1.encodeUtf8)([
        '---',
        'schema: healthmd.health_data',
        `schema_version: ${schemaVersion}`,
        'time_context:',
        `  calendar_timezone: ${data.calendarTimezone}`,
        '  timestamp_timezone: UTC',
        `${data.frontmatter.date_key}: ${data.ownerDate}`,
        `${data.frontmatter.type_key}: ${data.frontmatter.type_value}`,
        ...(data.customFrontmatter === undefined ? [] : [`fixture: ${data.customFrontmatter.fixture}`]),
        ...(data.placeholder === undefined ? [] : [`${data.placeholder}: `]),
        `raw_capture_status: ${data.rawCaptureStatus}`,
        'raw_record_count: 0',
        'raw_query_failure_count: 0',
        'raw_integrity_warning_count: 0',
        `${bodyFat.frontmatter_key}: ${bodyFat.display_value}`,
        `${steps.frontmatter_key}: ${steps.display_value}`,
        'units:',
        `  ${bodyFat.frontmatter_key}: ${bodyFat.unit}`,
        '  raw_integrity_warning_count: warnings',
        '  raw_query_failure_count: queries',
        '  raw_record_count: records',
        `  ${steps.frontmatter_key}: ${steps.unit}`,
        '---',
        '',
    ].join('\n'));
}

return Object.freeze(exports);
})();
modules["operations/internal/apple-v8-saved-all-four-utc-date-overwrite.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../domain/agent-data-time.js": return modules["domain/agent-data-time.js"];
case "../../encoding/json.js": return modules["encoding/json.js"];
case "../../encoding/json-pointer.js": return modules["encoding/json-pointer.js"];
case "../../encoding/numbers.js": return modules["encoding/numbers.js"];
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
case "../../render/apple-v8-steps-markdown.js": return modules["render/apple-v8-steps-markdown.js"];
case "./apple-archived-artifact-frame.js": return modules["operations/internal/apple-archived-artifact-frame.js"];
case "./apple-fallback-bases.js": return modules["operations/internal/apple-fallback-bases.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AppleV8SavedAllFourUTCDateFailure = void 0;
exports.planAppleV8SavedAllFourUTCDateOverwrite = planAppleV8SavedAllFourUTCDateOverwrite;
const agent_data_time_js_1 = require("../../domain/agent-data-time.js");
const json_js_1 = require("../../encoding/json.js");
const json_pointer_js_1 = require("../../encoding/json-pointer.js");
const numbers_js_1 = require("../../encoding/numbers.js");
const utf8_js_1 = require("../../encoding/utf8.js");
const apple_v8_steps_markdown_js_1 = require("../../render/apple-v8-steps-markdown.js");
const apple_archived_artifact_frame_js_1 = require("./apple-archived-artifact-frame.js");
const apple_fallback_bases_js_1 = require("./apple-fallback-bases.js");
const schema = 'healthmd.private_apple_v8_saved_all_four_overwrite';
const profile = 'apple_health_data_v8';
const publicSchema = 'healthmd.health_data';
const registry = { registry_sha256: '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99', registry_version: 1 };
const utc = 'UTC';
const rawCaptureStatus = 'not_requested';
const requestLimit = 8192;
const frameLimit = 4096;
const frontmatter = { date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data' };
const paths = {
    base_directory: 'Health', bases_suffix: '-bases', filename_template: '{date}', folder_template: '',
    format_folders: { csv: '', json: '', markdown: '', obsidian_bases: '' }, rollup_directory: 'Rollups',
};
const pin = {
    engine: 'shadow', profile, public_schema: publicSchema, public_schema_version: 8, core_api_version: 4,
    semantic_input_version: 1, canonical_model_version: 1, render_input_version: 1, artifact_plan_version: 1,
    ...registry, semantic_profile_revision: 1, render_profile_revision: 2,
    core_source_revision: '6cfa43aed03ee4fea7af55e17680e5ae6b43e27b', calendar_time_zone: utc,
};
const formats = [
    ['csv', '.csv', 'text/csv; charset=utf-8'], ['json', '.json', 'application/json'],
    ['markdown', '.md', 'text/markdown; charset=utf-8'], ['obsidian_bases', '-bases.md', 'text/markdown; charset=utf-8'],
];
class AppleV8SavedAllFourUTCDateFailure extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
        this.name = 'AppleV8SavedAllFourUTCDateFailure';
    }
}
exports.AppleV8SavedAllFourUTCDateFailure = AppleV8SavedAllFourUTCDateFailure;
function invalid() { throw new AppleV8SavedAllFourUTCDateFailure('invalid_request'); }
function assertFrame(actual, expected) {
    if (!(0, apple_fallback_bases_js_1.matchesAppleFallbackPresentation)(actual, expected))
        invalid();
}
function text(value, path) {
    const field = (0, json_pointer_js_1.lookupJsonPointer)(value, path);
    if (field?.kind !== 'string')
        invalid();
    return field.value;
}
function bytes(value) { return (0, utf8_js_1.encodeUtf8)(value) ?? invalid(); }
async function parse(value, maximumBytes) {
    const result = await json_js_1.losslessJson.parse(value, { maximumBytes, yieldToHost: async () => { } });
    if (result.ok)
        return result.value;
    if (result.reason === 'too_large')
        throw new AppleV8SavedAllFourUTCDateFailure('request_too_large');
    return invalid();
}
function reduceSingleton(config, batch, observed, sessionId) {
    const date = text(batch, '/owner_dates/0');
    const owner = (0, agent_data_time_js_1.parseAgentDataStoredDate)(date);
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(date) || date.startsWith('0000-') ||
        date.startsWith('9999-') || owner?.text !== date)
        invalid();
    const decimal = text(batch, '/records/0/value/number/decimal');
    const steps = numbers_js_1.exactScalars.parseI64(decimal);
    if (steps === undefined || steps < 1n || steps.toString() !== decimal)
        invalid();
    const semantic = { profile, profile_revision: 1, registry_sha256: registry.registry_sha256, semantic_input_version: 1, session_id: sessionId };
    assertFrame(config, {
        ...semantic, schema: 'healthmd.semantic_session_config', registry_version: registry.registry_version,
        canonical_model_version: 1, calendar_time_zone: utc,
        disabled_output_keys: [], retain_platform_extensions: false, rollup_periods: [], selected_selection_ids: ['steps'],
    });
    const recordId = `apple-daily-${date}-steps`;
    const value = {
        value_type: 'number', number: { representation: 'unsigned_integer', decimal }, unit: { id: 'count' },
    };
    const fact = { semantic_id: 'steps', output_key: 'steps', aggregation: 'pass_through', value };
    assertFrame(batch, {
        schema: 'healthmd.semantic_input', semantic_input_version: 1, session_id: sessionId, batch_index: 0,
        final_batch: true, owner_dates: [date],
        records: [{
                ...fact, record_id: recordId, owner_date: date, kind: 'sdk_aggregate', source_ordinal: '1',
                selection_ids: ['steps'], attribution: 'direct', attributes: {}, extensions: [], end: null, weight: null,
                start: { epoch_seconds: String(owner.days * 86400n), nanoseconds: 0,
                    calendar_utc_offset_seconds: 0, source_utc_offset_seconds: null },
            }],
    });
    // A sole known direct Steps aggregate passes through unchanged; no sorting,
    // filtering, accumulation, time localization, or public decimal conversion.
    assertFrame(observed, {
        ...semantic, schema: 'healthmd.semantic_result', canonical_model_version: 1, core_api_version: 3,
        state: 'completed', next_batch_index: 1, records_accepted: 1, records_filtered: 0,
        retained_extensions: [], rollups: [], days: [{ owner_date: date, values: [{ ...fact, source_record_ids: [recordId] }] }],
    });
    return { date, decimal, steps };
}
function typed(value) {
    if (typeof value === 'string')
        return { value_type: 'string', value };
    if (typeof value === 'bigint')
        return { value_type: 'number', decimal: String(value) };
    return { value_type: 'object', entries: Object.entries(value).map(([key, member]) => ({ key, value: typed(member) })) };
}
function renderJson(value, depth = 0) {
    if (typeof value === 'string')
        return JSON.stringify(value);
    if (typeof value === 'bigint')
        return String(value);
    const indent = '  '.repeat(depth);
    const fields = Object.entries(value).map(([key, member]) => `${indent}  ${JSON.stringify(key)} : ${renderJson(member, depth + 1)}`);
    return `{\n${fields.join(',\n')}\n${indent}}`;
}
function projectDay({ date, decimal, steps }) {
    // Foundation v8 document insertion order and typed native profile vocabulary.
    const json = {
        activity: { steps }, date, raw_capture_status: rawCaptureStatus, schema: publicSchema, schema_version: 8n,
        time_context: { calendar_timezone: utc, timestamp_timezone: utc }, type: 'health-data',
        unit_system: 'metric', units: { steps: 'steps' },
    };
    const formatted = decimal.replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
    const markdown = {
        lines: [`# Health Data — ${date}`, '', `${formatted} steps`, '', '## Activity', '', `- **Steps:** ${formatted}`],
        trailing_newline: true,
    };
    const rows = [
        ...[
            ['schema', publicSchema], ['schema_version', '8'], ['unit_system', 'metric'],
            ['time_context.calendar_timezone', utc], ['time_context.timestamp_timezone', utc],
        ].map(([key, value]) => [date, 'Metadata', key, value, '', '']),
        [date, 'Raw HealthKit', 'Raw Capture Status', rawCaptureStatus, 'status', ''],
        [date, 'Activity', 'Steps', decimal, 'count'],
    ];
    const day = {
        owner_date: date, title: date, bases_frontmatter_blocks: [], bases_frontmatter_fields: [],
        daily_note: null, extensions: [], individual_entries: [],
        metrics: [{
                category_id: 'activity', category_label: 'Activity', display_value: decimal, frontmatter_key: 'steps',
                json_path: ['activity', 'steps'], label: 'Steps', ordinal: 0, output_key: 'steps', public_value: steps,
                timestamp: null, unit: 'steps',
            }],
        archive_diagnostics: {
            capture_status: rawCaptureStatus, integrity_warning_count: 0, query_failure_count: 0,
            record_count: 0, record_schema: null, record_schema_version: null,
        },
        profile_documents: {
            csv_rows: rows.map(cells => ({ cells })), json_root: typed(json), markdown_body: markdown, semantic_output_keys: ['steps'],
        },
    };
    return { day, json, markdown, rows };
}
function artifactBodies(owned, date, decimal) {
    const csv = ['Date,Category,Metric,Value,Unit,Timestamp', ...owned.rows.map(cells => cells.join(',')), ''].join('\n');
    const front = [
        '---', `schema: ${publicSchema}`, 'schema_version: 8', 'time_context:', `  calendar_timezone: ${utc}`,
        `  timestamp_timezone: ${utc}`, `date: ${date}`, 'type: health-data', `raw_capture_status: ${rawCaptureStatus}`,
        'raw_record_count: 0', 'raw_query_failure_count: 0', 'raw_integrity_warning_count: 0', `steps: ${decimal}`,
        'units:', '  raw_integrity_warning_count: warnings', '  raw_query_failure_count: queries',
        '  raw_record_count: records', '  steps: steps', '---', '',
    ].join('\n');
    const prefix = bytes(front + '\n');
    const body = (0, apple_v8_steps_markdown_js_1.prepareAppleV8StepsMarkdownBody)(owned.markdown);
    const markdown = new Uint8Array(prefix.length + body.length);
    markdown.set(prefix);
    markdown.set(body, prefix.length);
    return [bytes(csv), bytes(renderJson(owned.json)), markdown, bytes(front)];
}
function validateRender(config, batch, owned, requestId, sessionId) {
    assertFrame(config, {
        schema: 'healthmd.render_session_config', profile, profile_revision: 1, canonical_model_version: 1,
        artifact_plan_version: 1, ...registry, calendar_time_zone: utc, render_input_version: 1, render_profile_revision: 2,
        request_id: requestId, session_id: sessionId, formats: formats.map(([format]) => format),
        write_mode: 'overwrite', api: null, rollups: null, locale: 'en-US', unit_system: 'metric',
        raw_capture_status: rawCaptureStatus, paths, frontmatter, custom_frontmatter: {}, disabled_frontmatter_keys: [],
        placeholder_frontmatter: [], group_by_category: true, include_metadata: true, include_platform_extensions: false,
        markdown: { bullet: '-', custom_template: null, include_summary: true, section_header_level: 2, use_emoji: false },
    });
    assertFrame(batch, {
        schema: 'healthmd.render_input', session_id: sessionId, batch_index: 0, final_batch: true,
        render_input_version: 1, days: [owned.day],
    });
}
/** Compare the saved UTC Steps singleton with no destination or promotion authority. */
async function planAppleV8SavedAllFourUTCDateOverwrite(input, sha256, cancellation) {
    const check = () => {
        if (cancellation?.isCancelled())
            throw new AppleV8SavedAllFourUTCDateFailure('cancelled');
    };
    if (!(input instanceof Uint8Array))
        invalid();
    if (input.byteLength > requestLimit)
        throw new AppleV8SavedAllFourUTCDateFailure('request_too_large');
    check();
    const request = await parse(new Uint8Array(input), requestLimit);
    const requestId = text(request, '/request_id');
    const sessionId = text(request, '/session_id');
    const authority = {
        profile,
        requestIdBytes: (0, apple_archived_artifact_frame_js_1.appleArchivedIdentifier)(requestId, invalid),
        sessionIdBytes: (0, apple_archived_artifact_frame_js_1.appleArchivedIdentifier)(sessionId, invalid),
        unavailable: () => { throw new AppleV8SavedAllFourUTCDateFailure('hash_unavailable'); },
    };
    const frames = {
        semantic_configuration: text(request, '/semantic_configuration'),
        semantic_batch: text(request, '/semantic_batch'),
        semantic_result: text(request, '/semantic_result'),
        render_configuration: text(request, '/render_configuration'),
        render_batch: text(request, '/render_batch'),
    };
    assertFrame(request, { schema, version: 1, request_id: requestId, session_id: sessionId, pin, ...frames });
    const [semanticConfig, semanticBatch, semanticResult, renderConfig, renderBatch] = await Promise.all([
        parse(bytes(frames.semantic_configuration), frameLimit), parse(bytes(frames.semantic_batch), frameLimit),
        parse(bytes(frames.semantic_result), frameLimit), parse(bytes(frames.render_configuration), frameLimit),
        parse(bytes(frames.render_batch), frameLimit),
    ]);
    const reduced = reduceSingleton(semanticConfig, semanticBatch, semanticResult, sessionId);
    const owned = projectDay(reduced);
    validateRender(renderConfig, renderBatch, owned, requestId, sessionId);
    const artifactBytes = artifactBodies(owned, reduced.date, reduced.decimal);
    check();
    const guardedSha = async (parts) => {
        check();
        const digest = await sha256(parts.map(part => new Uint8Array(part)));
        check();
        return digest;
    };
    const items = [];
    try {
        for (const [index, [, suffix, media]] of formats.entries()) {
            const path = `${paths.base_directory}/${reduced.date}${suffix}`;
            items.push(await (0, apple_archived_artifact_frame_js_1.identifyAppleArchivedArtifact)(authority, path, media, 'overwrite', artifactBytes[index], guardedSha));
        }
    }
    catch (error) {
        // The artifact helper intentionally sanitizes errors from all SHA ports.
        check();
        throw error;
    }
    check();
    return {
        plan: { schema: 'healthmd.artifact_plan', artifact_plan_version: 1, request_id: requestId, session_id: sessionId,
            profile, items, total_byte_count: items.reduce((sum, item) => sum + item.byte_count, 0) },
        artifactBytes,
    };
}

return Object.freeze(exports);
})();
modules["encoding/base64-url.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.encodeBase64UrlNoPad = encodeBase64UrlNoPad;
// Portable URL_SAFE_NO_PAD byte encoding shared by stored-data chunk operations.
function encodeBase64UrlNoPad(bytes) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let result = '';
    for (let at = 0; at < bytes.length; at += 3) {
        const a = bytes[at], b = bytes[at + 1], c = bytes[at + 2];
        result += alphabet[a >> 2] + alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)];
        if (b !== undefined)
            result += alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)];
        if (c !== undefined)
            result += alphabet[c & 63];
    }
    return result;
}

return Object.freeze(exports);
})();

return (() => {
// Scoped read-only Apple v8 date-aware Steps overwrite conformance.
const planner = modules["operations/internal/apple-v8-saved-all-four-utc-date-overwrite.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const {encodeBase64UrlNoPad} = modules["encoding/base64-url.js"];
const maximumRequestBytes = 8192;
const maximumBytes = 4096;
let running = false;
let exchanges = 0;
let pending = null;
let cancelled = false;
let lastToken = 0;

function rejectRequest() {
  throw new Error("apple_v8_date_probe_request_rejected");
}

function isDigest(digest) {
  return typeof digest === "string" && digest.length === 64 && /^[0-9a-f]{64}$/.test(digest);
}

function sha256(chunks) {
  if (!running || cancelled || pending !== null || exchanges >= 8 || lastToken >= 2147483647) rejectRequest();
  let count = 0;
  let hex = "";
  for (const chunk of chunks) {
    count += chunk.length;
    if (count >= maximumBytes) rejectRequest();
    for (const byte of chunk) hex += byte.toString(16).padStart(2, "0");
  }
  if (count === 0) rejectRequest();
  exchanges++;
  const token = ++lastToken;
  return new Promise((resolve, reject) => {
    pending = {token, hex, offered: false, resolve, reject};
  });
}

function takeHashRequest() {
  if (pending === null || pending.offered) return null;
  pending.offered = true;
  return Object.freeze({token: pending.token, hex: pending.hex});
}

function isCurrentOffer(token) {
  return running && pending !== null && pending.offered && token === pending.token;
}

function finishHash(token, digest) {
  if (!isCurrentOffer(token)) return false;
  const request = pending;
  pending = null;
  if (isDigest(digest)) {
    request.resolve(digest);
  } else {
    request.reject(new Error("apple_v8_date_probe_hash_rejected"));
  }
  return true;
}

function cancel(token) {
  if (!isCurrentOffer(token) || cancelled) return false;
  // The port must release the in-flight SHA custody before the plan settles.
  cancelled = true;
  return true;
}

function base64(bytes) {
  const text = encodeBase64UrlNoPad(bytes).replaceAll("-", "+").replaceAll("_", "/");
  return text + "=".repeat((4 - text.length % 4) % 4);
}

async function execute(request) {
  if (running || typeof request !== "string" || request.length > maximumRequestBytes) rejectRequest();
  running = true;
  exchanges = 0;
  cancelled = false;
  try {
    const input = encodeUtf8(request);
    if (input === undefined || input.length > maximumRequestBytes) rejectRequest();
    const {plan, artifactBytes} = await planner.planAppleV8SavedAllFourUTCDateOverwrite(input, sha256, {isCancelled: () => cancelled});
    if (exchanges !== 8 || pending !== null || artifactBytes.length !== 4 || plan.items.length !== 4) rejectRequest();
    const result = JSON.stringify({
      ...plan,
      items: plan.items.map(({byte_count, sha256: digest, ...identity}, index) =>
        ({...identity, content_base64: base64(artifactBytes[index]), byte_count, sha256: digest})),
    });
    const resultBytes = encodeUtf8(result);
    if (resultBytes === undefined || resultBytes.length > maximumBytes) rejectRequest();
    return result;
  } catch (error) {
    if (cancelled && error?.message === 'cancelled') throw new Error("apple_v8_date_probe_cancelled");
    rejectRequest();
  } finally {
    running = false;
    pending = null;
  }
}

return Object.freeze({execute, takeHashRequest, finishHash, cancel});
})();

})();
