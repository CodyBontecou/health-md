globalThis.RN$registerCallableModule("ComposerDraftCallable", function () {
  return {
    execute(token, request) {
      let response = null;
      try {
        response = globalThis.HealthMdAutomationComposerDraftHost.execute(request);
      } catch {
        // The test host translates null into a fixed rejection.
      }
      globalThis.__healthmdComposerDraftComplete(token, response);
    },
  };
});
