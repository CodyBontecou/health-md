(() => {
const {planAppleV11DailyJson, maximumAppleV11DailyJsonBytes} = modules["operations/internal/apple-v11-daily-json-plan.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const {encodeBase64UrlNoPad} = modules["encoding/base64-url.js"];
const maximumOffers = 248;
let active = false;
let cancelled = false;
let pending;
let exchanges = 0;
let token = 0;

function rejectRequest() {
  throw new Error("apple_v11_daily_json_request_rejected");
}

function sha256(chunks) {
  if (!active || cancelled || pending || exchanges >= maximumOffers || token >= 2147483647) rejectRequest();
  let count = 0;
  let hex = "";
  for (const chunk of chunks) {
    count += chunk.length;
    if (count > maximumAppleV11DailyJsonBytes) rejectRequest();
    for (const byte of chunk) hex += byte.toString(16).padStart(2, "0");
  }
  if (count === 0) rejectRequest();
  exchanges++;
  return new Promise((resolve, reject) => {
    pending = {token: ++token, hex, offered: false, resolve, reject};
  });
}

function takeHashRequest() {
  if (!pending || pending.offered) return null;
  pending.offered = true;
  return Object.freeze({token: pending.token, hex: pending.hex});
}

function cancel(offer) {
  if (!pending?.offered || pending.token !== offer || cancelled) return false;
  cancelled = true;
  return true;
}

function finishHash(offer, digest) {
  if (!pending?.offered || pending.token !== offer) return false;
  const receiver = pending;
  pending = undefined;
  if (typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest)) receiver.resolve(digest);
  else receiver.reject(new Error("apple_v11_daily_json_hash_rejected"));
  return true;
}

function base64(bytes) {
  return encodeBase64UrlNoPad(bytes).replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((3 - bytes.length % 3) % 3);
}

async function execute(request) {
  if (active || typeof request !== "string" || request.length > maximumAppleV11DailyJsonBytes) rejectRequest();
  active = true;
  exchanges = 0;
  try {
    const input = encodeUtf8(request);
    if (!input || input.length > maximumAppleV11DailyJsonBytes) rejectRequest();
    const {plan, artifactBytes} = await planAppleV11DailyJson(input, sha256, {isCancelled: () => cancelled});
    if (pending || cancelled || exchanges !== plan.items.length * 2 || artifactBytes.length !== plan.items.length) rejectRequest();
    return JSON.stringify({
      ...plan,
      items: plan.items.map((item, index) => ({...item, content_base64: base64(artifactBytes[index])})),
    });
  } catch {
    if (cancelled) throw new Error("apple_v11_daily_json_cancelled");
    rejectRequest();
  } finally {
    active = false;
    pending = undefined;
    cancelled = false;
  }
}

return Object.freeze({execute, takeHashRequest, finishHash, cancel});
})();
