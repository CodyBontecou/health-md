// The fixture is immutable and bundled only in the isolated instrumentation APK.
const sharedSetupDocument = sharedSetupFixture.scenario.source_document;
const sharedSetupSource = JSON.stringify(sharedSetupDocument);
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
  createControl() {
    return Object.freeze({
      async execute(controlJSON, chunkBase64) {
        if (chunkBase64 !== "") throw new Error("unexpected_chunk");
        const { target, request, unsupportedScheduleVariant } = JSON.parse(controlJSON);
        const source = unsupportedScheduleVariant === true ? unsupportedScheduleSource : sharedSetupSource;
        const result = await globalThis.HealthMdSharedSetupCandidateHost.execute(source, request, target);
        return JSON.stringify({ ok: true, result });
      },
      cancel() {},
    });
  },
});
