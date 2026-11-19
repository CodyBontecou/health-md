(() => {
// Loaded only by the isolated SwiftPM conformance test.
const {planAppleV8StepsJsonAndMarkdown} = modules["operations/apple-v8-steps-json-plan.js"];
const {encodeBase64UrlNoPad} = modules["encoding/base64-url.js"];
const {losslessJson} = modules["encoding/json.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const maximumBytes = 4096;
const expectedHashCount = 4;
let running = false;
let exchanges = 0;
let pending = null;

function rejectRequest() {
  throw new Error("apple_daily_mixed_plan_request_rejected");
}

function exactFields(value, count) {
  if (value?.kind !== "object" || value.entries.length !== count) rejectRequest();
  const fields = new Map(value.entries.map(entry => [entry.key, entry.value]));
  if (fields.size !== count) rejectRequest();
  return fields;
}

async function decodeRequest(request) {
  if (typeof request !== "string" || request.length > maximumBytes) rejectRequest();
  const bytes = encodeUtf8(request);
  if (bytes === undefined || bytes.length > maximumBytes) rejectRequest();
  const parsed = await losslessJson.parse(bytes, {maximumBytes, yieldToHost: async () => {}});
  if (!parsed.ok) rejectRequest();
  const fields = exactFields(parsed.value, 5);
  const string = key => {
    const value = fields.get(key);
    if (value?.kind !== "string") rejectRequest();
    return value.value;
  };
  const config = encodeUtf8(string("config"));
  const batch = encodeUtf8(string("batch"));
  const document = exactFields(fields.get("document"), 2);
  const lines = document.get("lines");
  const trailing = document.get("trailing_newline");
  if (config === undefined || batch === undefined || lines?.kind !== "array" ||
      trailing?.kind !== "boolean") rejectRequest();
  return {config, batch, requestId: string("requestId"), folder: string("folder"), document: {
    lines: lines.items.map(line => {
      if (line.kind !== "string") rejectRequest();
      return line.value;
    }),
    trailing_newline: trailing.value,
  }};
}

function sha256(chunks) {
  if (!running || pending !== null || exchanges >= expectedHashCount) rejectRequest();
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
  if (arguments.length !== 1 || typeof digest !== "string" ||
      digest.length !== 64 || !/^[0-9a-f]{64}$/.test(digest)) {
    request.reject(new Error("apple_daily_mixed_plan_hash_rejected"));
    return;
  }
  request.resolve(digest);
}

function base64(bytes) {
  const encoded = encodeBase64UrlNoPad(bytes).replace(/-/g, "+").replace(/_/g, "/");
  return encoded + "=".repeat((4 - encoded.length % 4) % 4);
}

async function execute(request) {
  if (running || arguments.length !== 1) rejectRequest();
  running = true;
  exchanges = 0;
  try {
    const input = await decodeRequest(request);
    const {plan, artifactBytes} = await planAppleV8StepsJsonAndMarkdown(
      input.config, input.batch, input.requestId, input.folder, input.document, sha256,
    );
    if (exchanges !== expectedHashCount || pending !== null || artifactBytes.length !== 2 ||
        artifactBytes.some(body => body.length >= maximumBytes)) rejectRequest();
    const result = JSON.stringify({
      ...plan,
      items: plan.items.map(({byte_count, sha256: digest, ...identity}, index) => ({
        ...identity,
        content_base64: base64(artifactBytes[index]),
        byte_count,
        sha256: digest,
      })),
    });
    if (result.length > maximumBytes) rejectRequest();
    const bytes = encodeUtf8(result);
    if (bytes === undefined || bytes.length > maximumBytes) rejectRequest();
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
