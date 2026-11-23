// Shared by the isolated conformance APK and the opt-in synthetic editor.
globalThis.HealthMdDailyShadowHost = Object.freeze({
  createControl() {
    return Object.freeze({
      execute(request, chunk) {
        try {
          if (chunk !== "") throw Error();
          const result = globalThis.HealthMdAutomationComposerDraftHost.execute(request);
          return JSON.stringify({ ok: true, result: JSON.parse(result) });
        } catch {
          const code = "automation_composer_draft_request_rejected";
          return JSON.stringify({ ok: false, error: { stage: "host", code, message: code } });
        }
      },
      cancel() {},
    });
  },
});
