globalThis.RN$registerCallableModule("AutomationSentenceCallable", function () {
  return {
    execute(token, request) {
      let response = null;
      try {
        response = globalThis.HealthMdAutomationSentenceHost.execute(request);
      } catch {
        // The fixture host translates a malformed request into a fixed rejection.
      }
      globalThis.__healthmdAutomationSentenceComplete(token, response);
    },
  };
});
