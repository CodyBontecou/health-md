// Loaded after the pinned planners in the isolated simulator XCTest host.
globalThis.RN$registerCallableModule("AppleDestinationTextCallable", () => {
  const complete = globalThis.__healthmdAppleDestinationTextComplete;
  const append = globalThis.HealthMdAppleInlineAppendHost.plan;
  const update = globalThis.HealthMdAppleMarkdownUpdateHost.mergeAppleMarkdownUpdate;
  const maximumMessageBytes = 4 * 1024 * 1024;
  const unpairedSurrogate = /[\uD800-\uDFFF]/u;
  const text = value => typeof value === "string" && !unpairedSurrogate.test(value);

  function execute(token, request) {
    let response = null;
    try {
      if (typeof request !== "string" || request.length > maximumMessageBytes) throw Error("invalid_request");
      const frame = JSON.parse(request);
      if (!Array.isArray(frame) || frame.length !== 4) throw Error("invalid_request");
      const [mode, existing, incoming, preservePreamble] = frame;
      if ((existing !== null && !text(existing)) || !text(incoming)
        || typeof preservePreamble !== "boolean") throw Error("invalid_request");
      let result;
      if (mode === "inline_append" && preservePreamble === false) {
        const decision = append({ existing, incoming });
        result = [decision.action, decision.content];
      } else if (mode === "markdown_update") {
        const decision = existing === null ? { outcome: "merged", content: incoming }
          : update(existing, incoming, preservePreamble);
        result = decision.outcome === "rejected" ? ["rejected"] : ["merged", decision.content];
      } else {
        throw Error("invalid_request");
      }
      const encoded = JSON.stringify(result);
      if (encoded.length <= maximumMessageBytes) response = encoded;
    } catch {
      // Keep the failure response stable and free of the supplied text.
    }
    complete(token, response);
  }
  return Object.freeze({ execute });
});
