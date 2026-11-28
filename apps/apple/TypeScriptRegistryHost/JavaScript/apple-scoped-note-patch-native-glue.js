// Loaded after the pinned patch assembler by the isolated simulator XCTest host.
globalThis.RN$registerCallableModule("AppleScopedNotePatchCallable", () => {
  const complete = globalThis.__healthmdAppleScopedNotePatchComplete;
  const prepare = globalThis.HealthMdAppleScopedNotePatchHost.prepare;
  const maximumRequestBytes = 16 * 1024 * 1024;

  function execute(token, request) {
    let response = null;
    try {
      if (typeof request === "string" && request.length <= maximumRequestBytes) {
        response = prepare(JSON.parse(request));
      }
    } catch {
      // Never send malformed input back through a completion.
    }
    complete(token, response);
  }
  return Object.freeze({ execute });
});
