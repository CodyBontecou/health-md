globalThis.HealthMdAppleV11SleepRangeSessionCallableHost = (() => {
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
    at = 0;
    constructor(bytes, work) {
        this.bytes = bytes;
        this.work = work;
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
        while (true) {
            const code = this.peek();
            if (code < 0 || code < 32)
                throw new Malformed();
            if (code === 34) {
                await this.byte();
                return value;
            }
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
        if (byte === 91) {
            const items = [];
            if (this.peek() === 93) {
                await this.byte();
                return { kind: 'array', items };
            }
            while (true) {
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
            return { ok: true, value: await new Parser(bytes, new Work(options.yieldToHost)).parse() };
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
modules["generated/apple-v11-standard-range.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.appleV11StandardOutputs = void 0;
// Generated from the pinned Apple v11 registry and data dictionary by scripts/generate.mjs.
exports.appleV11StandardOutputs = [
    { "key": "steps", "selection": "steps", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Activity", "label": "Steps", "publicUnit": "steps", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "walking_running_km", "selection": "distance_walking_running", "rule": "sum", "kind": "binary64", "unit": "kilometer", "category": "Activity", "label": "Walking + Running Distance", "publicUnit": "km", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "walking_running_mi", "selection": "distance_walking_running", "rule": "sum", "kind": "binary64", "unit": "mile", "category": "Activity", "label": "Walking + Running Distance", "publicUnit": "mi", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "swimming_m", "selection": "distance_swimming", "rule": "sum", "kind": "binary64", "unit": "meter", "category": "Activity", "label": "Swimming Distance", "publicUnit": "m", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "wheelchair_km", "selection": "distance_wheelchair", "rule": "sum", "kind": "binary64", "unit": "kilometer", "category": "Activity", "label": "Wheelchair Distance", "publicUnit": "km", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "wheelchair_mi", "selection": "distance_wheelchair", "rule": "sum", "kind": "binary64", "unit": "mile", "category": "Activity", "label": "Wheelchair Distance", "publicUnit": "mi", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "downhill_snow_km", "selection": "distance_downhill_snow", "rule": "sum", "kind": "binary64", "unit": "kilometer", "category": "Activity", "label": "Downhill Snow Sports Distance", "publicUnit": "km", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "downhill_snow_mi", "selection": "distance_downhill_snow", "rule": "sum", "kind": "binary64", "unit": "mile", "category": "Activity", "label": "Downhill Snow Sports Distance", "publicUnit": "mi", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "active_calories", "selection": "active_energy", "rule": "sum", "kind": "binary64", "unit": "kilocalorie", "category": "Activity", "label": "Active Energy", "publicUnit": "kcal", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "basal_calories", "selection": "basal_energy", "rule": "sum", "kind": "binary64", "unit": "kilocalorie", "category": "Activity", "label": "Resting Energy", "publicUnit": "kcal", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "exercise_minutes", "selection": "exercise_time", "rule": "sum", "kind": "binary64", "unit": "minute", "category": "Activity", "label": "Exercise Time", "publicUnit": "min", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "stand_time_minutes", "selection": "stand_time", "rule": "sum", "kind": "binary64", "unit": "minute", "category": "Activity", "label": "Stand Time", "publicUnit": "min", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "stand_hours", "selection": "stand_hours", "rule": "sum", "kind": "signed_integer", "unit": "hour", "category": "Activity", "label": "Stand Hours", "publicUnit": "hours", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "move_minutes", "selection": "move_time", "rule": "sum", "kind": "binary64", "unit": "minute", "category": "Activity", "label": "Move Time", "publicUnit": "min", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "flights_climbed", "selection": "flights_climbed", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Activity", "label": "Flights Climbed", "publicUnit": "floors", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "swimming_strokes", "selection": "swimming_strokes", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Activity", "label": "Swimming Strokes", "publicUnit": "strokes", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "wheelchair_pushes", "selection": "push_count", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Activity", "label": "Wheelchair Pushes", "publicUnit": "pushes", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "vo2_max", "selection": "vo2_max", "rule": "latest", "kind": "binary64", "unit": "milliliter_per_kilogram_minute", "category": "Activity", "label": "Cardio Fitness", "publicUnit": "mL/kg/min", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "vo2_max_source_uuid", "selection": "vo2_max", "rule": "latest", "kind": "text", "unit": "", "category": "Activity", "label": "Cardio Fitness", "publicUnit": "uuid", "notes": "Keep the latest provenance value and report value counts across captured days.", "statistics": ["latest", "value_counts", "days_counted"] },
    { "key": "vo2_max_source_start", "selection": "vo2_max", "rule": "latest", "kind": "text", "unit": "", "category": "Activity", "label": "Cardio Fitness", "publicUnit": "datetime", "notes": "Keep the latest provenance value and report value counts across captured days.", "statistics": ["latest", "value_counts", "days_counted"] },
    { "key": "vo2_max_source_end", "selection": "vo2_max", "rule": "latest", "kind": "text", "unit": "", "category": "Activity", "label": "Cardio Fitness", "publicUnit": "datetime", "notes": "Keep the latest provenance value and report value counts across captured days.", "statistics": ["latest", "value_counts", "days_counted"] },
    { "key": "vo2_max_carried_forward", "selection": "vo2_max", "rule": "latest", "kind": "boolean", "unit": "", "category": "Activity", "label": "Cardio Fitness", "publicUnit": "boolean", "notes": "Keep the latest provenance value and report value counts across captured days.", "statistics": ["latest", "value_counts", "days_counted"] },
    { "key": "vo2_max_age_seconds", "selection": "vo2_max", "rule": "latest", "kind": "binary64", "unit": "second", "category": "Activity", "label": "Cardio Fitness", "publicUnit": "seconds", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "physical_effort", "selection": "physical_effort", "rule": "average", "kind": "binary64", "unit": "kilocalorie_per_hour_kilogram", "category": "Activity", "label": "Physical Effort", "publicUnit": "kcal/hr/kg", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "average_heart_rate", "selection": "heart_rate_avg", "rule": "average", "kind": "binary64", "unit": "beat_per_minute", "category": "Heart", "label": "Average Heart Rate", "publicUnit": "bpm", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "heart_rate_min", "selection": "heart_rate_min", "rule": "minimum", "kind": "binary64", "unit": "beat_per_minute", "category": "Heart", "label": "Minimum Heart Rate", "publicUnit": "bpm", "notes": "Use the minimum of exported daily minima for the period minimum.", "statistics": ["minimum", "average_of_daily_values", "maximum_daily_value", "days_counted"] },
    { "key": "heart_rate_max", "selection": "heart_rate_max", "rule": "maximum", "kind": "binary64", "unit": "beat_per_minute", "category": "Heart", "label": "Maximum Heart Rate", "publicUnit": "bpm", "notes": "Use the maximum of exported daily maxima for the period maximum.", "statistics": ["maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"] },
    { "key": "resting_heart_rate", "selection": "resting_heart_rate", "rule": "average", "kind": "binary64", "unit": "beat_per_minute", "category": "Heart", "label": "Resting Heart Rate", "publicUnit": "bpm", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "walking_heart_rate", "selection": "walking_heart_rate", "rule": "average", "kind": "binary64", "unit": "beat_per_minute", "category": "Heart", "label": "Walking Heart Rate Average", "publicUnit": "bpm", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "hrv_ms", "selection": "hrv", "rule": "average", "kind": "binary64", "unit": "millisecond", "category": "Heart", "label": "Heart Rate Variability", "publicUnit": "ms", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "heart_rate_recovery", "selection": "heart_rate_recovery", "rule": "average", "kind": "binary64", "unit": "beat_per_minute", "category": "Heart", "label": "Heart Rate Recovery", "publicUnit": "bpm", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "afib_burden_percent", "selection": "afib_burden", "rule": "average", "kind": "binary64", "unit": "percent_0_100", "category": "Heart", "label": "Atrial Fibrillation Burden", "publicUnit": "percent", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "respiratory_rate", "selection": "respiratory_rate", "rule": "average", "kind": "binary64", "unit": "breath_per_minute", "category": "Respiratory", "label": "Respiratory Rate", "publicUnit": "breaths/min", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "respiratory_rate_avg", "selection": "respiratory_rate", "rule": "average", "kind": "binary64", "unit": "breath_per_minute", "category": "Respiratory", "label": "Respiratory Rate", "publicUnit": "breaths/min", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "respiratory_rate_min", "selection": "respiratory_rate", "rule": "minimum", "kind": "binary64", "unit": "breath_per_minute", "category": "Respiratory", "label": "Respiratory Rate", "publicUnit": "breaths/min", "notes": "Use the minimum of exported daily minima for the period minimum.", "statistics": ["minimum", "average_of_daily_values", "maximum_daily_value", "days_counted"] },
    { "key": "respiratory_rate_max", "selection": "respiratory_rate", "rule": "maximum", "kind": "binary64", "unit": "breath_per_minute", "category": "Respiratory", "label": "Respiratory Rate", "publicUnit": "breaths/min", "notes": "Use the maximum of exported daily maxima for the period maximum.", "statistics": ["maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"] },
    { "key": "blood_oxygen", "selection": "blood_oxygen", "rule": "average", "kind": "binary64", "unit": "percent_0_100", "category": "Respiratory", "label": "Blood Oxygen", "publicUnit": "percent", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "blood_oxygen_avg", "selection": "blood_oxygen", "rule": "average", "kind": "binary64", "unit": "percent_0_100", "category": "Respiratory", "label": "Blood Oxygen", "publicUnit": "percent", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "blood_oxygen_min", "selection": "blood_oxygen", "rule": "minimum", "kind": "binary64", "unit": "percent_0_100", "category": "Respiratory", "label": "Blood Oxygen", "publicUnit": "percent", "notes": "Use the minimum of exported daily minima for the period minimum.", "statistics": ["minimum", "average_of_daily_values", "maximum_daily_value", "days_counted"] },
    { "key": "blood_oxygen_max", "selection": "blood_oxygen", "rule": "maximum", "kind": "binary64", "unit": "percent_0_100", "category": "Respiratory", "label": "Blood Oxygen", "publicUnit": "percent", "notes": "Use the maximum of exported daily maxima for the period maximum.", "statistics": ["maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"] },
    { "key": "forced_vital_capacity_l", "selection": "forced_vital_capacity", "rule": "average", "kind": "binary64", "unit": "liter", "category": "Respiratory", "label": "Forced Vital Capacity", "publicUnit": "L", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "fev1_l", "selection": "fev1", "rule": "average", "kind": "binary64", "unit": "liter", "category": "Respiratory", "label": "Forced Expiratory Volume (FEV1)", "publicUnit": "L", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "peak_expiratory_flow", "selection": "peak_expiratory_flow", "rule": "average", "kind": "binary64", "unit": "liter_per_minute", "category": "Respiratory", "label": "Peak Expiratory Flow Rate", "publicUnit": "L/min", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "inhaler_usage", "selection": "inhaler_usage", "rule": "sum", "kind": "binary64", "unit": "count", "category": "Respiratory", "label": "Inhaler Usage", "publicUnit": "uses", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "body_temperature", "selection": "body_temperature", "rule": "average", "kind": "binary64", "unit": "degree_celsius", "category": "Vitals", "label": "Body Temperature", "publicUnit": "°C", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "body_temperature_avg", "selection": "body_temperature", "rule": "average", "kind": "binary64", "unit": "degree_celsius", "category": "Vitals", "label": "Body Temperature", "publicUnit": "°C", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "body_temperature_min", "selection": "body_temperature", "rule": "minimum", "kind": "binary64", "unit": "degree_celsius", "category": "Vitals", "label": "Body Temperature", "publicUnit": "°C", "notes": "Use the minimum of exported daily minima for the period minimum.", "statistics": ["minimum", "average_of_daily_values", "maximum_daily_value", "days_counted"] },
    { "key": "body_temperature_max", "selection": "body_temperature", "rule": "maximum", "kind": "binary64", "unit": "degree_celsius", "category": "Vitals", "label": "Body Temperature", "publicUnit": "°C", "notes": "Use the maximum of exported daily maxima for the period maximum.", "statistics": ["maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"] },
    { "key": "basal_body_temperature", "selection": "basal_body_temperature", "rule": "average", "kind": "binary64", "unit": "degree_celsius", "category": "Vitals", "label": "Basal Body Temperature", "publicUnit": "°C", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "wrist_temperature", "selection": "wrist_temperature", "rule": "average", "kind": "binary64", "unit": "degree_celsius", "category": "Vitals", "label": "Wrist Temperature", "publicUnit": "°C", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "blood_pressure_systolic", "selection": "blood_pressure_systolic", "rule": "average", "kind": "binary64", "unit": "millimeter_hg", "category": "Vitals", "label": "Blood Pressure (Systolic)", "publicUnit": "mmHg", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "blood_pressure_systolic_avg", "selection": "blood_pressure_systolic", "rule": "average", "kind": "binary64", "unit": "millimeter_hg", "category": "Vitals", "label": "Blood Pressure (Systolic)", "publicUnit": "mmHg", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "blood_pressure_systolic_min", "selection": "blood_pressure_systolic", "rule": "minimum", "kind": "binary64", "unit": "millimeter_hg", "category": "Vitals", "label": "Blood Pressure (Systolic)", "publicUnit": "mmHg", "notes": "Use the minimum of exported daily minima for the period minimum.", "statistics": ["minimum", "average_of_daily_values", "maximum_daily_value", "days_counted"] },
    { "key": "blood_pressure_systolic_max", "selection": "blood_pressure_systolic", "rule": "maximum", "kind": "binary64", "unit": "millimeter_hg", "category": "Vitals", "label": "Blood Pressure (Systolic)", "publicUnit": "mmHg", "notes": "Use the maximum of exported daily maxima for the period maximum.", "statistics": ["maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"] },
    { "key": "blood_pressure_diastolic", "selection": "blood_pressure_diastolic", "rule": "average", "kind": "binary64", "unit": "millimeter_hg", "category": "Vitals", "label": "Blood Pressure (Diastolic)", "publicUnit": "mmHg", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "blood_pressure_diastolic_avg", "selection": "blood_pressure_diastolic", "rule": "average", "kind": "binary64", "unit": "millimeter_hg", "category": "Vitals", "label": "Blood Pressure (Diastolic)", "publicUnit": "mmHg", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "blood_pressure_diastolic_min", "selection": "blood_pressure_diastolic", "rule": "minimum", "kind": "binary64", "unit": "millimeter_hg", "category": "Vitals", "label": "Blood Pressure (Diastolic)", "publicUnit": "mmHg", "notes": "Use the minimum of exported daily minima for the period minimum.", "statistics": ["minimum", "average_of_daily_values", "maximum_daily_value", "days_counted"] },
    { "key": "blood_pressure_diastolic_max", "selection": "blood_pressure_diastolic", "rule": "maximum", "kind": "binary64", "unit": "millimeter_hg", "category": "Vitals", "label": "Blood Pressure (Diastolic)", "publicUnit": "mmHg", "notes": "Use the maximum of exported daily maxima for the period maximum.", "statistics": ["maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"] },
    { "key": "blood_glucose", "selection": "blood_glucose", "rule": "average", "kind": "binary64", "unit": "milligram_per_deciliter", "category": "Vitals", "label": "Blood Glucose", "publicUnit": "mg/dL", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "blood_glucose_avg", "selection": "blood_glucose", "rule": "average", "kind": "binary64", "unit": "milligram_per_deciliter", "category": "Vitals", "label": "Blood Glucose", "publicUnit": "mg/dL", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "blood_glucose_min", "selection": "blood_glucose", "rule": "minimum", "kind": "binary64", "unit": "milligram_per_deciliter", "category": "Vitals", "label": "Blood Glucose", "publicUnit": "mg/dL", "notes": "Use the minimum of exported daily minima for the period minimum.", "statistics": ["minimum", "average_of_daily_values", "maximum_daily_value", "days_counted"] },
    { "key": "blood_glucose_max", "selection": "blood_glucose", "rule": "maximum", "kind": "binary64", "unit": "milligram_per_deciliter", "category": "Vitals", "label": "Blood Glucose", "publicUnit": "mg/dL", "notes": "Use the maximum of exported daily maxima for the period maximum.", "statistics": ["maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"] },
    { "key": "electrodermal_activity", "selection": "electrodermal_activity", "rule": "average", "kind": "binary64", "unit": "microsiemens", "category": "Vitals", "label": "Electrodermal Activity", "publicUnit": "µS", "notes": "Daily value is the latest sample for that day; period summaries average daily values while also preserving the latest value.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "weight_kg", "selection": "weight", "rule": "latest", "kind": "binary64", "unit": "kilogram", "category": "Body Measurements", "label": "Weight", "publicUnit": "kg", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "height_m", "selection": "height", "rule": "latest", "kind": "binary64", "unit": "meter", "category": "Body Measurements", "label": "Height", "publicUnit": "m", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "bmi", "selection": "bmi", "rule": "latest", "kind": "binary64", "unit": "kilogram_per_square_meter", "category": "Body Measurements", "label": "Body Mass Index", "publicUnit": "kg/m²", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "body_fat_percent", "selection": "body_fat", "rule": "latest", "kind": "binary64", "unit": "percent_0_100", "category": "Body Measurements", "label": "Body Fat Percentage", "publicUnit": "percent", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "lean_body_mass_kg", "selection": "lean_body_mass", "rule": "latest", "kind": "binary64", "unit": "kilogram", "category": "Body Measurements", "label": "Lean Body Mass", "publicUnit": "kg", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "waist_circumference_cm", "selection": "waist_circumference", "rule": "latest", "kind": "binary64", "unit": "centimeter", "category": "Body Measurements", "label": "Waist Circumference", "publicUnit": "cm", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "walking_speed", "selection": "walking_speed", "rule": "average", "kind": "binary64", "unit": "meter_per_second", "category": "Mobility", "label": "Walking Speed", "publicUnit": "m/s", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "step_length_cm", "selection": "walking_step_length", "rule": "average", "kind": "binary64", "unit": "centimeter", "category": "Mobility", "label": "Walking Step Length", "publicUnit": "cm", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "double_support_percent", "selection": "walking_double_support", "rule": "average", "kind": "binary64", "unit": "percent_0_100", "category": "Mobility", "label": "Double Support Time", "publicUnit": "percent", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "walking_asymmetry_percent", "selection": "walking_asymmetry", "rule": "average", "kind": "binary64", "unit": "percent_0_100", "category": "Mobility", "label": "Walking Asymmetry", "publicUnit": "percent", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "walking_steadiness_percent", "selection": "walking_steadiness", "rule": "latest", "kind": "binary64", "unit": "percent_0_100", "category": "Mobility", "label": "Walking Steadiness", "publicUnit": "percent", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "stair_ascent_speed", "selection": "stair_ascent_speed", "rule": "average", "kind": "binary64", "unit": "meter_per_second", "category": "Mobility", "label": "Stair Ascent Speed", "publicUnit": "m/s", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "stair_descent_speed", "selection": "stair_descent_speed", "rule": "average", "kind": "binary64", "unit": "meter_per_second", "category": "Mobility", "label": "Stair Descent Speed", "publicUnit": "m/s", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "six_min_walk_m", "selection": "six_minute_walk", "rule": "latest", "kind": "binary64", "unit": "meter", "category": "Mobility", "label": "Six-Minute Walk Distance", "publicUnit": "m", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "running_speed", "selection": "running_speed", "rule": "average", "kind": "binary64", "unit": "meter_per_second", "category": "Mobility", "label": "Running Speed", "publicUnit": "m/s", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "running_stride_length_m", "selection": "running_stride_length", "rule": "average", "kind": "binary64", "unit": "meter", "category": "Mobility", "label": "Running Stride Length", "publicUnit": "m", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "running_ground_contact_ms", "selection": "running_ground_contact", "rule": "average", "kind": "binary64", "unit": "millisecond", "category": "Mobility", "label": "Running Ground Contact Time", "publicUnit": "ms", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "running_vertical_oscillation_cm", "selection": "running_vertical_oscillation", "rule": "average", "kind": "binary64", "unit": "centimeter", "category": "Mobility", "label": "Running Vertical Oscillation", "publicUnit": "cm", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "running_power_w", "selection": "running_power", "rule": "average", "kind": "binary64", "unit": "watt", "category": "Mobility", "label": "Running Power", "publicUnit": "W", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "cycling_km", "selection": "cycling_distance", "rule": "sum", "kind": "binary64", "unit": "kilometer", "category": "Cycling", "label": "Cycling Distance", "publicUnit": "km", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "cycling_mi", "selection": "cycling_distance", "rule": "sum", "kind": "binary64", "unit": "mile", "category": "Cycling", "label": "Cycling Distance", "publicUnit": "mi", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "cycling_speed", "selection": "cycling_speed", "rule": "average", "kind": "binary64", "unit": "meter_per_second", "category": "Cycling", "label": "Cycling Speed", "publicUnit": "m/s", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "cycling_power_w", "selection": "cycling_power", "rule": "average", "kind": "binary64", "unit": "watt", "category": "Cycling", "label": "Cycling Power", "publicUnit": "W", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "cycling_cadence_rpm", "selection": "cycling_cadence", "rule": "average", "kind": "binary64", "unit": "revolution_per_minute", "category": "Cycling", "label": "Cycling Cadence", "publicUnit": "rpm", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "cycling_ftp_w", "selection": "cycling_ftp", "rule": "latest", "kind": "binary64", "unit": "watt", "category": "Cycling", "label": "Functional Threshold Power", "publicUnit": "W", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "dietary_calories", "selection": "dietary_energy", "rule": "sum", "kind": "binary64", "unit": "kilocalorie", "category": "Nutrition", "label": "Dietary Energy", "publicUnit": "kcal", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "protein_g", "selection": "dietary_protein", "rule": "sum", "kind": "binary64", "unit": "gram", "category": "Nutrition", "label": "Protein", "publicUnit": "g", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "carbohydrates_g", "selection": "dietary_carbs", "rule": "sum", "kind": "binary64", "unit": "gram", "category": "Nutrition", "label": "Carbohydrates", "publicUnit": "g", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "fat_g", "selection": "dietary_fat", "rule": "sum", "kind": "binary64", "unit": "gram", "category": "Nutrition", "label": "Total Fat", "publicUnit": "g", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "saturated_fat_g", "selection": "dietary_fat_saturated", "rule": "sum", "kind": "binary64", "unit": "gram", "category": "Nutrition", "label": "Saturated Fat", "publicUnit": "g", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "monounsaturated_fat_g", "selection": "dietary_fat_mono", "rule": "sum", "kind": "binary64", "unit": "gram", "category": "Nutrition", "label": "Monounsaturated Fat", "publicUnit": "g", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "polyunsaturated_fat_g", "selection": "dietary_fat_poly", "rule": "sum", "kind": "binary64", "unit": "gram", "category": "Nutrition", "label": "Polyunsaturated Fat", "publicUnit": "g", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "cholesterol_mg", "selection": "dietary_cholesterol", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Nutrition", "label": "Cholesterol", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "fiber_g", "selection": "dietary_fiber", "rule": "sum", "kind": "binary64", "unit": "gram", "category": "Nutrition", "label": "Fiber", "publicUnit": "g", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "sugar_g", "selection": "dietary_sugar", "rule": "sum", "kind": "binary64", "unit": "gram", "category": "Nutrition", "label": "Sugar", "publicUnit": "g", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "sodium_mg", "selection": "dietary_sodium", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Nutrition", "label": "Sodium", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "water_l", "selection": "dietary_water", "rule": "sum", "kind": "binary64", "unit": "liter", "category": "Nutrition", "label": "Water", "publicUnit": "L", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "caffeine_mg", "selection": "dietary_caffeine", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Nutrition", "label": "Caffeine", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "vitamin_a_ug", "selection": "vitamin_a", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Vitamins", "label": "Vitamin A", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "vitamin_b6_mg", "selection": "vitamin_b6", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Vitamins", "label": "Vitamin B6", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "vitamin_b12_ug", "selection": "vitamin_b12", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Vitamins", "label": "Vitamin B12", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "vitamin_c_mg", "selection": "vitamin_c", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Vitamins", "label": "Vitamin C", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "vitamin_d_ug", "selection": "vitamin_d", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Vitamins", "label": "Vitamin D", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "vitamin_e_mg", "selection": "vitamin_e", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Vitamins", "label": "Vitamin E", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "vitamin_k_ug", "selection": "vitamin_k", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Vitamins", "label": "Vitamin K", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "thiamin_mg", "selection": "thiamin", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Vitamins", "label": "Thiamin (B1)", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "riboflavin_mg", "selection": "riboflavin", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Vitamins", "label": "Riboflavin (B2)", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "niacin_mg", "selection": "niacin", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Vitamins", "label": "Niacin (B3)", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "folate_ug", "selection": "folate", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Vitamins", "label": "Folate", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "biotin_ug", "selection": "biotin", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Vitamins", "label": "Biotin", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "pantothenic_acid_mg", "selection": "pantothenic_acid", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Vitamins", "label": "Pantothenic Acid (B5)", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "calcium_mg", "selection": "calcium", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Minerals", "label": "Calcium", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "iron_mg", "selection": "iron", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Minerals", "label": "Iron", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "potassium_mg", "selection": "potassium", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Minerals", "label": "Potassium", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "magnesium_mg", "selection": "magnesium", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Minerals", "label": "Magnesium", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "phosphorus_mg", "selection": "phosphorus", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Minerals", "label": "Phosphorus", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "zinc_mg", "selection": "zinc", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Minerals", "label": "Zinc", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "selenium_ug", "selection": "selenium", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Minerals", "label": "Selenium", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "copper_mg", "selection": "copper", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Minerals", "label": "Copper", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "manganese_mg", "selection": "manganese", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Minerals", "label": "Manganese", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "chromium_ug", "selection": "chromium", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Minerals", "label": "Chromium", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "molybdenum_ug", "selection": "molybdenum", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Minerals", "label": "Molybdenum", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "chloride_mg", "selection": "chloride", "rule": "sum", "kind": "binary64", "unit": "milligram", "category": "Minerals", "label": "Chloride", "publicUnit": "mg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "iodine_ug", "selection": "iodine", "rule": "sum", "kind": "binary64", "unit": "microgram", "category": "Minerals", "label": "Iodine", "publicUnit": "µg", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "headphone_audio_db", "selection": "headphone_audio", "rule": "average", "kind": "binary64", "unit": "decibel", "category": "Hearing", "label": "Headphone Audio Level", "publicUnit": "dB", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "environmental_sound_db", "selection": "environmental_audio", "rule": "average", "kind": "binary64", "unit": "decibel", "category": "Hearing", "label": "Environmental Sound Level", "publicUnit": "dB", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "mindful_minutes", "selection": "mindful_minutes", "rule": "sum", "kind": "binary64", "unit": "minute", "category": "Mindfulness", "label": "Mindful Minutes", "publicUnit": "min", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "mindful_sessions", "selection": "mindful_sessions", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Mindfulness", "label": "Mindful Sessions", "publicUnit": "sessions", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "mood_entries", "selection": "state_of_mind_entries", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Mindfulness", "label": "Mood Entries", "publicUnit": "entries", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "mood_labels", "selection": "state_of_mind_entries", "rule": "union", "kind": "text_list", "unit": "", "category": "Mindfulness", "label": "Mood Entries", "publicUnit": "", "notes": "Merge list values across days and keep occurrence counts for each value.", "statistics": ["union", "value_counts", "days_counted"] },
    { "key": "mood_associations", "selection": "state_of_mind_entries", "rule": "union", "kind": "text_list", "unit": "", "category": "Mindfulness", "label": "Mood Entries", "publicUnit": "", "notes": "Merge list values across days and keep occurrence counts for each value.", "statistics": ["union", "value_counts", "days_counted"] },
    { "key": "daily_mood_count", "selection": "daily_mood", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Mindfulness", "label": "Daily Mood", "publicUnit": "count", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "daily_mood_percent", "selection": "daily_mood", "rule": "average", "kind": "signed_integer", "unit": "percent_0_100", "category": "Mindfulness", "label": "Daily Mood", "publicUnit": "percent", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "average_mood_valence", "selection": "average_valence", "rule": "average", "kind": "binary64", "unit": "unitless", "category": "Mindfulness", "label": "Average Mood Valence", "publicUnit": "", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "average_mood_percent", "selection": "average_valence", "rule": "average", "kind": "signed_integer", "unit": "percent_0_100", "category": "Mindfulness", "label": "Average Mood Valence", "publicUnit": "percent", "notes": "Average the exported daily aggregate values; recompute from granular samples in a future roll-up engine when those samples are available.", "statistics": ["average_of_daily_values", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"] },
    { "key": "momentary_emotion_count", "selection": "momentary_emotions", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Mindfulness", "label": "Momentary Emotions", "publicUnit": "count", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "menstrual_flow", "selection": "menstrual_flow", "rule": "histogram", "kind": "text", "unit": "", "category": "Reproductive Health", "label": "Menstrual Flow", "publicUnit": "", "notes": "Keep the latest category value and counts for every category value seen in the period.", "statistics": ["latest", "value_counts", "days_counted"] },
    { "key": "sexual_activity", "selection": "sexual_activity", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Reproductive Health", "label": "Sexual Activity", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "ovulation_test", "selection": "ovulation_test", "rule": "histogram", "kind": "text", "unit": "", "category": "Reproductive Health", "label": "Ovulation Test Result", "publicUnit": "", "notes": "Keep the latest category value and counts for every category value seen in the period.", "statistics": ["latest", "value_counts", "days_counted"] },
    { "key": "cervical_mucus", "selection": "cervical_mucus", "rule": "histogram", "kind": "text", "unit": "", "category": "Reproductive Health", "label": "Cervical Mucus Quality", "publicUnit": "", "notes": "Keep the latest category value and counts for every category value seen in the period.", "statistics": ["latest", "value_counts", "days_counted"] },
    { "key": "intermenstrual_bleeding", "selection": "intermenstrual_bleeding", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Reproductive Health", "label": "Spotting", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_headache", "selection": "symptom_headache", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Headache", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_fatigue", "selection": "symptom_fatigue", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Fatigue", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_nausea", "selection": "symptom_nausea", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Nausea", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_dizziness", "selection": "symptom_dizziness", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Dizziness", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_mood_changes", "selection": "symptom_mood_changes", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Mood Changes", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_sleep_changes", "selection": "symptom_sleep_changes", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Sleep Changes", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_appetite_changes", "selection": "symptom_appetite_changes", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Appetite Changes", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_hot_flashes", "selection": "symptom_hot_flashes", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Hot Flashes", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_chills", "selection": "symptom_chills", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Chills", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_fever", "selection": "symptom_fever", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Fever", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_lower_back_pain", "selection": "symptom_lower_back_pain", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Lower Back Pain", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_bloating", "selection": "symptom_bloating", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Bloating", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_constipation", "selection": "symptom_constipation", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Constipation", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_diarrhea", "selection": "symptom_diarrhea", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Diarrhea", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_heartburn", "selection": "symptom_heartburn", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Heartburn", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_coughing", "selection": "symptom_coughing", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Coughing", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_sore_throat", "selection": "symptom_sore_throat", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Sore Throat", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_runny_nose", "selection": "symptom_runny_nose", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Runny Nose", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_shortness_of_breath", "selection": "symptom_shortness_of_breath", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Shortness of Breath", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_chest_pain", "selection": "symptom_chest_pain", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Chest Tightness or Pain", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_skipped_heartbeat", "selection": "symptom_skipped_heartbeat", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Skipped Heartbeat", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_rapid_heartbeat", "selection": "symptom_rapid_heartbeat", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Rapid/Pounding Heartbeat", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_acne", "selection": "symptom_acne", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Acne", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_dry_skin", "selection": "symptom_dry_skin", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Dry Skin", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_hair_loss", "selection": "symptom_hair_loss", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Hair Loss", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_memory_lapse", "selection": "symptom_memory_lapse", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Memory Lapse", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_night_sweats", "selection": "symptom_night_sweats", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Night Sweats", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_vomiting", "selection": "symptom_vomiting", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Vomiting", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_abdominal_cramps", "selection": "symptom_abdominal_cramps", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Abdominal Cramps", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_breast_pain", "selection": "symptom_breast_pain", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Breast Pain", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_pelvic_pain", "selection": "symptom_pelvic_pain", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Pelvic Pain", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_body_ache", "selection": "symptom_body_ache", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Generalized Body Ache", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_fainting", "selection": "symptom_fainting", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Fainting", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_loss_of_smell", "selection": "symptom_loss_of_smell", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Loss of Smell", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_loss_of_taste", "selection": "symptom_loss_of_taste", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Loss of Taste", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_wheezing", "selection": "symptom_wheezing", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Wheezing", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_sinus_congestion", "selection": "symptom_sinus_congestion", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Sinus Congestion", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_bladder_incontinence", "selection": "symptom_bladder_incontinence", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Bladder Incontinence", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "symptom_vaginal_dryness", "selection": "symptom_vaginal_dryness", "rule": "sum", "kind": "signed_integer", "unit": "unitless", "category": "Symptoms", "label": "Vaginal Dryness", "publicUnit": "", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "medication_count", "selection": "medications", "rule": "latest", "kind": "signed_integer", "unit": "count", "category": "Medications", "label": "Medications", "publicUnit": "count", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "active_medication_count", "selection": "medications", "rule": "latest", "kind": "signed_integer", "unit": "count", "category": "Medications", "label": "Medications", "publicUnit": "count", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "archived_medication_count", "selection": "medications", "rule": "latest", "kind": "signed_integer", "unit": "count", "category": "Medications", "label": "Medications", "publicUnit": "count", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "medication_details", "selection": "medications", "rule": "union", "kind": "text", "unit": "", "category": "Medications", "label": "Medications", "publicUnit": "", "notes": "Merge list values across days and keep occurrence counts for each value.", "statistics": ["union", "value_counts", "days_counted"] },
    { "key": "medication_dose_count", "selection": "medications", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Medications", "label": "Medications", "publicUnit": "count", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "medication_dose_events", "selection": "medications", "rule": "union", "kind": "text", "unit": "", "category": "Medications", "label": "Medications", "publicUnit": "", "notes": "Merge list values across days and keep occurrence counts for each value.", "statistics": ["union", "value_counts", "days_counted"] },
    { "key": "medication_taken_count", "selection": "medications", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Medications", "label": "Medications", "publicUnit": "count", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "medication_skipped_count", "selection": "medications", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Medications", "label": "Medications", "publicUnit": "count", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "medications", "selection": "medications", "rule": "union", "kind": "text_list", "unit": "", "category": "Medications", "label": "Medications", "publicUnit": "", "notes": "Merge list values across days and keep occurrence counts for each value.", "statistics": ["union", "value_counts", "days_counted"] },
    { "key": "uv_exposure", "selection": "uv_exposure", "rule": "maximum", "kind": "binary64", "unit": "unitless", "category": "Other", "label": "UV Exposure", "publicUnit": "", "notes": "Use the maximum of exported daily maxima for the period maximum.", "statistics": ["maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"] },
    { "key": "time_in_daylight_min", "selection": "time_in_daylight", "rule": "minimum", "kind": "binary64", "unit": "minute", "category": "Other", "label": "Time in Daylight", "publicUnit": "min", "notes": "Use the minimum of exported daily minima for the period minimum.", "statistics": ["minimum", "average_of_daily_values", "maximum_daily_value", "days_counted"] },
    { "key": "number_of_falls", "selection": "number_of_falls", "rule": "sum", "kind": "binary64", "unit": "count", "category": "Other", "label": "Number of Falls", "publicUnit": "falls", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "blood_alcohol_percent", "selection": "blood_alcohol", "rule": "latest", "kind": "binary64", "unit": "percent_0_100", "category": "Other", "label": "Blood Alcohol Content", "publicUnit": "percent", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "alcoholic_beverages", "selection": "alcoholic_beverages", "rule": "sum", "kind": "binary64", "unit": "count", "category": "Other", "label": "Alcoholic Beverages", "publicUnit": "drinks", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "insulin_delivery_iu", "selection": "insulin_delivery", "rule": "sum", "kind": "binary64", "unit": "international_unit", "category": "Other", "label": "Insulin Delivery", "publicUnit": "IU", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "toothbrushing", "selection": "toothbrushing", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Other", "label": "Toothbrushing", "publicUnit": "events", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "handwashing", "selection": "handwashing", "rule": "sum", "kind": "signed_integer", "unit": "count", "category": "Other", "label": "Handwashing", "publicUnit": "events", "notes": "Sum the daily values in the period. Daily averages divide by days with data, not calendar days.", "statistics": ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"] },
    { "key": "water_temperature", "selection": "water_temperature", "rule": "latest", "kind": "binary64", "unit": "degree_celsius", "category": "Other", "label": "Water Temperature", "publicUnit": "°C", "notes": "Use the latest daily value as the headline period value, with min/max/average for trend context.", "statistics": ["latest", "minimum_daily_value", "maximum_daily_value", "average_of_daily_values", "days_counted"] },
    { "key": "underwater_depth_m", "selection": "underwater_depth", "rule": "maximum", "kind": "binary64", "unit": "meter", "category": "Other", "label": "Underwater Depth", "publicUnit": "m", "notes": "Use the maximum of exported daily maxima for the period maximum.", "statistics": ["maximum", "average_of_daily_values", "minimum_daily_value", "days_counted"] },
];

return Object.freeze(exports);
})();
modules["generated/apple-v11-range-order.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.appleV11RangeOrder = void 0;
// Generated from the pinned Apple v11 registry and data dictionary by scripts/generate.mjs.
exports.appleV11RangeOrder = ["sleep_total_hours", "sleep_bedtime", "sleep_wake", "sleep_deep_hours", "sleep_rem_hours", "sleep_core_hours", "sleep_awake_hours", "sleep_in_bed_hours", "steps", "walking_running_km", "walking_running_mi", "swimming_m", "wheelchair_km", "wheelchair_mi", "downhill_snow_km", "downhill_snow_mi", "active_calories", "basal_calories", "exercise_minutes", "stand_time_minutes", "stand_hours", "move_minutes", "flights_climbed", "swimming_strokes", "wheelchair_pushes", "vo2_max", "vo2_max_source_uuid", "vo2_max_source_start", "vo2_max_source_end", "vo2_max_carried_forward", "vo2_max_age_seconds", "physical_effort", "average_heart_rate", "heart_rate_min", "heart_rate_max", "resting_heart_rate", "walking_heart_rate", "hrv_ms", "heart_rate_recovery", "afib_burden_percent", "respiratory_rate", "respiratory_rate_avg", "respiratory_rate_min", "respiratory_rate_max", "blood_oxygen", "blood_oxygen_avg", "blood_oxygen_min", "blood_oxygen_max", "forced_vital_capacity_l", "fev1_l", "peak_expiratory_flow", "inhaler_usage", "body_temperature", "body_temperature_avg", "body_temperature_min", "body_temperature_max", "basal_body_temperature", "wrist_temperature", "blood_pressure_systolic", "blood_pressure_systolic_avg", "blood_pressure_systolic_min", "blood_pressure_systolic_max", "blood_pressure_diastolic", "blood_pressure_diastolic_avg", "blood_pressure_diastolic_min", "blood_pressure_diastolic_max", "blood_glucose", "blood_glucose_avg", "blood_glucose_min", "blood_glucose_max", "electrodermal_activity", "weight_kg", "height_m", "bmi", "body_fat_percent", "lean_body_mass_kg", "waist_circumference_cm", "walking_speed", "step_length_cm", "double_support_percent", "walking_asymmetry_percent", "walking_steadiness_percent", "stair_ascent_speed", "stair_descent_speed", "six_min_walk_m", "running_speed", "running_stride_length_m", "running_ground_contact_ms", "running_vertical_oscillation_cm", "running_power_w", "cycling_km", "cycling_mi", "cycling_speed", "cycling_power_w", "cycling_cadence_rpm", "cycling_ftp_w", "dietary_calories", "protein_g", "carbohydrates_g", "fat_g", "saturated_fat_g", "monounsaturated_fat_g", "polyunsaturated_fat_g", "cholesterol_mg", "fiber_g", "sugar_g", "sodium_mg", "water_l", "caffeine_mg", "vitamin_a_ug", "vitamin_b6_mg", "vitamin_b12_ug", "vitamin_c_mg", "vitamin_d_ug", "vitamin_e_mg", "vitamin_k_ug", "thiamin_mg", "riboflavin_mg", "niacin_mg", "folate_ug", "biotin_ug", "pantothenic_acid_mg", "calcium_mg", "iron_mg", "potassium_mg", "magnesium_mg", "phosphorus_mg", "zinc_mg", "selenium_ug", "copper_mg", "manganese_mg", "chromium_ug", "molybdenum_ug", "chloride_mg", "iodine_ug", "headphone_audio_db", "environmental_sound_db", "mindful_minutes", "mindful_sessions", "mood_entries", "mood_labels", "mood_associations", "daily_mood_count", "daily_mood_percent", "average_mood_valence", "average_mood_percent", "momentary_emotion_count", "menstrual_flow", "sexual_activity", "ovulation_test", "cervical_mucus", "intermenstrual_bleeding", "symptom_headache", "symptom_fatigue", "symptom_nausea", "symptom_dizziness", "symptom_mood_changes", "symptom_sleep_changes", "symptom_appetite_changes", "symptom_hot_flashes", "symptom_chills", "symptom_fever", "symptom_lower_back_pain", "symptom_bloating", "symptom_constipation", "symptom_diarrhea", "symptom_heartburn", "symptom_coughing", "symptom_sore_throat", "symptom_runny_nose", "symptom_shortness_of_breath", "symptom_chest_pain", "symptom_skipped_heartbeat", "symptom_rapid_heartbeat", "symptom_acne", "symptom_dry_skin", "symptom_hair_loss", "symptom_memory_lapse", "symptom_night_sweats", "symptom_vomiting", "symptom_abdominal_cramps", "symptom_breast_pain", "symptom_pelvic_pain", "symptom_body_ache", "symptom_fainting", "symptom_loss_of_smell", "symptom_loss_of_taste", "symptom_wheezing", "symptom_sinus_congestion", "symptom_bladder_incontinence", "symptom_vaginal_dryness", "medication_count", "active_medication_count", "archived_medication_count", "medication_details", "medication_dose_count", "medication_dose_events", "medication_taken_count", "medication_skipped_count", "medications", "uv_exposure", "time_in_daylight_min", "number_of_falls", "blood_alcohol_percent", "alcoholic_beverages", "insulin_delivery_iu", "toothbrushing", "handwashing", "water_temperature", "underwater_depth_m", "workout_count", "workout_minutes", "workout_calories", "workout_distance_km", "workout_distance_mi", "workouts", "workout_avg_heart_rate", "workout_max_heart_rate", "workout_min_heart_rate", "workout_running_cadence", "workout_running_stride_length", "workout_running_ground_contact", "workout_running_vertical_oscillation", "workout_cycling_cadence", "workout_avg_power", "workout_max_power"];

return Object.freeze(exports);
})();
modules["generated/calendar-zone-table-ids.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.calendarZoneTableIds = void 0;
// Mechanical projection of IANA tzdb 2025b in chrono-tz 0.10.4.
// Source SHA-256: 7d91787728ab990bf57334e3f9502d3ba0f744bd431608732f3fa48176b4ca72
// Regenerate with scripts/generate-desktop-calendar-zones.mjs.
exports.calendarZoneTableIds = [
    ["Africa/Abidjan", 0],
    ["Africa/Accra", 0],
    ["Africa/Addis_Ababa", 1],
    ["Africa/Algiers", 2],
    ["Africa/Asmara", 1],
    ["Africa/Asmera", 1],
    ["Africa/Bamako", 0],
    ["Africa/Bangui", 3],
    ["Africa/Banjul", 0],
    ["Africa/Bissau", 4],
    ["Africa/Blantyre", 5],
    ["Africa/Brazzaville", 3],
    ["Africa/Bujumbura", 5],
    ["Africa/Cairo", 6],
    ["Africa/Casablanca", 7],
    ["Africa/Ceuta", 8],
    ["Africa/Conakry", 0],
    ["Africa/Dakar", 0],
    ["Africa/Dar_es_Salaam", 1],
    ["Africa/Djibouti", 1],
    ["Africa/Douala", 3],
    ["Africa/El_Aaiun", 9],
    ["Africa/Freetown", 0],
    ["Africa/Gaborone", 5],
    ["Africa/Harare", 5],
    ["Africa/Johannesburg", 10],
    ["Africa/Juba", 11],
    ["Africa/Kampala", 1],
    ["Africa/Khartoum", 12],
    ["Africa/Kigali", 5],
    ["Africa/Kinshasa", 3],
    ["Africa/Lagos", 3],
    ["Africa/Libreville", 3],
    ["Africa/Lome", 0],
    ["Africa/Luanda", 3],
    ["Africa/Lubumbashi", 5],
    ["Africa/Lusaka", 5],
    ["Africa/Malabo", 3],
    ["Africa/Maputo", 5],
    ["Africa/Maseru", 10],
    ["Africa/Mbabane", 10],
    ["Africa/Mogadishu", 1],
    ["Africa/Monrovia", 13],
    ["Africa/Nairobi", 1],
    ["Africa/Ndjamena", 14],
    ["Africa/Niamey", 3],
    ["Africa/Nouakchott", 0],
    ["Africa/Ouagadougou", 0],
    ["Africa/Porto-Novo", 3],
    ["Africa/Sao_Tome", 15],
    ["Africa/Timbuktu", 0],
    ["Africa/Tripoli", 16],
    ["Africa/Tunis", 17],
    ["Africa/Windhoek", 18],
    ["America/Adak", 19],
    ["America/Anchorage", 20],
    ["America/Anguilla", 21],
    ["America/Antigua", 21],
    ["America/Araguaina", 22],
    ["America/Argentina/Buenos_Aires", 23],
    ["America/Argentina/Catamarca", 24],
    ["America/Argentina/ComodRivadavia", 24],
    ["America/Argentina/Cordoba", 25],
    ["America/Argentina/Jujuy", 26],
    ["America/Argentina/La_Rioja", 27],
    ["America/Argentina/Mendoza", 28],
    ["America/Argentina/Rio_Gallegos", 29],
    ["America/Argentina/Salta", 30],
    ["America/Argentina/San_Juan", 31],
    ["America/Argentina/San_Luis", 32],
    ["America/Argentina/Tucuman", 33],
    ["America/Argentina/Ushuaia", 34],
    ["America/Aruba", 21],
    ["America/Asuncion", 35],
    ["America/Atikokan", 36],
    ["America/Atka", 19],
    ["America/Bahia", 37],
    ["America/Bahia_Banderas", 38],
    ["America/Barbados", 39],
    ["America/Belem", 40],
    ["America/Belize", 41],
    ["America/Blanc-Sablon", 21],
    ["America/Boa_Vista", 42],
    ["America/Bogota", 43],
    ["America/Boise", 44],
    ["America/Buenos_Aires", 23],
    ["America/Cambridge_Bay", 45],
    ["America/Campo_Grande", 46],
    ["America/Cancun", 47],
    ["America/Caracas", 48],
    ["America/Catamarca", 24],
    ["America/Cayenne", 49],
    ["America/Cayman", 36],
    ["America/Chicago", 50],
    ["America/Chihuahua", 51],
    ["America/Ciudad_Juarez", 52],
    ["America/Coral_Harbour", 36],
    ["America/Cordoba", 25],
    ["America/Costa_Rica", 53],
    ["America/Coyhaique", 54],
    ["America/Creston", 55],
    ["America/Cuiaba", 56],
    ["America/Curacao", 21],
    ["America/Danmarkshavn", 57],
    ["America/Dawson", 58],
    ["America/Dawson_Creek", 59],
    ["America/Denver", 60],
    ["America/Detroit", 61],
    ["America/Dominica", 21],
    ["America/Edmonton", 62],
    ["America/Eirunepe", 63],
    ["America/El_Salvador", 64],
    ["America/Ensenada", 65],
    ["America/Fort_Nelson", 66],
    ["America/Fort_Wayne", 67],
    ["America/Fortaleza", 68],
    ["America/Glace_Bay", 69],
    ["America/Godthab", 70],
    ["America/Goose_Bay", 71],
    ["America/Grand_Turk", 72],
    ["America/Grenada", 21],
    ["America/Guadeloupe", 21],
    ["America/Guatemala", 73],
    ["America/Guayaquil", 74],
    ["America/Guyana", 75],
    ["America/Halifax", 76],
    ["America/Havana", 77],
    ["America/Hermosillo", 78],
    ["America/Indiana/Indianapolis", 67],
    ["America/Indiana/Knox", 79],
    ["America/Indiana/Marengo", 80],
    ["America/Indiana/Petersburg", 81],
    ["America/Indiana/Tell_City", 82],
    ["America/Indiana/Vevay", 83],
    ["America/Indiana/Vincennes", 84],
    ["America/Indiana/Winamac", 85],
    ["America/Indianapolis", 67],
    ["America/Inuvik", 86],
    ["America/Iqaluit", 87],
    ["America/Jamaica", 88],
    ["America/Jujuy", 26],
    ["America/Juneau", 89],
    ["America/Kentucky/Louisville", 90],
    ["America/Kentucky/Monticello", 91],
    ["America/Knox_IN", 79],
    ["America/Kralendijk", 21],
    ["America/La_Paz", 92],
    ["America/Lima", 93],
    ["America/Los_Angeles", 94],
    ["America/Louisville", 90],
    ["America/Lower_Princes", 21],
    ["America/Maceio", 95],
    ["America/Managua", 96],
    ["America/Manaus", 97],
    ["America/Marigot", 21],
    ["America/Martinique", 98],
    ["America/Matamoros", 99],
    ["America/Mazatlan", 100],
    ["America/Mendoza", 28],
    ["America/Menominee", 101],
    ["America/Merida", 102],
    ["America/Metlakatla", 103],
    ["America/Mexico_City", 104],
    ["America/Miquelon", 105],
    ["America/Moncton", 106],
    ["America/Monterrey", 107],
    ["America/Montevideo", 108],
    ["America/Montreal", 109],
    ["America/Montserrat", 21],
    ["America/Nassau", 109],
    ["America/New_York", 110],
    ["America/Nipigon", 109],
    ["America/Nome", 111],
    ["America/Noronha", 112],
    ["America/North_Dakota/Beulah", 113],
    ["America/North_Dakota/Center", 114],
    ["America/North_Dakota/New_Salem", 115],
    ["America/Nuuk", 70],
    ["America/Ojinaga", 116],
    ["America/Panama", 36],
    ["America/Pangnirtung", 87],
    ["America/Paramaribo", 117],
    ["America/Phoenix", 55],
    ["America/Port-au-Prince", 118],
    ["America/Port_of_Spain", 21],
    ["America/Porto_Acre", 119],
    ["America/Porto_Velho", 120],
    ["America/Puerto_Rico", 21],
    ["America/Punta_Arenas", 121],
    ["America/Rainy_River", 122],
    ["America/Rankin_Inlet", 123],
    ["America/Recife", 124],
    ["America/Regina", 125],
    ["America/Resolute", 126],
    ["America/Rio_Branco", 119],
    ["America/Rosario", 25],
    ["America/Santa_Isabel", 65],
    ["America/Santarem", 127],
    ["America/Santiago", 128],
    ["America/Santo_Domingo", 129],
    ["America/Sao_Paulo", 130],
    ["America/Scoresbysund", 131],
    ["America/Shiprock", 60],
    ["America/Sitka", 132],
    ["America/St_Barthelemy", 21],
    ["America/St_Johns", 133],
    ["America/St_Kitts", 21],
    ["America/St_Lucia", 21],
    ["America/St_Thomas", 21],
    ["America/St_Vincent", 21],
    ["America/Swift_Current", 134],
    ["America/Tegucigalpa", 135],
    ["America/Thule", 136],
    ["America/Thunder_Bay", 109],
    ["America/Tijuana", 65],
    ["America/Toronto", 109],
    ["America/Tortola", 21],
    ["America/Vancouver", 137],
    ["America/Virgin", 21],
    ["America/Whitehorse", 138],
    ["America/Winnipeg", 122],
    ["America/Yakutat", 139],
    ["America/Yellowknife", 62],
    ["Antarctica/Casey", 140],
    ["Antarctica/Davis", 141],
    ["Antarctica/DumontDUrville", 142],
    ["Antarctica/Macquarie", 143],
    ["Antarctica/Mawson", 144],
    ["Antarctica/McMurdo", 145],
    ["Antarctica/Palmer", 146],
    ["Antarctica/Rothera", 147],
    ["Antarctica/South_Pole", 145],
    ["Antarctica/Syowa", 148],
    ["Antarctica/Troll", 149],
    ["Antarctica/Vostok", 150],
    ["Arctic/Longyearbyen", 151],
    ["Asia/Aden", 148],
    ["Asia/Almaty", 152],
    ["Asia/Amman", 153],
    ["Asia/Anadyr", 154],
    ["Asia/Aqtau", 155],
    ["Asia/Aqtobe", 156],
    ["Asia/Ashgabat", 157],
    ["Asia/Ashkhabad", 157],
    ["Asia/Atyrau", 158],
    ["Asia/Baghdad", 159],
    ["Asia/Bahrain", 160],
    ["Asia/Baku", 161],
    ["Asia/Bangkok", 162],
    ["Asia/Barnaul", 163],
    ["Asia/Beirut", 164],
    ["Asia/Bishkek", 165],
    ["Asia/Brunei", 166],
    ["Asia/Calcutta", 167],
    ["Asia/Chita", 168],
    ["Asia/Choibalsan", 169],
    ["Asia/Chongqing", 170],
    ["Asia/Chungking", 170],
    ["Asia/Colombo", 171],
    ["Asia/Dacca", 172],
    ["Asia/Damascus", 173],
    ["Asia/Dhaka", 172],
    ["Asia/Dili", 174],
    ["Asia/Dubai", 175],
    ["Asia/Dushanbe", 176],
    ["Asia/Famagusta", 177],
    ["Asia/Gaza", 178],
    ["Asia/Harbin", 170],
    ["Asia/Hebron", 179],
    ["Asia/Ho_Chi_Minh", 180],
    ["Asia/Hong_Kong", 181],
    ["Asia/Hovd", 182],
    ["Asia/Irkutsk", 183],
    ["Asia/Istanbul", 184],
    ["Asia/Jakarta", 185],
    ["Asia/Jayapura", 186],
    ["Asia/Jerusalem", 187],
    ["Asia/Kabul", 188],
    ["Asia/Kamchatka", 189],
    ["Asia/Karachi", 190],
    ["Asia/Kashgar", 191],
    ["Asia/Kathmandu", 192],
    ["Asia/Katmandu", 192],
    ["Asia/Khandyga", 193],
    ["Asia/Kolkata", 167],
    ["Asia/Krasnoyarsk", 194],
    ["Asia/Kuala_Lumpur", 195],
    ["Asia/Kuching", 166],
    ["Asia/Kuwait", 148],
    ["Asia/Macao", 196],
    ["Asia/Macau", 196],
    ["Asia/Magadan", 197],
    ["Asia/Makassar", 198],
    ["Asia/Manila", 199],
    ["Asia/Muscat", 175],
    ["Asia/Nicosia", 200],
    ["Asia/Novokuznetsk", 201],
    ["Asia/Novosibirsk", 202],
    ["Asia/Omsk", 203],
    ["Asia/Oral", 204],
    ["Asia/Phnom_Penh", 162],
    ["Asia/Pontianak", 205],
    ["Asia/Pyongyang", 206],
    ["Asia/Qatar", 160],
    ["Asia/Qostanay", 207],
    ["Asia/Qyzylorda", 208],
    ["Asia/Rangoon", 209],
    ["Asia/Riyadh", 148],
    ["Asia/Saigon", 180],
    ["Asia/Sakhalin", 210],
    ["Asia/Samarkand", 211],
    ["Asia/Seoul", 212],
    ["Asia/Shanghai", 170],
    ["Asia/Singapore", 195],
    ["Asia/Srednekolymsk", 213],
    ["Asia/Taipei", 214],
    ["Asia/Tashkent", 215],
    ["Asia/Tbilisi", 216],
    ["Asia/Tehran", 217],
    ["Asia/Tel_Aviv", 187],
    ["Asia/Thimbu", 218],
    ["Asia/Thimphu", 218],
    ["Asia/Tokyo", 219],
    ["Asia/Tomsk", 220],
    ["Asia/Ujung_Pandang", 198],
    ["Asia/Ulaanbaatar", 169],
    ["Asia/Ulan_Bator", 169],
    ["Asia/Urumqi", 191],
    ["Asia/Ust-Nera", 221],
    ["Asia/Vientiane", 162],
    ["Asia/Vladivostok", 222],
    ["Asia/Yakutsk", 223],
    ["Asia/Yangon", 209],
    ["Asia/Yekaterinburg", 224],
    ["Asia/Yerevan", 225],
    ["Atlantic/Azores", 226],
    ["Atlantic/Bermuda", 227],
    ["Atlantic/Canary", 228],
    ["Atlantic/Cape_Verde", 229],
    ["Atlantic/Faeroe", 230],
    ["Atlantic/Faroe", 230],
    ["Atlantic/Jan_Mayen", 151],
    ["Atlantic/Madeira", 231],
    ["Atlantic/Reykjavik", 0],
    ["Atlantic/South_Georgia", 232],
    ["Atlantic/St_Helena", 0],
    ["Atlantic/Stanley", 233],
    ["Australia/ACT", 234],
    ["Australia/Adelaide", 235],
    ["Australia/Brisbane", 236],
    ["Australia/Broken_Hill", 237],
    ["Australia/Canberra", 234],
    ["Australia/Currie", 238],
    ["Australia/Darwin", 239],
    ["Australia/Eucla", 240],
    ["Australia/Hobart", 238],
    ["Australia/LHI", 241],
    ["Australia/Lindeman", 242],
    ["Australia/Lord_Howe", 241],
    ["Australia/Melbourne", 243],
    ["Australia/NSW", 234],
    ["Australia/North", 239],
    ["Australia/Perth", 244],
    ["Australia/Queensland", 236],
    ["Australia/South", 235],
    ["Australia/Sydney", 234],
    ["Australia/Tasmania", 238],
    ["Australia/Victoria", 243],
    ["Australia/West", 244],
    ["Australia/Yancowinna", 237],
    ["Brazil/Acre", 119],
    ["Brazil/DeNoronha", 112],
    ["Brazil/East", 130],
    ["Brazil/West", 97],
    ["CET", 245],
    ["CST6CDT", 50],
    ["Canada/Atlantic", 76],
    ["Canada/Central", 122],
    ["Canada/Eastern", 109],
    ["Canada/Mountain", 62],
    ["Canada/Newfoundland", 133],
    ["Canada/Pacific", 137],
    ["Canada/Saskatchewan", 125],
    ["Canada/Yukon", 138],
    ["Chile/Continental", 128],
    ["Chile/EasterIsland", 246],
    ["Cuba", 77],
    ["EET", 247],
    ["EST", 36],
    ["EST5EDT", 110],
    ["Egypt", 6],
    ["Eire", 248],
    ["Etc/GMT", 249],
    ["Etc/GMT+0", 249],
    ["Etc/GMT+1", 250],
    ["Etc/GMT+10", 251],
    ["Etc/GMT+11", 252],
    ["Etc/GMT+12", 253],
    ["Etc/GMT+2", 254],
    ["Etc/GMT+3", 255],
    ["Etc/GMT+4", 256],
    ["Etc/GMT+5", 257],
    ["Etc/GMT+6", 258],
    ["Etc/GMT+7", 259],
    ["Etc/GMT+8", 260],
    ["Etc/GMT+9", 261],
    ["Etc/GMT-0", 249],
    ["Etc/GMT-1", 262],
    ["Etc/GMT-10", 263],
    ["Etc/GMT-11", 264],
    ["Etc/GMT-12", 265],
    ["Etc/GMT-13", 266],
    ["Etc/GMT-14", 267],
    ["Etc/GMT-2", 268],
    ["Etc/GMT-3", 269],
    ["Etc/GMT-4", 270],
    ["Etc/GMT-5", 271],
    ["Etc/GMT-6", 272],
    ["Etc/GMT-7", 273],
    ["Etc/GMT-8", 274],
    ["Etc/GMT-9", 275],
    ["Etc/GMT0", 249],
    ["Etc/Greenwich", 249],
    ["Etc/UCT", 249],
    ["Etc/UTC", 249],
    ["Etc/Universal", 249],
    ["Etc/Zulu", 249],
    ["Europe/Amsterdam", 245],
    ["Europe/Andorra", 276],
    ["Europe/Astrakhan", 277],
    ["Europe/Athens", 247],
    ["Europe/Belfast", 278],
    ["Europe/Belgrade", 279],
    ["Europe/Berlin", 151],
    ["Europe/Bratislava", 280],
    ["Europe/Brussels", 245],
    ["Europe/Bucharest", 281],
    ["Europe/Budapest", 282],
    ["Europe/Busingen", 283],
    ["Europe/Chisinau", 284],
    ["Europe/Copenhagen", 151],
    ["Europe/Dublin", 248],
    ["Europe/Gibraltar", 285],
    ["Europe/Guernsey", 278],
    ["Europe/Helsinki", 286],
    ["Europe/Isle_of_Man", 278],
    ["Europe/Istanbul", 184],
    ["Europe/Jersey", 278],
    ["Europe/Kaliningrad", 287],
    ["Europe/Kiev", 288],
    ["Europe/Kirov", 289],
    ["Europe/Kyiv", 288],
    ["Europe/Lisbon", 290],
    ["Europe/Ljubljana", 279],
    ["Europe/London", 278],
    ["Europe/Luxembourg", 245],
    ["Europe/Madrid", 291],
    ["Europe/Malta", 292],
    ["Europe/Mariehamn", 286],
    ["Europe/Minsk", 293],
    ["Europe/Monaco", 294],
    ["Europe/Moscow", 295],
    ["Europe/Nicosia", 200],
    ["Europe/Oslo", 151],
    ["Europe/Paris", 294],
    ["Europe/Podgorica", 279],
    ["Europe/Prague", 280],
    ["Europe/Riga", 296],
    ["Europe/Rome", 297],
    ["Europe/Samara", 298],
    ["Europe/San_Marino", 297],
    ["Europe/Sarajevo", 279],
    ["Europe/Saratov", 299],
    ["Europe/Simferopol", 300],
    ["Europe/Skopje", 279],
    ["Europe/Sofia", 301],
    ["Europe/Stockholm", 151],
    ["Europe/Tallinn", 302],
    ["Europe/Tirane", 303],
    ["Europe/Tiraspol", 284],
    ["Europe/Ulyanovsk", 304],
    ["Europe/Uzhgorod", 288],
    ["Europe/Vaduz", 283],
    ["Europe/Vatican", 297],
    ["Europe/Vienna", 305],
    ["Europe/Vilnius", 306],
    ["Europe/Volgograd", 307],
    ["Europe/Warsaw", 308],
    ["Europe/Zagreb", 279],
    ["Europe/Zaporozhye", 288],
    ["Europe/Zurich", 283],
    ["GB", 278],
    ["GB-Eire", 278],
    ["GMT", 249],
    ["GMT+0", 249],
    ["GMT-0", 249],
    ["GMT0", 249],
    ["Greenwich", 249],
    ["HST", 309],
    ["Hongkong", 181],
    ["Iceland", 0],
    ["Indian/Antananarivo", 1],
    ["Indian/Chagos", 310],
    ["Indian/Christmas", 162],
    ["Indian/Cocos", 209],
    ["Indian/Comoro", 1],
    ["Indian/Kerguelen", 311],
    ["Indian/Mahe", 175],
    ["Indian/Maldives", 311],
    ["Indian/Mauritius", 312],
    ["Indian/Mayotte", 1],
    ["Indian/Reunion", 175],
    ["Iran", 217],
    ["Israel", 187],
    ["Jamaica", 88],
    ["Japan", 219],
    ["Kwajalein", 313],
    ["Libya", 16],
    ["MET", 245],
    ["MST", 55],
    ["MST7MDT", 60],
    ["Mexico/BajaNorte", 65],
    ["Mexico/BajaSur", 100],
    ["Mexico/General", 104],
    ["NZ", 145],
    ["NZ-CHAT", 314],
    ["Navajo", 60],
    ["PRC", 170],
    ["PST8PDT", 94],
    ["Pacific/Apia", 315],
    ["Pacific/Auckland", 145],
    ["Pacific/Bougainville", 316],
    ["Pacific/Chatham", 314],
    ["Pacific/Chuuk", 142],
    ["Pacific/Easter", 246],
    ["Pacific/Efate", 317],
    ["Pacific/Enderbury", 318],
    ["Pacific/Fakaofo", 319],
    ["Pacific/Fiji", 320],
    ["Pacific/Funafuti", 321],
    ["Pacific/Galapagos", 322],
    ["Pacific/Gambier", 323],
    ["Pacific/Guadalcanal", 324],
    ["Pacific/Guam", 325],
    ["Pacific/Honolulu", 309],
    ["Pacific/Johnston", 309],
    ["Pacific/Kanton", 318],
    ["Pacific/Kiritimati", 326],
    ["Pacific/Kosrae", 327],
    ["Pacific/Kwajalein", 313],
    ["Pacific/Majuro", 321],
    ["Pacific/Marquesas", 328],
    ["Pacific/Midway", 329],
    ["Pacific/Nauru", 330],
    ["Pacific/Niue", 331],
    ["Pacific/Norfolk", 332],
    ["Pacific/Noumea", 333],
    ["Pacific/Pago_Pago", 329],
    ["Pacific/Palau", 334],
    ["Pacific/Pitcairn", 335],
    ["Pacific/Pohnpei", 324],
    ["Pacific/Ponape", 324],
    ["Pacific/Port_Moresby", 142],
    ["Pacific/Rarotonga", 336],
    ["Pacific/Saipan", 325],
    ["Pacific/Samoa", 329],
    ["Pacific/Tahiti", 337],
    ["Pacific/Tarawa", 321],
    ["Pacific/Tongatapu", 338],
    ["Pacific/Truk", 142],
    ["Pacific/Wake", 321],
    ["Pacific/Wallis", 321],
    ["Pacific/Yap", 142],
    ["Poland", 308],
    ["Portugal", 290],
    ["ROC", 214],
    ["ROK", 212],
    ["Singapore", 195],
    ["Turkey", 184],
    ["UCT", 249],
    ["US/Alaska", 20],
    ["US/Aleutian", 19],
    ["US/Arizona", 55],
    ["US/Central", 50],
    ["US/East-Indiana", 67],
    ["US/Eastern", 110],
    ["US/Hawaii", 309],
    ["US/Indiana-Starke", 79],
    ["US/Michigan", 61],
    ["US/Mountain", 60],
    ["US/Pacific", 94],
    ["US/Samoa", 329],
    ["UTC", 249],
    ["Universal", 249],
    ["W-SU", 295],
    ["WET", 290],
    ["Zulu", 249],
];

return Object.freeze(exports);
})();
modules["operations/internal/apple-v11-workout-range-contract.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.appleV11WorkoutOutputs = void 0;
// Validated against the registry 3 output order and Apple's native semantic adapter.
exports.appleV11WorkoutOutputs = [
    { key: 'workout_count', unit: 'count', rule: 'sum', kind: 'signed_integer' },
    { key: 'workout_minutes', unit: 'minute', rule: 'sum', kind: 'binary64' },
    { key: 'workout_calories', unit: 'kilocalorie', rule: 'sum', kind: 'binary64' },
    { key: 'workout_distance_km', unit: 'kilometer', rule: 'sum', kind: 'binary64' },
    { key: 'workout_distance_mi', unit: 'mile', rule: 'sum', kind: 'binary64' },
    { key: 'workouts', rule: 'union', kind: 'text_list' },
    { key: 'workout_avg_heart_rate', unit: 'beat_per_minute', rule: 'weighted_average', kind: 'binary64' },
    { key: 'workout_max_heart_rate', unit: 'beat_per_minute', rule: 'maximum', kind: 'binary64' },
    { key: 'workout_min_heart_rate', unit: 'beat_per_minute', rule: 'minimum', kind: 'binary64' },
    { key: 'workout_running_cadence', unit: 'step_per_minute', rule: 'weighted_average', kind: 'binary64' },
    { key: 'workout_running_stride_length', unit: 'meter', rule: 'weighted_average', kind: 'binary64' },
    { key: 'workout_running_ground_contact', unit: 'millisecond', rule: 'weighted_average', kind: 'binary64' },
    { key: 'workout_running_vertical_oscillation', unit: 'centimeter', rule: 'weighted_average', kind: 'binary64' },
    { key: 'workout_cycling_cadence', unit: 'revolution_per_minute', rule: 'weighted_average', kind: 'binary64' },
    { key: 'workout_avg_power', unit: 'watt', rule: 'weighted_average', kind: 'binary64' },
    { key: 'workout_max_power', unit: 'watt', rule: 'maximum', kind: 'binary64' },
];

return Object.freeze(exports);
})();
modules["operations/internal/apple-v11-sleep-clock.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isSleepClockKey = isSleepClockKey;
exports.validSleepClockMinutes = validSleepClockMinutes;
function isSleepClockKey(key) {
    return key === 'sleep_bedtime' || key === 'sleep_wake';
}
function validSleepClockMinutes(minutes) {
    return Number.isInteger(minutes) && minutes >= 0 && minutes < 1440 && !Object.is(minutes, -0);
}

return Object.freeze(exports);
})();
modules["operations/internal/apple-v11-sleep-range-session.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../domain/agent-data-time.js": return modules["domain/agent-data-time.js"];
case "../../encoding/json.js": return modules["encoding/json.js"];
case "../../encoding/numbers.js": return modules["encoding/numbers.js"];
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
case "../../generated/apple-v11-standard-range.js": return modules["generated/apple-v11-standard-range.js"];
case "../../generated/apple-v11-range-order.js": return modules["generated/apple-v11-range-order.js"];
case "../../generated/calendar-zone-table-ids.js": return modules["generated/calendar-zone-table-ids.js"];
case "./apple-v11-workout-range-contract.js": return modules["operations/internal/apple-v11-workout-range-contract.js"];
case "./apple-v11-sleep-clock.js": return modules["operations/internal/apple-v11-sleep-clock.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.maximumSleepRangeInputBytes = void 0;
exports.openAppleV11SleepRangeSession = openAppleV11SleepRangeSession;
const agent_data_time_js_1 = require("../../domain/agent-data-time.js");
const json_js_1 = require("../../encoding/json.js");
const numbers_js_1 = require("../../encoding/numbers.js");
const utf8_js_1 = require("../../encoding/utf8.js");
const apple_v11_standard_range_js_1 = require("../../generated/apple-v11-standard-range.js");
const apple_v11_range_order_js_1 = require("../../generated/apple-v11-range-order.js");
const calendar_zone_table_ids_js_1 = require("../../generated/calendar-zone-table-ids.js");
const apple_v11_workout_range_contract_js_1 = require("./apple-v11-workout-range-contract.js");
const apple_v11_sleep_clock_js_1 = require("./apple-v11-sleep-clock.js");
const registryV2 = '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78';
const registryV3 = '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337';
const profile = 'apple_health_data_v11';
const nyCalendar = 'America/New_York';
// Native registry order for daily and rollup values. Selected keys use lexical order.
const sleepSelections = ['sleep_total', 'sleep_bedtime', 'sleep_wake', 'sleep_deep', 'sleep_rem', 'sleep_core', 'sleep_awake', 'sleep_in_bed'];
const sleepOutputs = sleepSelections.map(selection => {
    const clock = (0, apple_v11_sleep_clock_js_1.isSleepClockKey)(selection);
    return { key: clock ? selection : `${selection}_hours`, selection, kind: 'binary64',
        unit: clock ? 'time_of_day_minute' : 'hour', rule: clock ? 'time_of_day' : 'sum' };
});
const outputs = [...sleepOutputs, ...apple_v11_workout_range_contract_js_1.appleV11WorkoutOutputs.map(output => ({ ...output, selection: 'workouts' })),
    ...apple_v11_standard_range_js_1.appleV11StandardOutputs];
const byKey = new Map(outputs.map(output => [output.key, output]));
const outputKeys = apple_v11_range_order_js_1.appleV11RangeOrder;
const registryV3Selections = [...new Set(outputs.map(output => output.selection))];
exports.maximumSleepRangeInputBytes = 131_072;
const bloodPressureSelections = ["blood_pressure_systolic", "blood_pressure_diastolic"];
const calendars = new Set(calendar_zone_table_ids_js_1.calendarZoneTableIds.map(([name]) => name));
function unsupported() {
    throw Error('unsupported_semantic_scope');
}
function fields(value, count) {
    if (value?.kind !== 'object' || value.entries.length !== count)
        unsupported();
    const map = new Map(value.entries.map(({ key, value: member }) => [key, member]));
    if (map.size !== count)
        unsupported();
    return map;
}
function elements(value, count) {
    if (value?.kind !== 'array' || value.items.length !== count)
        unsupported();
    return value.items;
}
function text(value) {
    if (value?.kind !== 'string')
        unsupported();
    return value.value;
}
function matches(value, expected) {
    if (expected === null)
        return value?.kind === 'null';
    if (typeof expected === 'number')
        return value?.kind === 'number' && value.lexeme === String(expected);
    if (typeof expected === 'boolean')
        return value?.kind === 'boolean' && value.value === expected;
    return value?.kind === 'string' && value.value === expected;
}
function check(actual, expected) {
    for (const [key, value] of Object.entries(expected)) {
        if (!matches(actual.get(key), value))
            unsupported();
    }
}
function strings(value, expected) {
    const actual = elements(value, expected.length).map(text);
    if (!actual.every((entry, index) => entry === expected[index]))
        unsupported();
    return actual;
}
function checkedSubset(value, allowed) {
    if (value?.kind !== 'array' || value.items.length > allowed.length)
        unsupported();
    const items = value.items.map(text);
    const unique = new Set(items);
    if (unique.size !== items.length || items.some(item => !allowed.includes(item)))
        unsupported();
    return unique;
}
function civil(raw) {
    const value = text(raw);
    const date = (0, agent_data_time_js_1.parseAgentDataStoredDate)(value);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || date?.text !== value ||
        value.startsWith('0000-') || value.startsWith('9999-'))
        unsupported();
    return date;
}
async function parse(raw) {
    if (!(raw instanceof Uint8Array) || raw.byteLength > exports.maximumSleepRangeInputBytes)
        unsupported();
    const parsed = await json_js_1.losslessJson.parse(new Uint8Array(raw), { maximumBytes: exports.maximumSleepRangeInputBytes, yieldToHost: async () => { } });
    if (!parsed.ok)
        unsupported();
    return parsed.value;
}
function configuration(raw) {
    const config = fields(raw, raw.kind === 'object' && raw.entries.some(({ key }) => key === 'rollup_range') ? 14 : 13);
    const digest = config.get('registry_sha256');
    const retained = matches(config.get('registry_version'), 2) && matches(digest, registryV2);
    const current = matches(config.get('registry_version'), 3) && matches(digest, registryV3);
    const daily = matches(config.get('profile_revision'), 1);
    if (!matches(config.get('profile'), profile) ||
        !(daily ? current : matches(config.get('profile_revision'), 2) && (retained || current))) {
        throw Error('unsupported_authority');
    }
    check(config, {
        canonical_model_version: 2, retain_platform_extensions: false,
        schema: 'healthmd.semantic_session_config', semantic_input_version: 2,
    });
    const available = retained ? sleepSelections.slice(0, 1) : registryV3Selections;
    const selected = checkedSubset(config.get('selected_selection_ids'), available);
    if (selected.size === 0)
        unsupported();
    const disabled = checkedSubset(config.get('disabled_output_keys'), retained ? [] : outputKeys);
    const enabledKeys = outputs.filter(({ key, selection }) => selected.has(selection) && !disabled.has(key))
        .map(({ key }) => key).sort();
    strings(config.get('rollup_periods'), daily ? [] : ['range']);
    const range = daily ? undefined : ownerRange(config.get('rollup_range'));
    if (daily && config.has('rollup_range'))
        unsupported();
    const calendar = text(config.get('calendar_time_zone'));
    if (retained) {
        // The retained New York transcript admits only its original F window.
        if (calendar !== 'UTC' && (calendar !== nyCalendar ||
            range?.start.text !== '2026-10-31' || range.end.text !== '2026-11-03'))
            unsupported();
    }
    else if (!calendars.has(calendar))
        unsupported();
    const sessionId = text(config.get('session_id'));
    if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(sessionId))
        unsupported();
    return { calendar, sessionId, range, outputKeys: enabledKeys,
        revision: daily ? 1 : 2,
        bloodPressureSelected: bloodPressureSelections.every(selection => selected.has(selection)),
        registry: retained ? registryV2 : registryV3, maximumHours: retained ? 24 : 48 };
}
function ownerRange(value) {
    const range = fields(value, 2);
    const start = civil(range.get('start_date'));
    const end = civil(range.get('end_date'));
    if (end.days < start.days || end.days - start.days >= 31n)
        unsupported();
    return { start, end };
}
function fixedOwnerOffset(config, owner) {
    if (config.calendar === 'UTC' || config.calendar === 'GMT')
        return 0;
    if (config.registry === registryV3)
        return undefined;
    if (owner.text === '2026-11-01')
        return -14400;
    if (owner.text === '2026-11-02')
        return -18000;
    return unsupported();
}
function numberValue(bits, unit) {
    return { number: { bits, representation: 'binary64' }, unit: { id: unit }, value_type: 'number' };
}
function finiteNumberValue(amount, unit) {
    const bits = numbers_js_1.exactScalars.binary64Bits(amount);
    if (bits === undefined)
        unsupported();
    return numberValue(bits, unit);
}
function signedValue(amount, unit) {
    if (amount < -(1n << 127n) || amount >= (1n << 127n))
        unsupported();
    return { number: { decimal: amount.toString(), representation: 'signed_integer' },
        unit: { id: unit }, value_type: 'number' };
}
function binaryNumber(raw) {
    const number = fields(raw, 2);
    check(number, { representation: 'binary64' });
    const bits = text(number.get('bits'));
    const amount = numbers_js_1.exactScalars.binary64FromBits(bits);
    if (amount === undefined || numbers_js_1.exactScalars.binary64Bits(amount) !== bits)
        unsupported();
    return { bits, amount };
}
function measure(record, output, maximumHours) {
    const raw = record.get('value');
    const weight = record.get('weight');
    if (output.rule !== 'weighted_average' && !matches(weight, null))
        unsupported();
    if (output.kind === 'text' || output.kind === 'boolean') {
        const scalar = fields(raw, 2);
        check(scalar, { value_type: output.kind });
        if (output.kind === 'text') {
            const content = text(scalar.get('text'));
            if ((0, utf8_js_1.encodeUtf8)(content).length > 8192)
                unsupported();
            return { kind: 'scalar', value: { text: content, value_type: 'text' } };
        }
        const flag = scalar.get('boolean');
        if (flag?.kind !== 'boolean')
            unsupported();
        return { kind: 'scalar', value: { boolean: flag.value, value_type: 'boolean' } };
    }
    if (output.kind === 'text_list') {
        const list = fields(raw, 2);
        check(list, { value_type: 'text_list' });
        const members = list.get('items');
        if (members?.kind !== 'array' || members.items.length > 512)
            unsupported();
        const items = members.items.map(text);
        if (new Set(items).size !== items.length || items.some(item => (0, utf8_js_1.encodeUtf8)(item).length > 512))
            unsupported();
        return { kind: 'list', value: { items, value_type: 'text_list' } };
    }
    const value = fields(raw, 3);
    check(value, { value_type: 'number' });
    check(fields(value.get('unit'), 1), { id: output.unit });
    if (output.kind === 'signed_integer') {
        const number = fields(value.get('number'), 2);
        check(number, { representation: 'signed_integer' });
        const amount = numbers_js_1.exactScalars.parseI128(text(number.get('decimal')));
        if (amount === undefined || amount < 0n)
            unsupported();
        return { kind: 'number', value: signedValue(amount, output.unit), amount, weight: 0 };
    }
    const { bits, amount } = binaryNumber(value.get('number'));
    if (output.unit === 'time_of_day_minute' && !(0, apple_v11_sleep_clock_js_1.validSleepClockMinutes)(amount))
        unsupported();
    if (output.unit === 'hour' && output.key.startsWith('sleep_') && (amount <= 0 || amount > maximumHours))
        unsupported();
    const seconds = output.rule === 'weighted_average' ? binaryNumber(weight).amount : 0;
    if (output.rule === 'weighted_average' && seconds <= 0)
        unsupported();
    return { kind: 'number', value: numberValue(bits, output.unit), amount, weight: seconds };
}
function captureRecord(raw, owner, fixedOffset, ordinal, config) {
    const record = fields(raw, 15);
    const key = text(record.get('output_key'));
    const order = outputKeys.indexOf(key);
    const output = byKey.get(key);
    if (output === undefined || (config.registry === registryV2 && order !== 0))
        unsupported();
    const recordId = `apple-daily-${owner.text}-${key}`;
    check(record, {
        aggregation: 'pass_through', attribution: 'direct', end: null, kind: 'sdk_aggregate',
        owner_date: owner.text, semantic_id: output.selection, source_ordinal: String(ordinal),
        record_id: recordId,
    });
    fields(record.get('attributes'), 0);
    elements(record.get('extensions'), 0);
    const bloodPressure = bloodPressureSelections.includes(output.selection);
    if (bloodPressure) {
        const pair = checkedSubset(record.get('selection_ids'), bloodPressureSelections);
        if (pair.size !== bloodPressureSelections.length)
            unsupported();
    }
    else {
        strings(record.get('selection_ids'), [output.selection]);
    }
    const start = fields(record.get('start'), 4);
    // The capture adapter supplies the offset for each owner date. Verify the
    // exact local-midnight relationship without consulting the JS host's tzdata.
    const offsetValue = start.get('calendar_utc_offset_seconds');
    if (offsetValue?.kind !== 'number')
        unsupported();
    const offset = Number(offsetValue.lexeme);
    if (!Number.isInteger(offset) || Math.abs(offset) > 64800 ||
        (fixedOffset !== undefined && offset !== fixedOffset))
        unsupported();
    check(start, {
        calendar_utc_offset_seconds: offset, epoch_seconds: String(owner.days * 86400n - BigInt(offset)),
        nanoseconds: 0, source_utc_offset_seconds: null,
    });
    const measurement = measure(record, output, config.maximumHours);
    return { measurement, order, offset, bloodPressure, daily: {
            aggregation: 'pass_through', output_key: key, semantic_id: output.selection,
            source_record_ids: [recordId], value: measurement.value,
        } };
}
function completedDay({ owner, observations }, config) {
    if (!config.outputKeys.includes('bmi'))
        return { owner, observations };
    const visible = observations.filter(({ daily }) => config.outputKeys.includes(daily.output_key));
    const height = observations.find(({ daily }) => daily.output_key === 'height_m');
    const weight = observations.find(({ daily }) => daily.output_key === 'weight_kg');
    if (visible.some(({ daily }) => daily.output_key === 'bmi') ||
        height?.measurement.kind !== 'number' || weight?.measurement.kind !== 'number' ||
        height.measurement.amount <= 0)
        return { owner, observations: visible };
    const meters = Number(height.measurement.amount);
    const amount = Number(weight.measurement.amount) / (meters * meters);
    const value = finiteNumberValue(amount, 'unitless');
    visible.push({
        order: outputKeys.indexOf('bmi'), offset: height.offset, bloodPressure: false,
        measurement: { kind: 'number', value, amount, weight: 0 },
        daily: {
            aggregation: 'latest', output_key: 'bmi', semantic_id: 'bmi',
            source_record_ids: [...height.daily.source_record_ids, ...weight.daily.source_record_ids], value,
        },
    });
    visible.sort((left, right) => left.order - right.order);
    return { owner, observations: visible };
}
function daysCounted(count) {
    return { number: { decimal: String(count), representation: 'unsigned_integer' },
        unit: { id: 'count' }, value_type: 'number' };
}
function compareScalarStrings(left, right) {
    // The Rust BTreeMap orders UTF-8, which follows Unicode scalar order.
    const a = Array.from(left);
    const b = Array.from(right);
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
        const order = a[index].codePointAt(0) - b[index].codePointAt(0);
        if (order !== 0)
            return order;
    }
    return a.length - b.length;
}
function countedTextRollup(output, observations) {
    const counts = new Map();
    for (const { measurement } of observations) {
        const items = measurement.kind === 'list' && output.rule === 'union' ? measurement.value.items
            : measurement.kind === 'scalar' && measurement.value.value_type === 'text' ? [measurement.value.text] : unsupported();
        for (const item of items)
            counts.set(item, (counts.get(item) ?? 0) + 1);
    }
    const items = [...counts.keys()].sort(compareScalarStrings);
    const valueCounts = { text: items.map(item => `${item}: ${counts.get(item)}`).join(', '), value_type: 'text' };
    const count = daysCounted(observations.length);
    if (output.rule === 'histogram') {
        const latest = observations.at(-1).daily.value;
        return {
            days_counted: observations.length, output_key: output.key, primary_value: latest, rule: 'histogram',
            statistics: { days_counted: count, latest, value_counts: valueCounts },
        };
    }
    const primary = { items, value_type: 'text_list' };
    return {
        days_counted: observations.length, output_key: output.key, primary_value: primary, rule: 'union',
        statistics: { days_counted: count, union: primary, value_counts: valueCounts },
    };
}
function numericRollup(output, observations) {
    const first = observations[0].measurement;
    if (first.kind !== 'number')
        unsupported();
    const unit = first.value.unit.id;
    const number = (amount) => finiteNumberValue(amount, unit);
    const aggregate = (amount) => typeof amount === 'bigint' ? signedValue(amount, unit) : number(amount);
    let sum = 0, minimum = Infinity, maximum = -Infinity, weighted = 0, weights = 0;
    let integerSum = 0n, integerMin, integerMax;
    for (const { measurement } of observations) {
        if (measurement.kind !== 'number' || measurement.value.unit.id !== unit)
            unsupported();
        const { amount, weight } = measurement;
        const daily = Number(amount);
        sum += daily;
        minimum = Math.min(minimum, daily);
        maximum = Math.max(maximum, daily);
        if (typeof amount === 'bigint') {
            integerSum += amount;
            if (integerMin === undefined || amount < integerMin)
                integerMin = amount;
            if (integerMax === undefined || amount > integerMax)
                integerMax = amount;
        }
        if (output.rule === 'weighted_average') {
            weighted += daily * weight;
            weights += weight;
        }
    }
    const total = aggregate(output.kind === 'signed_integer' ? integerSum : sum);
    const low = aggregate(integerMin ?? minimum);
    const high = aggregate(integerMax ?? maximum);
    const count = observations.length;
    const dailyAverage = sum / count;
    let primary;
    switch (output.rule) {
        case 'time_of_day':
            primary = number(Math.round(dailyAverage));
            break;
        case 'average':
            primary = number(dailyAverage);
            break;
        case 'latest': {
            const last = observations.at(-1).measurement;
            if (last.kind !== 'number')
                unsupported();
            primary = last.value;
            break;
        }
        case 'weighted_average':
            primary = number(weighted / weights);
            break;
        case 'minimum':
            primary = low;
            break;
        case 'maximum':
            primary = high;
            break;
        default:
            primary = total;
            break;
    }
    return {
        days_counted: count,
        output_key: output.key,
        primary_value: primary,
        rule: output.rule,
        statistics: {
            average_of_daily_values: number(dailyAverage),
            ...(output.rule === 'time_of_day' ? { average_time_of_day: primary } : {}),
            days_counted: daysCounted(count),
            ...(output.rule === 'time_of_day' ? { earliest_time: low } : {}),
            latest: observations[count - 1].daily.value,
            ...(output.rule === 'time_of_day' ? { latest_time: high } : {}),
            maximum_daily_value: high,
            minimum_daily_value: low,
            sum: total,
            ...(output.rule === 'weighted_average' ? { weighted_average: primary } : {}),
        },
    };
}
function rollups(config, days) {
    const { range } = config;
    if (range === undefined)
        return [];
    const observationsByKey = new Map();
    for (const { observations } of days) {
        for (const observation of observations) {
            const key = observation.daily.output_key;
            const prior = observationsByKey.get(key);
            if (prior === undefined)
                observationsByKey.set(key, [observation]);
            else
                prior.push(observation);
        }
    }
    if (observationsByKey.size === 0)
        return [];
    return [{
            calendar_time_zone: config.calendar,
            end_date: range.end.text,
            period: 'range',
            source_dates: days.map(({ owner }) => owner.text),
            start_date: range.start.text,
            values: outputKeys.flatMap(key => {
                const observations = observationsByKey.get(key);
                const output = byKey.get(key);
                if (observations === undefined || output === undefined)
                    return [];
                if (output.kind === 'text_list' || output.rule === 'union' || output.rule === 'histogram') {
                    return [countedTextRollup(output, observations)];
                }
                if (output.kind === 'text' || output.kind === 'boolean') {
                    const latest = observations.at(-1).measurement;
                    if (latest.kind !== 'scalar')
                        unsupported();
                    return [{
                            days_counted: observations.length, output_key: key, primary_value: latest.value, rule: output.rule,
                            statistics: { days_counted: daysCounted(observations.length) },
                        }];
                }
                return [numericRollup(output, observations)];
            }),
        }];
}
/** Private bounded Apple v11 daily and range semantics for the pinned registries. */
async function openAppleV11SleepRangeSession(configurationBytes) {
    const config = configuration(await parse(configurationBytes));
    const days = [];
    let accepted = 0;
    let filtered = 0;
    let index = 0;
    let status = 'open';
    let busy = false;
    function response(state) {
        const completed = state === 'completed' ? days.map(day => completedDay(day, config)) : [];
        return (0, utf8_js_1.encodeUtf8)(JSON.stringify({
            canonical_model_version: 2,
            core_api_version: 4,
            days: completed.map(({ owner, observations }) => ({
                owner_date: owner.text, values: observations.map(({ daily }) => daily),
            })),
            next_batch_index: index,
            profile,
            profile_revision: config.revision,
            records_accepted: accepted,
            records_filtered: filtered,
            registry_sha256: config.registry,
            retained_extensions: [],
            rollups: completed.length > 0 ? rollups(config, completed) : [],
            schema: 'healthmd.semantic_result',
            selected_output_keys: config.outputKeys,
            semantic_input_version: 2,
            session_id: config.sessionId,
            sleep_capture_context: {
                calendar_timezone: config.calendar,
                schema_profile: 'apple-v11',
                sleep_day_attribution: 'morning_ends',
                sleep_interval_clipping: 'none',
                sleep_owner_day_rule: 'session_end_date',
            },
            state,
        }));
    }
    function clear() {
        days.length = 0;
        accepted = 0;
    }
    function cancel() {
        checkOpen();
        clear();
        status = 'terminal';
        return response('cancelled');
    }
    function checkOpen() {
        if (status === 'disposed')
            throw Error('semantic_session_disposed');
        if (status === 'terminal')
            throw Error('semantic_session_terminal');
    }
    return {
        async accept(bytes, cancellation) {
            checkOpen();
            if (busy)
                throw Error('semantic_session_busy');
            busy = true;
            try {
                if (cancellation.isCancelled())
                    return cancel();
                const raw = await parse(bytes);
                checkOpen();
                const input = fields(raw, 7);
                check(input, {
                    schema: 'healthmd.semantic_input', semantic_input_version: 2, session_id: config.sessionId,
                });
                if (!matches(input.get('batch_index'), index))
                    throw Error('semantic_sequence_invalid');
                const final = input.get('final_batch');
                const records = input.get('records');
                const limit = config.registry === registryV2 ? 1 : outputs.length;
                if (final?.kind !== 'boolean' || records?.kind !== 'array' || records.items.length > limit)
                    unsupported();
                const ownerDates = input.get('owner_dates');
                const empty = config.revision === 1 && index === 0 && final.value && records.items.length === 0 &&
                    ownerDates?.kind === 'array' && ownerDates.items.length === 0;
                const owner = empty ? undefined : civil(elements(ownerDates, 1)[0]);
                const { range } = config;
                if (range && (!owner || owner.days < range.start.days || owner.days > range.end.days))
                    unsupported();
                const prior = days.at(-1);
                const continuing = prior !== undefined && owner?.days === prior.owner.days;
                if (owner && prior && (owner.days < prior.owner.days || (continuing && range !== undefined))) {
                    throw Error('semantic_sequence_invalid');
                }
                if (owner && !continuing && days.length >= 31)
                    unsupported();
                let offset = continuing ? prior.offset : owner && fixedOwnerOffset(config, owner);
                if (records.items.length > 0 && cancellation.isCancelled())
                    return cancel();
                const observations = [];
                let lastOrder = continuing ? prior.lastOrder : -1;
                let batchFiltered = 0;
                for (const [position, record] of records.items.entries()) {
                    if (!owner)
                        unsupported();
                    const observation = captureRecord(record, owner, offset, accepted + filtered + position + 1, config);
                    if (observation.order <= lastOrder)
                        unsupported();
                    lastOrder = observation.order;
                    offset = observation.offset;
                    const key = observation.daily.output_key;
                    const bmiInput = config.outputKeys.includes('bmi') && (key === 'weight_kg' || key === 'height_m');
                    if (bmiInput || (config.outputKeys.includes(key) &&
                        (!observation.bloodPressure || config.bloodPressureSelected)))
                        observations.push(observation);
                    else
                        batchFiltered += 1;
                }
                checkOpen();
                index += 1;
                accepted += observations.length;
                filtered += batchFiltered;
                if (owner) {
                    if (continuing)
                        days.pop();
                    days.push({ owner, lastOrder, offset,
                        observations: continuing ? [...prior.observations, ...observations] : observations });
                }
                if (!final.value)
                    return response('processing');
                if (cancellation.isCancelled())
                    return cancel();
                let completed;
                try {
                    completed = response('completed');
                }
                catch (error) {
                    // Rust commits only a successful batch, including reduction at the final batch.
                    if (owner) {
                        days.pop();
                        if (continuing)
                            days.push(prior);
                    }
                    accepted -= observations.length;
                    filtered -= batchFiltered;
                    index -= 1;
                    throw error;
                }
                if (cancellation.isCancelled())
                    return cancel();
                checkOpen();
                status = 'terminal';
                clear();
                return completed;
            }
            finally {
                busy = false;
            }
        },
        dispose() {
            status = 'disposed';
            clear();
        },
    };
}

return Object.freeze(exports);
})();

return (() => {
const {maximumSleepRangeInputBytes, openAppleV11SleepRangeSession} = modules["operations/internal/apple-v11-sleep-range-session.js"];
const {encodeUtf8, decodeUtf8} = modules["encoding/utf8.js"];
let session;

function boundedInput(text) {
  if (typeof text !== "string" || text.length > maximumSleepRangeInputBytes) throw new Error("javascript_invalid_request");
  const bytes = encodeUtf8(text);
  if (bytes === undefined || bytes.length > maximumSleepRangeInputBytes) throw new Error("javascript_invalid_request");
  return bytes;
}

async function open(configuration) {
  if (session !== undefined) throw new Error("javascript_invalid_request");
  session = await openAppleV11SleepRangeSession(boundedInput(configuration));
  return "open";
}

async function accept(batch, isCancelled) {
  if (session === undefined || typeof isCancelled !== "function") throw new Error("javascript_invalid_request");
  const response = await session.accept(boundedInput(batch), {isCancelled: () => isCancelled() === true});
  const text = decodeUtf8(response);
  if (text === undefined) throw new Error("javascript_invalid_result");
  return text;
}

function close() {
  session?.dispose();
  session = undefined;
}

return Object.freeze({open, accept, close});
})();

})();

globalThis.RN$registerCallableModule("AppleV11SleepSemanticsCallable", function () {
  const session = globalThis.HealthMdAppleV11SleepRangeSessionCallableHost;
  const complete = globalThis.__healthmdAppleV11SleepSemanticsComplete;
  let busy = false;

  async function execute(token, request) {
    if (busy || typeof request !== "string" || request.length > 131072 + "batch\n".length) {
      complete(token, null);
      return;
    }
    busy = true;
    let response = null;
    try {
      if (request.startsWith("open\n")) {
        response = await session.open(request.slice(5));
      } else if (request.startsWith("batch\n")) {
        response = await session.accept(request.slice(6), () => false);
      }
    } catch {
      session.close();
    } finally {
      busy = false;
    }
    complete(token, response);
  }

  return Object.freeze({execute});
});
