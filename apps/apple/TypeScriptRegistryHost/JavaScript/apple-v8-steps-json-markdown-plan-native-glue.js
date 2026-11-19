// Synthetic RN callable. The exact shared artifact-plan bundle grants at most four native hashes.
globalThis.RN$registerCallableModule("AppleV8StepsJsonMarkdownPlanCallable", function () {
  const host = globalThis.HealthMdAppleV8StepsJsonMarkdownPlanHost;
  const hash = globalThis.__healthmdAppleV8StepsJsonMarkdownPlanHash;
  const complete = globalThis.__healthmdAppleV8StepsJsonMarkdownPlanComplete;
  const maximumTurns = 65_536;
  let active = false;

  async function drive(token, requestJSON) {
    let settled = false;
    let response = null;
    let exchanges = 0;
    host.execute(requestJSON).then(
      result => { response = result; settled = true; },
      () => { settled = true; },
    );
    for (let turn = 0; turn < maximumTurns; turn++) {
      await Promise.resolve();
      const hex = host.takeHashRequest();
      if (hex !== null) {
        if (settled || exchanges === 4) return undefined;
        exchanges++;
        host.finishHash(hash(token, hex));
      }
      if (settled) return response === null || exchanges === 4 ? response : undefined;
    }
    // Undefined is the mixed-only runtime-failure signal. Native invalidates this epoch.
    return undefined;
  }

  return {
    execute: async function (token, requestJSON) {
      if (active) {
        complete(token, null);
        return;
      }
      active = true;
      let response;
      try {
        response = await drive(token, requestJSON);
      } catch {
        // A glue or authority fault is distinct from a bounded operation refusal.
      } finally {
        active = false;
      }
      complete(token, response);
    },
  };
});
