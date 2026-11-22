// The fixture is immutable and bundled only in the isolated instrumentation APK.
const sharedSetupSource = JSON.stringify(sharedSetupFixture.scenario.source_document);
globalThis.HealthMdDailyShadowHost = Object.freeze({
  createControl() {
    return Object.freeze({
      async execute(controlJSON, chunkBase64) {
        if (chunkBase64 !== "") throw new Error("unexpected_chunk");
        const { target, request } = JSON.parse(controlJSON);
        const result = await globalThis.HealthMdSharedSetupCandidateHost.execute(sharedSetupSource, request, target);
        return JSON.stringify({ ok: true, result });
      },
      cancel() {},
    });
  },
});
