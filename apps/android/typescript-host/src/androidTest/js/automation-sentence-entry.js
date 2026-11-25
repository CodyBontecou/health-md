globalThis.HealthMdDailyShadowHost = Object.freeze({
  createControl() {
    return Object.freeze({
      execute(request, chunk) {
        try {
          if (chunk !== "") throw Error("invalid_request");
          const result = globalThis.HealthMdAutomationSentenceHost.execute(request);
          return JSON.stringify({ ok: true, result: JSON.parse(result) });
        } catch {
          const code = "automation_sentence_request_rejected";
          return JSON.stringify({ ok: false, error: { stage: "host", code, message: code } });
        }
      },
      cancel() {},
    });
  },
});
