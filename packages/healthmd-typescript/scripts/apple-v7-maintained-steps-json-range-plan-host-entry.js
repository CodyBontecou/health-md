(() => {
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
