// Only the synthetic XCTest target includes this adapter.
globalThis.RN$registerCallableModule("ProfileOverlapCallable", function () {
  return {
    execute(token, request) {
      let response = null;
      try {
        response = globalThis.HealthMdExportProfileOverlapHost.execute(request);
      } catch {
        // The native conformance host turns a null result into a fixed rejection.
      }
      globalThis.__healthmdProfileOverlapComplete(token, response);
    },
  };
});
