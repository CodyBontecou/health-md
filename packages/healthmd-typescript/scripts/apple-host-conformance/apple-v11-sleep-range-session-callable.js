(() => {
const {maximumSleepRangeInputBytes, openAppleV11SleepRangeSession} = modules["operations/internal/apple-v11-sleep-range-session.js"];
const {encodeUtf8, decodeUtf8} = modules["encoding/utf8.js"];
let session;

function boundedInput(text) {
  if (typeof text !== "string" || text.length > maximumSleepRangeInputBytes) throw new Error("javascript_invalid_request");
  const bytes = encodeUtf8(text);
  if (bytes === undefined || bytes.length > maximumSleepRangeInputBytes) throw new Error("javascript_invalid_request");
  return bytes;
}

async function open(configuration) {
  if (session !== undefined) throw new Error("javascript_invalid_request");
  session = await openAppleV11SleepRangeSession(boundedInput(configuration));
  return "open";
}

async function accept(batch, isCancelled) {
  if (session === undefined || typeof isCancelled !== "function") throw new Error("javascript_invalid_request");
  const response = await session.accept(boundedInput(batch), {isCancelled: () => isCancelled() === true});
  const text = decodeUtf8(response);
  if (text === undefined) throw new Error("javascript_invalid_result");
  return text;
}

function close() {
  session?.dispose();
  session = undefined;
}

return Object.freeze({open, accept, close});
})();
