// Shared by the isolated conformance APK and the opt-in synthetic editor.
globalThis.HealthMdDailyShadowHost = Object.freeze({
  createControl() {
    return Object.freeze({
      execute(request, chunk) {
        try {
          const result = globalThis.HealthMdAutomationComposerDraftHost.execute(request, chunk);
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
