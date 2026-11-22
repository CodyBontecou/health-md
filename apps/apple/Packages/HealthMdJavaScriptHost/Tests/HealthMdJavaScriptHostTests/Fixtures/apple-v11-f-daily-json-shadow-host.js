globalThis.HealthMdAppleV11FDailyJsonShadowHost = (() => {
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

return (() => {
// Restricted replay test. Swift owns the bytes after each one-shot offer.
const planner = modules["operations/internal/apple-v11-f-daily-json-shadow.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const maximumRequestBytes = 8192;
const maximumResultBytes = 4096;
const maximumHashBytes = 4096;
const expectedExchanges = 6;
const maximumToken = 2147483647;
let active = false;
let cancelled = false;
let exchanges = 0;
let lastToken = 0;
let pending = null;

function rejectRequest() {
  throw new Error("apple_v11_f_daily_json_request_rejected");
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
    offer.reject(new Error("apple_v11_f_daily_json_hash_rejected"));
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
    if (!Array.isArray(raw) || raw.length !== 2 || raw.some(frame => typeof frame !== "string")) rejectRequest();
    const frames = raw.map(encodeUtf8);
    if (frames.some(frame => frame === undefined)) rejectRequest();
    const {plan, artifactBytes} = await planner.planAppleV11FDailyJsonShadow(frames, sha256, {
      isCancelled: () => cancelled,
    });
    if (cancelled || exchanges !== expectedExchanges || pending !== null || plan.items.length !== 2 || artifactBytes.length !== 2) rejectRequest();
    const result = JSON.stringify({
      artifact_plan_version: plan.artifact_plan_version,
      items: plan.items.map((item, index) => ({
        artifact_id: item.artifact_id,
        byte_count: item.byte_count,
        content_base64: base64(artifactBytes[index]),
        media_type: item.media_type,
        relative_path: item.relative_path,
        sha256: item.sha256,
        write_mode: item.write_mode,
      })),
      profile: plan.profile,
      request_id: plan.request_id,
      schema: plan.schema,
      session_id: plan.session_id,
      total_byte_count: plan.total_byte_count,
    });
    const resultBytes = encodeUtf8(result);
    if (resultBytes === undefined || resultBytes.length > maximumResultBytes) rejectRequest();
    return result;
  } catch (error) {
    if (cancelled && error?.message === "cancelled") {
      throw new Error("apple_v11_f_daily_json_cancelled");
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
