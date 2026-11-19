(() => {
// Loaded only in the closed SwiftPM and iOS conformance bundles.
const planner = modules["operations/apple-v8-steps-json-plan.js"];
const {losslessJson} = modules["encoding/json.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const maximumBytes = 4096;
let running = false;
let exchanges = 0;
let pending = null;

function rejectRequest() {
  throw new Error("apple_daily_plan_request_rejected");
}

async function decodeRequest(request) {
  if (typeof request !== "string" || request.length > maximumBytes) rejectRequest();
  const bytes = encodeUtf8(request);
  if (bytes === undefined) rejectRequest();
  const parsed = await losslessJson.parse(bytes, {maximumBytes, yieldToHost: async () => {}});
  if (!parsed.ok || parsed.value.kind !== "object" || parsed.value.entries.length !== 4) rejectRequest();
  const fields = new Map(parsed.value.entries.map(entry => [entry.key, entry.value]));
  const strings = ["config", "batch", "requestId", "folder"].map(key => {
    const field = fields.get(key);
    if (field?.kind !== "string") rejectRequest();
    return field.value;
  });
  const [configuration, batch, requestId, folder] = strings;
  const configBytes = encodeUtf8(configuration);
  const batchBytes = encodeUtf8(batch);
  if (configBytes === undefined || batchBytes === undefined) rejectRequest();
  return {configBytes, batchBytes, requestId, folder};
}

function isDigest(digest) {
  return typeof digest === "string" && digest.length === 64 && /^[0-9a-f]{64}$/.test(digest);
}

function sha256(chunks, hashInHost) {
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
  if (hashInHost !== undefined) {
    const digest = hashInHost(hex);
    if (!isDigest(digest)) rejectRequest();
    return Promise.resolve(digest);
  }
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
    request.reject(new Error("apple_daily_plan_hash_rejected"));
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

async function execute(request, hashInHost) {
  if (running || (hashInHost !== undefined && typeof hashInHost !== "function")) rejectRequest();
  running = true;
  exchanges = 0;
  try {
    const input = await decodeRequest(request);
    const {plan, artifactBytes} = await planner.planAppleV8StepsJson(
      input.configBytes, input.batchBytes, input.requestId, input.folder, chunks => sha256(chunks, hashInHost),
    );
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
