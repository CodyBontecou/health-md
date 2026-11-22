globalThis.HealthMdAppleV11FSleepSemanticsHost = (() => {
"use strict";
const modules = Object.create(null);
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
modules["operations/internal/apple-v11-f-sleep-semantics.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../encoding/json.js": return modules["encoding/json.js"];
case "../../encoding/numbers.js": return modules["encoding/numbers.js"];
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reduceAppleV11FSleepSemantics = reduceAppleV11FSleepSemantics;
const json_js_1 = require("../../encoding/json.js");
const numbers_js_1 = require("../../encoding/numbers.js");
const utf8_js_1 = require("../../encoding/utf8.js");
const registry = '709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78';
const profile = 'apple_health_data_v11';
const calendar = 'America/New_York';
const metric = 'sleep_total_hours';
const dates = ['2026-11-01', '2026-11-02'];
const start = '2026-10-31';
const end = '2026-11-03';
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
function configuration(raw) {
    const config = fields(raw, 14);
    if (!matches(config.get('profile'), profile) || !matches(config.get('profile_revision'), 2) ||
        !matches(config.get('registry_version'), 2) || !matches(config.get('registry_sha256'), registry)) {
        throw Error('unsupported_authority');
    }
    check(config, {
        calendar_time_zone: calendar,
        canonical_model_version: 2,
        retain_platform_extensions: false,
        schema: 'healthmd.semantic_session_config',
        semantic_input_version: 2,
    });
    elements(config.get('disabled_output_keys'), 0);
    strings(config.get('selected_selection_ids'), ['sleep_total']);
    strings(config.get('rollup_periods'), ['range']);
    check(fields(config.get('rollup_range'), 2), { start_date: start, end_date: end });
    const sessionId = text(config.get('session_id'));
    if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(sessionId))
        unsupported();
    return sessionId;
}
function batch(raw, sessionId, index) {
    const input = fields(raw, 7);
    check(input, {
        batch_index: index,
        final_batch: index === 1,
        schema: 'healthmd.semantic_input',
        semantic_input_version: 2,
        session_id: sessionId,
    });
    const owner = strings(input.get('owner_dates'), [dates[index]])[0];
    return { owner, records: elements(input.get('records'), index === 0 ? 1 : 0) };
}
function sleepTotal(raw, owner) {
    const record = fields(raw, 15);
    check(record, {
        aggregation: 'pass_through', attribution: 'direct', end: null, kind: 'sdk_aggregate',
        output_key: metric, owner_date: owner, semantic_id: 'sleep_total', source_ordinal: '1',
        record_id: `apple-daily-${owner}-${metric}`, weight: null,
    });
    fields(record.get('attributes'), 0);
    elements(record.get('extensions'), 0);
    strings(record.get('selection_ids'), ['sleep_total']);
    // The admitted native aggregate starts at midnight EDT on the DST-change day.
    check(fields(record.get('start'), 4), {
        calendar_utc_offset_seconds: -14400, epoch_seconds: '1793505600', nanoseconds: 0, source_utc_offset_seconds: null,
    });
    const value = fields(record.get('value'), 3);
    check(value, { value_type: 'number' });
    check(fields(value.get('unit'), 1), { id: 'hour' });
    const number = fields(value.get('number'), 2);
    check(number, { representation: 'binary64' });
    const bits = text(number.get('bits'));
    const hours = numbers_js_1.exactScalars.binary64FromBits(bits);
    if (hours === undefined || numbers_js_1.exactScalars.binary64Bits(hours) !== bits || hours <= 0 || hours > 24)
        unsupported();
    return {
        aggregation: 'pass_through',
        output_key: metric,
        semantic_id: 'sleep_total',
        source_record_ids: [text(record.get('record_id'))],
        value: { number: { bits, representation: 'binary64' }, unit: { id: 'hour' }, value_type: 'number' },
    };
}
/** Private completed reduction for the native F two-batch sleep-total boundary. */
async function reduceAppleV11FSleepSemantics(frames, cancellation) {
    function checkpoint() {
        if (cancellation.isCancelled())
            throw Error('cancelled');
    }
    async function parse(bytes) {
        const parsed = await json_js_1.losslessJson.parse(bytes, {
            maximumBytes: 2048, yieldToHost: async () => { checkpoint(); },
        });
        checkpoint();
        if (!parsed.ok)
            unsupported();
        return parsed.value;
    }
    checkpoint();
    if (frames.length !== 3 || frames.some(frame => !(frame instanceof Uint8Array) || frame.length > 2048))
        unsupported();
    const rawConfig = new Uint8Array(frames[0]);
    const rawFirst = new Uint8Array(frames[1]);
    const rawLast = new Uint8Array(frames[2]);
    const sessionId = configuration(await parse(rawConfig));
    const first = batch(await parse(rawFirst), sessionId, 0);
    const daily = sleepTotal(first.records[0], first.owner);
    const last = batch(await parse(rawLast), sessionId, 1);
    const owners = [first.owner, last.owner];
    const days = [{ owner_date: first.owner, values: [daily] }, { owner_date: last.owner, values: [] }];
    const value = daily.value;
    const count = { number: { decimal: String(first.records.length), representation: 'unsigned_integer' },
        unit: { id: 'count' }, value_type: 'number' };
    // With one positive binary64 observation all numeric reductions preserve
    // its exact bits. The successful empty day contributes only to coverage.
    const rollups = [{
            calendar_time_zone: calendar,
            end_date: end,
            period: 'range',
            source_dates: owners,
            start_date: start,
            values: [{
                    days_counted: first.records.length,
                    output_key: metric,
                    primary_value: value,
                    rule: 'sum',
                    statistics: {
                        average_of_daily_values: value,
                        days_counted: count,
                        latest: value,
                        maximum_daily_value: value,
                        minimum_daily_value: value,
                        sum: value,
                    },
                }],
        }];
    function response(state) {
        const complete = state === 'completed';
        // This bounded result vocabulary is ASCII and the keys are in Rust's
        // canonical order. Exact float and integer payloads remain strings.
        return (0, utf8_js_1.encodeUtf8)(JSON.stringify({
            canonical_model_version: 2,
            core_api_version: 4,
            days: complete ? days : [],
            next_batch_index: complete ? 2 : 1,
            profile,
            profile_revision: 2,
            records_accepted: first.records.length,
            records_filtered: 0,
            registry_sha256: registry,
            retained_extensions: [],
            rollups: complete ? rollups : [],
            schema: 'healthmd.semantic_result',
            selected_output_keys: [metric],
            semantic_input_version: 2,
            session_id: sessionId,
            sleep_capture_context: {
                calendar_timezone: calendar,
                schema_profile: 'apple-v11',
                sleep_day_attribution: 'morning_ends',
                sleep_interval_clipping: 'none',
                sleep_owner_day_rule: 'session_end_date',
            },
            state,
        }));
    }
    checkpoint();
    return { processing: response('processing'), completed: response('completed') };
}

return Object.freeze(exports);
})();
modules["operations/internal/apple-v11-f-daily-json-shadow.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleV11FDailyJsonShadow = planAppleV11FDailyJsonShadow;
const utf8_js_1 = require("../../encoding/utf8.js");
// These two exact, bounded synthetic F frames authorize this private projection.
const configPin = { length: 1617, sha256: 'ed205b7b80f844d4f07dcf818d5c28e5081f1807ef1fafeb04de366338f5fc07' };
const batchPin = { length: 3919, sha256: '30b8a62160f9345833e73cc719a790919deab5d805ddcfbdfd9d85dfdf248112' };
function foundationString(value) {
    return JSON.stringify(value).replaceAll('/', '\\/');
}
function lexicalOrder(left, right) {
    return left < right ? -1 : left === right ? 0 : 1;
}
function renderFoundationDocument(value, depth = 0) {
    if (value.value_type === 'string')
        return foundationString(value.value);
    // The captured wire decimal is already validated by native Rust. Emit its
    // exact spelling without converting through JavaScript binary64.
    if (value.value_type === 'number')
        return value.decimal;
    const indent = '  '.repeat(depth);
    // All admitted key names are ASCII. Rust Foundation order uses folded key
    // order followed by original spelling.
    const entries = [...value.entries].sort((left, right) => lexicalOrder(left.key.toLowerCase(), right.key.toLowerCase()) || lexicalOrder(left.key, right.key));
    const members = entries.map(({ key, value: member }) => indent + '  ' + foundationString(key) + ' : ' + renderFoundationDocument(member, depth + 1));
    return '{\n' + members.join(',\n') + '\n' + indent + '}';
}
/** Private comparison for the two daily items of the archived Apple v11 F plan. */
async function planAppleV11FDailyJsonShadow(frames, sha256, cancellation) {
    function checkpoint() {
        if (cancellation.isCancelled())
            throw Error('cancelled');
    }
    async function digest(chunks) {
        checkpoint();
        let value;
        try {
            value = await sha256(chunks);
        }
        catch {
            checkpoint();
            throw Error('hash_unavailable');
        }
        checkpoint();
        if (typeof value !== 'string' || value.length !== 64 || !/^[0-9a-f]{64}$/u.test(value)) {
            throw Error('hash_unavailable');
        }
        return value;
    }
    checkpoint();
    const [rawConfig, rawBatch] = frames;
    if (frames.length !== 2 || !(rawConfig instanceof Uint8Array) || rawConfig.length !== configPin.length
        || !(rawBatch instanceof Uint8Array) || rawBatch.length !== batchPin.length) {
        throw Error('unsupported_frame_scope');
    }
    const configCopy = new Uint8Array(rawConfig);
    const batchCopy = new Uint8Array(rawBatch);
    if (await digest([new Uint8Array(configCopy)]) !== configPin.sha256
        || await digest([new Uint8Array(batchCopy)]) !== batchPin.sha256) {
        throw Error('unsupported_frame_scope');
    }
    const config = JSON.parse((0, utf8_js_1.decodeUtf8)(configCopy));
    const batch = JSON.parse((0, utf8_js_1.decodeUtf8)(batchCopy));
    const { paths } = config;
    const mediaType = 'application/json';
    const idPrefix = (0, utf8_js_1.encodeUtf8)('healthmd.artifact_id.v1\0');
    async function artifact(day) {
        const bytes = (0, utf8_js_1.encodeUtf8)(renderFoundationDocument(day.profile_documents.json_root));
        const owner = day.owner_date;
        const relativePath = [
            paths.base_directory, paths.format_folders.json, paths.folder_template.replaceAll('{date}', owner),
            paths.filename_template.replaceAll('{date}', owner) + '.json',
        ].filter(segment => segment.length > 0).join('/');
        const contentDigest = await digest([new Uint8Array(bytes)]);
        const identity = [new Uint8Array(idPrefix)];
        for (const field of [config.request_id, config.session_id, config.profile, relativePath,
            mediaType, config.write_mode, contentDigest]) {
            const encoded = (0, utf8_js_1.encodeUtf8)(field);
            const size = new Uint8Array(8);
            new DataView(size.buffer).setBigUint64(0, BigInt(encoded.length), false);
            identity.push(size, encoded);
        }
        return { bytes, item: {
                artifact_id: await digest(identity),
                relative_path: relativePath,
                media_type: mediaType,
                write_mode: config.write_mode,
                byte_count: bytes.length,
                sha256: contentDigest,
            } };
    }
    const artifacts = [];
    for (const day of batch.days)
        artifacts.push(await artifact(day));
    return {
        plan: {
            schema: 'healthmd.artifact_plan',
            artifact_plan_version: 2,
            request_id: config.request_id,
            session_id: config.session_id,
            profile: config.profile,
            items: artifacts.map(({ item }) => item),
            total_byte_count: artifacts.reduce((sum, { item }) => sum + item.byte_count, 0),
        },
        artifactBytes: artifacts.map(({ bytes }) => bytes),
    };
}

return Object.freeze(exports);
})();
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
modules["operations/internal/apple-v11-f-range-json-shadow.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../domain/agent-data-time.js": return modules["domain/agent-data-time.js"];
case "../../encoding/numbers.js": return modules["encoding/numbers.js"];
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleV11FRangeJsonShadow = planAppleV11FRangeJsonShadow;
const agent_data_time_js_1 = require("../../domain/agent-data-time.js");
const numbers_js_1 = require("../../encoding/numbers.js");
const utf8_js_1 = require("../../encoding/utf8.js");
// The only admitted inputs are the three identical synthetic F planner frames.
// Their digests admit input, and never supply an artifact body, digest or ID.
const framePins = [
    [1617, 'ed205b7b80f844d4f07dcf818d5c28e5081f1807ef1fafeb04de366338f5fc07'],
    [2170, '6fe50e9b9a5cc0c14f25177a9af6c9a039c01a4f24f698b8bba07d9d64de59d6'],
    [3919, '30b8a62160f9345833e73cc719a790919deab5d805ddcfbdfd9d85dfdf248112'],
];
function quote(value) {
    return JSON.stringify(value).replaceAll('/', '\\/');
}
// The pinned projection uses only fixed ASCII keys and native Foundation layout.
function pretty(value, depth = 0) {
    if (typeof value === 'string')
        return quote(value);
    if (typeof value === 'number')
        return String(value);
    const array = Array.isArray(value);
    const members = array
        ? value.map(member => pretty(member, depth + 1))
        : Object.keys(value).sort().map(key => quote(key) + ' : ' + pretty(value[key], depth + 1));
    const indent = '  '.repeat(depth);
    const body = members.map(member => indent + '  ' + member).join(',\n');
    return (array ? '[' : '{') + '\n' + body + '\n' + indent + (array ? ']' : '}');
}
function display(value) {
    return value.representation === 'unsigned_integer'
        ? BigInt(value.decimal).toString()
        : String(numbers_js_1.exactScalars.binary64FromBits(value.bits));
}
function render(config, semantic, periodId) {
    const rollup = semantic.rollups[0];
    const value = rollup.values[0];
    const { statistic_order, ...presentation } = config.rollups.metrics[value.output_key];
    const metric = {
        ...presentation,
        days_counted: value.days_counted,
        primary_value: display(value.primary_value.number),
        rule: value.rule,
        statistics: statistic_order.map(name => ({
            name,
            value: display(value.statistics[name === 'daily_average' ? 'average_of_daily_values' : name].number),
        })),
    };
    const start = (0, agent_data_time_js_1.parseAgentDataStoredDate)(rollup.start_date);
    const end = (0, agent_data_time_js_1.parseAgentDataStoredDate)(rollup.end_date);
    const daysExpected = Number(end.days - start.days + 1n);
    const daysCounted = rollup.source_dates.length;
    return (0, utf8_js_1.encodeUtf8)(pretty({
        calendar_timezone: rollup.calendar_time_zone,
        categories: { [metric.category]: [metric] },
        coverage_percent: daysCounted / daysExpected * 100,
        days_counted: daysCounted,
        days_expected: daysExpected,
        end_date: rollup.end_date,
        generated_at: config.rollups.generated_at,
        metrics: [metric],
        period_id: periodId,
        rollup_period: 'range',
        rollup_rules_version: 11,
        schema: 'healthmd.rollup_summary',
        schema_profile: 'apple-rollup-v11',
        schema_version: 11,
        source_dates: rollup.source_dates,
        source_schema: 'healthmd.health_data',
        source_schema_profile: 'apple-v11',
        source_schema_version: 11,
        start_date: rollup.start_date,
        time_context: {
            calendar_timezone: rollup.calendar_time_zone,
            sleep_day_attribution: 'morning_ends',
            sleep_interval_clipping: 'none',
            sleep_owner_day_rule: 'session_end_date',
            timestamp_timezone: 'UTC',
        },
        type: 'health_rollup',
        units: { [metric.key]: metric.unit },
    }) + '\n');
}
/** Private replay comparator. The completed semantic frame is still supplied by retained Rust. */
async function planAppleV11FRangeJsonShadow(frames, sha256, cancellation) {
    function checkpoint() {
        if (cancellation.isCancelled())
            throw Error('cancelled');
    }
    async function digest(chunks) {
        checkpoint();
        let hash;
        try {
            hash = await sha256(chunks);
        }
        catch {
            checkpoint();
            throw Error('hash_unavailable');
        }
        checkpoint();
        if (typeof hash !== 'string' || hash.length !== 64 || !/^[0-9a-f]{64}$/u.test(hash)) {
            throw Error('hash_unavailable');
        }
        return hash;
    }
    checkpoint();
    if (frames.length !== framePins.length
        || framePins.some(([length], index) => !(frames[index] instanceof Uint8Array) || frames[index].length !== length)) {
        throw Error('unsupported_frame_scope');
    }
    const snapshots = frames.map(frame => new Uint8Array(frame));
    for (const [index, [, expected]] of framePins.entries()) {
        if (await digest([new Uint8Array(snapshots[index])]) !== expected)
            throw Error('unsupported_frame_scope');
    }
    // Materialize only projections of the proven safe fixed frames. The batch
    // is scope evidence for the selected range. Its daily documents stay with Rust.
    const config = JSON.parse((0, utf8_js_1.decodeUtf8)(snapshots[0]));
    const semantic = JSON.parse((0, utf8_js_1.decodeUtf8)(snapshots[1]));
    const { start_date: start, end_date: end } = semantic.rollups[0];
    const periodId = start + '_to_' + end;
    const relativePath = [config.paths.base_directory, config.paths.rollup_directory, 'Range', periodId + '.json'].join('/');
    const bytes = render(config, semantic, periodId);
    const contentDigest = await digest([new Uint8Array(bytes)]);
    const mediaType = 'application/json';
    const identityChunks = [(0, utf8_js_1.encodeUtf8)('healthmd.artifact_id.v1\0')];
    for (const field of [config.request_id, config.session_id, config.profile,
        relativePath, mediaType, config.write_mode, contentDigest]) {
        const encoded = (0, utf8_js_1.encodeUtf8)(field);
        const length = new Uint8Array(8);
        new DataView(length.buffer).setBigUint64(0, BigInt(encoded.length), false);
        identityChunks.push(length, encoded);
    }
    const artifactId = await digest(identityChunks);
    return {
        plan: {
            schema: 'healthmd.artifact_plan',
            artifact_plan_version: 2,
            request_id: config.request_id,
            session_id: config.session_id,
            profile: config.profile,
            items: [{
                    artifact_id: artifactId, relative_path: relativePath, media_type: mediaType,
                    write_mode: config.write_mode, byte_count: bytes.length, sha256: contentDigest,
                }],
            total_byte_count: bytes.length,
        },
        artifactBytes: bytes,
    };
}

return Object.freeze(exports);
})();
modules["operations/internal/apple-v11-f-full-json-shadow.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./apple-v11-f-daily-json-shadow.js": return modules["operations/internal/apple-v11-f-daily-json-shadow.js"];
case "./apple-v11-f-range-json-shadow.js": return modules["operations/internal/apple-v11-f-range-json-shadow.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleV11FFullJsonShadow = planAppleV11FFullJsonShadow;
const apple_v11_f_daily_json_shadow_js_1 = require("./apple-v11-f-daily-json-shadow.js");
const apple_v11_f_range_json_shadow_js_1 = require("./apple-v11-f-range-json-shadow.js");
/** Replay the full raw Rust plan. The native probe selects only its range item. */
async function planAppleV11FFullJsonShadow(frames, sha256, cancellation) {
    if (cancellation.isCancelled())
        throw Error('cancelled');
    // Bound copies before the child comparators admit the exact frames.
    if (frames.length !== 3 || frames.some(frame => !(frame instanceof Uint8Array) || frame.length > 4096)) {
        throw Error('unsupported_frame_scope');
    }
    const config = new Uint8Array(frames[0]);
    const semantic = new Uint8Array(frames[1]);
    const batch = new Uint8Array(frames[2]);
    // The range comparator admits all three snapshots before the daily phase
    // can hash artifacts. Send no plan result until both phases have completed.
    const range = await (0, apple_v11_f_range_json_shadow_js_1.planAppleV11FRangeJsonShadow)([config, semantic, batch], sha256, cancellation);
    const daily = await (0, apple_v11_f_daily_json_shadow_js_1.planAppleV11FDailyJsonShadow)([config, batch], sha256, cancellation);
    if (cancellation.isCancelled())
        throw Error('cancelled');
    return {
        plan: {
            ...daily.plan,
            items: [...daily.plan.items, ...range.plan.items],
            total_byte_count: daily.plan.total_byte_count + range.plan.total_byte_count,
        },
        artifactBytes: [...daily.artifactBytes, range.artifactBytes],
    };
}

return Object.freeze(exports);
})();

return (() => {
// Restricted replay test. Swift owns the bytes after each one-shot offer.
const semantic = modules["operations/internal/apple-v11-f-sleep-semantics.js"];
const planner = modules["operations/internal/apple-v11-f-full-json-shadow.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const maximumRequestBytes = 12288;
const maximumResultBytes = 16384;
const maximumHashBytes = 4096;
const expectedExchanges = 11;
const maximumToken = 2147483647;
let active = false;
let cancelled = false;
let exchanges = 0;
let lastToken = 0;
let pending = null;

function rejectRequest() {
  throw new Error("apple_v11_f_sleep_semantics_request_rejected");
}

function sha256(chunks) {
  if (!active || cancelled || pending !== null || exchanges >= expectedExchanges || lastToken >= maximumToken) {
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
    offer.reject(new Error("apple_v11_f_sleep_semantics_hash_rejected"));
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
    const raw = JSON.parse(request);
    if (!Array.isArray(raw) || raw.length !== 5 || raw.some(frame => typeof frame !== "string")) rejectRequest();
    const frames = raw.map(encodeUtf8);
    if (frames.some(frame => frame === undefined)) rejectRequest();
    const cancellation = {isCancelled: () => cancelled};
    const {processing, completed} = await semantic.reduceAppleV11FSleepSemantics(frames.slice(0, 3), cancellation);
    const {plan, artifactBytes} = await planner.planAppleV11FFullJsonShadow([frames[3], completed, frames[4]], sha256, cancellation);
    if (cancelled || exchanges !== expectedExchanges || pending !== null || plan.items.length !== 3 || artifactBytes.length !== 3) rejectRequest();
    // Match the original Rust ArtifactPlan field order for raw wire replay.
    const rawPlan = JSON.stringify({
      schema: plan.schema,
      artifact_plan_version: plan.artifact_plan_version,
      request_id: plan.request_id,
      session_id: plan.session_id,
      profile: plan.profile,
      items: plan.items.map((item, index) => ({
        artifact_id: item.artifact_id,
        relative_path: item.relative_path,
        media_type: item.media_type,
        write_mode: item.write_mode,
        content_base64: base64(artifactBytes[index]),
        byte_count: item.byte_count,
        sha256: item.sha256,
      })),
      total_byte_count: plan.total_byte_count,
    });
    const result = JSON.stringify({
      completed_base64: base64(completed),
      processing_base64: base64(processing),
      raw_plan_utf8: rawPlan,
    });
    const resultBytes = encodeUtf8(result);
    if (resultBytes === undefined || resultBytes.length > maximumResultBytes) rejectRequest();
    return result;
  } catch (error) {
    if (cancelled && error?.message === "cancelled") {
      throw new Error("apple_v11_f_sleep_semantics_cancelled");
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
