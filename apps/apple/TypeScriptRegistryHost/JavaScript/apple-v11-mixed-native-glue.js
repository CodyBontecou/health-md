// Loaded after the pinned mixed planner, only in the isolated simulator test host.
globalThis.RN$registerCallableModule("AppleV11MixedCallable", () => {
  const planner = globalThis.HealthMdAppleV11MixedPlanHost;
  const hash = globalThis.__healthmdAppleV11MixedHash;
  const complete = globalThis.__healthmdAppleV11MixedComplete;
  const maximumMessageBytes = 4 * 1024 * 1024;

  async function execute(token, request) {
    let failedHash = false;
    let response = null;
    try {
      if (typeof request !== "string" || request.length > maximumMessageBytes) throw Error("invalid_request");
      const frames = JSON.parse(request);
      if (!Array.isArray(frames) || frames.length !== 2) throw Error("invalid_request");
      response = await planner.execute(frames[0], frames[1], hex => {
        try {
          const digest = hash(token, hex);
          if (typeof digest !== "string" || !/^[0-9a-f]{64}$/u.test(digest)) throw Error("invalid_hash");
          return digest;
        } catch {
          failedHash = true;
          throw Error("invalid_hash");
        }
      }, () => failedHash);
    } catch {
      // Native code retires the driver on undefined. Null refuses only this request.
    }
    complete(token, failedHash ? undefined : response);
  }

  return Object.freeze({execute});
});
