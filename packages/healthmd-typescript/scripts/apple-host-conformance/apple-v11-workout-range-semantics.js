(() => {
const reducer = modules["operations/apple-v11-workout-range-semantics.js"];
const {encodeUtf8} = modules["encoding/utf8.js"];
const maximumRequestBytes = 12_288;
const maximumResultBytes = 4_096;
const refusals = new Set(["unsupported_authority", "unsupported_scope", "invalid_semantic_batch"]);
let running = false;

function rejectRequest() {
  throw new Error("apple_v11_workout_range_request_rejected");
}

async function execute(request) {
  if (running || typeof request !== "string" || request.length > maximumRequestBytes) rejectRequest();
  running = true;
  try {
    const requestBytes = encodeUtf8(request);
    if (requestBytes === undefined || requestBytes.length > maximumRequestBytes) rejectRequest();
    const frame = JSON.parse(request);
    if (frame === null || typeof frame !== "object" || Object.keys(frame).length !== 2
        || typeof frame.configuration !== "string" || typeof frame.batch !== "string"
        || JSON.stringify({configuration: frame.configuration, batch: frame.batch}) !== request) rejectRequest();
    const configuration = encodeUtf8(frame.configuration);
    const batch = encodeUtf8(frame.batch);
    if (configuration === undefined || batch === undefined) rejectRequest();
    let result;
    try {
      result = await reducer.reduceAppleV11WorkoutRange(configuration, batch);
    } catch (error) {
      if (!(error instanceof reducer.AppleV11WorkoutRangeFailure) || !refusals.has(error.code)) rejectRequest();
      result = {error: error.code};
    }
    const text = JSON.stringify(result);
    const resultBytes = encodeUtf8(text);
    if (resultBytes === undefined || resultBytes.length > maximumResultBytes) rejectRequest();
    return text;
  } catch {
    rejectRequest();
  } finally {
    running = false;
  }
}

// Reuse the fixture driver's closed surface. This pure operation has no hash exchange.
return Object.freeze({execute, takeHashRequest: () => null, finishHash: rejectRequest});
})();
