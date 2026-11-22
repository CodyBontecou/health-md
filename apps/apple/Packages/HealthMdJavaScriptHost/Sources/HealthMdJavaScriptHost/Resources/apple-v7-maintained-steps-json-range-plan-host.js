globalThis.HealthMdAppleV7MaintainedStepsJsonRangePlanHost = (() => {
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
modules["operations/internal/apple-v7-historical-plan.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../domain/agent-data-time.js": return modules["domain/agent-data-time.js"];
case "../../encoding/json.js": return modules["encoding/json.js"];
case "../../encoding/numbers.js": return modules["encoding/numbers.js"];
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AppleV7HistoricalJsonPlanFailure = exports.appleV7HistoricalScope = void 0;
exports.readAppleV7HistoricalRequest = readAppleV7HistoricalRequest;
exports.requireArchivedAppleV7Tuple = requireArchivedAppleV7Tuple;
exports.renderAppleV7HistoricalJson = renderAppleV7HistoricalJson;
exports.identifyAppleV7HistoricalArtifact = identifyAppleV7HistoricalArtifact;
const agent_data_time_js_1 = require("../../domain/agent-data-time.js");
const json_js_1 = require("../../encoding/json.js");
const numbers_js_1 = require("../../encoding/numbers.js");
const utf8_js_1 = require("../../encoding/utf8.js");
exports.appleV7HistoricalScope = {
    schema: 'healthmd.apple_v7_historical_daily_json_comparison',
    interface_version: 1,
    profile: 'apple_health_data_v7',
    registry_version: 1,
    registry_sha256: 'b988fa9a0fea4cf3a0768ee6ad89251a15386c87eb929ce1e46b136fd33b1f4b',
    profile_revision: 1,
    render_profile_revision: 1,
    calendar_timezone: 'Asia/Kathmandu',
    unit_system: 'metric',
    raw_capture_status: 'not_requested',
    base_directory: 'Health',
    format_directory: 'JSON',
    filename_template: '{date}',
    folder_template: '',
    requested_write_mode: 'update',
};
const maximumInputBytes = 2_048;
class AppleV7HistoricalJsonPlanFailure extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
        this.name = 'AppleV7HistoricalJsonPlanFailure';
    }
}
exports.AppleV7HistoricalJsonPlanFailure = AppleV7HistoricalJsonPlanFailure;
function invalid() {
    throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
}
function identifierBytes(value) {
    if (!value.length || value.length > 128 || /[\/\\{}\u0000-\u001f\u007f-\u009f]/u.test(value))
        invalid();
    const bytes = (0, utf8_js_1.encodeUtf8)(value);
    if (!bytes || bytes.length > 128)
        invalid();
    return bytes;
}
async function readAppleV7HistoricalRequest(input, schema = exports.appleV7HistoricalScope.schema, additionalField) {
    if (!(input instanceof Uint8Array))
        invalid();
    if (input.byteLength > maximumInputBytes)
        throw new AppleV7HistoricalJsonPlanFailure('request_too_large');
    const parsed = await json_js_1.losslessJson.parse(new Uint8Array(input), {
        maximumBytes: maximumInputBytes,
        yieldToHost: async () => { },
    });
    if (!parsed.ok || parsed.value.kind !== 'object')
        invalid();
    const fields = new Map();
    for (const { key, value } of parsed.value.entries) {
        if (fields.has(key))
            invalid();
        fields.set(key, value);
    }
    if (fields.size !== Object.keys(exports.appleV7HistoricalScope).length + 5 + Number(additionalField !== undefined) ||
        (additionalField !== undefined && !fields.has(additionalField)))
        invalid();
    for (const [key, value] of Object.entries(exports.appleV7HistoricalScope)) {
        const expected = key === 'schema' ? schema : value;
        const actual = fields.get(key);
        if (typeof expected === 'number' ? actual?.kind !== 'number' || actual.lexeme !== String(expected)
            : actual?.kind !== 'string' || actual.value !== expected)
            invalid();
    }
    function text(key) {
        const value = fields.get(key);
        if (value?.kind !== 'string')
            invalid();
        return value.value;
    }
    const requestId = text('request_id');
    const sessionId = text('session_id');
    const requestIdBytes = identifierBytes(requestId);
    const sessionIdBytes = identifierBytes(sessionId);
    const date = text('owner_date');
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || date.startsWith('0000-') || date.startsWith('9999-') ||
        (0, agent_data_time_js_1.parseAgentDataStoredDate)(date)?.text !== date)
        invalid();
    const steps = text('steps_decimal');
    const stepCount = numbers_js_1.exactScalars.parseI64(steps);
    if (stepCount === undefined || stepCount < 0n)
        invalid();
    const bodyFat = numbers_js_1.exactScalars.binary64FromBits(text('body_fat_percent_bits'));
    // Only exact half percentage points are in this scope. Both Foundation's
    // fixed-precision decimal renderer and JS print those exactly.
    if (bodyFat === undefined || bodyFat < 0 || bodyFat > 100 || Object.is(bodyFat, -0) ||
        !Number.isInteger(bodyFat * 2))
        invalid();
    return { requestId, requestIdBytes, sessionId, sessionIdBytes, date, steps, bodyFat, fields };
}
function requireArchivedAppleV7Tuple(request) {
    if (request.date !== '2026-07-25' || request.steps !== '1234' || request.bodyFat !== 20.5)
        invalid();
}
function renderAppleV7HistoricalJson(request) {
    // The retained v7 fallback renderer's case-folded keys are fixed in this
    // two-metric shape. Preserve its slash escaping and lack of trailing LF.
    const timezone = JSON.stringify(exports.appleV7HistoricalScope.calendar_timezone).replaceAll('/', '\\/');
    return (0, utf8_js_1.encodeUtf8)(`{
  "activity" : {
    "steps" : ${request.steps}
  },
  "body" : {
    "bodyFatPercent" : ${request.bodyFat}
  },
  "date" : "${request.date}",
  "raw_capture_status" : "${exports.appleV7HistoricalScope.raw_capture_status}",
  "schema" : "healthmd.health_data",
  "schema_version" : 7,
  "time_context" : {
    "calendar_timezone" : ${timezone},
    "timestamp_timezone" : "UTC"
  },
  "type" : "health-data",
  "unit_system" : "${exports.appleV7HistoricalScope.unit_system}",
  "units" : {
    "body_fat_percent" : "percent",
    "steps" : "count"
  }
}`);
}
async function hash(sha256, chunks) {
    try {
        const digest = await sha256(chunks);
        if (typeof digest === 'string' && digest.length === 64 && /^[0-9a-f]{64}$/u.test(digest))
            return digest;
    }
    catch {
        // The hashing capability's diagnostics are outside the comparison boundary.
    }
    throw new AppleV7HistoricalJsonPlanFailure('hash_unavailable');
}
async function identifyAppleV7HistoricalArtifact(request, relativePath, mediaType, writeMode, bytes, sha256) {
    const contentDigest = await hash(sha256, [new Uint8Array(bytes)]);
    const fields = [request.requestIdBytes, request.sessionIdBytes,
        ...[exports.appleV7HistoricalScope.profile, relativePath, mediaType, writeMode, contentDigest].map(field => (0, utf8_js_1.encodeUtf8)(field))];
    const identity = [(0, utf8_js_1.encodeUtf8)('healthmd.artifact_id.v1\0')];
    for (const field of fields) {
        // The checked strings are shorter than 2^32 bytes; retain the u64 wire width.
        const length = new Uint8Array(8);
        new DataView(length.buffer).setUint32(4, field.length, false);
        identity.push(length, field);
    }
    return {
        artifact_id: await hash(sha256, identity),
        relative_path: relativePath,
        media_type: mediaType,
        write_mode: writeMode,
        byte_count: bytes.length,
        sha256: contentDigest,
    };
}

return Object.freeze(exports);
})();
modules["operations/apple-v7-maintained-steps-json-plan.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../domain/agent-data-time.js": return modules["domain/agent-data-time.js"];
case "../encoding/json.js": return modules["encoding/json.js"];
case "../encoding/numbers.js": return modules["encoding/numbers.js"];
case "../encoding/utf8.js": return modules["encoding/utf8.js"];
case "./internal/apple-v7-historical-plan.js": return modules["operations/internal/apple-v7-historical-plan.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleV7MaintainedStepsJson = planAppleV7MaintainedStepsJson;
exports.planAppleV7MaintainedStepsJsonRange = planAppleV7MaintainedStepsJsonRange;
const agent_data_time_js_1 = require("../domain/agent-data-time.js");
const json_js_1 = require("../encoding/json.js");
const numbers_js_1 = require("../encoding/numbers.js");
const utf8_js_1 = require("../encoding/utf8.js");
const apple_v7_historical_plan_js_1 = require("./internal/apple-v7-historical-plan.js");
const requestSchema = 'healthmd.private_apple_v7_maintained_steps_json';
const maximumInputBytes = 8192;
const rangeSchema = 'healthmd.private_apple_v7_maintained_steps_json_range';
const maximumFrameBytes = 2048;
const maximumRangeFrameBytes = 4096;
const archivedIdentity = { requestId: 'm6-request', sessionId: 'm6-session', ownerDate: '2026-03-15' };
const frameKeys = ['schema', 'version', 'semantic_result', 'render_configuration', 'render_batch'];
const profile = apple_v7_historical_plan_js_1.appleV7HistoricalScope.profile;
const registry = { registry_sha256: apple_v7_historical_plan_js_1.appleV7HistoricalScope.registry_sha256, registry_version: 1 };
const mediaType = 'application/json';
const writeMode = 'overwrite';
const profileRoot = Symbol('validated profile document');
function invalid() {
    throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('invalid_request');
}
function utf8(text) {
    const encoded = (0, utf8_js_1.encodeUtf8)(text);
    if (encoded === undefined)
        invalid();
    return encoded;
}
async function parse(bytes, maximumBytes) {
    const parsed = await json_js_1.losslessJson.parse(bytes, { maximumBytes, yieldToHost: async () => { } });
    if (!parsed.ok) {
        if (parsed.reason === 'too_large')
            throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('request_too_large');
        invalid();
    }
    return parsed.value;
}
function fields(value, keys) {
    if (value?.kind !== 'object')
        invalid();
    const result = new Map(value.entries.map(({ key, value }) => [key, value]));
    if (result.size !== value.entries.length ||
        (keys !== undefined && (result.size !== keys.length || !keys.every(key => result.has(key)))))
        invalid();
    return result;
}
function arrayItems(value, length) {
    if (value?.kind !== 'array' || value.items.length !== length)
        invalid();
    return value.items;
}
function text(value) {
    if (value?.kind !== 'string')
        invalid();
    return value.value;
}
function matches(actual, expected) {
    if (expected === profileRoot) {
        if (actual?.kind !== 'object')
            invalid();
    }
    else if (expected === null) {
        if (actual?.kind !== 'null')
            invalid();
    }
    else if (typeof expected === 'string' || typeof expected === 'boolean') {
        if ((actual?.kind !== 'string' && actual?.kind !== 'boolean') || actual.value !== expected)
            invalid();
    }
    else if (typeof expected === 'bigint' || typeof expected === 'number') {
        if (actual?.kind !== 'number' || actual.lexeme !== String(expected))
            invalid();
    }
    else if (Array.isArray(expected)) {
        if (actual?.kind !== 'array' || actual.items.length !== expected.length)
            invalid();
        expected.forEach((value, index) => matches(actual.items[index], value));
    }
    else {
        const entries = Object.entries(expected);
        const members = fields(actual, entries.map(([key]) => key));
        for (const [key, value] of entries)
            matches(members.get(key), value);
    }
}
function operationId(value) {
    const id = text(value);
    // Accept IDs shared by the native artifact plan and the Rust semantic/render sessions.
    if (!id || id.length > 128 || /[^A-Za-z0-9._:@-]/u.test(id))
        invalid();
    return id;
}
function civilOwnerDate(value) {
    const ownerDate = text(value);
    const civil = (0, agent_data_time_js_1.parseAgentDataStoredDate)(ownerDate);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(ownerDate) || ownerDate.startsWith('0000-') ||
        ownerDate.startsWith('9999-') || civil?.text !== ownerDate)
        invalid();
    return civil;
}
function semanticSteps(value, sessionId, dayCount) {
    const days = arrayItems(fields(value).get('days'), dayCount).map((item) => {
        const day = fields(item);
        const ownerDate = civilOwnerDate(day.get('owner_date')).text;
        const fact = fields(arrayItems(day.get('values'), 1)[0]);
        const number = fields(fields(fact.get('value')).get('number'));
        const decimal = text(number.get('decimal'));
        const steps = numbers_js_1.exactScalars.parseI64(decimal);
        // The native planner captures Steps as a nonnegative Swift Int. The semantic,
        // presentation, and typed document values must agree before any hash is offered.
        if (steps === undefined || steps < 0n || decimal !== steps.toString())
            invalid();
        return { ownerDate, steps };
    });
    matches(value, {
        canonical_model_version: 1, core_api_version: 3, schema: 'healthmd.semantic_result',
        profile, profile_revision: 1, registry_sha256: registry.registry_sha256,
        retained_extensions: [], rollups: [], next_batch_index: 1,
        records_accepted: dayCount, records_filtered: 0, semantic_input_version: 1, session_id: sessionId,
        state: 'completed',
        days: days.map(({ ownerDate, steps }) => ({
            owner_date: ownerDate, values: [{
                    aggregation: 'pass_through', output_key: 'steps', semantic_id: 'steps',
                    source_record_ids: [`apple-daily-${ownerDate}-steps`],
                    value: { number: { decimal: steps.toString(), representation: 'unsigned_integer' },
                        unit: { id: 'count' }, value_type: 'number' },
                }],
        })),
    });
    return days;
}
const configuration = {
    schema: 'healthmd.render_session_config', artifact_plan_version: 1, render_input_version: 1,
    canonical_model_version: 1, profile, profile_revision: 1, render_profile_revision: 1,
    ...registry, calendar_time_zone: 'UTC', locale: 'en-US',
    formats: ['json'], write_mode: writeMode, unit_system: 'metric', raw_capture_status: 'not_requested',
    group_by_category: true, include_metadata: true, include_platform_extensions: false,
    api: null, rollups: null, custom_frontmatter: {}, disabled_frontmatter_keys: [], placeholder_frontmatter: [],
    frontmatter: { date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data' },
    markdown: { bullet: '-', custom_template: null, include_summary: true, section_header_level: 2, use_emoji: false },
    paths: {
        base_directory: 'Health', bases_suffix: '-bases', filename_template: '{date}', folder_template: '',
        format_folders: { csv: '', json: '', markdown: '', obsidian_bases: '' }, rollup_directory: 'Rollups',
    },
};
function renderDayContract({ ownerDate, steps }) {
    return {
        owner_date: ownerDate, title: ownerDate,
        archive_diagnostics: {
            capture_status: 'not_requested', integrity_warning_count: 0, query_failure_count: 0,
            record_count: 0, record_schema: null, record_schema_version: null,
        },
        bases_frontmatter_blocks: [], bases_frontmatter_fields: [], daily_note: null,
        extensions: [], individual_entries: [],
        metrics: [{
                category_id: 'activity', category_label: 'Activity', display_value: steps.toString(),
                frontmatter_key: 'steps', json_path: ['activity', 'steps'], label: 'Steps', ordinal: 0,
                output_key: 'steps', public_value: steps, timestamp: null, unit: 'steps',
            }],
        profile_documents: { csv_rows: null, json_root: profileRoot, markdown_body: null, semantic_output_keys: ['steps'] },
    };
}
function renderDayDocuments(batch, days, sessionId) {
    matches(batch, {
        schema: 'healthmd.render_input', render_input_version: 1, batch_index: 0, final_batch: true, session_id: sessionId,
        days: days.map(renderDayContract),
    });
    return arrayItems(fields(batch).get('days'), days.length).map(day => fields(fields(day).get('profile_documents')).get('json_root'));
}
function renderDocument(actual, contract, depth = 0) {
    if (typeof contract === 'string') {
        const members = fields(actual, ['value_type', 'value']);
        const value = text(members.get('value'));
        if (text(members.get('value_type')) !== 'string' || value !== contract)
            invalid();
        return JSON.stringify(value);
    }
    if (typeof contract === 'bigint') {
        const members = fields(actual, ['value_type', 'decimal']);
        const value = text(members.get('decimal'));
        if (text(members.get('value_type')) !== 'number' || value !== contract.toString())
            invalid();
        return value;
    }
    const members = fields(actual, ['value_type', 'entries']);
    const entries = members.get('entries');
    const expected = Object.entries(contract);
    if (text(members.get('value_type')) !== 'object' ||
        entries?.kind !== 'array' || entries.items.length !== expected.length)
        invalid();
    const indent = '  '.repeat(depth);
    const lines = expected.map(([key, value], index) => {
        const entry = fields(entries.items[index], ['key', 'value']);
        if (text(entry.get('key')) !== key)
            invalid();
        return `${indent}  ${JSON.stringify(key)} : ${renderDocument(entry.get('value'), value, depth + 1)}`;
    });
    return `{\n${lines.join(',\n')}\n${indent}}`;
}
async function prepareJsonArtifacts(request, requestId, sessionId, days, frameLimit) {
    const config = await parse(utf8(text(request.get('render_configuration'))), frameLimit);
    matches(config, { ...configuration, request_id: requestId, session_id: sessionId });
    const batch = await parse(utf8(text(request.get('render_batch'))), frameLimit);
    const documents = renderDayDocuments(batch, days, sessionId);
    return days.map(({ ownerDate, steps }, index) => ({
        path: `Health/${ownerDate}.json`,
        bytes: utf8(renderDocument(documents[index], {
            activity: { steps }, date: ownerDate, raw_capture_status: 'not_requested', schema: 'healthmd.health_data',
            schema_version: 7n, time_context: { calendar_timezone: 'UTC', timestamp_timezone: 'UTC' },
            type: 'health-data', unit_system: 'metric', units: { steps: 'steps' },
        })),
    }));
}
/** Read-only comparison for the captured saved-v7 native Steps JSON overwrite. */
async function planAppleV7MaintainedStepsJson(input, sha256) {
    if (!(input instanceof Uint8Array))
        invalid();
    if (input.byteLength > maximumInputBytes)
        throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('request_too_large');
    const envelope = await parse(new Uint8Array(input), maximumInputBytes);
    const version = fields(envelope).get('version');
    const hasBoundIdentity = version?.kind === 'number' && version.lexeme === '2';
    const request = fields(envelope, hasBoundIdentity ? [...frameKeys, 'request_id', 'session_id'] : frameKeys);
    matches(request.get('schema'), requestSchema);
    matches(version, hasBoundIdentity ? 2 : 1);
    // Version 1 retains the archived operation. Version 2 takes the identity
    // from the outer boundary before checking the frames that echo it.
    const requestId = hasBoundIdentity ? operationId(request.get('request_id')) : archivedIdentity.requestId;
    const sessionId = hasBoundIdentity ? operationId(request.get('session_id')) : archivedIdentity.sessionId;
    const days = semanticSteps(await parse(utf8(text(request.get('semantic_result'))), maximumFrameBytes), sessionId, 1);
    if (!hasBoundIdentity && days[0].ownerDate !== archivedIdentity.ownerDate)
        invalid();
    const artifact = (await prepareJsonArtifacts(request, requestId, sessionId, days, maximumFrameBytes))[0];
    const item = await (0, apple_v7_historical_plan_js_1.identifyAppleV7HistoricalArtifact)({ requestIdBytes: utf8(requestId), sessionIdBytes: utf8(sessionId) }, artifact.path, mediaType, writeMode, artifact.bytes, sha256);
    return {
        plan: {
            schema: 'healthmd.artifact_plan',
            artifact_plan_version: 1,
            request_id: requestId,
            session_id: sessionId,
            profile,
            items: [item],
            total_byte_count: item.byte_count,
        },
        artifactBytes: artifact.bytes,
    };
}
/** Read-only comparison of a two-day saved-v7 local JSON overwrite without rollups. */
async function planAppleV7MaintainedStepsJsonRange(input, sha256) {
    if (!(input instanceof Uint8Array))
        invalid();
    if (input.byteLength > maximumInputBytes)
        throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('request_too_large');
    const request = fields(await parse(new Uint8Array(input), maximumInputBytes), [...frameKeys, 'request_id', 'session_id', 'daily_output_owner_dates']);
    matches(request.get('schema'), rangeSchema);
    matches(request.get('version'), 1);
    const requestId = operationId(request.get('request_id'));
    const sessionId = operationId(request.get('session_id'));
    const dates = arrayItems(request.get('daily_output_owner_dates'), 2).map(civilOwnerDate);
    if (dates[1].days !== dates[0].days + 1n)
        invalid();
    const days = semanticSteps(await parse(utf8(text(request.get('semantic_result'))), maximumRangeFrameBytes), sessionId, 2);
    if (days.some(({ ownerDate }, index) => ownerDate !== dates[index].text))
        invalid();
    const artifacts = await prepareJsonArtifacts(request, requestId, sessionId, days, maximumRangeFrameBytes);
    const identity = { requestIdBytes: utf8(requestId), sessionIdBytes: utf8(sessionId) };
    const items = [];
    for (const artifact of artifacts) {
        items.push(await (0, apple_v7_historical_plan_js_1.identifyAppleV7HistoricalArtifact)(identity, artifact.path, mediaType, writeMode, artifact.bytes, sha256));
    }
    return {
        plan: {
            schema: 'healthmd.artifact_plan',
            artifact_plan_version: 1,
            request_id: requestId,
            session_id: sessionId,
            profile,
            items,
            total_byte_count: items.reduce((total, item) => total + item.byte_count, 0),
        },
        artifactBytes: artifacts.map(artifact => artifact.bytes),
    };
}

return Object.freeze(exports);
})();

return (() => {
// Synthetic v7 maintained two-day native-frame JavaScriptCore fixture only.
const planner = modules["operations/apple-v7-maintained-steps-json-plan.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const maximumRequestBytes = 8192;
const maximumBytes = 2048;
let running = false;
let exchanges = 0;
let pending = null;

function rejectRequest() {
  throw new Error("apple_v7_maintained_steps_json_range_request_rejected");
}

function isDigest(digest) {
  return typeof digest === "string" && digest.length === 64 && /^[0-9a-f]{64}$/.test(digest);
}

function sha256(chunks) {
  if (!running || pending !== null || exchanges >= 4) rejectRequest();
  let count = 0;
  let hex = "";
  for (const chunk of chunks) {
    count += chunk.length;
    if (count >= maximumBytes) rejectRequest();
    for (const byte of chunk) hex += byte.toString(16).padStart(2, "0");
  }
  if (count === 0) rejectRequest();
  exchanges++;
  return new Promise((resolve, reject) => {
    pending = {hex, offered: false, resolve, reject};
  });
}

function takeHashRequest() {
  if (pending === null || pending.offered) return null;
  pending.offered = true;
  return pending.hex;
}

function finishHash(digest) {
  if (pending === null || !pending.offered) rejectRequest();
  const request = pending;
  pending = null;
  if (!isDigest(digest)) {
    request.reject(new Error("apple_v7_maintained_steps_json_range_hash_rejected"));
    return;
  }
  request.resolve(digest);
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
  if (running || typeof request !== "string" || request.length > maximumRequestBytes) rejectRequest();
  running = true;
  exchanges = 0;
  try {
    const input = encodeUtf8(request);
    if (input === undefined || input.length > maximumRequestBytes) rejectRequest();
    const {plan, artifactBytes} = await planner.planAppleV7MaintainedStepsJsonRange(input, sha256);
    if (exchanges !== 4 || pending !== null || artifactBytes.length !== 2 ||
        artifactBytes.some(body => body.length > maximumBytes)) rejectRequest();
    if (plan.items.length !== artifactBytes.length) rejectRequest();
    const items = plan.items.map(({byte_count, sha256: digest, ...identity}, index) => ({
      ...identity, content_base64: base64(artifactBytes[index]), byte_count, sha256: digest,
    }));
    const result = JSON.stringify({...plan, items});
    const resultBytes = encodeUtf8(result);
    if (resultBytes === undefined || resultBytes.length > maximumBytes) rejectRequest();
    return result;
  } catch {
    rejectRequest();
  } finally {
    running = false;
    pending = null;
  }
}

return Object.freeze({execute, takeHashRequest, finishHash});
})();

})();
