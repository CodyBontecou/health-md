// Bind the test-only bundle to the existing restricted runtime and response envelope.
globalThis.HealthMdDailyShadowHost = Object.freeze({
  createControl() {
    return Object.freeze({
      execute(request, chunk) {
        try {
          if (chunk !== "") throw Error();
          const result = globalThis.HealthMdExportProfileOverlapHost.execute(request);
          return JSON.stringify({ ok: true, result: JSON.parse(result) });
        } catch {
          const code = "profile_overlap_request_rejected";
          return JSON.stringify({ ok: false, error: { stage: "host", code, message: code } });
        }
      },
      cancel() {},
    });
  },
});
