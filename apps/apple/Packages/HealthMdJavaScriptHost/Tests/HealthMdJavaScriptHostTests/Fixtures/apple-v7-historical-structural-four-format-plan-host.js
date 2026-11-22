globalThis.HealthMdAppleV7HistoricalStructuralFourFormatPlanHost = (() => {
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
modules["operations/apple-v7-historical-bases-plan.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./internal/apple-fallback-bases.js": return modules["operations/internal/apple-fallback-bases.js"];
case "./internal/apple-archived-artifact-frame.js": return modules["operations/internal/apple-archived-artifact-frame.js"];
case "./internal/apple-v7-historical-plan.js": return modules["operations/internal/apple-v7-historical-plan.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleV7HistoricalBases = planAppleV7HistoricalBases;
exports.prepareAppleV7HistoricalBases = prepareAppleV7HistoricalBases;
const apple_fallback_bases_js_1 = require("./internal/apple-fallback-bases.js");
const apple_archived_artifact_frame_js_1 = require("./internal/apple-archived-artifact-frame.js");
const apple_v7_historical_plan_js_1 = require("./internal/apple-v7-historical-plan.js");
const schema = 'healthmd.apple_v7_historical_daily_bases_comparison';
const presentationKey = 'bases_presentation';
const formatDirectory = 'Bases';
function presentation(steps, bodyFat) {
    return {
        format_directory: formatDirectory,
        markdown_format_directory: 'Markdown',
        bases_suffix: '-bases',
        locale: 'en-US',
        include_platform_extensions: false,
        frontmatter: { date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data' },
        custom_frontmatter: { fixture: 'true' },
        placeholder_frontmatter: ['notes'],
        disabled_frontmatter_keys: [],
        archive_diagnostics: null,
        bases_frontmatter_fields: [],
        bases_frontmatter_blocks: [],
        native_details: null,
        extensions: [],
        metrics: [
            { output_key: 'steps', frontmatter_key: 'steps', display_value: steps, unit: 'count', ordinal: 0 },
            { output_key: 'body_fat_percent', frontmatter_key: 'body_fat_percent', display_value: bodyFat, unit: 'percent', ordinal: 1 },
        ],
    };
}
/** Private comparison of one archived Apple v7 Bases artifact using the native SHA capability. */
async function planAppleV7HistoricalBases(input, sha256) {
    const request = await (0, apple_v7_historical_plan_js_1.readAppleV7HistoricalRequest)(input, schema, presentationKey);
    (0, apple_v7_historical_plan_js_1.requireArchivedAppleV7Tuple)(request);
    return prepareAppleV7HistoricalBases(request)(sha256);
}
// Admit and prepare this body before receiving the host's hash capability.
function prepareAppleV7HistoricalBases(request) {
    const native = presentation(request.steps, String(request.bodyFat));
    if (!(0, apple_fallback_bases_js_1.matchesAppleFallbackPresentation)(request.fields.get(presentationKey), native)) {
        throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('invalid_request');
    }
    const artifactBytes = (0, apple_fallback_bases_js_1.renderAppleFallbackBases)(7, {
        ownerDate: request.date,
        calendarTimezone: apple_v7_historical_plan_js_1.appleV7HistoricalScope.calendar_timezone,
        rawCaptureStatus: apple_v7_historical_plan_js_1.appleV7HistoricalScope.raw_capture_status,
        frontmatter: native.frontmatter,
        customFrontmatter: native.custom_frontmatter,
        placeholder: native.placeholder_frontmatter[0],
        steps: native.metrics[0],
        bodyFat: native.metrics[1],
    });
    // The archived Bases folder differs from Markdown, so the suffix is unused.
    const relativePath = `${apple_v7_historical_plan_js_1.appleV7HistoricalScope.base_directory}/${native.format_directory}/${request.date}.md`;
    return async (sha256) => {
        const item = await (0, apple_archived_artifact_frame_js_1.identifyAppleArchivedArtifact)({
            profile: apple_v7_historical_plan_js_1.appleV7HistoricalScope.profile,
            requestIdBytes: request.requestIdBytes,
            sessionIdBytes: request.sessionIdBytes,
            unavailable: () => { throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('hash_unavailable'); },
        }, relativePath, 'text/markdown; charset=utf-8', 'overwrite', artifactBytes, sha256);
        return {
            plan: {
                schema: 'healthmd.artifact_plan',
                artifact_plan_version: 1,
                request_id: request.requestId,
                session_id: request.sessionId,
                profile: apple_v7_historical_plan_js_1.appleV7HistoricalScope.profile,
                items: [item],
                total_byte_count: item.byte_count,
            },
            artifactBytes,
        };
    };
}

return Object.freeze(exports);
})();
modules["operations/apple-v7-historical-csv-plan.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../encoding/utf8.js": return modules["encoding/utf8.js"];
case "./internal/apple-v7-historical-plan.js": return modules["operations/internal/apple-v7-historical-plan.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleV7HistoricalCsv = planAppleV7HistoricalCsv;
exports.prepareAppleV7HistoricalCsv = prepareAppleV7HistoricalCsv;
const utf8_js_1 = require("../encoding/utf8.js");
const apple_v7_historical_plan_js_1 = require("./internal/apple-v7-historical-plan.js");
const schema = 'healthmd.apple_v7_historical_daily_csv_comparison';
const presentationKey = 'csv_presentation';
const formatDirectory = 'CSV';
function matchesMetric(value, expected) {
    return value?.kind === 'array' && value.items.length === expected.length &&
        expected.every((field, index) => {
            const actual = value.items[index];
            return actual?.kind === 'string' && actual.value === field;
        });
}
function validPresentation(value, steps, body) {
    if (value?.kind !== 'object' || value.entries.length !== 7)
        return false;
    const fields = new Map(value.entries.map(({ key, value: field }) => [key, field]));
    const directory = fields.get('format_directory');
    const locale = fields.get('locale');
    const includeExtensions = fields.get('include_platform_extensions');
    const extensions = fields.get('extensions');
    const metrics = fields.get('metrics');
    return directory?.kind === 'string' && directory.value === formatDirectory &&
        locale?.kind === 'string' && locale.value === 'en-US' &&
        includeExtensions?.kind === 'boolean' && !includeExtensions.value &&
        extensions?.kind === 'array' && extensions.items.length === 0 &&
        fields.get('native_details')?.kind === 'null' && fields.get('csv_rows')?.kind === 'null' &&
        metrics?.kind === 'array' && metrics.items.length === 2 &&
        matchesMetric(metrics.items[0], steps) && matchesMetric(metrics.items[1], body);
}
function renderBody(date, steps, body) {
    const rows = [
        ['Date', 'Category', 'Metric', 'Value', 'Unit', 'Timestamp'],
        [date, 'Metadata', 'schema', 'healthmd.health_data', '', ''],
        [date, 'Metadata', 'schema_version', '7', '', ''],
        [date, 'Metadata', 'unit_system', apple_v7_historical_plan_js_1.appleV7HistoricalScope.unit_system, '', ''],
        [date, 'Metadata', 'time_context.calendar_timezone', apple_v7_historical_plan_js_1.appleV7HistoricalScope.calendar_timezone, '', ''],
        [date, 'Metadata', 'time_context.timestamp_timezone', 'UTC', '', ''],
        [date, 'Raw HealthKit', 'Raw Capture Status', apple_v7_historical_plan_js_1.appleV7HistoricalScope.raw_capture_status, 'status', ''],
        [date, ...steps],
        [date, ...body],
        [],
    ];
    // All admitted cells use the exact ASCII vocabulary below. Preserve the
    // empty timestamp cell and final LF of the historical fallback.
    return (0, utf8_js_1.encodeUtf8)(rows.map(fields => fields.join(',')).join('\n'));
}
/** Private comparison of the archived v7 fallback CSV, using native SHA authority only. */
async function planAppleV7HistoricalCsv(input, sha256) {
    const request = await (0, apple_v7_historical_plan_js_1.readAppleV7HistoricalRequest)(input, schema, presentationKey);
    (0, apple_v7_historical_plan_js_1.requireArchivedAppleV7Tuple)(request);
    return prepareAppleV7HistoricalCsv(request)(sha256);
}
// Admit and prepare this body before receiving the host's hash capability.
function prepareAppleV7HistoricalCsv(request) {
    const steps = ['Activity', 'Steps', request.steps, 'count', ''];
    const body = ['Body', 'Body Fat Percentage', String(request.bodyFat), 'percent', ''];
    if (!validPresentation(request.fields.get(presentationKey), steps, body)) {
        throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('invalid_request');
    }
    const artifactBytes = renderBody(request.date, steps, body);
    const relativePath = `${apple_v7_historical_plan_js_1.appleV7HistoricalScope.base_directory}/${formatDirectory}/${request.date}.csv`;
    return async (sha256) => {
        const item = await (0, apple_v7_historical_plan_js_1.identifyAppleV7HistoricalArtifact)(request, relativePath, 'text/csv; charset=utf-8', 'overwrite', artifactBytes, sha256);
        return {
            plan: {
                schema: 'healthmd.artifact_plan',
                artifact_plan_version: 1,
                request_id: request.requestId,
                session_id: request.sessionId,
                profile: apple_v7_historical_plan_js_1.appleV7HistoricalScope.profile,
                items: [item],
                total_byte_count: item.byte_count,
            },
            artifactBytes,
        };
    };
}

return Object.freeze(exports);
})();
modules["operations/apple-v7-historical-json-markdown-plan.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../encoding/utf8.js": return modules["encoding/utf8.js"];
case "./internal/apple-v7-historical-plan.js": return modules["operations/internal/apple-v7-historical-plan.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleV7HistoricalJsonMarkdown = planAppleV7HistoricalJsonMarkdown;
exports.prepareAppleV7HistoricalJsonMarkdown = prepareAppleV7HistoricalJsonMarkdown;
const utf8_js_1 = require("../encoding/utf8.js");
const apple_v7_historical_plan_js_1 = require("./internal/apple-v7-historical-plan.js");
const schema = 'healthmd.apple_v7_historical_daily_json_markdown_comparison';
const presentationKey = 'markdown_presentation';
const markdownFolder = 'Markdown';
function matches(value, expected) {
    if (expected === null)
        return value?.kind === 'null';
    if (typeof expected === 'string')
        return value?.kind === 'string' && value.value === expected;
    if (typeof expected === 'number')
        return value?.kind === 'number' && value.lexeme === String(expected);
    if (typeof expected === 'boolean')
        return value?.kind === 'boolean' && value.value === expected;
    if (Array.isArray(expected)) {
        return value?.kind === 'array' && value.items.length === expected.length &&
            expected.every((item, index) => matches(value.items[index], item));
    }
    if (value?.kind !== 'object')
        return false;
    const fields = new Map(value.entries.map(({ key, value: field }) => [key, field]));
    const members = Object.entries(expected);
    return fields.size === value.entries.length && members.length === fields.size &&
        members.every(([key, member]) => matches(fields.get(key), member));
}
function presentation(date, steps, bodyFat) {
    return {
        format_directory: markdownFolder,
        locale: 'en-US',
        include_metadata: true,
        group_by_category: true,
        include_platform_extensions: false,
        frontmatter: { date_key: 'date', include_date: true, include_type: true, type_key: 'type', type_value: 'health-data' },
        markdown: { bullet: '-', custom_template: null, include_summary: false, section_header_level: 2, use_emoji: false },
        custom_frontmatter: { fixture: 'true' },
        placeholder_frontmatter: ['notes'],
        disabled_frontmatter_keys: [],
        title: date,
        archive_diagnostics: null,
        markdown_body: null,
        daily_note: null,
        extensions: [],
        individual_entries: [],
        metrics: [
            { output_key: 'steps', category_id: 'activity', category_label: 'Activity', label: 'Steps',
                frontmatter_key: 'steps', display_value: steps, unit: 'count', timestamp: null, ordinal: 0 },
            { output_key: 'body_fat_percent', category_id: 'body', category_label: 'Body', label: 'Body Fat Percentage',
                frontmatter_key: 'body_fat_percent', display_value: bodyFat, unit: 'percent', timestamp: null, ordinal: 1 },
        ],
    };
}
function renderMarkdown(native) {
    const [steps, body] = native.metrics;
    // Apple frontmatter sorts by output key, while the Markdown body follows
    // native metric ordinals. Preserve the empty placeholder and final LF.
    return (0, utf8_js_1.encodeUtf8)([
        '---',
        'schema: healthmd.health_data',
        'schema_version: 7',
        'time_context:',
        `  calendar_timezone: ${apple_v7_historical_plan_js_1.appleV7HistoricalScope.calendar_timezone}`,
        '  timestamp_timezone: UTC',
        `${native.frontmatter.date_key}: ${native.title}`,
        `${native.frontmatter.type_key}: ${native.frontmatter.type_value}`,
        `fixture: ${native.custom_frontmatter.fixture}`,
        `${native.placeholder_frontmatter[0]}: `,
        `raw_capture_status: ${apple_v7_historical_plan_js_1.appleV7HistoricalScope.raw_capture_status}`,
        'raw_record_count: 0',
        'raw_query_failure_count: 0',
        'raw_integrity_warning_count: 0',
        `${body.frontmatter_key}: ${body.display_value}`,
        `${steps.frontmatter_key}: ${steps.display_value}`,
        'units:',
        `  ${body.frontmatter_key}: ${body.unit}`,
        '  raw_integrity_warning_count: warnings',
        '  raw_query_failure_count: queries',
        '  raw_record_count: records',
        `  ${steps.frontmatter_key}: ${steps.unit}`,
        '---',
        '',
        `# Health Data — ${native.title}`,
        '',
        `## ${steps.category_label}`,
        `${native.markdown.bullet} **${steps.label}:** ${steps.display_value} ${steps.unit}`,
        '',
        `## ${body.category_label}`,
        `${native.markdown.bullet} **${body.label}:** ${body.display_value} ${body.unit}`,
        '',
    ].join('\n'));
}
/** Compare the retained v7 tuple. Merge and destination operations belong to the native writer. */
async function planAppleV7HistoricalJsonMarkdown(input, sha256) {
    const request = await (0, apple_v7_historical_plan_js_1.readAppleV7HistoricalRequest)(input, schema, presentationKey);
    (0, apple_v7_historical_plan_js_1.requireArchivedAppleV7Tuple)(request);
    return prepareAppleV7HistoricalJsonMarkdown(request)(sha256);
}
// Admit and prepare this body before receiving the host's hash capability.
function prepareAppleV7HistoricalJsonMarkdown(request) {
    const native = presentation(request.date, request.steps, String(request.bodyFat));
    if (!matches(request.fields.get(presentationKey), native)) {
        throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('invalid_request');
    }
    const json = (0, apple_v7_historical_plan_js_1.renderAppleV7HistoricalJson)(request);
    const markdown = renderMarkdown(native);
    const jsonPath = `${apple_v7_historical_plan_js_1.appleV7HistoricalScope.base_directory}/${apple_v7_historical_plan_js_1.appleV7HistoricalScope.format_directory}/${request.date}.json`;
    const markdownPath = `${apple_v7_historical_plan_js_1.appleV7HistoricalScope.base_directory}/${native.format_directory}/${request.date}.md`;
    return async (sha256) => {
        const items = [
            await (0, apple_v7_historical_plan_js_1.identifyAppleV7HistoricalArtifact)(request, jsonPath, 'application/json', 'overwrite', json, sha256),
            await (0, apple_v7_historical_plan_js_1.identifyAppleV7HistoricalArtifact)(request, markdownPath, 'text/markdown; charset=utf-8', 'markdown_merge', markdown, sha256),
        ];
        return {
            plan: {
                schema: 'healthmd.artifact_plan',
                artifact_plan_version: 1,
                request_id: request.requestId,
                session_id: request.sessionId,
                profile: apple_v7_historical_plan_js_1.appleV7HistoricalScope.profile,
                items,
                total_byte_count: json.length + markdown.length,
            },
            artifactBytes: [json, markdown],
        };
    };
}

return Object.freeze(exports);
})();
modules["operations/apple-v7-historical-four-format-plan.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../encoding/json.js": return modules["encoding/json.js"];
case "../encoding/utf8.js": return modules["encoding/utf8.js"];
case "./apple-v7-historical-bases-plan.js": return modules["operations/apple-v7-historical-bases-plan.js"];
case "./apple-v7-historical-csv-plan.js": return modules["operations/apple-v7-historical-csv-plan.js"];
case "./apple-v7-historical-json-markdown-plan.js": return modules["operations/apple-v7-historical-json-markdown-plan.js"];
case "./internal/apple-v7-historical-plan.js": return modules["operations/internal/apple-v7-historical-plan.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleV7HistoricalFourFormats = planAppleV7HistoricalFourFormats;
exports.planAppleV7HistoricalStructuralFourFormats = planAppleV7HistoricalStructuralFourFormats;
const json_js_1 = require("../encoding/json.js");
const utf8_js_1 = require("../encoding/utf8.js");
const apple_v7_historical_bases_plan_js_1 = require("./apple-v7-historical-bases-plan.js");
const apple_v7_historical_csv_plan_js_1 = require("./apple-v7-historical-csv-plan.js");
const apple_v7_historical_json_markdown_plan_js_1 = require("./apple-v7-historical-json-markdown-plan.js");
const apple_v7_historical_plan_js_1 = require("./internal/apple-v7-historical-plan.js");
const maximumRequestBytes = 6_144;
const structuralSchema = 'healthmd.apple_v7_structural_four_format_comparison';
const projections = [
    ['csv', 'healthmd.apple_v7_historical_daily_csv_comparison', 'csv_presentation'],
    ['json_markdown', 'healthmd.apple_v7_historical_daily_json_markdown_comparison', 'markdown_presentation'],
    ['bases', 'healthmd.apple_v7_historical_daily_bases_comparison', 'bases_presentation'],
];
function invalid() {
    throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('invalid_request');
}
async function readProjections(input, schema) {
    if (!(input instanceof Uint8Array))
        invalid();
    if (input.byteLength > maximumRequestBytes)
        throw new apple_v7_historical_plan_js_1.AppleV7HistoricalJsonPlanFailure('request_too_large');
    const parsed = await json_js_1.losslessJson.parse(new Uint8Array(input), {
        maximumBytes: maximumRequestBytes,
        yieldToHost: async () => { },
    });
    const fieldCount = projections.length + Number(schema !== undefined);
    if (!parsed.ok || parsed.value.kind !== 'object' || parsed.value.entries.length !== fieldCount)
        invalid();
    const fields = new Map(parsed.value.entries.map(({ key, value }) => [key, value]));
    if (fields.size !== fieldCount)
        invalid();
    if (schema !== undefined) {
        const actual = fields.get('schema');
        if (actual?.kind !== 'string' || actual.value !== schema)
            invalid();
    }
    async function read([name, childSchema, presentation]) {
        const field = fields.get(name);
        const bytes = field?.kind === 'string' ? (0, utf8_js_1.encodeUtf8)(field.value) : undefined;
        if (bytes === undefined)
            invalid();
        const request = await (0, apple_v7_historical_plan_js_1.readAppleV7HistoricalRequest)(bytes, childSchema, presentation);
        return { bytes, request };
    }
    return Promise.all([read(projections[0]), read(projections[1]), read(projections[2])]);
}
function requireSharedTuple([csvInput, mixedInput, basesInput]) {
    const common = csvInput.request;
    for (const { request } of [mixedInput, basesInput]) {
        if (request.requestId !== common.requestId || request.sessionId !== common.sessionId ||
            request.date !== common.date || request.steps !== common.steps || request.bodyFat !== common.bodyFat)
            invalid();
    }
}
function completeFourFormats(csv, mixed, bases) {
    const items = [...csv.plan.items, ...mixed.plan.items, ...bases.plan.items];
    return {
        plan: {
            ...csv.plan,
            items,
            total_byte_count: csv.plan.total_byte_count + mixed.plan.total_byte_count + bases.plan.total_byte_count,
        },
        artifactBytes: [csv.artifactBytes, ...mixed.artifactBytes, bases.artifactBytes],
    };
}
/** Compare all four artifacts from one qualified Apple v7 archive capture. */
async function planAppleV7HistoricalFourFormats(input, sha256) {
    const inputs = await readProjections(input);
    requireSharedTuple(inputs);
    const [csv, mixed, bases] = inputs;
    return completeFourFormats(await (0, apple_v7_historical_csv_plan_js_1.planAppleV7HistoricalCsv)(csv.bytes, sha256), await (0, apple_v7_historical_json_markdown_plan_js_1.planAppleV7HistoricalJsonMarkdown)(mixed.bytes, sha256), await (0, apple_v7_historical_bases_plan_js_1.planAppleV7HistoricalBases)(bases.bytes, sha256));
}
/** Compare the frozen two-metric presentation with new civil dates and exact admitted scalars. */
async function planAppleV7HistoricalStructuralFourFormats(input, sha256) {
    const inputs = await readProjections(input, structuralSchema);
    requireSharedTuple(inputs);
    for (const { request } of inputs) {
        const fatBits = request.fields.get('body_fat_percent_bits');
        // The shared reader admits integers for its older JSON contract. The
        // structural comparison requires .5 values and canonical scalar text.
        if (BigInt(request.steps).toString() !== request.steps || !Number.isInteger(request.bodyFat - 0.5) ||
            fatBits?.kind !== 'string' || fatBits.value.length !== 16)
            invalid();
    }
    const [csv, mixed, bases] = inputs;
    const finishCsv = (0, apple_v7_historical_csv_plan_js_1.prepareAppleV7HistoricalCsv)(csv.request);
    const finishMixed = (0, apple_v7_historical_json_markdown_plan_js_1.prepareAppleV7HistoricalJsonMarkdown)(mixed.request);
    const finishBases = (0, apple_v7_historical_bases_plan_js_1.prepareAppleV7HistoricalBases)(bases.request);
    // All presentations are admitted before the host receives any hash input.
    return completeFourFormats(await finishCsv(sha256), await finishMixed(sha256), await finishBases(sha256));
}

return Object.freeze(exports);
})();

return (() => {
// Synthetic v7 structural four-format archive JavaScriptCore host only.
const planner = modules["operations/apple-v7-historical-four-format-plan.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const maximumRequestBytes = 6144;
const maximumResultBytes = 6144;
const maximumHashBytes = 2048;
const expectedExchanges = 8;
let running = false;
let exchanges = 0;
let pending = null;

function rejectRequest() {
  throw new Error("apple_v7_historical_structural_four_format_request_rejected");
}

function isDigest(digest) {
  return typeof digest === "string" && digest.length === 64 && /^[0-9a-f]{64}$/.test(digest);
}

function sha256(chunks) {
  if (!running || pending !== null || exchanges >= expectedExchanges) rejectRequest();
  let count = 0;
  let hex = "";
  for (const chunk of chunks) {
    count += chunk.length;
    if (count > maximumHashBytes) rejectRequest();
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
    request.reject(new Error("apple_v7_historical_structural_four_format_hash_rejected"));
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
    const {plan, artifactBytes} = await planner.planAppleV7HistoricalStructuralFourFormats(input, sha256);
    if (exchanges !== expectedExchanges || pending !== null) rejectRequest();
    const result = JSON.stringify({
      ...plan,
      items: plan.items.map(({byte_count, sha256: digest, ...identity}, index) =>
        ({...identity, content_base64: base64(artifactBytes[index]), byte_count, sha256: digest})),
    });
    const resultBytes = encodeUtf8(result);
    if (resultBytes === undefined || resultBytes.length > maximumResultBytes) rejectRequest();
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
