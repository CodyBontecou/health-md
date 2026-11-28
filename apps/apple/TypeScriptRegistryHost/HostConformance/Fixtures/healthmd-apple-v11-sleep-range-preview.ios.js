globalThis.HealthMdAppleV11SleepRangeCombinedPlanHost = (() => {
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
modules["operations/apple-v11-sleep-range-json-plan.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../domain/agent-data-time.js": return modules["domain/agent-data-time.js"];
case "../encoding/json.js": return modules["encoding/json.js"];
case "../encoding/numbers.js": return modules["encoding/numbers.js"];
case "../encoding/utf8.js": return modules["encoding/utf8.js"];
case "../generated/apple-v11-standard-range.js": return modules["generated/apple-v11-standard-range.js"];
case "./internal/apple-v11-workout-range-contract.js": return modules["operations/internal/apple-v11-workout-range-contract.js"];
case "./internal/apple-v11-sleep-clock.js": return modules["operations/internal/apple-v11-sleep-clock.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AppleV11SleepRangeCombinedCancellation = exports.AppleV11SleepRangeJsonPlanFailure = void 0;
exports.planAppleV11SleepRangeJson = planAppleV11SleepRangeJson;
exports.planAppleV11SleepRangeCsv = planAppleV11SleepRangeCsv;
exports.planAppleV11SleepRangeMarkdown = planAppleV11SleepRangeMarkdown;
exports.planAppleV11SleepRangeBases = planAppleV11SleepRangeBases;
exports.planAppleV11SleepDailyJson = planAppleV11SleepDailyJson;
exports.planAppleV11SleepDailyCsv = planAppleV11SleepDailyCsv;
exports.planAppleV11SleepDailyMarkdown = planAppleV11SleepDailyMarkdown;
exports.planAppleV11SleepDailyBases = planAppleV11SleepDailyBases;
exports.planAppleV11SleepRangeCombined = planAppleV11SleepRangeCombined;
exports.planAppleV11SleepFull = planAppleV11SleepFull;
const agent_data_time_js_1 = require("../domain/agent-data-time.js");
const json_js_1 = require("../encoding/json.js");
const numbers_js_1 = require("../encoding/numbers.js");
const utf8_js_1 = require("../encoding/utf8.js");
const apple_v11_standard_range_js_1 = require("../generated/apple-v11-standard-range.js");
const apple_v11_workout_range_contract_js_1 = require("./internal/apple-v11-workout-range-contract.js");
const apple_v11_sleep_clock_js_1 = require("./internal/apple-v11-sleep-clock.js");
const scope = {
    interface_version: 1,
    profile: 'apple_health_data_v11',
    registry_version: 2,
    registry_sha256: '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78',
    profile_revision: 2,
    render_profile_revision: 2,
    calendar_timezone: 'America/New_York',
    timestamp_timezone: 'UTC',
    sleep_day_attribution: 'morning_ends',
    sleep_owner_day_rule: 'session_end_date',
    sleep_interval_clipping: 'none',
    unit_system: 'metric',
    base_directory: 'health',
    format_directory: '',
    write_mode: 'overwrite',
};
const rangeScope = { ...scope, rollup_directory: 'rollups' };
const { interface_version: originalRangeVersion, calendar_timezone: originalRangeCalendar, base_directory: originalBaseDirectory, rollup_directory: originalRollupDirectory, registry_version: sleepRegistryVersion, registry_sha256: sleepRegistrySHA256, ...combinedScope } = rangeScope;
const workoutRangeRegistry = {
    version: 3, digest: '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337',
};
const dailyScope = {
    ...scope,
    filename_template: '{date}',
    folder_template: '',
    raw_capture_status: 'not_requested',
    render_source: 'core_fallback',
    metric_unit: 'hour',
};
const dailyMarkdownScope = {
    ...dailyScope,
    include_metadata: false,
    group_by_category: true,
    use_emoji: true,
    section_header_level: 2,
    bullet: '-',
    include_summary: false,
    custom_template: null,
};
const dailyBasesScope = {
    ...dailyScope,
    include_date: true,
    date_key: 'date',
    include_type: true,
    type_key: 'type',
    type_value: 'health-data',
    archive_diagnostics: null,
    markdown_format_directory: '',
    bases_suffix: '-bases',
};
const fullPlanScope = {
    ...dailyMarkdownScope,
    ...dailyBasesScope,
    rollup_directory: rangeScope.rollup_directory,
};
const formats = {
    json: { schema: 'healthmd.apple_v11_sleep_range_json_comparison', mediaType: 'application/json', suffix: '.json' },
    csv: { schema: 'healthmd.apple_v11_sleep_range_csv_comparison', mediaType: 'text/csv; charset=utf-8', suffix: '.csv' },
    md: { schema: 'healthmd.apple_v11_sleep_range_markdown_comparison', mediaType: 'text/markdown; charset=utf-8', suffix: '.md' },
    bases: { schema: 'healthmd.apple_v11_sleep_range_bases_comparison', mediaType: 'text/markdown; charset=utf-8', suffix: '-bases.md' },
};
const sleepMetric = {
    key: 'sleep_total_hours',
    canonical_key: 'sleep_total_hours',
    category: 'Sleep',
    display_name: 'Total Sleep',
    unit: 'hours',
    days_counted: 1,
    rule: 'sum',
};
// Apple v11 sleep presentations from the native data dictionary, in display order.
const sleepNames = new Map([
    ['sleep_awake_hours', 'Awake During Sleep'],
    ['sleep_bedtime', 'Bedtime'],
    ['sleep_core_hours', 'Core Sleep'],
    ['sleep_deep_hours', 'Deep Sleep'],
    ['sleep_rem_hours', 'REM Sleep'],
    ['sleep_in_bed_hours', 'Time in Bed'],
    ['sleep_total_hours', 'Total Sleep'],
    ['sleep_wake', 'Wake Time'],
]);
const statistics = ['daily_average', 'minimum', 'maximum'];
const nativeSleepNotes = 'Sum the daily values in the period. Daily averages divide by days with data, not calendar days.';
const nativeClockNotes = 'Summarize the time-of-day values across days; keep dates separate from clock-time calculations.';
const combinedSchema = 'healthmd.apple_v11_sleep_range_combined_comparison';
const dailyJsonSchema = 'healthmd.apple_v11_sleep_daily_json_comparison';
const dailyCsvSchema = 'healthmd.apple_v11_sleep_daily_csv_comparison';
const dailyMarkdownSchema = 'healthmd.apple_v11_sleep_daily_markdown_comparison';
const dailyBasesSchema = 'healthmd.apple_v11_sleep_daily_bases_comparison';
const fullPlanSchema = 'healthmd.apple_v11_sleep_full_plan_comparison';
const maximumRequestBytes = 2_048;
const maximumSleepCohortRequestBytes = 16_384;
const maximumCombinedRequestBytes = 262_144;
const maximumCombinedDays = 31;
const oneNanosecondInHours = 1 / 3_600_000_000_000;
const nativeRangeFormats = [
    ['csv', 'csv', 'CSV'], ['json', 'json', 'JSON'],
    ['markdown', 'md', 'Markdown'], ['obsidian_bases', 'bases', 'Bases'],
];
/** Keep the original failure class for the bounded range comparison family. */
class AppleV11SleepRangeJsonPlanFailure extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
        this.name = 'AppleV11SleepRangeJsonPlanFailure';
    }
}
exports.AppleV11SleepRangeJsonPlanFailure = AppleV11SleepRangeJsonPlanFailure;
class AppleV11SleepRangeCombinedCancellation extends Error {
    code = 'cancelled';
    constructor() {
        super('cancelled');
        this.name = 'AppleV11SleepRangeCombinedCancellation';
    }
}
exports.AppleV11SleepRangeCombinedCancellation = AppleV11SleepRangeCombinedCancellation;
function invalid() {
    throw new AppleV11SleepRangeJsonPlanFailure('invalid_request');
}
function fields(value, count) {
    if (value.kind !== 'object' || value.entries.length !== count)
        invalid();
    const entries = new Map(value.entries.map(({ key, value: field }) => [key, field]));
    if (entries.size !== count)
        invalid();
    return entries;
}
function text(value) {
    if (value?.kind !== 'string')
        invalid();
    return value.value;
}
function civil(value) {
    const input = text(value);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(input) || input.startsWith('0000-') || input.startsWith('9999-'))
        invalid();
    const date = (0, agent_data_time_js_1.parseAgentDataStoredDate)(input);
    if (date?.text !== input)
        invalid();
    return date;
}
function identifierBytes(value) {
    if (!value.length || value.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value))
        invalid();
    const bytes = (0, utf8_js_1.encodeUtf8)(value);
    if (!bytes || bytes.length > 128)
        invalid();
    return bytes;
}
function matchesScopeValue(actual, expected) {
    if (expected === null)
        return actual?.kind === 'null';
    if (typeof expected === 'number')
        return actual?.kind === 'number' && actual.lexeme === String(expected);
    return (actual?.kind === 'string' || actual?.kind === 'boolean') && actual.value === expected;
}
async function readFrame(input, schema, frameScope, extraFields, maximumBytes = maximumRequestBytes, optionalFields = []) {
    if (!(input instanceof Uint8Array))
        invalid();
    if (input.byteLength > maximumBytes) {
        throw new AppleV11SleepRangeJsonPlanFailure('request_too_large');
    }
    const parsed = await json_js_1.losslessJson.parse(new Uint8Array(input), {
        maximumBytes,
        yieldToHost: async () => { },
    });
    if (!parsed.ok)
        invalid();
    const optionalCount = parsed.value.kind === 'object'
        ? parsed.value.entries.filter(entry => optionalFields.includes(entry.key)).length : 0;
    const request = fields(parsed.value, Object.keys(frameScope).length + 1 + extraFields + optionalCount);
    if (text(request.get('schema')) !== schema)
        invalid();
    for (const [key, expected] of Object.entries(frameScope)) {
        if (!matchesScopeValue(request.get(key), expected))
            invalid();
    }
    return request;
}
function readRangeOutput(output, windowed) {
    if (output === undefined) {
        return { formats: nativeRangeFormats.map(([, format]) => format), organizeIntoFolders: false };
    }
    if (!windowed)
        invalid();
    const selection = fields(output, 2);
    const requested = selection.get('formats');
    const organize = selection.get('organize_formats_into_folders');
    if (requested?.kind !== 'array' || requested.items.length < 1 || requested.items.length > nativeRangeFormats.length
        || organize?.kind !== 'boolean')
        invalid();
    const ids = new Set(requested.items.map(text));
    const selected = nativeRangeFormats.filter(([id]) => ids.has(id)).map(([, format]) => format);
    if (selected.length !== requested.items.length)
        invalid();
    return { formats: selected, organizeIntoFolders: organize.value };
}
function readIdentity(request) {
    const requestId = text(request.get('request_id'));
    const sessionId = text(request.get('session_id'));
    return {
        requestId, sessionId,
        requestIdBytes: identifierBytes(requestId), sessionIdBytes: identifierBytes(sessionId),
    };
}
function sleepHoursFromFrame(value, allowSubhourPrecision = false) {
    if (value?.kind === 'null')
        return null;
    const hours = numbers_js_1.exactScalars.binary64FromBits(text(value));
    if (hours === undefined || hours < oneNanosecondInHours || hours > 48 ||
        (!allowSubhourPrecision && !Number.isInteger(hours * 4)))
        invalid();
    return hours;
}
async function readRequest(input, schema) {
    const full = schema === fullPlanSchema;
    const combined = schema === combinedSchema;
    const request = await readFrame(input, schema, full ? fullPlanScope : combined ? combinedScope : rangeScope, combined ? 12 : 6, combined ? maximumCombinedRequestBytes : maximumRequestBytes, combined ? ['presentation', 'output', 'range_values'] : []);
    const cohort = combined && matchesScopeValue(request.get('interface_version'), 3);
    const mixed = combined && matchesScopeValue(request.get('interface_version'), 4);
    const windowed = mixed || cohort || (combined && matchesScopeValue(request.get('interface_version'), 2));
    const workoutRegistry = windowed && matchesScopeValue(request.get('registry_version'), workoutRangeRegistry.version)
        && matchesScopeValue(request.get('registry_sha256'), workoutRangeRegistry.digest);
    if ((cohort || mixed) && !workoutRegistry)
        invalid();
    if (mixed !== request.has('range_values'))
        invalid();
    if (combined && !workoutRegistry && (!matchesScopeValue(request.get('registry_version'), sleepRegistryVersion)
        || !matchesScopeValue(request.get('registry_sha256'), sleepRegistrySHA256)))
        invalid();
    const calendar = combined ? text(request.get('calendar_timezone')) : originalRangeCalendar;
    if (combined && !windowed && !matchesScopeValue(request.get('interface_version'), originalRangeVersion))
        invalid();
    if (calendar !== originalRangeCalendar && !(windowed && calendar === 'UTC') &&
        !(workoutRegistry && isCalendarIdentifier(calendar)))
        invalid();
    if (input.byteLength > (mixed ? maximumCombinedRequestBytes : cohort ? maximumSleepCohortRequestBytes : windowed ? 4_096 : maximumRequestBytes)) {
        throw new AppleV11SleepRangeJsonPlanFailure('request_too_large');
    }
    const baseDirectory = combined ? text(request.get('base_directory')) : originalBaseDirectory;
    const rollupDirectory = combined ? text(request.get('rollup_directory')) : originalRollupDirectory;
    if (baseDirectory !== originalBaseDirectory && !(windowed && (baseDirectory === 'Health' || baseDirectory === '')) &&
        !(workoutRegistry && validRangePath(baseDirectory)))
        invalid();
    if (rollupDirectory !== originalRollupDirectory && !(windowed && rollupDirectory === 'Rollups'))
        invalid();
    const nativePresentation = request.has('presentation');
    if ((cohort || mixed) && !nativePresentation)
        invalid();
    if (nativePresentation) {
        const presentation = text(request.get('presentation'));
        const supported = mixed ? ['native_sleep_workout_rollup', 'native_apple_range_rollup']
            : [cohort ? 'native_sleep_durations' : 'native_sleep_total'];
        if (!windowed || !supported.includes(presentation))
            invalid();
    }
    const output = readRangeOutput(request.get('output'), windowed);
    const identity = readIdentity(request);
    const start = civil(request.get('start_date'));
    const end = civil(request.get('end_date'));
    const expectedDays = end.days - start.days + 1n;
    if (windowed ? expectedDays < 1n || expectedDays > BigInt(maximumCombinedDays) : expectedDays !== 4n)
        invalid();
    const generatedAt = text(request.get('generated_at'));
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\dZ$/u.test(generatedAt))
        invalid();
    const instant = (0, agent_data_time_js_1.parseAgentDataStoredInstant)(generatedAt);
    if (!instant || (0, agent_data_time_js_1.formatAgentDataUtcInstant)(instant) !== generatedAt)
        invalid();
    const nativeDays = request.get('source_days');
    if (nativeDays?.kind !== 'array' ||
        (windowed ? nativeDays.items.length === 0 || nativeDays.items.length > Number(expectedDays)
            : nativeDays.items.length !== 2))
        invalid();
    const sourceDates = [];
    const sourceDays = [];
    const valuesByKey = new Map();
    let previous = start.days - 1n;
    for (const rawDay of nativeDays.items) {
        const hasClocks = cohort && rawDay.kind === 'object' && rawDay.entries.some(({ key }) => key === 'sleep_minutes_bits');
        const day = fields(rawDay, mixed ? 1 : full || hasClocks ? 3 : 2);
        const date = civil(day.get('owner_date'));
        if (date.days <= previous || date.days > end.days)
            invalid();
        previous = date.days;
        sourceDates.push(date.text);
        if (mixed)
            continue;
        if (cohort) {
            const durations = day.get('sleep_hours_bits');
            if (durations?.kind !== 'object' || durations.entries.length > sleepNames.size - 2)
                invalid();
            const values = fields(durations, durations.entries.length);
            for (const [key, bits] of values) {
                if (!sleepNames.has(key) || (0, apple_v11_sleep_clock_js_1.isSleepClockKey)(key))
                    invalid();
                const hours = sleepHoursFromFrame(bits, true);
                if (hours === null)
                    invalid();
                appendValue(valuesByKey, key, hours);
            }
            if (hasClocks) {
                const clocks = day.get('sleep_minutes_bits');
                if (clocks?.kind !== 'object' || clocks.entries.length === 0 || clocks.entries.length > 2)
                    invalid();
                for (const [key, bits] of fields(clocks, clocks.entries.length)) {
                    const minutes = numbers_js_1.exactScalars.binary64FromBits(text(bits));
                    if (!(0, apple_v11_sleep_clock_js_1.isSleepClockKey)(key) || minutes === undefined || !(0, apple_v11_sleep_clock_js_1.validSleepClockMinutes)(minutes))
                        invalid();
                    appendValue(valuesByKey, key, minutes);
                }
            }
        }
        else {
            const hours = sleepHoursFromFrame(day.get('sleep_total_hours_bits'), workoutRegistry);
            const displayValue = full ? readDisplayValue(day.get('display_value'), hours) : null;
            sourceDays.push({ owner: date.text, sleepHours: hours, displayValue });
            if (hours !== null)
                appendValue(valuesByKey, sleepMetric.key, hours);
        }
    }
    if (!mixed && (valuesByKey.size === 0 || (!windowed && valuesByKey.get(sleepMetric.key)?.length !== 1)))
        invalid();
    if (full && (sourceDays[0].sleepHours === null || sourceDays[1].sleepHours !== null))
        invalid();
    const display = workoutRegistry ? exactRangeDisplay : rangeDisplay;
    const metrics = mixed ? projectedMetrics(request.get('range_values'), sourceDates.length) : [...sleepNames].flatMap(([key, name]) => {
        const values = valuesByKey.get(key);
        return values === undefined ? [] : [rangeMetric(key, name, values, nativePresentation, display)];
    });
    const coverage = sourceDates.length / Number(expectedDays) * 100;
    return { ...identity, start: start.text, end: end.text,
        generatedAt, calendar, baseDirectory, rollupDirectory, sourceDates, owners: sourceDays, output,
        expectedDays: Number(expectedDays), coverage, rulesVersion: workoutRegistry ? 12 : 11, metrics };
}
function appendValue(valuesByKey, key, amount) {
    const values = valuesByKey.get(key);
    if (values === undefined)
        valuesByKey.set(key, [amount]);
    else
        values.push(amount);
}
function rangeMetric(key, name, values, nativePresentation, display) {
    // Rust reduces each metric independently in owner date order.
    const total = values.reduce((sum, daily) => sum + daily, 0);
    const average = total / values.length;
    const minimum = Math.min(...values);
    const maximum = Math.max(...values);
    const base = { ...sleepMetric, key, canonical_key: key, display_name: name, days_counted: values.length };
    if ((0, apple_v11_sleep_clock_js_1.isSleepClockKey)(key)) {
        const primary = Math.round(average);
        return { ...base, unit: 'time', rule: 'time_of_day', primary_value: display(primary), notes: nativeClockNotes,
            statistics: [
                { name: 'earliest_time', value: display(minimum) },
                { name: 'latest_time', value: display(maximum) },
                { name: 'average_time_of_day', value: display(primary) },
                { name: 'days_counted', value: display(values.length) },
            ] };
    }
    const statisticPairs = nativePresentation
        ? [['sum', total], ['daily_average', average], ['minimum_daily_value', minimum],
            ['maximum_daily_value', maximum], ['days_counted', values.length]]
        : [[statistics[0], average], [statistics[1], minimum], [statistics[2], maximum]];
    return { ...base, primary_value: display(total),
        statistics: statisticPairs.map(([statistic, value]) => ({ name: statistic, value: display(value) })),
        ...(nativePresentation ? { notes: nativeSleepNotes } : {}) };
}
const sumPresentation = ['sum', 'daily_average', 'minimum_daily_value', 'maximum_daily_value', 'days_counted'];
const clockPresentation = ['earliest_time', 'latest_time', 'average_time_of_day', 'days_counted'];
const weightPresentation = ['weighted_average', 'minimum_daily_value', 'maximum_daily_value', 'latest', 'days_counted'];
const listPresentation = ['union', 'value_counts', 'days_counted'];
const workoutNotes = {
    sum: 'Sum of available daily workout values in the requested range.',
    minimum: 'Minimum available workout measurement in the requested range.',
    maximum: 'Maximum available workout measurement in the requested range.',
    weighted_average: 'Weighted by active seconds of workouts with this measurement; missing measurements do not contribute.',
    union: 'Distinct recorded workout types in the requested range.',
};
const publicWorkoutUnits = new Map([
    ['count', 'count'], ['minute', 'min'], ['kilocalorie', 'kcal'], ['kilometer', 'km'], ['mile', 'mi'],
    ['beat_per_minute', 'bpm'], ['step_per_minute', 'spm'], ['meter', 'm'], ['millisecond', 'ms'],
    ['centimeter', 'cm'], ['revolution_per_minute', 'rpm'], ['watt', 'W'],
]);
const numericStats = ['average_of_daily_values', 'days_counted', 'latest', 'maximum_daily_value', 'minimum_daily_value', 'sum'];
function normalizeListItem(value) {
    return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '').replace(/^['"]+|['"]+$/gu, '');
}
function projectedValue(raw, kind, unit) {
    if (raw === undefined)
        invalid();
    const value = fields(raw, kind === 'text' || kind === 'text_list' || kind === 'boolean' ? 2 : 3);
    if (kind === 'text_list') {
        const items = value.get('items');
        if (text(value.get('value_type')) !== kind || items?.kind !== 'array')
            invalid();
        return '[' + items.items.map(item => normalizeListItem(text(item))).join(', ') + ']';
    }
    if (kind === 'boolean') {
        const valueFlag = value.get('boolean');
        if (text(value.get('value_type')) !== kind || valueFlag?.kind !== 'boolean')
            invalid();
        return String(valueFlag.value);
    }
    if (kind === 'text') {
        if (text(value.get('value_type')) !== kind)
            invalid();
        const counts = text(value.get('text'));
        if (unit !== 'counts')
            return counts;
        const at = counts.lastIndexOf(': ');
        return at < 0 ? counts.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')
            : normalizeListItem(counts.slice(0, at)) + counts.slice(at);
    }
    const rawNumber = value.get('number');
    const rawUnit = value.get('unit');
    if (text(value.get('value_type')) !== 'number' || rawNumber === undefined || rawUnit === undefined ||
        text(fields(rawUnit, 1).get('id')) !== unit)
        invalid();
    const number = fields(rawNumber, 2);
    if (text(number.get('representation')) !== kind)
        invalid();
    if (kind === 'binary64') {
        const amount = numbers_js_1.exactScalars.binary64FromBits(text(number.get('bits')));
        if (amount === undefined)
            invalid();
        return exactRangeDisplay(amount);
    }
    const decimal = text(number.get('decimal'));
    const exact = kind === 'signed_integer' ? numbers_js_1.exactScalars.parseI128(decimal) : numbers_js_1.exactScalars.parseU128(decimal);
    if (exact === undefined)
        invalid();
    return exact.toString();
}
function projectedMetrics(raw, sourceDays) {
    if (raw?.kind !== 'array' || raw.items.length === 0 || raw.items.length > sleepNames.size + apple_v11_workout_range_contract_js_1.appleV11WorkoutOutputs.length + apple_v11_standard_range_js_1.appleV11StandardOutputs.length)
        invalid();
    const seen = new Set();
    let hasExtendedMetrics = false;
    const metrics = raw.items.map((item) => {
        const row = fields(item, 5);
        const key = text(row.get('output_key'));
        const workout = apple_v11_workout_range_contract_js_1.appleV11WorkoutOutputs.find(output => output.key === key);
        const activity = apple_v11_standard_range_js_1.appleV11StandardOutputs.find(output => output.key === key);
        const sleepName = sleepNames.get(key);
        if (seen.has(key) || (workout === undefined && activity === undefined && sleepName === undefined))
            invalid();
        seen.add(key);
        hasExtendedMetrics ||= workout !== undefined || activity !== undefined;
        const clock = (0, apple_v11_sleep_clock_js_1.isSleepClockKey)(key);
        const rule = activity?.rule ?? workout?.rule ?? (clock ? 'time_of_day' : 'sum');
        if (text(row.get('rule')) !== rule)
            invalid();
        const days = row.get('days_counted');
        if (days?.kind !== 'number')
            invalid();
        const count = Number(days.lexeme);
        if (!Number.isInteger(count) || String(count) !== days.lexeme || count < 1 || count > sourceDays)
            invalid();
        const kind = activity?.kind ?? workout?.kind ?? 'binary64';
        const scalarLatest = rule === 'latest' && (kind === 'text' || kind === 'boolean');
        const inputUnit = activity?.unit ?? (workout && 'unit' in workout ? workout.unit : clock ? 'time_of_day_minute' : 'hour');
        const rawPrimary = row.get('primary_value');
        let nativeUnit = inputUnit;
        if (key === 'bmi') {
            if (rawPrimary === undefined)
                invalid();
            const primaryUnit = fields(rawPrimary, 3).get('unit');
            if (primaryUnit === undefined)
                invalid();
            if (text(fields(primaryUnit, 1).get('id')) === 'unitless')
                nativeUnit = 'unitless';
        }
        const unit = activity?.publicUnit ?? (workout === undefined ? (clock ? 'time' : 'hours') : publicWorkoutUnits.get(nativeUnit) ?? '');
        const expected = scalarLatest ? ['days_counted']
            : rule === 'union' ? listPresentation : rule === 'histogram' ? ['latest', 'value_counts', 'days_counted'] : rule === 'time_of_day'
                ? [...numericStats, 'earliest_time', 'latest_time', 'average_time_of_day']
                : rule === 'weighted_average' ? [...numericStats, 'weighted_average'] : numericStats;
        const rawStats = row.get('statistics');
        if (rawStats === undefined)
            invalid();
        const stats = fields(rawStats, expected.length);
        const values = new Map(expected.map(name => [name, projectedValue(stats.get(name), name === 'days_counted' ? 'unsigned_integer' : name === 'value_counts' ? 'text'
                : name === 'average_of_daily_values' ? 'binary64' : name === 'union' ? 'text_list' : kind, name === 'days_counted' ? 'count' : name === 'value_counts' ? 'counts' : nativeUnit)]));
        const primary = projectedValue(rawPrimary, rule === 'union' ? 'text_list' : rule === 'average' ? 'binary64' : kind, nativeUnit);
        const primaryName = rule === 'average' ? 'average_of_daily_values' : rule === 'time_of_day' ? 'average_time_of_day'
            : rule === 'minimum' || rule === 'maximum' ? rule + '_daily_value' : rule === 'histogram' ? 'latest' : rule;
        if ((!scalarLatest && values.get(primaryName) !== primary) || values.get('days_counted') !== String(count))
            invalid();
        const order = activity?.statistics ?? (rule === 'union' ? listPresentation : clock ? clockPresentation
            : rule === 'weighted_average' ? weightPresentation : sumPresentation);
        const notes = activity ? activity.notes : workout === undefined
            ? (clock ? nativeClockNotes : nativeSleepNotes) : workoutNotes[workout.rule];
        return {
            key, canonical_key: key, category: activity ? activity.category : workout === undefined ? 'Sleep' : 'Workouts',
            display_name: activity?.label ?? sleepName ?? key.split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' '),
            unit: rule === 'union' ? '' : unit,
            rule, days_counted: count, primary_value: primary,
            ...(notes === null ? {} : { notes }),
            statistics: order.flatMap(name => {
                const semanticName = name === 'daily_average' ? 'average_of_daily_values'
                    : name === 'minimum' || name === 'maximum' ? name + '_daily_value' : name;
                const value = values.get(semanticName);
                return value === undefined ? [] : [{ name, value }];
            }),
        };
    });
    if (!hasExtendedMetrics)
        invalid();
    return metrics.sort((left, right) => compareText(left.category, right.category) || compareText(left.display_name, right.display_name) || compareText(left.key, right.key));
}
function compareText(left, right) {
    return left < right ? -1 : left === right ? 0 : 1;
}
function isCalendarIdentifier(value) {
    return value.length <= 64 && (value === 'GMT'
        || /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+$/u.test(value));
}
function validRangePath(value) {
    const bytes = (0, utf8_js_1.encodeUtf8)(value);
    return bytes !== undefined && bytes.byteLength <= 4096 && !/^[A-Za-z]:/u.test(value)
        && !/[\\{}\u0000-\u001f\u007f-\u009f]/u.test(value)
        && value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..');
}
/** Rust Display for the positive normal binary64 values admitted by the registry 3 sleep range. */
function exactRangeDisplay(value) {
    if (Object.is(value, -0))
        return '-0';
    if (value < 0)
        return '-' + exactRangeDisplay(-value);
    const [mantissa = '', exponent = '0'] = value.toString().split('e');
    const point = mantissa.indexOf('.');
    const fractionalDigits = point < 0 ? 0 : mantissa.length - point - 1;
    const scale = Number(exponent) - fractionalDigits;
    let coefficient = BigInt(mantissa.replace('.', ''));
    if (scale < 0) {
        // ECMAScript already found the shortest decimal. In the equal-distance case its
        // even coefficient can be the lower neighbor, while Rust chooses the upper one.
        // Check the upper midpoint with integers so rounding cannot create a false tie.
        const bits = BigInt('0x' + numbers_js_1.exactScalars.binary64Bits(value));
        const exponentBits = Number(bits >> 52n);
        const exponent2 = (exponentBits === 0 ? 1 : exponentBits) - 1023 - 52;
        const significand = (bits & ((1n << 52n) - 1n)) | (exponentBits === 0 ? 0n : 1n << 52n);
        const places = BigInt(-scale);
        const scaled = significand * 5n ** places;
        const shift = BigInt(exponent2) + places + 1n;
        const midpoint = 2n * coefficient + 1n;
        const atMidpoint = shift >= 0n ? (scaled << shift) === midpoint : scaled === (midpoint << -shift);
        if (atMidpoint)
            coefficient += 1n;
    }
    const digits = coefficient.toString();
    if (scale >= 0)
        return digits + '0'.repeat(scale);
    const decimalPoint = digits.length + scale;
    return decimalPoint > 0 ? digits.slice(0, decimalPoint) + '.' + digits.slice(decimalPoint)
        : '0.' + '0'.repeat(-decimalPoint) + digits;
}
function quoted(value) {
    return JSON.stringify(value).replaceAll('/', '\\/');
}
function foundationPretty(value, depth = 0) {
    if (typeof value === 'string')
        return quoted(value);
    if (typeof value === 'number') {
        // Coverage is the only fraction outside the exact quarter-hour domain.
        return Number.isInteger(value) ? String(value) : trimFraction(value.toFixed(16 - Math.floor(Math.log10(value))));
    }
    const indent = '  '.repeat(depth);
    const members = Array.isArray(value)
        ? value.map(member => foundationPretty(member, depth + 1))
        // All object keys in this projection are fixed ASCII without case collisions.
        : Object.entries(value).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1)
            .map(([key, member]) => quoted(key) + ' : ' + foundationPretty(member, depth + 1));
    if (!members.length)
        return Array.isArray(value) ? '[\n\n]' : '{\n\n}';
    const contents = members.map(member => indent + '  ' + member).join(',\n');
    return Array.isArray(value) ? `[\n${contents}\n${indent}]` : `{\n${contents}\n${indent}}`;
}
function trimFraction(value) {
    return value.replace(/0+$/u, '').replace(/\.$/u, '');
}
function rangeDisplay(value) {
    // In binary64 only odd eighths are exact half-cent ties. Native selects the even cent.
    const eighths = value * 8;
    const rounded = Number.isInteger(eighths) && eighths % 2 === 1 ? Math.round(value * 50) / 50 : value;
    const [integer, fraction] = trimFraction(rounded.toFixed(2)).split('.');
    const grouped = integer.replace(/\B(?=(?:[0-9]{3})+$)/gu, ',');
    return fraction === undefined ? grouped : grouped + '.' + fraction;
}
const timeContext = {
    calendar_timezone: scope.calendar_timezone,
    sleep_day_attribution: scope.sleep_day_attribution,
    sleep_interval_clipping: scope.sleep_interval_clipping,
    sleep_owner_day_rule: scope.sleep_owner_day_rule,
    timestamp_timezone: scope.timestamp_timezone,
};
function renderDailyJson(owner, sleepHours) {
    const body = {
        date: owner,
        raw_capture_status: dailyScope.raw_capture_status,
        schema: 'healthmd.health_data',
        schema_profile: 'apple-v11',
        schema_version: 11,
        time_context: timeContext,
        type: 'health-data',
        unit_system: dailyScope.unit_system,
        units: {},
    };
    if (sleepHours !== null) {
        body.sleep = { [sleepMetric.key]: sleepHours };
        body.units = { [sleepMetric.key]: dailyScope.metric_unit };
    }
    return (0, utf8_js_1.encodeUtf8)(foundationPretty(body));
}
const dailyCsvMetadata = [
    ['schema', 'healthmd.health_data'],
    ['schema_version', '11'],
    ['schema_profile', 'apple-v11'],
    ['unit_system', dailyScope.unit_system],
    ['time_context.calendar_timezone', timeContext.calendar_timezone],
    ['time_context.timestamp_timezone', timeContext.timestamp_timezone],
    ['time_context.sleep_day_attribution', timeContext.sleep_day_attribution],
    ['time_context.sleep_owner_day_rule', timeContext.sleep_owner_day_rule],
    ['time_context.sleep_interval_clipping', timeContext.sleep_interval_clipping],
];
function renderDailyCsv(owner, displayValue) {
    // Every dynamic cell is a validated ISO civil date or a bounded decimal.
    const rows = [
        'Date,Category,Metric,Value,Unit,Timestamp',
        ...dailyCsvMetadata.map(([key, value]) => [owner, 'Metadata', key, value, '', ''].join(',')),
        [owner, 'Raw HealthKit', 'Raw Capture Status', dailyScope.raw_capture_status, 'status', ''].join(','),
    ];
    if (displayValue !== null) {
        rows.push([owner, sleepMetric.category, sleepMetric.display_name, displayValue, dailyScope.metric_unit, ''].join(','));
    }
    return (0, utf8_js_1.encodeUtf8)(rows.join('\n') + '\n');
}
function renderDailyMarkdown(owner, sleepHours, displayValue) {
    const facts = sleepHours === null ? {} : { [sleepMetric.key]: sleepHours };
    const lines = [
        '> Health.md sleep attribution: `morning_ends` (Morning ends); whole sessions by wake-up date.',
        `> Profile: \`apple-v11\`; calendar timezone: \`${scope.calendar_timezone}\`; timestamp timezone: \`UTC\`; owner rule: \`session_end_date\`; clipping: \`none\`.`,
        '',
        '> Sleep summary facts: `' + JSON.stringify(facts) + '`',
        '',
        `# Health Data — ${owner}`,
    ];
    if (displayValue !== null) {
        lines.push('', `## 😴 ${sleepMetric.category}`, `${dailyMarkdownScope.bullet} **${sleepMetric.display_name}:** ${displayValue} ${dailyScope.metric_unit}`);
    }
    return (0, utf8_js_1.encodeUtf8)(lines.join('\n') + '\n');
}
function renderDailyBases(owner, displayValue) {
    const lines = [
        '---',
        'schema: healthmd.health_data',
        'schema_version: 11',
        'schema_profile: apple-v11',
        'time_context:',
        `  calendar_timezone: ${timeContext.calendar_timezone}`,
        `  timestamp_timezone: ${timeContext.timestamp_timezone}`,
        `  sleep_day_attribution: ${timeContext.sleep_day_attribution}`,
        `  sleep_owner_day_rule: ${timeContext.sleep_owner_day_rule}`,
        `  sleep_interval_clipping: ${timeContext.sleep_interval_clipping}`,
        `${dailyBasesScope.date_key}: ${owner}`,
        `${dailyBasesScope.type_key}: ${dailyBasesScope.type_value}`,
        `raw_capture_status: ${dailyBasesScope.raw_capture_status}`,
        'raw_record_count: 0',
        'raw_query_failure_count: 0',
        'raw_integrity_warning_count: 0',
    ];
    if (displayValue !== null)
        lines.push(`${sleepMetric.key}: ${displayValue}`);
    // The fixed diagnostic units are present even for a successful empty day.
    lines.push('units:', '  raw_integrity_warning_count: warnings', '  raw_query_failure_count: queries', '  raw_record_count: records');
    if (displayValue !== null)
        lines.push(`  ${sleepMetric.key}: ${dailyBasesScope.metric_unit}`);
    lines.push('---');
    return (0, utf8_js_1.encodeUtf8)(lines.join('\n') + '\n');
}
function renderJson(request, periodId) {
    const { metrics } = request;
    const days = request.sourceDates.length;
    const document = {
        calendar_timezone: request.calendar,
        categories: Object.fromEntries(categoryMetrics(request)),
        coverage_percent: request.coverage,
        days_counted: days,
        days_expected: request.expectedDays,
        end_date: request.end,
        generated_at: request.generatedAt,
        metrics,
        period_id: periodId,
        rollup_period: 'range',
        rollup_rules_version: request.rulesVersion,
        schema: 'healthmd.rollup_summary',
        schema_profile: 'apple-rollup-v11',
        schema_version: 11,
        source_dates: request.sourceDates,
        source_schema: 'healthmd.health_data',
        source_schema_profile: 'apple-v11',
        source_schema_version: 11,
        start_date: request.start,
        time_context: { ...timeContext, calendar_timezone: request.calendar },
        type: 'health_rollup',
        units: Object.fromEntries(metrics.filter(metric => metric.unit !== '').map(metric => [metric.key, metric.unit])),
    };
    return (0, utf8_js_1.encodeUtf8)(foundationPretty(document) + '\n');
}
const csvHeader = [
    'Schema', 'Schema Version', 'Source Schema', 'Source Schema Version', 'Rollup Rules Version', 'Calendar Timezone',
    'Period', 'Period ID', 'Start Date', 'End Date', 'Days Expected', 'Days Counted', 'Coverage Percent',
    'Category', 'Metric', 'Key', 'Canonical Key', 'Primary Value', 'Unit', 'Metric Days Counted', 'Rule',
    'Statistic', 'Statistic Value', 'Notes', 'Schema Profile', 'Source Schema Profile', 'Timestamp Timezone',
    'Sleep Day Attribution', 'Sleep Owner Day Rule', 'Sleep Interval Clipping',
].join(',');
function renderCsv(request, periodId) {
    const common = [
        'healthmd.rollup_summary', '11', 'healthmd.health_data', '11', request.rulesVersion, request.calendar, 'range',
        periodId, request.start, request.end, request.expectedDays, request.sourceDates.length, rangeDisplay(request.coverage),
    ];
    const authority = [
        'apple-rollup-v11', 'apple-v11', scope.timestamp_timezone, scope.sleep_day_attribution,
        scope.sleep_owner_day_rule, scope.sleep_interval_clipping,
    ];
    const rows = request.metrics.flatMap(metric => {
        const details = [
            metric.category, metric.display_name, metric.key, metric.canonical_key,
            metric.primary_value, metric.unit, metric.days_counted, metric.rule,
        ];
        return [{ name: 'primary', value: metric.primary_value }, ...metric.statistics]
            .map(({ name, value }) => [...common, ...details, name, value, metric.notes ?? '', ...authority]
            .map(field => typeof field === 'string' && /[",\r\n]/u.test(field)
            ? '"' + field.replaceAll('"', '""') + '"' : field).join(','));
    });
    return (0, utf8_js_1.encodeUtf8)([csvHeader, ...rows, ''].join('\n'));
}
function rangeTitle(periodId) {
    return `Range Health Summary — ${periodId}`;
}
function rangeFrontmatter(request, periodLines, quoteUnits) {
    const days = request.sourceDates.length;
    return [
        '---',
        'schema: healthmd.rollup_summary',
        'schema_version: 11',
        'type: health_rollup',
        'rollup_period: range',
        ...periodLines,
        `start_date: ${request.start}`,
        `end_date: ${request.end}`,
        `calendar_timezone: ${request.calendar}`,
        `days_expected: ${request.expectedDays}`,
        `days_counted: ${days}`,
        `coverage_percent: ${rangeDisplay(request.coverage)}`,
        'source_schema: healthmd.health_data',
        'source_schema_version: 11',
        `rollup_rules_version: ${request.rulesVersion}`,
        `generated_at: ${request.generatedAt}`,
        'schema_profile: apple-rollup-v11',
        'source_schema_profile: apple-v11',
        'time_context:',
        `  calendar_timezone: ${request.calendar}`,
        `  timestamp_timezone: ${scope.timestamp_timezone}`,
        `  sleep_day_attribution: ${scope.sleep_day_attribution}`,
        `  sleep_owner_day_rule: ${scope.sleep_owner_day_rule}`,
        `  sleep_interval_clipping: ${scope.sleep_interval_clipping}`,
        'source_dates:',
        ...request.sourceDates.map(date => `  - ${date}`),
        ...rangeUnits(request, quoteUnits),
    ];
}
function renderMarkdown(request, periodId) {
    const days = request.sourceDates.length;
    // The range renderer always includes its own frontmatter and fixed English notes.
    const lines = [
        ...rangeFrontmatter(request, [`period_id: ${periodId}`], false),
        '---',
        '',
        `# ${rangeTitle(periodId)}`,
        '',
        `Generated from ${days} HealthKit daily aggregate snapshot${days === 1 ? '' : 's'} in this range period.`,
        '',
        '## Coverage',
        '',
        `- **Period:** ${request.start} → ${request.end}`,
        `- **Days counted:** ${days} / ${request.expectedDays} (${rangeDisplay(request.coverage)}%)`,
        `- **Missing days:** ${request.expectedDays - days}`,
        '- **Rule source:** `_healthmd_data_dictionary.json` schema v8',
        `- **Source dates:** ${request.sourceDates.join(', ')}`,
        '',
        ...categoryMetrics(request).flatMap(([category, metrics]) => [
            `## ${category}`, '',
            '| Metric | Key | Value | Unit | Days | Rule |',
            '|---|---:|---:|---|---:|---|',
            ...metrics.map(metric => `| ${tableCell(metric.display_name)} | \`${metric.key}\` | ${tableCell(metric.primary_value)} | ${tableCell(metric.unit)} | ${metric.days_counted}/${request.expectedDays} | ${metric.rule} |`),
            '', '<details>', `<summary>${category} statistics</summary>`, '',
            '| Key | Statistic | Value |', '|---|---:|---:|',
            ...metrics.flatMap(metric => metric.statistics.map(({ name, value }) => `| \`${metric.key}\` | ${name} | ${tableCell(value)} |`)),
            '', '</details>', '',
        ]),
        '## Roll-up notes',
        '',
        '- Missing daily values are ignored and reported through the days-counted columns.',
        '- Daily averages divide by days with data, not by calendar days.',
        '- Weighted workout metrics use daily workout duration when available, then fall back to unweighted daily values.',
        '- Summary files are derived artifacts and can be regenerated from HealthKit daily aggregates plus the data dictionary.',
        '',
    ];
    return (0, utf8_js_1.encodeUtf8)(lines.join('\n'));
}
function categoryMetrics(request) {
    const categories = new Map();
    for (const metric of request.metrics) {
        const values = categories.get(metric.category);
        if (values === undefined)
            categories.set(metric.category, [metric]);
        else
            values.push(metric);
    }
    return [...categories];
}
function tableCell(value) {
    return value.replace(/\r\n?/gu, '\n').replace(/[\n<>|\p{Cc}]/gu, char => char === '\n' ? '<br>' : char === '<' ? '&lt;' : char === '>' ? '&gt;' :
        char === '|' ? '\\|' : '\\u' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
}
function rangeUnits(request, quote) {
    const units = metricsByKey(request).filter(metric => metric.unit !== '');
    return units.length === 0 ? [] : ['units:', ...units.map(metric => `  ${metric.key}: ${quote ? JSON.stringify(metric.unit) : metric.unit}`)];
}
function yamlString(value) {
    return '"' + value.replace(/["\\\p{Cc}]/gu, char => {
        if (char === '"' || char === '\\' || '\b\t\n\f\r'.includes(char))
            return JSON.stringify(char).slice(1, -1);
        return '\\u' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
    }) + '"';
}
function metricsByKey(request) {
    return [...request.metrics].sort((left, right) => left.key < right.key ? -1 : left.key === right.key ? 0 : 1);
}
function renderBases(request, periodId) {
    const title = rangeTitle(periodId);
    const lines = [
        ...rangeFrontmatter(request, [`period_id: ${yamlString(periodId)}`, `title: ${yamlString(title)}`], true),
        'rollup_metrics:',
        ...metricsByKey(request).flatMap(metric => [
            `  ${metric.key}:`,
            `    value: ${yamlString(metric.primary_value)}`,
            `    unit: ${yamlString(metric.unit)}`,
            `    category: ${yamlString(metric.category)}`,
            `    display_name: ${yamlString(metric.display_name)}`,
            `    canonical_key: ${metric.canonical_key}`,
            `    rule: ${metric.rule}`,
            `    days_counted: ${metric.days_counted}`,
            '    statistics:',
            ...metric.statistics.map(({ name, value }) => `      ${name}: ${yamlString(value)}`),
            ...(metric.notes === undefined ? [] : [`    notes: ${yamlString(metric.notes)}`]),
        ]),
        '---',
        '',
        `# ${title}`,
        '',
        'Structured roll-up summary for Obsidian Bases. Query `rollup_metrics` and top-level period fields from the YAML frontmatter.',
        '',
    ];
    return (0, utf8_js_1.encodeUtf8)(lines.join('\n'));
}
async function digest(sha256, chunks, checkpoint) {
    checkpoint?.();
    let value;
    try {
        value = await sha256(chunks);
    }
    catch {
        // Omit capability diagnostics from this comparison boundary.
    }
    checkpoint?.();
    if (typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/u.test(value))
        return value;
    throw new AppleV11SleepRangeJsonPlanFailure('hash_unavailable');
}
function planHeader(request) {
    return {
        schema: 'healthmd.artifact_plan',
        artifact_plan_version: 2,
        request_id: request.requestId,
        session_id: request.sessionId,
        profile: scope.profile,
    };
}
async function identifyArtifact(request, sha256, format, relativePath, artifactBytes, checkpoint) {
    const mediaType = formats[format].mediaType;
    const contentDigest = await digest(sha256, [new Uint8Array(artifactBytes)], checkpoint);
    const fields = [new Uint8Array(request.requestIdBytes), new Uint8Array(request.sessionIdBytes),
        ...[scope.profile, relativePath, mediaType, scope.write_mode, contentDigest].map(value => (0, utf8_js_1.encodeUtf8)(value))];
    const preimage = [(0, utf8_js_1.encodeUtf8)('healthmd.artifact_id.v1\0')];
    for (const field of fields) {
        const length = new Uint8Array(8);
        new DataView(length.buffer).setUint32(4, field.length, false);
        preimage.push(length, field);
    }
    const artifactId = await digest(sha256, preimage, checkpoint);
    return {
        item: {
            artifact_id: artifactId, relative_path: relativePath, media_type: mediaType,
            write_mode: scope.write_mode, byte_count: artifactBytes.length, sha256: contentDigest,
        },
        artifactBytes,
    };
}
async function rangeArtifact(request, sha256, format, render, checkpoint) {
    checkpoint?.();
    const periodId = `${request.start}_to_${request.end}`;
    const organized = request.output.organizeIntoFolders;
    const folder = organized ? nativeRangeFormats.find(([, kind]) => kind === format)[2] : '';
    const suffix = organized && format === 'bases' ? '.md' : formats[format].suffix;
    const path = [request.baseDirectory, request.rollupDirectory, folder, 'Range', periodId + suffix]
        .filter(Boolean).join('/');
    if (!validRangePath(path))
        invalid();
    return identifyArtifact(request, sha256, format, path, render(request, periodId), checkpoint);
}
async function planRange(input, sha256, format, render) {
    const request = await readRequest(input, formats[format].schema);
    const { item, artifactBytes } = await rangeArtifact(request, sha256, format, render);
    return {
        plan: { ...planHeader(request), items: [item], total_byte_count: item.byte_count },
        artifactBytes,
    };
}
/** Return one read-only JSON artifact comparison. Native code owns settings and all authority. */
function planAppleV11SleepRangeJson(input, sha256) {
    return planRange(input, sha256, 'json', renderJson);
}
/** Return the separately framed, read-only CSV projection of the same closed native range. */
function planAppleV11SleepRangeCsv(input, sha256) {
    return planRange(input, sha256, 'csv', renderCsv);
}
/** Return the separately framed Markdown projection of the closed native range. */
function planAppleV11SleepRangeMarkdown(input, sha256) {
    return planRange(input, sha256, 'md', renderMarkdown);
}
/** Return the separately framed Obsidian Bases projection of the closed native range. */
function planAppleV11SleepRangeBases(input, sha256) {
    return planRange(input, sha256, 'bases', renderBases);
}
async function readDailyRequest(input, schema, additionalFields = 0, frameScope = dailyScope) {
    const frame = await readFrame(input, schema, frameScope, 4 + additionalFields);
    return {
        frame,
        identity: readIdentity(frame),
        owner: civil(frame.get('owner_date')).text,
        sleepHours: sleepHoursFromFrame(frame.get('sleep_total_hours_bits')),
    };
}
function readDisplayValue(display, hours) {
    if (hours === null) {
        if (display?.kind !== 'null')
            invalid();
        return null;
    }
    const value = text(display);
    if (value !== String(hours))
        invalid();
    return value;
}
function readDailyDisplayValue(request) {
    return readDisplayValue(request.frame.get('display_value'), request.sleepHours);
}
function dailyPath(owner, format) {
    return `${dailyScope.base_directory}/${owner}${formats[format].suffix}`;
}
async function planDailyArtifact(request, sha256, format, bytes) {
    const { item, artifactBytes } = await identifyArtifact(request.identity, sha256, format, dailyPath(request.owner, format), bytes);
    return { plan: { ...planHeader(request.identity), items: [item], total_byte_count: item.byte_count }, artifactBytes };
}
/** Compare one owner day from the closed v11 native JSON fallback. */
async function planAppleV11SleepDailyJson(input, sha256) {
    const request = await readDailyRequest(input, dailyJsonSchema);
    return planDailyArtifact(request, sha256, 'json', renderDailyJson(request.owner, request.sleepHours));
}
/** Compare one owner day from the closed v11 native CSV fallback. */
async function planAppleV11SleepDailyCsv(input, sha256) {
    const request = await readDailyRequest(input, dailyCsvSchema, 1);
    return planDailyArtifact(request, sha256, 'csv', renderDailyCsv(request.owner, readDailyDisplayValue(request)));
}
/** Compare one owner day from the closed metadata-off v11 Markdown fallback. */
async function planAppleV11SleepDailyMarkdown(input, sha256) {
    const request = await readDailyRequest(input, dailyMarkdownSchema, 1, dailyMarkdownScope);
    const bytes = renderDailyMarkdown(request.owner, request.sleepHours, readDailyDisplayValue(request));
    return planDailyArtifact(request, sha256, 'md', bytes);
}
/** Compare one owner day from the closed v11 native Bases frontmatter fallback. */
async function planAppleV11SleepDailyBases(input, sha256) {
    const request = await readDailyRequest(input, dailyBasesSchema, 1, dailyBasesScope);
    return planDailyArtifact(request, sha256, 'bases', renderDailyBases(request.owner, readDailyDisplayValue(request)));
}
function cancellationCheckpoint(cancellation) {
    return () => {
        if (cancellation.isCancelled())
            throw new AppleV11SleepRangeCombinedCancellation();
    };
}
function artifactGroup(csv, json, markdown, bases) {
    return {
        items: [csv.item, json.item, markdown.item, bases.item],
        artifactBytes: [csv.artifactBytes, json.artifactBytes, markdown.artifactBytes, bases.artifactBytes],
    };
}
async function rangeGroup(request, sha256, checkpoint) {
    const csv = await rangeArtifact(request, sha256, 'csv', renderCsv, checkpoint);
    const json = await rangeArtifact(request, sha256, 'json', renderJson, checkpoint);
    const markdown = await rangeArtifact(request, sha256, 'md', renderMarkdown, checkpoint);
    const bases = await rangeArtifact(request, sha256, 'bases', renderBases, checkpoint);
    return artifactGroup(csv, json, markdown, bases);
}
async function dailyGroup(identity, day, sha256, checkpoint) {
    const artifact = (format, render) => {
        checkpoint();
        return identifyArtifact(identity, sha256, format, dailyPath(day.owner, format), render(), checkpoint);
    };
    const csv = await artifact('csv', () => renderDailyCsv(day.owner, day.displayValue));
    const json = await artifact('json', () => renderDailyJson(day.owner, day.sleepHours));
    const markdown = await artifact('md', () => renderDailyMarkdown(day.owner, day.sleepHours, day.displayValue));
    const bases = await artifact('bases', () => renderDailyBases(day.owner, day.displayValue));
    return artifactGroup(csv, json, markdown, bases);
}
/** Return the selected native range formats in canonical order after both hashes for each artifact. */
async function planAppleV11SleepRangeCombined(input, sha256, cancellation) {
    const checkpoint = cancellationCheckpoint(cancellation);
    checkpoint();
    const request = await readRequest(input, combinedSchema);
    const renderers = { csv: renderCsv, json: renderJson, md: renderMarkdown, bases: renderBases };
    const items = [];
    const artifactBytes = [];
    for (const format of request.output.formats) {
        const artifact = await rangeArtifact(request, sha256, format, renderers[format], checkpoint);
        items.push(artifact.item);
        artifactBytes.push(artifact.artifactBytes);
    }
    checkpoint();
    return {
        plan: { ...planHeader(request), items, total_byte_count: items.reduce((sum, item) => sum + item.byte_count, 0) },
        artifactBytes,
    };
}
/** Compare the original native order: two daily groups, then four range artifacts. */
async function planAppleV11SleepFull(input, sha256, cancellation) {
    const checkpoint = cancellationCheckpoint(cancellation);
    checkpoint();
    const request = await readRequest(input, fullPlanSchema);
    const populated = await dailyGroup(request, request.owners[0], sha256, checkpoint);
    const empty = await dailyGroup(request, request.owners[1], sha256, checkpoint);
    const range = await rangeGroup(request, sha256, checkpoint);
    checkpoint();
    const items = [...populated.items, ...empty.items, ...range.items];
    return {
        plan: { ...planHeader(request), items, total_byte_count: items.reduce((sum, item) => sum + item.byte_count, 0) },
        artifactBytes: [...populated.artifactBytes, ...empty.artifactBytes, ...range.artifactBytes],
    };
}

return Object.freeze(exports);
})();

return (() => {
// Swift owns the bytes after each one-shot hash offer.
const planner = modules["operations/apple-v11-sleep-range-json-plan.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const maximumRequestBytes = 262144;
const maximumResultBytes = 2097152;
const maximumHashBytes = 524288;
const maximumExchanges = 8;
const maximumToken = 2147483647;
let active = false;
let cancelled = false;
let exchanges = 0;
let lastToken = 0;
let pending = null;

function rejectRequest() {
  throw new Error("apple_v11_range_combined_request_rejected");
}

function sha256(chunks) {
  if (!active || cancelled || pending !== null || exchanges >= maximumExchanges || lastToken >= maximumToken) {
    rejectRequest();
  }
  let count = 0;
  let hex = "";
  for (const chunk of chunks) {
    count += chunk.length;
    if (count >= maximumHashBytes) rejectRequest();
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

function currentOffer(token) {
  return active && pending !== null && pending.offered && pending.token === token;
}

function cancel(token) {
  if (!currentOffer(token) || cancelled) return false;
  // Keep the pending Promise until the trusted native provider releases it.
  cancelled = true;
  return true;
}

function finishHash(token, digest) {
  if (!currentOffer(token)) return false;
  const offer = pending;
  pending = null;
  if (typeof digest === "string" && digest.length === 64 && /^[0-9a-f]{64}$/.test(digest)) {
    offer.resolve(digest);
  } else {
    offer.reject(new Error("apple_v11_range_combined_hash_rejected"));
  }
  return true;
}

function base64(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let encoded = "";
  for (let at = 0; at < bytes.length; at += 3) {
    const first = bytes[at];
    const second = bytes[at + 1] ?? 0;
    const third = bytes[at + 2] ?? 0;
    encoded += alphabet[first >> 2];
    encoded += alphabet[((first & 3) << 4) | (second >> 4)];
    encoded += at + 1 < bytes.length ? alphabet[((second & 15) << 2) | (third >> 6)] : "=";
    encoded += at + 2 < bytes.length ? alphabet[third & 63] : "=";
  }
  return encoded;
}

async function execute(request) {
  if (active || typeof request !== "string" || request.length > maximumRequestBytes) rejectRequest();
  active = true;
  exchanges = 0;
  try {
    const input = encodeUtf8(request);
    if (input === undefined || input.length > maximumRequestBytes) rejectRequest();
    const {plan, artifactBytes} = await planner.planAppleV11SleepRangeCombined(input, sha256, {
      isCancelled: () => cancelled,
    });
    if (cancelled || pending !== null || plan.items.length < 1 ||
        exchanges !== plan.items.length * 2 || artifactBytes.length !== plan.items.length) rejectRequest();
    const result = JSON.stringify({
      ...plan,
      items: plan.items.map(({byte_count, sha256: digest, ...identity}, index) => ({
        ...identity, content_base64: base64(artifactBytes[index]), byte_count, sha256: digest,
      })),
    });
    const resultBytes = encodeUtf8(result);
    if (resultBytes === undefined || resultBytes.length > maximumResultBytes) rejectRequest();
    return result;
  } catch (error) {
    if (error instanceof planner.AppleV11SleepRangeCombinedCancellation) {
      throw new Error("apple_v11_range_combined_cancelled");
    }
    rejectRequest();
  } finally {
    active = false;
    pending = null;
    cancelled = false;
  }
}

return Object.freeze({execute, takeHashRequest, finishHash, cancel});
})();

})();

// This fixed callable is packaged only in the isolated RN conformance test bundle.
globalThis.RN$registerCallableModule("AppleV11SleepRangeCallable", function () {
  const planner = globalThis.HealthMdAppleV11SleepRangeCombinedPlanHost;
  const hash = globalThis.__healthmdAppleV11SleepRangeHash;
  const complete = globalThis.__healthmdAppleV11SleepRangeComplete;
  // The lossless parser can take multiple Promise turns per byte of a 128 KiB frame.
  const maximumTurns = 1_048_576;

  async function execute(token, request) {
    let settled = false;
    let result = null;
    let driverFailed = false;
    planner.execute(request).then(
      response => { result = response; settled = true; },
      () => { settled = true; },
    );

    // The other runtime's owner polls the same tokenized offers. RN supplies its
    // native digest synchronously and gives the planner a microtask to resume.
    try {
      for (let turn = 0; turn < maximumTurns; turn++) {
        await Promise.resolve();
        if (settled) {
          complete(token, driverFailed ? undefined : result);
          return;
        }
        const offer = planner.takeHashRequest();
        if (offer === null) continue;
        const digest = hash(token, offer.hex);
        if (digest === null) driverFailed = true;
        if (!planner.finishHash(offer.token, digest ?? "")) break;
      }
    } catch {
      // The native owner retires this runtime before the next request.
    }
    // Undefined retires the runtime on a driver failure. Null is a refused request.
    complete(token, undefined);
  }

  return Object.freeze({execute});
});
