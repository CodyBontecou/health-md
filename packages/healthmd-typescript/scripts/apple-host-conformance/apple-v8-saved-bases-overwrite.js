(() => {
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
