# UI test mode for Argent and adb

Android counterpart of the Apple launch-argument test mode (`apps/apple/HealthMd/Shared/TestMode.swift`). It opens the app in a fixed, synthetic state so an automation tool such as Argent can walk a journey without reading or changing a person's real health data.

Running it on an emulator or device is QA and follows the root [verification policy](../../../../AGENTS.md#verification-policy).

## Isolation

- Only the `e2e` build type honors test mode (`BuildConfig.TEST_MODE_AVAILABLE`). Debug and release builds ignore the extras.
- The e2e app installs as `com.healthmd.android.e2e`, next to the debug or release app, with its own settings, folders and Health Connect grants.
- While test mode is active, `HealthConnectManager` never calls Health Connect. It reports the scenario's permission state and returns `TestModeHealthFixtures` (synthetic, date-stable values for the last 30 days). Raw-record export and incremental changes report Health Connect as unavailable.
- `MainActivity.onResume` skips scheduler, widget and distribution reconciliation, so a test launch arms no alarms.

## Launch

Argent's `launch-app` passes launch arguments only on Apple targets. On Android, start the activity with `adb` and then drive it with Argent as usual:

```bash
./gradlew :app:installPlayE2e          # with ANDROID_SERIAL set
adb shell pm clear com.healthmd.android.e2e   # optional: fresh install state
adb shell am start -S -n com.healthmd.android.e2e/com.healthmd.presentation.MainActivity \
  --ez uitesting true \
  --es UITEST_SHOW_ONBOARDING true \
  --es UITEST_HEALTH_AUTHORIZED true
```

`-S` restarts the process. Test mode activates on the first launch intent that carries `uitesting` and stays active until the process ends, so a later `launch-app` that only brings the app forward keeps the scenario. Values may be strings (`--es`) or primitives (`--ez`, `--ei`); `true/false`, `1/0` and `yes/no` are accepted.

A launch without the `uitesting` extra (Argent's `launch:` on Android, or tapping the launcher icon) opens the same synthetic mode (health authorized, purchase unlocked, onboarding completed, synthetic folder "QA Notes") only when the e2e app is brand new (onboarding not completed) or already holds that synthetic folder. An e2e app with real state, such as a real folder, keeps running outside test mode with real alarms, so tests like `android-scheduled-automation-fired` (a manual test in `.argent/manual/`) are unaffected. Passing `uitesting` explicitly, true or false, always wins.

## Scenario keys

| Key | Default | Effect |
| --- | --- | --- |
| `UITEST_HEALTH_AUTHORIZED` | `false` | Health Connect reports granted permissions and serves synthetic days. When false, it reports no access and empty days. |
| `UITEST_HEALTH_PARTIAL` | `false` | Grants only steps and heart rate: exports still run and serve synthetic days, and Settings › Health Connect reads "Partly allowed". Android only; HealthKit hides read grants, so Apple has no equivalent. |
| `UITEST_SHOW_ONBOARDING` | `false` | Starts in first-run onboarding. |
| `UITEST_HAS_COMPLETED_ONBOARDING` | `true` | `false` also starts in onboarding (Apple parity). |
| `UITEST_PURCHASE_UNLOCKED` | unchanged | Seeds the purchase flag and the debug entitlement override. |
| `UITEST_FREE_EXPORTS_USED` | unchanged | Seeds the free-export counter (clamped to the free limit). |
| `UITEST_STATIC_PURCHASE_PRICES` | `false` | Shows fixed paywall prices, the same as the `staticPurchasePrices` extra. |
| `UITEST_TRIAL_INELIGIBLE` | `false` | With static prices: the weekly and yearly plans come without the 7-day trial, as Play returns them for an account that already had a subscription in this app. |
| `UITEST_MILESTONES_REGION` | fetched | Play only. Forces the [app milestones](../../../../docs/analytics/app-milestones.md) region rule, `opt-in` (Welcome shows Allow / No thanks) or `opt-out` (Welcome shows the one-line notice), instead of asking healthmd.app. |
| `UITEST_MILESTONES_RESET` | `false` | Play only. Clears the milestone sharing choice, once-per-install set and queue, so the Welcome prompt shows again. |
| `UITEST_ARCHIVE_DAY_FIXTURE` | none (`health-viz` on a plain launch without extras) | `markdown`, `health-viz` or `bases`. With the synthetic export folder, seeds yesterday and today as exported and serves a synthetic Markdown day file (`ArchiveDayFixture`) to the Archive and day page, so the Obsidian tab can be opened without the system picker. `bases` also selects the Obsidian Bases format. |
| `UITEST_MYSELFMD` | none | Play only. A synthetic myself.md answered on the device (`MyselfMdTestServer`): `connected`, `signed_out`, `storage_full`, `consent_required` (uploads answer with that stop), `history_limit` (history uploads, `Myselfmd-Upload: backfill`, are refused as older than the plan keeps; the run's own days go through) or `consent_required_connect` (connecting is refused for guardian consent). Sign-in skips the browser and connecting needs no purchase; no myself.md request leaves the device. `staging` answers nothing locally, so a build made with `-PMYSELFMD_BASE_URL=<staging>` talks to that server with its real sign-in page. |

App milestones never reach production from the e2e app: each batch is logged under the logcat tag `AppMilestones` (`adb logcat -s AppMilestones`) instead of being posted.

The seeded values are written once per test process, before the first screen resolves. Later changes, such as finishing onboarding or using the free export, persist normally inside the e2e app.

## Clinic daily connection

Only the `e2e` build turns clinic access on (`CLINIC_ACCESS_ENABLED`, the invitation-link
activity alias and the managed clinic profile). It talks to a synthetic licensing service
(`src/e2e/.../SyntheticClinicEnvironment.kt`) that signs grants and policies with a test-only key
for the fictional "Example Clinic" (`https://intake.clinic.example/healthmd`). Release, Play and
F-Droid builds have no binding for it and never trust its key. No network is used.

Invitation codes pick the scenario by prefix, padded with `0` to 40 characters
(`SyntheticClinicCodes`): `e2eeditable_` (patient may change, refresh requests allowed),
`e2elocked_` (fixed by the clinic, no refresh requests), `e2eused_`, `e2eexpired_`,
`e2eunreachable_` (preview fails: offline), `e2eoffline_` (preview works, redeem fails: almost
connected), `e2enopolicy_` (a v1 clinic without a policy: refresh requests stay tap-to-send) and
`e2ereturn_` (editable, with a `returnURL` to `https://portal.clinic.example/patients`). Open them like a real link:
`healthmd://clinic/join?code=<code>`.

`healthmd-qa://clinic?op=…` (`ClinicQaActivity`) drives what a link cannot:

| op | Effect |
|----|--------|
| `reset` | Leaves any clinic as Disconnect does, clears the ended notice and the QA switches. |
| `seed&state=editable\|locked\|return\|v1\|sharing-off\|pending\|ended` | Reset, then the real join path with a synthetic code. `ended` then has refresh denied, as when a clinic ends access (14-day grace period starts). |
| `network&mode=offline\|online\|deny` | The licensing service is unreachable, reachable, or denies refresh. |
| `export&result=ok\|fail` | The next clinic sends succeed or fail. A send only writes a history entry; no health data leaves. |
| `ring` | The clinic's refresh request arrives, as an FCM message would. |
| `tap` | The patient taps the request notification. |
| `locale&tag=pt-BR\|system` | The app language (Android 13+ per-app locale). |
| `purchase&unlocked=true\|false` | The personal plan. Locked shows the clinic-sponsored plan card in Settings. |

Health Connect is never asked in test mode: the permission step continues as if granted.

## Not covered yet

- Writing to other folders: only the synthetic "QA Notes" folder is writable. In the `e2e` build it is served by `QaNotesDocumentsProvider` (authority `com.healthmd.testmode`, files under the app's own `files/qa-notes`), so a test can export to it without the system picker and browse the result in the Files app (`android-format-folders-export`). Any other folder needs the system picker. Day files for the Archive come from `UITEST_ARCHIVE_DAY_FIXTURE`.
- Apple keys without an Android equivalent here: schedule, release notes, sync state, feedback scenarios, export-result simulation and profile duplication.
- Background work started before the first activity launch (for example a scheduled export in a fresh process) runs outside test mode.
