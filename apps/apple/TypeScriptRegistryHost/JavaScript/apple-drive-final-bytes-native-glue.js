// Loaded after the pinned Drive planner by the isolated simulator XCTest host.
globalThis.RN$registerCallableModule("AppleDriveFinalBytesCallable", () => {
  const complete = globalThis.__healthmdAppleDriveFinalBytesComplete;
  const merge = globalThis.HealthMdAppleDriveFinalBytesSwiftHost;
  const maximumMessageBytes = 4 * 1024 * 1024;
  const scopeFailure = Symbol();
  const scalarString = value => typeof value === "string" && !/[\uD800-\uDFFF]/u.test(value);

  function execute(token, request) {
    let response = null;
    try {
      if (typeof request !== "string" || request.length > maximumMessageBytes) throw Error();
      const frame = JSON.parse(request);
      if (!Array.isArray(frame) || frame.length !== 4) throw Error();
      const [intent, baseline, fragment, policy] = frame;
      if (!["overwrite", "append", "markdown_update", "daily_note_merge"].includes(intent)
        || (baseline !== null && typeof baseline !== "string") || typeof fragment !== "string") throw Error();
      if (policy !== null && (!Array.isArray(policy) || policy.length !== 2
        || !["apple-v8", "apple-v11"].includes(policy[0])
        || (policy[1] !== null && !scalarString(policy[1])))) throw Error();

      let observed = null;
      let decision;
      try {
        decision = merge(intent, baseline, fragment, policy === null ? null : policy[0], existing => {
          if (observed !== null || policy === null || intent !== "daily_note_merge") throw Error();
          observed = existing;
          if (policy[1] === null) throw scopeFailure;
          return policy[1];
        });
      } catch (error) {
        if (error !== scopeFailure) throw error;
        decision = { outcome: "scope_failed" };
      }
      const encoded = JSON.stringify([decision.outcome, decision.bytes ?? null, observed]);
      if (encoded.length <= maximumMessageBytes) response = encoded;
    } catch {
      // Return unavailable without reflecting input in an error.
    }
    complete(token, response);
  }
  return Object.freeze({ execute });
});
