// Synthetic fixed-operation asset. Only its owner can grant two bounded native digest exchanges.
globalThis.RN$registerCallableModule("AppleV8StepsJsonPlanCallable", function () {
  return {
    execute: function (token, requestJSON) {
      globalThis.HealthMdAppleV8StepsJsonPlanHost.execute(
        requestJSON, hex => globalThis.__healthmdAppleV8StepsJsonPlanHash(token, hex),
      ).then(
        response => globalThis.__healthmdAppleV8StepsJsonPlanComplete(token, response),
        () => globalThis.__healthmdAppleV8StepsJsonPlanComplete(token, null),
      );
    },
  };
});
