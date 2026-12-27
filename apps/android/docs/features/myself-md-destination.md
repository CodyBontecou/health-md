# Health.md Cloud destination (myself.md backend)

## Purpose and evidence

- **Name:** users see "Health.md Cloud" at `https://cloud.healthmd.app` (2026-12-25 plan). The backend, the API and the stable ids keep the myself.md name: preferences `health_md_myselfmd_connections_v1`, `ExportTarget.MYSELF_MD`, test tags `automation.output.myselfmd.*`, redirect `healthmd://myself-md/oauth`, scope `myselfmd.connect`, client `healthmd-phone`, realm `myselfmd`.
- **Audience and task:** Maintainers wiring an automation to myself.md Cloud, the destination that matches iOS (#931).
- **Canonical location:** This guide owns the Android side. The app API is myself.md `docs/cloud/app-api.md`. Run history is [automation-runs-v1](../../../../packages/contracts/proposals/automation-runs-v1/contract.md). Upload is [cloud-sharing-v1](../../../../packages/contracts/proposals/cloud-sharing-v1/) over the unchanged Agent Data v1 wire format.
- **Source and tests:**
  - `data/myselfmd/` holds the API, sign-in and connection store; tests are in `MyselfMdApiTest` and `MyselfMdConnectionStoreTest`.
  - `domain/automationrun/` holds the run model; `AutomationRunVectorsTest` reproduces every contract vector.
  - `data/automationrun/` holds the Room store (database v8); tests are in `RoomAutomationRunRepositoryTest` and `ExportHistoryMigrationTest`.
  - The Play purchase proof is in `play/.../MyselfClaimPurchase.kt` (`cloudPurchaseProof`).
  - `data/myselfmd/MyselfMdExportRunner.kt` sends a run, then queued history, and writes its record; tests are in `MyselfMdExportRunnerTest`.
  - `data/myselfmd/MyselfMdHistory.kt` is the "Also send history" date math (iOS `MyselfMdHistory`); tests are in `MyselfMdHistoryTest`.
  - `data/myselfmd/MyselfMdConnector.kt` connects and stops sending; `MyselfMdAuthorizationBroker` hands the sign-in page to the screen and takes the redirect back (`presentation/oauth/MyselfMdOAuthRedirectActivity`, Play manifest only). Tests are in `MyselfMdConnectorTest`.
  - `presentation/schedule/myselfmd/` holds the connect sheet, the Output section, Stop sending and Recent runs (iOS `GlassMyselfMdConnectSheet`, `GlassMyselfMdOutputSection`, `AutomationRecentRunsSection`).
  - `testing/MyselfMdTestServer.kt` is the e2e build's synthetic myself.md; the Argent tests are `.argent/e2e/android-myselfmd-*.yaml`.

## What it does

Each automation can send its days to myself.md as records.
- **Sign-in:** an in-app Custom Tabs sheet using OAuth code with PKCE S256. The client is `healthmd-phone`, the redirect is `healthmd://myself-md/oauth`, and the scope is exactly `myselfmd.connect`. `kc_idp_hint=google` opens Google first.
- **Connecting:** the 5-minute access token is exchanged and used at once for `POST /v1/connections`, then dropped. There is no refresh token and nothing token-like is stored.
- **Upload credential:** the connection returns an upload-only credential (`mup_…`) bound to this app, this device and one automation. It is kept in a Keystore-encrypted file that is excluded from backup and device transfer.
- **Recent runs:** each run writes one health-free `healthmd.automation_run` record. The automation's Recent runs list reads from these records.
- **Sending:** `ExportTarget.MYSELF_MD` runs through `MyselfMdExportRunner`, which wraps the Agent Data gateway runner with the automation's credential (`Authorization: Bearer`, `Myselfmd-Upload: scheduled|manual`). The format is fixed: one JSON record per day in compatibility mode, whatever formats the automation has selected.
- **Also send history:** the Output page offers None, 30 days, 1 year or Everything until the first run that can send. That run plans the range once, ending yesterday in the capture time zone. Everything starts at the first Health record (`HealthRepository.getEarliestDataDate`, across all records). The start is never earlier than the first record or a valid `backfill.earliest_date` from `GET /v1/connection`. The plan stays on the connection record (`history_from`, `history_next`) and survives signing in again. After the run's own days, history goes one day per request with `Myselfmd-Upload: backfill`, newest first. The cursor moves only once every artifact of a day is accepted. Days the run already sent, and days without Health data, only move the cursor. A stop (signed out, storage full, guardian consent) or any failure leaves that day queued for the next run. If the run's own days are refused, history waits. A run started in the app sends up to 366 history days; scheduled and automation-app runs send up to 31, to fit WorkManager's background time. History days count in the run's one Recent runs record. This matches iOS #941.
- **Triggers:** scheduled runs (`ScheduledProfileExportWorker`, `scheduled`), Export now with a myself.md automation active (`manual`) and automation-app intents (`automation_app`). The app-wide legacy schedule has no automation, so it can't target myself.md and reports signed out.
- **Deleting an automation:** `ExportProfileCoordinator.delete` deletes its Recent runs, revokes its credential (`DELETE /v1/connection`, best effort) and forgets the connection. Data already in myself.md stays.
- **Shared setup:** myself.md automations are left out of shared setup bundles, because their credential is bound to this device.

### Screens

- **Destination menu (Output):** offers "Health.md Cloud" on Play. Without a paid plan it reads "Health.md Cloud · Needs a subscription" and opens the existing paywall; the automation doesn't change.
- **Connect to Health.md Cloud:** a bottom sheet with what Health.md Cloud does with the data and "Continue with Google", which opens the sign-in page in a Custom Tab. Closing the tab, or the sheet, cancels; an automation that never connected goes back to its previous destination. Errors show in a banner; guardian consent adds "How a parent approves".
- **Output with Health.md Cloud:** Account (masked email and Connected, or Signed out · Sign in), Format "Records" (fixed), "When a day was sent before", and the note that folder and file settings don't apply. Those settings are hidden.
- **Stop sending to Health.md Cloud:** confirms, then forgets the connection on this phone and revokes it on the server. The automation goes back to the phone folder; data in Health.md Cloud stays, and the dialog links to Apps and storage. Choosing another destination for a connected automation asks the same.
- **Recent runs (automation detail):** the five newest runs with what was sent. The newest offers its fix: Sign in, Manage storage on Health.md Cloud, How a parent approves, or Run now.
- **Also send history (Output, connected):** a segmented choice with "Also sends Nov 22 – Dec 21, 2026, newest first, starting with the first run." Once planned, it is replaced by the status: "Sending history from …: N days left. …", "History from … is sent. Later runs send new days." or "There was no earlier Health data to send."
- **Sentence:** "…send yesterday's N metrics to Health.md Cloud as records."

## Setup and use

Release builds always use `https://cloud.healthmd.app` (the Health.md host of the myself.md backend), enforced three times: a release task given `-PMYSELFMD_BASE_URL` fails the build, the release variants get `MYSELFMD_BASE_URL` forced to production, and `MyselfMdService.resolveBaseUrl` ignores the configured URL when `BUILD_TYPE` is `release` (`MyselfMdApiTest`). For end-to-end tests, debug and e2e builds can point at a staging Worker with synthetic data:

```sh
./gradlew :app:assemblePlayE2e -PMYSELFMD_BASE_URL=https://<staging host>
```

Only https values without quotes or whitespace are accepted; anything else falls back to production.

Against a non-production server, debug and e2e builds connect with a test purchase (`store: test`, the app's unlock product), because staging can't verify Play purchases, and open the server's own sign-in chooser (no Google hint). Release builds always send the Play purchase.

Device QA without a server uses the e2e build's synthetic myself.md: launch with `UITEST_MYSELFMD=connected` (or `signed_out`, `storage_full`, `consent_required`, `consent_required_connect`). See [UI test mode](../testing/argent-test-mode.md).

## Limitations and troubleshooting

- The F-Droid build hides myself.md entirely. It has no Play purchase to prove, and sending needs the app's own paid plan (owner decision, 2026-12-22).
- The purchase proof prefers Lifetime, then Yearly, then Weekly. `StoreUnavailableException` means Play couldn't be asked, which is different from owning no plan.
- HTTP 401 on upload means signed out, and 403 `quota_exceeded` means storage full. Both stop the run without an automatic retry: the remaining days are recorded as not attempted, the scheduled worker ends without backoff, and the days stay pending for the next scheduled run after the fix. A 401 also marks the connection signed out.
- Progress: one bar for the run. When history may follow, the run's own days don't fill it; history days count on after them, and the run's own day that also heads the plan counts once.
- History limit: a history day older than the plan keeps (`backfill.earliest_date`, normally avoided by planning inside it) is answered 403 `error: history_limit`. Only that `error` value means it. The run stops with outcome `history_limit` (title "Older than your history limit", fix `open_apps_and_storage`: **Open Apps and storage**, never a purchase). Unlike the other stops, the day isn't sent later: every older day is past the limit too, so history ends there (`history_next` cleared, `history_from` moved to the day after). The export result offers no Retry for these days.
- Guardian consent: for a child whose parent or guardian hasn't approved myself.md, connect and upload answer 403 with `error: consent_required`. Only that `error` value means consent; every other 403 stays storage full. The run stops like the others (outcome `consent_required`, fix `ask_guardian`, which opens `/cloud/family`), and the connection stays signed in.
- Dedupe: re-sending bytes the owner deleted on the web is accepted but not stored. Android counts any accepted receipt as sent and never calls `/v1/ingest/known`, so it needs nothing extra.
- History's Retry doesn't resend myself.md entries, because history doesn't know the automation. It explains that the days send on the automation's next run.
- The copy is English only for now (`values/myselfmd.xml`, excluded from the translation check with `tools:ignore="MissingTranslation"`); it joins the translated set with the i18n train.

## Maintainer rationale

- The connection API client never follows redirects, so a bearer credential can't leak to another host.
- Run records are stored as their contract JSON, so fields added by later versions survive. A record that breaks a rule is dropped on read.
- Run history lives in the export-history database as its own table. Export history itself is unchanged.
