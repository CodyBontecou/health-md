globalThis.RN$registerCallableModule("ArchiveEndpointAttentionCallable", function () {
  return {
    execute(token, request) {
      let response = null;
      try {
        response = globalThis.HealthMdArchiveEndpointAttentionHost.execute(request);
      } catch {
        // The native host reports a fixed rejection.
      }
      globalThis.__healthmdArchiveEndpointAttentionComplete(token, response);
    },
  };
});
