globalThis.HealthMdAppleV8SavedBasesOverwritePlanHost = (() => {
"use strict";
const modules = Object.create(null);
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
modules["operations/apple-v8-saved-bases-overwrite.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../encoding/json-pointer.js": return modules["encoding/json-pointer.js"];
case "../encoding/json.js": return modules["encoding/json.js"];
case "../encoding/numbers.js": return modules["encoding/numbers.js"];
case "../encoding/utf8.js": return modules["encoding/utf8.js"];
case "./internal/apple-archived-artifact-frame.js": return modules["operations/internal/apple-archived-artifact-frame.js"];
case "./internal/apple-fallback-bases.js": return modules["operations/internal/apple-fallback-bases.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AppleV8SavedBasesOverwriteFailure = void 0;
exports.planAppleV8SavedBasesOverwrite = planAppleV8SavedBasesOverwrite;
const json_pointer_js_1 = require("../encoding/json-pointer.js");
const json_js_1 = require("../encoding/json.js");
const numbers_js_1 = require("../encoding/numbers.js");
const utf8_js_1 = require("../encoding/utf8.js");
const apple_archived_artifact_frame_js_1 = require("./internal/apple-archived-artifact-frame.js");
const apple_fallback_bases_js_1 = require("./internal/apple-fallback-bases.js");
const schema = 'healthmd.private_apple_v8_saved_bases_overwrite';
const maximumRequestBytes = 8192;
const maximumFrameBytes = 2048;
const profile = 'apple_health_data_v8';
const registry = '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99';
const calendarTimezone = 'Asia/Kathmandu';
const mediaType = 'text/markdown; charset=utf-8';
const writeMode = 'overwrite';
const rawCaptureStatus = 'not_requested';
const frontmatter = {
    date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data',
};
const paths = {
    base_directory: 'Health', bases_suffix: '-bases', filename_template: '{date}', folder_template: '',
    format_folders: { csv: 'CSV', json: 'JSON', markdown: 'Markdown', obsidian_bases: 'Bases' }, rollup_directory: 'Rollups',
};
const authority = {
    engine: 'shadow', profile, public_schema: 'healthmd.health_data', public_schema_version: 8,
    core_api_version: 4, semantic_input_version: 1, canonical_model_version: 1, render_input_version: 1,
    artifact_plan_version: 1, registry_version: 1, registry_sha256: registry,
    semantic_profile_revision: 1, render_profile_revision: 2,
    core_source_revision: 'c2745e940ea23baa16dcf58d816f75fc26644cfe', calendar_time_zone: calendarTimezone,
};
const semantic = {
    canonical_model_version: 1, semantic_input_version: 1, profile, profile_revision: 1, registry_sha256: registry,
};
class AppleV8SavedBasesOverwriteFailure extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
        this.name = 'AppleV8SavedBasesOverwriteFailure';
    }
}
exports.AppleV8SavedBasesOverwriteFailure = AppleV8SavedBasesOverwriteFailure;
function invalid() {
    throw new AppleV8SavedBasesOverwriteFailure('invalid_request');
}
function text(value, pointer) {
    const field = (0, json_pointer_js_1.lookupJsonPointer)(value, pointer);
    if (field?.kind !== 'string')
        invalid();
    return field.value;
}
async function parse(bytes, maximumBytes) {
    const result = await json_js_1.losslessJson.parse(bytes, { maximumBytes, yieldToHost: async () => { } });
    if (result.ok)
        return result.value;
    if (result.reason === 'too_large')
        throw new AppleV8SavedBasesOverwriteFailure('request_too_large');
    invalid();
}
function parseFrame(raw) {
    if (raw.length > maximumFrameBytes)
        throw new AppleV8SavedBasesOverwriteFailure('request_too_large');
    const bytes = (0, utf8_js_1.encodeUtf8)(raw);
    if (bytes === undefined)
        invalid();
    return parse(bytes, maximumFrameBytes);
}
function renderSettings(requestId, sessionId) {
    return {
        schema: 'healthmd.render_session_config', profile, profile_revision: 1, canonical_model_version: 1,
        artifact_plan_version: 1, registry_sha256: registry, registry_version: 1,
        calendar_time_zone: calendarTimezone, render_input_version: 1, render_profile_revision: 2,
        request_id: requestId, session_id: sessionId, formats: ['obsidian_bases'], write_mode: writeMode,
        api: null, rollups: null, locale: 'en-US', unit_system: 'metric', raw_capture_status: rawCaptureStatus,
        paths, frontmatter, custom_frontmatter: {}, disabled_frontmatter_keys: [], placeholder_frontmatter: [],
        group_by_category: true, include_metadata: true, include_platform_extensions: false,
        markdown: { bullet: '-', custom_template: null, include_summary: true, section_header_level: 2, use_emoji: false },
    };
}
function presentation(steps, bodyFat) {
    return [
        { category_id: 'activity', category_label: 'Activity', display_value: steps.toString(),
            frontmatter_key: 'steps', json_path: ['activity', 'steps'], label: 'Steps', ordinal: 0,
            output_key: 'steps', public_value: steps, timestamp: null, unit: 'steps' },
        { category_id: 'body', category_label: 'Body Measurements', display_value: String(bodyFat),
            frontmatter_key: 'body_fat_percent', json_path: ['body', 'body_fat_percent'], label: 'Body Fat Percentage',
            ordinal: 1, output_key: 'body_fat_percent', public_value: bodyFat, timestamp: null, unit: 'percent' },
    ];
}
function validateNativeFrames(frames, requestId, sessionId) {
    const [semanticConfig, semanticBatch, semanticResult, renderConfig, renderBatch] = frames;
    const date = text(semanticResult, '/days/0/owner_date');
    // The saved producer proof includes one civil day with one local-midnight
    // instant. Extending the calendar scope requires another native witness.
    if (date !== '2026-07-25')
        invalid();
    const decimal = text(semanticResult, '/days/0/values/0/value/number/decimal');
    const steps = numbers_js_1.exactScalars.parseI64(decimal);
    if (steps === undefined || steps < 0n || steps.toString() !== decimal)
        invalid();
    const bits = text(semanticResult, '/days/0/values/1/value/number/bits');
    const bodyFat = numbers_js_1.exactScalars.binary64FromBits(bits);
    if (bodyFat === undefined || numbers_js_1.exactScalars.binary64Bits(bodyFat) !== bits || bodyFat <= 0 || bodyFat >= 100 ||
        !Number.isInteger(bodyFat * 2) || Number.isInteger(bodyFat))
        invalid();
    const values = [
        {
            output_key: 'steps', semantic_id: 'steps',
            value: { number: { decimal, representation: 'unsigned_integer' }, unit: { id: 'count' }, value_type: 'number' },
        },
        {
            output_key: 'body_fat_percent', semantic_id: 'body_fat',
            value: { number: { bits, representation: 'binary64' }, unit: { id: 'percent_0_100' }, value_type: 'number' },
        },
    ];
    const recordId = (outputKey) => `apple-daily-${date}-${outputKey}`;
    const metrics = presentation(steps, bodyFat);
    if (!(0, apple_fallback_bases_js_1.matchesAppleFallbackPresentation)(semanticConfig, {
        schema: 'healthmd.semantic_session_config', session_id: sessionId, ...semantic, registry_version: 1,
        calendar_time_zone: calendarTimezone, selected_selection_ids: ['steps', 'body_fat'],
        disabled_output_keys: [], retain_platform_extensions: false, rollup_periods: [],
    }) || !(0, apple_fallback_bases_js_1.matchesAppleFallbackPresentation)(semanticBatch, {
        schema: 'healthmd.semantic_input', session_id: sessionId, semantic_input_version: 1,
        batch_index: 0, final_batch: true, owner_dates: [date],
        records: values.map((fact, index) => ({
            ...fact, record_id: recordId(fact.output_key), owner_date: date, source_ordinal: String(index + 1),
            aggregation: 'pass_through', kind: 'sdk_aggregate', attribution: 'direct', selection_ids: [fact.semantic_id],
            start: { calendar_utc_offset_seconds: 20700, epoch_seconds: '1784960100', nanoseconds: 0, source_utc_offset_seconds: null },
            end: null, weight: null, attributes: {}, extensions: [],
        })),
    }) || !(0, apple_fallback_bases_js_1.matchesAppleFallbackPresentation)(semanticResult, {
        schema: 'healthmd.semantic_result', session_id: sessionId, ...semantic, core_api_version: 3,
        state: 'completed', next_batch_index: 1, records_accepted: 2, records_filtered: 0, retained_extensions: [], rollups: [],
        days: [{ owner_date: date, values: values.map(fact => ({
                    ...fact, aggregation: 'pass_through', source_record_ids: [recordId(fact.output_key)],
                })) }],
    }) || !(0, apple_fallback_bases_js_1.matchesAppleFallbackPresentation)(renderConfig, renderSettings(requestId, sessionId)) ||
        !(0, apple_fallback_bases_js_1.matchesAppleFallbackPresentation)(renderBatch, {
            schema: 'healthmd.render_input', session_id: sessionId, batch_index: 0, final_batch: true, render_input_version: 1,
            days: [{
                    owner_date: date, title: date, metrics, bases_frontmatter_blocks: [], bases_frontmatter_fields: [],
                    daily_note: null, extensions: [], individual_entries: [],
                    archive_diagnostics: {
                        capture_status: rawCaptureStatus, integrity_warning_count: 0, query_failure_count: 0,
                        record_count: 0, record_schema: null, record_schema_version: null,
                    },
                    profile_documents: { csv_rows: null, json_root: null, markdown_body: null, semantic_output_keys: [] },
                }],
        }))
        invalid();
    return { date, metrics };
}
/** Compare one saved native overwrite after native semantic completion. Native retains the pin and plan. */
async function planAppleV8SavedBasesOverwrite(input, sha256) {
    if (!(input instanceof Uint8Array))
        invalid();
    if (input.byteLength > maximumRequestBytes)
        throw new AppleV8SavedBasesOverwriteFailure('request_too_large');
    const request = await parse(new Uint8Array(input), maximumRequestBytes);
    const requestId = text(request, '/request_id');
    const sessionId = text(request, '/session_id');
    const requestIdBytes = (0, apple_archived_artifact_frame_js_1.appleArchivedIdentifier)(requestId, invalid);
    const sessionIdBytes = (0, apple_archived_artifact_frame_js_1.appleArchivedIdentifier)(sessionId, invalid);
    const frames = {
        semantic_configuration: text(request, '/semantic_configuration'),
        semantic_batch: text(request, '/semantic_batch'),
        semantic_result: text(request, '/semantic_result'),
        render_configuration: text(request, '/render_configuration'),
        render_batch: text(request, '/render_batch'),
    };
    if (!(0, apple_fallback_bases_js_1.matchesAppleFallbackPresentation)(request, {
        schema, version: 1, request_id: requestId, session_id: sessionId, pin: authority, ...frames,
    }))
        invalid();
    const { date, metrics } = validateNativeFrames(await Promise.all([
        parseFrame(frames.semantic_configuration), parseFrame(frames.semantic_batch), parseFrame(frames.semantic_result),
        parseFrame(frames.render_configuration), parseFrame(frames.render_batch),
    ]), requestId, sessionId);
    const artifactBytes = (0, apple_fallback_bases_js_1.renderAppleFallbackBases)(8, {
        ownerDate: date, calendarTimezone, rawCaptureStatus, frontmatter,
        steps: metrics[0], bodyFat: metrics[1],
    });
    const path = `${paths.base_directory}/${paths.format_folders.obsidian_bases}/${date}.md`;
    const item = await (0, apple_archived_artifact_frame_js_1.identifyAppleArchivedArtifact)({
        profile, requestIdBytes, sessionIdBytes,
        unavailable: () => { throw new AppleV8SavedBasesOverwriteFailure('hash_unavailable'); },
    }, path, mediaType, writeMode, artifactBytes, sha256);
    return {
        plan: {
            schema: 'healthmd.artifact_plan', artifact_plan_version: 1, request_id: requestId, session_id: sessionId,
            profile, items: [item], total_byte_count: item.byte_count,
        },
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
// Saved native v8 Bases overwrite comparison for the restricted test JavaScriptCore host.
const planner = modules["operations/apple-v8-saved-bases-overwrite.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const {encodeBase64UrlNoPad} = modules["encoding/base64-url.js"];
const maximumRequestBytes = 8192;
const maximumBytes = 2048;
let running = false;
let exchanges = 0;
let pending = null;

function rejectRequest() {
  throw new Error("apple_v8_saved_bases_overwrite_request_rejected");
}

function isDigest(digest) {
  return typeof digest === "string" && digest.length === 64 && /^[0-9a-f]{64}$/.test(digest);
}

function sha256(chunks) {
  if (!running || pending !== null || exchanges >= 2) rejectRequest();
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
    request.reject(new Error("apple_v8_saved_bases_overwrite_hash_rejected"));
    return;
  }
  request.resolve(digest);
}

function base64(bytes) {
  const text = encodeBase64UrlNoPad(bytes).replaceAll("-", "+").replaceAll("_", "/");
  return text + "=".repeat((4 - text.length % 4) % 4);
}

async function execute(request) {
  if (running || typeof request !== "string" || request.length > maximumRequestBytes) rejectRequest();
  running = true;
  exchanges = 0;
  try {
    const input = encodeUtf8(request);
    if (input === undefined || input.length > maximumRequestBytes) rejectRequest();
    const {plan, artifactBytes} = await planner.planAppleV8SavedBasesOverwrite(input, sha256);
    if (exchanges !== 2 || pending !== null || artifactBytes.length > maximumBytes) rejectRequest();
    const [{byte_count, sha256: digest, ...identity}] = plan.items;
    const result = JSON.stringify({
      ...plan,
      items: [{...identity, content_base64: base64(artifactBytes), byte_count, sha256: digest}],
    });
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
