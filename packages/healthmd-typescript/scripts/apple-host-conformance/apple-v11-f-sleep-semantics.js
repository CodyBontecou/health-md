(() => {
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
