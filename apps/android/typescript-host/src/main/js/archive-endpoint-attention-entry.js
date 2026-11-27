globalThis.HealthMdDailyShadowHost = Object.freeze({
  createControl() {
    return Object.freeze({
      execute(request, chunk) {
        try {
          if (chunk !== "") throw Error();
          const result = globalThis.HealthMdArchiveEndpointAttentionHost.execute(request);
          return JSON.stringify({ ok: true, result: JSON.parse(result) });
        } catch {
          const code = "archive_endpoint_attention_request_rejected";
          return JSON.stringify({ ok: false, error: { stage: "host", code, message: code } });
        }
      },
      cancel() {},
    });
  },
});
