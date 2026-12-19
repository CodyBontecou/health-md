# Android onboarding analytics

The Google Play build sends **anonymous app milestones**. The contract (endpoint, payload, milestone table,
consent, once-per-install, delivery, where it is off, store disclosures) is
[`docs/analytics/app-milestones.md`](../../../docs/analytics/app-milestones.md). This page only maps it to the
Android code.

## Android implementation

- Shared code reports through `domain/milestones/AppMilestones` with labels from
  `presentation/milestones/MilestoneLabels` (onboarding, the full paywall and the first successful manual export).
- Google Play (`src/play/java/com/healthmd/milestones/`): `PlayAppMilestones` keeps the consent choice, the region
  rule, the once-per-install set and the pending queue (at most 50 pairs) in `shared_prefs/app_milestones.xml`,
  excluded from cloud backup and device transfer (`src/play/res/xml/`). It posts with the app's OkHttp client;
  there is no WorkManager job. `PlayDistributionRuntime` starts it at launch (send what is left, register the
  background flush); onboarding flushes on every step change.
- Consent UI: `src/play/java/com/healthmd/distribution/DistributionMilestones.kt` (Welcome notice or Allow /
  No thanks prompt; App & support › Privacy › "Share anonymous setup counts"). Strings are in
  `src/play/res/values*/app_milestones.xml`.
- F-Droid binds `AppMilestones.None` and stub composables: no recorder, state, strings or endpoint are compiled in.
- Debug, e2e and test-mode builds log each batch under the logcat tag `AppMilestones` instead of posting.
  Test-mode keys `UITEST_MILESTONES_REGION` and `UITEST_MILESTONES_RESET` are in
  [argent-test-mode.md](testing/argent-test-mode.md).

## Google Play Data safety

Per the contract: **App activity › App interactions**, *collected*, *not shared*, *optional* (users can turn it
off), purpose **Analytics**, encrypted in transit. No identifiers, health data or device IDs are collected by this
feature. The F-Droid build collects nothing.

## Retired implementation

The earlier first-party client (install UUID, event stream, WorkManager uploader to the `costream` workers.dev
endpoint, `onboarding_analytics` DataStore) was removed in November 2026. `PlayDistributionRuntime` still deletes
its leftover DataStore file and cancels its old work. See git history for the former event allowlist.
