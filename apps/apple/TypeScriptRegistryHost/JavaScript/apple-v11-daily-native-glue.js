// This fixed callable is packaged only in the isolated RN conformance test bundle.
globalThis.RN$registerCallableModule("AppleV11DailyCallable", function () {
  const planner = globalThis.HealthMdAppleV11DailyJsonPlanHost;
  const hash = globalThis.__healthmdAppleV11DailyHash;
  const complete = globalThis.__healthmdAppleV11DailyComplete;
  // The lossless parser can take multiple Promise turns per byte of a bounded daily request.
  const maximumTurns = 1_048_576;

  async function execute(token, request) {
    let settled = false;
    let result = null;
    let driverFailed = false;
    planner.execute(request).then(
      response => { result = response; settled = true; },
      () => { settled = true; },
    );

    // The other runtime's owner polls the same tokenized offers. RN supplies its
    // native digest synchronously and gives the planner a microtask to resume.
    try {
      for (let turn = 0; turn < maximumTurns; turn++) {
        await Promise.resolve();
        if (settled) {
          complete(token, driverFailed ? undefined : result);
          return;
        }
        const offer = planner.takeHashRequest();
        if (offer === null) continue;
        const digest = hash(token, offer.hex);
        if (digest === null) driverFailed = true;
        if (!planner.finishHash(offer.token, digest ?? "")) break;
      }
    } catch {
      // The native owner retires this runtime before the next request.
    }
    // Undefined retires the runtime on a driver failure. Null is a refused request.
    complete(token, undefined);
  }

  return Object.freeze({execute});
});
