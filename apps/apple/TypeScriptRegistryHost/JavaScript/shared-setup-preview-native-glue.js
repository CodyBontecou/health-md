// Only the synthetic XCTest target includes this adapter.
globalThis.RN$registerCallableModule("SharedSetupPreviewCallable", function () {
  const observer = globalThis.HealthMdSharedSetupPreviewHost.createControl({ yieldToHost: async () => {} });
  return {
    async execute(token, requestJSON) {
      let response = null;
      try {
        const {chunk = "", ...control} = JSON.parse(requestJSON);
        if (typeof chunk !== "string") throw Error("invalid_request");
        response = await observer.execute(JSON.stringify(control), chunk);
      } catch {
        observer.cancel();
      }
      globalThis.__healthmdSharedSetupPreviewComplete(token, response);
    },
  };
});
