# iOS UI tests

The iOS UI test target uses the `HealthMd-UITests-iOS` scheme and launches the app with `--uitesting`. Run commands from `apps/apple` only after obtaining the current task's explicit simulator/UI-QA authorization under the root [verification policy](../../../../AGENTS.md#verification-policy).

UI tests use synthetic launch state, not simulator Health data or production purchases.

## Choose an existing recipe

| Work | Reference |
| --- | --- |
| Deterministic launch environment and accessibility IDs | [`UITestLaunchHelper.swift`](../../HealthMdUITests/UITestLaunchHelper.swift) |
| Onboarding, first automation, and shared setup | [`OnboardingJourneyUITests.swift`](../../HealthMdUITests/OnboardingJourneyUITests.swift) |
| Export quota, setup availability, foregrounding, and paid access | [`PaywallJourneyUITests.swift`](../../HealthMdUITests/PaywallJourneyUITests.swift) |
| Export preview, result, and cancellation | [`ExportJourneyUITests.swift`](../../HealthMdUITests/ExportJourneyUITests.swift) |
| App Store board captures (iPhone, iPad) and slide composition | [`AppStoreScreenshotUITests.swift`](../../HealthMdUITests/AppStoreScreenshotUITests.swift), [screenshot runbook](../../screenshots/macos/README.md) |
| Launch-state reset | `configureTestMode()` in [`HealthMdApp.swift`](../../HealthMd/iOS/HealthMdApp.swift) |
| Broader test/coverage gates | [CI quality gates](CI-QUALITY-GATES.md) |

## Configure repeatable state

Use `UITestLaunchHelper.configuredApp(...)` rather than constructing launch flags in each test.
The helper sets `--uitesting` and explicit scenario values. The app's `configureTestMode()`
resets persisted onboarding/profile state at launch; an installed app is reused between methods.
For a new UserDefaults-backed feature, establish/reset its requested state there as well.
Test both alone and after another journey to expose inherited-state failures.

First-run setup is available with `purchaseUnlocked: false` and zero usage. The
Ready action opens the automation creator and its composer. Set `freeExportsUsed: 1`
to check that requesting another export presents the paywall while the app remains
reachable. `PaywallJourneyUITests/testPaywallShown_whenQuotaExhausted` retains its
CI selector and checks this action-level gate.
Legacy analytics transport arguments do not enable collection in the current candidate.

Anonymous [app milestones](../../../../docs/analytics/app-milestones.md) never reach production
from a Debug or `--uitesting` launch: the batch is logged (`os.Logger`, subsystem
`com.codybontecou.healthmd`, category `AppMilestones`) instead. A UI-test launch never asks
healthmd.app for the region, so Welcome shows no sharing notice or prompt unless the test sets
`UITEST_ANALYTICS_REGION` (`-UITEST_ANALYTICS_REGION opt-out` for the on-by-default notice,
`opt-in` for the Allow / No thanks prompt). UI-test launches keep the consent choice and
milestone queue in memory, so every launch starts undecided; other launches store them in
`Application Support/AppMilestones/state.json` (excluded from backups).

Export preview tests can use deterministic HealthKit-like fixtures:

```swift
let app = UITestLaunchHelper.configuredApp(
    healthAuthorized: true,
    vaultSelected: true,
    purchaseUnlocked: true,
    useHealthKitExportPreviewFixtures: true
)
```

This sets `UITEST_HEALTHKIT_EXPORT_PREVIEW_FIXTURES=true`. In Debug UI-test mode,
`ExportPreviewView` uses `UITestHealthKitFixtures.exportPreviewHealthData(...)` instead of
reading simulator Health data.

## Run a focused journey

Choose an available simulator through Argent `list-devices`. Use an unused result
bundle path for each run so earlier failure evidence remains available.

```bash
mkdir -p build/ui-tests
xcodebuild test \
  -project HealthMd.xcodeproj \
  -scheme HealthMd-UITests-iOS \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -resultBundlePath build/ui-tests/onboarding.xcresult \
  -only-testing:HealthMdUITests/PaywallJourneyUITests/testFreshInstallCanBeginSetupWithoutAccess
```

For the preview fixture recipe, select
`HealthMdUITests/ExportJourneyUITests/testExportPreview_rendersHealthKitFixtureValues` instead.
Run the surrounding journey class next, then the affected broader suite.

## Inspect failures before changing presentation

1. Export the screenshots and accessibility attachments:

   ```bash
   xcrun xcresulttool export attachments \
     --path build/ui-tests/onboarding.xcresult \
     --output-path build/ui-tests/onboarding-attachments \
     --only-failures
   ```

2. Inspect the screenshot, hierarchy, and attachment manifest. Distinguish a missing sheet
   from a query that matches multiple elements or the wrong accessibility container.
3. Wait on a stable content anchor, such as `UITestLaunchHelper.Paywall.title`, rather than
   treating `paywall.view` as proof of presentation. The latter has been ambiguous in this hierarchy.
4. Use the existing swipe-down dismissal and coordinate fallback in the paywall journey tests
   when the small dismiss control is not reliably exposed. Assert the destination after dismissal.
5. Recheck explicit launch state before diagnosing routing races. Rerun the test twice and
   alongside another journey; a lone pass does not establish state isolation.

Attachments must come from synthetic scenarios. Keep real health values, credentials, and user
vault content out of test logs and reports. Local session plans belong in ignored `.pi/` state;
they are not the testing runbook or fresh-checkout prerequisites.

## Pull-request UI coverage

Apple CI runs 14 selected phone cases in two batches (9 + 5) from one qualified generic simulator build. The protected-profile creation journey was removed at the owner's request after its “New profile” hittability assertion failed in hosted CI; earlier runs had passed. Remaining UI assertions, warning gates and timeout allowances are unchanged.

Protected-profile creation and its toast-to-setting route require manual QA: enable “Prevent Accidental Changes,” open Settings → Export Profiles, and tap the New profile (+) action. Confirm that the profile editor does not open, a protection toast appears, and tapping the toast opens the enabled “Prevent Accidental Changes” setting.
