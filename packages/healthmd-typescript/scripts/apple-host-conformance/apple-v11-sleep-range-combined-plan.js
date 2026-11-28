(() => {
// Swift owns the bytes after each one-shot hash offer.
const planner = modules["operations/apple-v11-sleep-range-json-plan.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const maximumRequestBytes = 131072;
const maximumResultBytes = 1048576;
const maximumHashBytes = 262144;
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
