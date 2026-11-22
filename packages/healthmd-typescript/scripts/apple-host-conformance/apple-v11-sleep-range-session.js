(() => {
// One JS context owns one incremental semantic session. SHA is unavailable
// here; the separate retained renderer host owns its existing native offers.
const {openAppleV11SleepRangeSession} = modules["operations/internal/apple-v11-sleep-range-session.js"];
const {encodeUtf8, decodeUtf8} = modules["encoding/utf8.js"];
const maximumBytes = 4096;
const errors = new Set([
  "semantic_sequence_invalid", "semantic_session_terminal", "semantic_session_disposed",
  "semantic_session_busy", "unsupported_authority", "unsupported_semantic_scope",
]);
let session;
let running = false;

function rejectRequest() {
  throw new Error("apple_v11_sleep_range_session_request_rejected");
}

async function execute(request) {
  if (running || typeof request !== "string" || request.length > maximumBytes) rejectRequest();
  running = true;
  try {
    const size = encodeUtf8(request)?.length;
    if (size === undefined || size > maximumBytes) rejectRequest();
    const step = JSON.parse(request);
    if (step === null || typeof step !== "object" || Array.isArray(step)) rejectRequest();
    const keys = Object.keys(step);
    if (step.op === "dispose") {
      if (keys.length !== 1 || session === undefined) rejectRequest();
      session.dispose();
      return '{"ok":true}';
    }
    if (typeof step.json !== "string") rejectRequest();
    const frame = encodeUtf8(step.json);
    if (frame === undefined || frame.length > 2048) rejectRequest();
    if (step.op === "semantic_open") {
      if (keys.length !== 2 || session !== undefined) rejectRequest();
      session = await openAppleV11SleepRangeSession(frame);
      return '{"ok":true}';
    }
    if (step.op !== "semantic_batch" || session === undefined ||
        keys.some(key => !["op", "json", "cancelled", "cancel_after_probe"].includes(key))) rejectRequest();
    if ((step.cancelled !== undefined && typeof step.cancelled !== "boolean") ||
        (step.cancel_after_probe !== undefined && (!Number.isInteger(step.cancel_after_probe) ||
           step.cancel_after_probe < 0 || step.cancel_after_probe > 16))) rejectRequest();
    let probes = 0;
    const response = await session.accept(frame, {
      isCancelled: () => ++probes >= (step.cancel_after_probe ?? Infinity) || step.cancelled === true,
    });
    const decoded = decodeUtf8(response);
    if (decoded === undefined || response.length > maximumBytes) rejectRequest();
    return decoded;
  } catch (error) {
    if (errors.has(error?.message)) return JSON.stringify({error: error.message});
    rejectRequest();
  } finally {
    running = false;
  }
}

return Object.freeze({execute, takeHashRequest: () => null, finishHash: () => false});
})();
