globalThis.HealthMdAppleScopedNotePatchHost = (() => {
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
modules["render/internal/apple-scoped-note-patch.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "../../encoding/utf8.js": return modules["encoding/utf8.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.prepareAppleScopedNotePatch = prepareAppleScopedNotePatch;
const utf8_js_1 = require("../../encoding/utf8.js");
const maximumBytes = 8 * 1024 * 1024;
const kindKey = 'healthmd_injection_kind';
const captureKey = 'healthmd_daily_injection_v1';
const nightCaptureKey = 'healthmd_daily_injection_v2';
const reserved = new Set([kindKey, captureKey, nightCaptureKey]);
function requireText(value, limit) {
    if (typeof value !== 'string')
        throw Error('invalid_scoped_note_patch');
    if (value.length > limit)
        throw Error('scoped_note_patch_too_large');
    let bytes = 0;
    for (let offset = 0; offset < value.length;) {
        const character = (0, utf8_js_1.scalarAt)(value, offset);
        if (character === undefined || character.scalar === 0)
            throw Error('invalid_scoped_note_patch');
        const { scalar, next } = character;
        bytes += scalar < 0x80 ? 1 : scalar < 0x800 ? 2 : scalar <= 0xffff ? 3 : 4;
        if (bytes > limit)
            throw Error('scoped_note_patch_too_large');
        offset = next;
    }
    return bytes;
}
/** Projects a personal-note patch from one native-admitted Apple capture. */
function prepareAppleScopedNotePatch(input) {
    const { profile, recordJson, properties, selectedProperties, markdownBody, injectSections } = input;
    if ((profile !== 'apple-v8' && profile !== 'apple-v11') || typeof injectSections !== 'boolean'
        || !Array.isArray(properties) || !Array.isArray(selectedProperties) || selectedProperties.length > 512) {
        throw Error('invalid_scoped_note_patch');
    }
    requireText(recordJson, maximumBytes);
    requireText(markdownBody, maximumBytes);
    const names = new Set();
    for (const key of selectedProperties) {
        if (requireText(key, 128) === 0 || reserved.has(key) || names.has(key))
            throw Error('invalid_scoped_note_patch');
        names.add(key);
    }
    let bytes = 0;
    const parts = [];
    function append(fragment) {
        bytes += requireText(fragment, maximumBytes - bytes);
        parts.push(fragment);
    }
    append('---\n');
    const written = new Set();
    for (const property of properties) {
        if (!names.has(property.key))
            continue;
        if (written.has(property.key))
            throw Error('invalid_scoped_note_patch');
        written.add(property.key);
        append(property.text);
        if (!property.text.endsWith('\n'))
            append('\n');
    }
    const envelope = JSON.stringify({ kind: 'healthmd_daily_capture', record_json: recordJson, version: 1 });
    append(`${kindKey}: daily_capture_v1\n${captureKey}: `);
    append(JSON.stringify(envelope));
    append(`\n${nightCaptureKey}: null\n---\n`);
    if (injectSections)
        append(markdownBody);
    return parts.join('');
}

return Object.freeze(exports);
})();

return Object.freeze({prepare: modules["render/internal/apple-scoped-note-patch.js"].prepareAppleScopedNotePatch});
})();
