// The fixture is immutable and bundled only in the isolated instrumentation APK.
const sharedSetupDocument = sharedSetupFixture.scenario.source_document;
const sharedSetupSource = JSON.stringify(sharedSetupDocument);
const unicodeCollisionSource = JSON.stringify({
  ...sharedSetupDocument,
  profiles: sharedSetupDocument.profiles.map((profile) => ({
    ...profile,
    name: { "profile-001": "STRASSE", "profile-003": "Cafe\u0301" }[profile.bundle_id] ?? profile.name,
  })),
});
const [scheduledProfile, ...otherProfiles] = sharedSetupDocument.profiles;
const unsupportedScheduleSource = JSON.stringify({
  ...sharedSetupDocument,
  profiles: [
    scheduledProfile,
    ...otherProfiles.map((profile) => ({
      ...profile,
      schedule: scheduledProfile.schedule,
      platform_extensions: {
        ...profile.platform_extensions,
        apple: { ...profile.platform_extensions.apple, schedule: scheduledProfile.platform_extensions.apple.schedule },
      },
    })),
  ],
});
globalThis.HealthMdDailyShadowHost = Object.freeze({
  createControl(ports) {
    const observer = globalThis.HealthMdSharedSetupCandidateHost.createPreviewObservation(ports.yieldToHost);
    return Object.freeze({
      async execute(controlJSON, chunkBase64) {
        const control = JSON.parse(controlJSON);
        if (control.operation === "preview") {
          return JSON.stringify({ ok: true, result: await observer.exchange(control, chunkBase64) });
        }
        const { target, request, unsupportedScheduleVariant, unicodeCollisionVariant } = control;
        const host = globalThis.HealthMdSharedSetupCandidateHost;
        if (unicodeCollisionVariant === true) {
          if (request !== undefined || unsupportedScheduleVariant === true) throw new Error("invalid_variant");
          const result = await host.executeChunk(unicodeCollisionSource, chunkBase64, target);
          return JSON.stringify({ ok: true, result });
        }
        if (chunkBase64 !== "") throw new Error("unexpected_chunk");
        const source = unsupportedScheduleVariant === true ? unsupportedScheduleSource : sharedSetupSource;
        const requestJSON = typeof request === "string" ? request : JSON.stringify(request);
        const result = await host.execute(source, requestJSON, target);
        return JSON.stringify({ ok: true, result });
      },
      cancel() { observer.cancel(); },
    });
  },
});
