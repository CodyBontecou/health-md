// Loaded after the pinned renderer in the isolated XCTest host.
globalThis.RN$registerCallableModule("AppleScopedNoteMergeCallable", () => {
  const complete = globalThis.__healthmdAppleScopedNoteMergeComplete;
  const merge = globalThis.HealthMdAppleScopedNoteMergeHost.merge;
  const maximumRequestBytes = 16 * 1024 * 1024;

  function execute(token, request) {
    let response = null;
    try {
      if (typeof request === "string" && request.length <= maximumRequestBytes) {
        response = merge(JSON.parse(request));
      }
    } catch {
      // Return a refusal without reflecting the note or patch.
    }
    complete(token, response);
  }
  return Object.freeze({ execute });
});
