# myself.md destination

## Purpose and evidence

- **Audience and task:** Maintainers wiring an automation to myself.md Cloud, the destination that matches iOS (#931).
- **Canonical location:** This guide owns the Android side. The app API is myself.md `docs/cloud/app-api.md`. Run history is [automation-runs-v1](../../../../packages/contracts/proposals/automation-runs-v1/contract.md). Upload is [cloud-sharing-v1](../../../../packages/contracts/proposals/cloud-sharing-v1/) over the unchanged Agent Data v1 wire format.
- **Source and tests:**
  - `data/myselfmd/` holds the API, sign-in and connection store; tests are in `MyselfMdApiTest` and `MyselfMdConnectionStoreTest`.
  - `domain/automationrun/` holds the run model; `AutomationRunVectorsTest` reproduces every contract vector.
  - `data/automationrun/` holds the Room store (database v8); tests are in `RoomAutomationRunRepositoryTest` and `ExportHistoryMigrationTest`.
  - The Play purchase proof is in `play/.../MyselfClaimPurchase.kt` (`cloudPurchaseProof`).
  - `data/myselfmd/MyselfMdExportRunner.kt` sends a run and writes its record; tests are in `MyselfMdExportRunnerTest`.

## What it does

Each automation can send its days to myself.md as records.
- **Sign-in:** an in-app Custom Tabs sheet using OAuth code with PKCE S256. The client is `healthmd-phone`, the redirect is `healthmd://myself-md/oauth`, and the scope is exactly `myselfmd.connect`. `kc_idp_hint=google` opens Google first.
- **Connecting:** the 5-minute access token is exchanged and used at once for `POST /v1/connections`, then dropped. There is no refresh token and nothing token-like is stored.
- **Upload credential:** the connection returns an upload-only credential (`mup_…`) bound to this app, this device and one automation. It is kept in a Keystore-encrypted file that is excluded from backup and device transfer.
- **Recent runs:** each run writes one health-free `healthmd.automation_run` record. The automation's Recent runs list reads from these records.
- **Sending:** `ExportTarget.MYSELF_MD` runs through `MyselfMdExportRunner`, which wraps the Agent Data gateway runner with the automation's credential (`Authorization: Bearer`, `Myselfmd-Upload: scheduled|manual`). The format is fixed: one JSON record per day in compatibility mode, whatever formats the automation has selected.
- **Triggers:** scheduled runs (`ScheduledProfileExportWorker`, `scheduled`), Export now with a myself.md automation active (`manual`) and automation-app intents (`automation_app`). The app-wide legacy schedule has no automation, so it can't target myself.md and reports signed out.
- **Deleting an automation:** `ExportProfileCoordinator.delete` deletes its Recent runs, revokes its credential (`DELETE /v1/connection`, best effort) and forgets the connection. Data already in myself.md stays.
- **Shared setup:** myself.md automations are left out of shared setup bundles, because their credential is bound to this device.

## Setup and use

Release builds always use `https://myself.md`. For end-to-end tests, debug and e2e builds can point at a staging Worker with synthetic data:

```sh
./gradlew :app:assemblePlayE2e -PMYSELFMD_BASE_URL=https://<staging host>
```

Only https values without quotes or whitespace are accepted; anything else falls back to production.

## Limitations and troubleshooting

- The F-Droid build hides myself.md entirely. It has no Play purchase to prove, and sending needs the app's own paid plan (owner decision, 2026-12-22).
- The purchase proof prefers Lifetime, then Yearly, then Weekly. `StoreUnavailableException` means Play couldn't be asked, which is different from owning no plan.
- HTTP 401 on upload means signed out, and 403 `quota_exceeded` means storage full. Both stop the run without an automatic retry: the remaining days are recorded as not attempted, the scheduled worker ends without backoff, and the days stay pending for the next scheduled run after the fix. A 401 also marks the connection signed out.
- Guardian consent: for a child whose parent or guardian hasn't approved myself.md, connect and upload answer 403 with `error: consent_required`. Only that `error` value means consent; every other 403 stays storage full. The run stops like the others (outcome `consent_required`, fix `ask_guardian`, which opens `/cloud/family`), and the connection stays signed in.
- Dedupe: re-sending bytes the owner deleted on the web is accepted but not stored. Android counts any accepted receipt as sent and never calls `/v1/ingest/known`, so it needs nothing extra.
- History's Retry doesn't resend myself.md entries, because history doesn't know the automation. It explains that the days send on the automation's next run.
- The myself.md copy is English only for now (`values/myselfmd.xml`); it joins the translated set with the i18n train.

## Maintainer rationale

- The connection API client never follows redirects, so a bearer credential can't leak to another host.
- Run records are stored as their contract JSON, so fields added by later versions survive. A record that breaks a rule is dropped on read.
- Run history lives in the export-history database as its own table. Export history itself is unchanged.
