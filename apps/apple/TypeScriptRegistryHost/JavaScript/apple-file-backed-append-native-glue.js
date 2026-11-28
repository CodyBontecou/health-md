// Loaded after the pinned file-backed Append planner in an isolated simulator XCTest host.
globalThis.RN$registerCallableModule("AppleFileBackedAppendCallable", () => {
  const complete = globalThis.__healthmdAppleFileBackedAppendComplete;
  const nativeRead = globalThis.__healthmdAppleFileBackedAppendRead;
  const plan = globalThis.HealthMdAppleFileBackedAppendSwiftHost.execute;

  async function execute(token, request) {
    let response = null;
    try {
      if (typeof request !== "string" || request.length > 1024) throw Error("invalid_request");
      const frame = JSON.parse(request);
      if (!Array.isArray(frame) || frame.length !== 2) throw Error("invalid_request");
      const result = await plan(frame[0], frame[1], (side, offset, length) => {
        return nativeRead(token, side, offset, length);
      }, () => false);
      response = JSON.stringify([result.action, result.outputBytes]);
    } catch {
      // A refused request never returns a partial decision or logs the input.
    }
    complete(token, response);
  }
  return Object.freeze({ execute });
});
