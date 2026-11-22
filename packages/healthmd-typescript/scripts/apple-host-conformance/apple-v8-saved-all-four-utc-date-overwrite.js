(() => {
// Scoped read-only Apple v8 date-aware Steps overwrite conformance.
const planner = modules["operations/internal/apple-v8-saved-all-four-utc-date-overwrite.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const {encodeBase64UrlNoPad} = modules["encoding/base64-url.js"];
const maximumRequestBytes = 8192;
const maximumBytes = 4096;
let running = false;
let exchanges = 0;
let pending = null;
let cancelled = false;
let lastToken = 0;

function rejectRequest() {
  throw new Error("apple_v8_date_probe_request_rejected");
}

function isDigest(digest) {
  return typeof digest === "string" && digest.length === 64 && /^[0-9a-f]{64}$/.test(digest);
}

function sha256(chunks) {
  if (!running || cancelled || pending !== null || exchanges >= 8 || lastToken >= 2147483647) rejectRequest();
  let count = 0;
  let hex = "";
  for (const chunk of chunks) {
    count += chunk.length;
    if (count >= maximumBytes) rejectRequest();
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

function isCurrentOffer(token) {
  return running && pending !== null && pending.offered && token === pending.token;
}

function finishHash(token, digest) {
  if (!isCurrentOffer(token)) return false;
  const request = pending;
  pending = null;
  if (isDigest(digest)) {
    request.resolve(digest);
  } else {
    request.reject(new Error("apple_v8_date_probe_hash_rejected"));
  }
  return true;
}

function cancel(token) {
  if (!isCurrentOffer(token) || cancelled) return false;
  // The port must release the in-flight SHA custody before the plan settles.
  cancelled = true;
  return true;
}

function base64(bytes) {
  const text = encodeBase64UrlNoPad(bytes).replaceAll("-", "+").replaceAll("_", "/");
  return text + "=".repeat((4 - text.length % 4) % 4);
}

async function execute(request) {
  if (running || typeof request !== "string" || request.length > maximumRequestBytes) rejectRequest();
  running = true;
  exchanges = 0;
  cancelled = false;
  try {
    const input = encodeUtf8(request);
    if (input === undefined || input.length > maximumRequestBytes) rejectRequest();
    const {plan, artifactBytes} = await planner.planAppleV8SavedAllFourUTCDateOverwrite(input, sha256, {isCancelled: () => cancelled});
    if (exchanges !== 8 || pending !== null || artifactBytes.length !== 4 || plan.items.length !== 4) rejectRequest();
    const result = JSON.stringify({
      ...plan,
      items: plan.items.map(({byte_count, sha256: digest, ...identity}, index) =>
        ({...identity, content_base64: base64(artifactBytes[index]), byte_count, sha256: digest})),
    });
    const resultBytes = encodeUtf8(result);
    if (resultBytes === undefined || resultBytes.length > maximumBytes) rejectRequest();
    return result;
  } catch (error) {
    if (cancelled && error?.message === 'cancelled') throw new Error("apple_v8_date_probe_cancelled");
    rejectRequest();
  } finally {
    running = false;
    pending = null;
  }
}

return Object.freeze({execute, takeHashRequest, finishHash, cancel});
})();
