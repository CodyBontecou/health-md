# Google Play Store deployment

Health.md currently publishes the Android phone app only. The Wear OS companion is deferred to the planned `1.10.0` qualification cycle and is not included in the `3.5.0` Play upload or production promotion. See `release-scope.json`.

## Protected release environment

Repository administrators—not local release operators—maintain the `google-play` GitHub environment:

1. Restrict both `google-play` and `google-play-qa` to annotated tags matching `android/v*`. A narrowly scoped `android/recovery/*` tag rule may be added only for a retained, main-reachable workflow-infrastructure recovery.
2. In `google-play`, configure `GOOGLE_PLAY_WORKLOAD_IDENTITY_PROVIDER` with the fully qualified provider resource and `GOOGLE_PLAY_SERVICE_ACCOUNT` with the app-scoped publisher identity.
3. In `google-play-qa`, store the registered upload-signing values: `ANDROID_RELEASE_KEYSTORE_BASE64`, `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS`, and `RELEASE_KEY_PASSWORD`. The current certificate SHA-1 is `80:5F:26:EA:FD:9E:D5:C3:7F:C7:2A:65:63:6C:FF:A4:D1:01:81:2F`.
4. Configure the Google provider to accept only this GitHub repository, the `google-play` environment subject, and `refs/tags/android/*`; grant its principal only `roles/iam.workloadIdentityUser` on the publisher service account.
5. Keep the service account app-scoped in Play Console and grant only the permissions required to upload bundles, update the reviewed English listing, manage testing/production releases, and submit changes for review.
6. Never copy a Play mutation credential or upload keystore onto a developer workstation. The signed AAB, never the private key, crosses from the signing job to the mutation job through an exact-digest GitHub artifact.

The Android Publisher OAuth scope is broad. Short-lived GitHub OIDC exchange, app-level Play Console grants, the tag-restricted GitHub environment, and exact-source workflow checks provide the practical boundary. The canonical workflows do not consume a long-lived Google service-account JSON key.

## Optional local read-only inspection

A separate app-level read-only service account may be stored outside the repository for diagnostic scripts. It must not have upload, track, review, metadata, pricing, or production permissions. Do not place a QA or production mutation key on a developer workstation.

## Authored Play metadata

Canonical metadata lives under `play-console/`. `play-console/locales.json` determines which locales are reviewed and publishable. All 32 configured locales are reviewed listing locales; `en-US` remains the default and release-note locale.

### In-app product pricing (manual, Play Console)

In-app product prices are managed in Play Console, not in this repository — the
release service accounts intentionally hold no pricing permission. The
`health_md_premium_lifetime` one-time price is USD 49.99, matching the iOS
individual lifetime unlock (both lowered on 2026-11-30). Weekly is USD 2.99
and Yearly USD 29.99. See the
[paid-access rollout](../apple/docs/experiments/subscription-pricing-rollout.md#current-us-prices-2026-11-30).
To change it, update the Play listing manually in Play Console under Monetize → Products → In-app
products, and update the documented price in
`app/src/play/java/com/healthmd/data/billing/BillingRepositoryImpl.kt`.

Completed 2026-09-17: `health_md_premium_lifetime` raised from USD 9.99 to
USD 19.99 in Play Console, matching the iOS individual lifetime price at the time.

Validate it locally with:

```bash
cd apps/android
./scripts/validate-play-listing.sh
```

The reviewed full description must describe only capabilities present in the phone artifact. It must not advertise the deferred Wear OS companion.

## Version management

Every upload requires a phone `versionCode` higher than every phone build previously uploaded to Play. Update `versionCode` and `versionName` in `app/build.gradle.kts`, then update `release-scope.json`, release notes, and readiness tests in the same commit. Do not rely on an uncommitted CI-time increment.

The deferred `:wear` module retains its independent 1,000,000+ code range, but its code is neither validated as part of phone release identity nor uploaded by the current release workflows.

## Canonical workflow behavior

`.github/workflows/android-release.yml`:

- accepts only an annotated `android/v<version>` tag whose peeled commit is reachable from `origin/main`;
- re-runs the complete Android CI workflow for that exact commit;
- verifies `release-scope.json` declares phone release and deferred Wear scope;
- materializes signing inputs only under `$RUNNER_TEMP` in `google-play-qa` and rejects a certificate other than the registered Play upload key;
- builds and inspects only `app-play-release.aab`, then deletes the private-key material;
- transfers only the signed AAB into `google-play`, re-verifies its exact digest and signer, and retains a tag/SHA/run-attempt/AAB-digest-bound intent before requesting a short-lived Workload Identity token;
- uploads the phone AAB and exact release notes to `internal` in one validated Play edit;
- issues the non-idempotent commit once and reconciles exact track state if the response is lost.

`.github/workflows/android-promote-production.yml`:

- must be dispatched from the exact annotated release tag;
- verifies the requested version/code against that immutable source and `release-scope.json`;
- retains a pre-mutation intent before materializing the Play credential;
- requires the exact code on `internal` and rejects a newer production code;
- applies the reviewed English listing (skipped when Play already has it; stops if Play holds text that is in neither the repo nor the previous release, see `scripts/play-listing-guard.py`), promotes only that phone artifact to `production`, and submits the single validated edit for review;
- verifies an accepted review lifecycle and retains an attempt-qualified receipt.

No current workflow uploads `:wear`, writes `wear:internal`/`wear:production`, or requires physical-watch evidence. Dormant Wear workflows must remain unused until a future source change explicitly restores Wear publication and its independent evidence gates.

## Release commands

Operators use Git and GitHub Actions, not local Play mutation tools:

1. Push a clean, qualified release commit to `main`.
2. Create and push annotated tag `android/v<version>`.
3. Monitor `Android Release` through the Internal Testing upload receipt.
4. Dispatch `Android Promote production` from the same tag with the exact phone version and code.
5. Confirm the workflow-reported Google Play lifecycle is in review, approved, or published.

See [the command-line operator runbook](PLAY_STORE_COMMANDS.md#command-line-operator-runbook) for exact `gh` commands, existing-build selection, and publication verification. With managed publishing enabled, an approved build still needs the [final Console publishing action](PLAY_STORE_COMMANDS.md#approved-build-final-managed-publishing-action); promotion workflow success alone does not mean it is live. `PLAY_CONSOLE_BROWSER_PROMPT.md` remains the separate read-only audit procedure.

## Troubleshooting

### Workload Identity or service account not authorized

Verify the protected environment's provider/service-account variables, the provider's repository/environment/tag condition, and its `roles/iam.workloadIdentityUser` binding. In Play Console, verify the service account has app-level permission to view the app, upload bundles, release to testing tracks and production, update the store presence, and submit changes for review. Baseline track-read and empty-edit access does not prove bundle-upload authority. Also verify the `google-play-qa` keystore matches the registered upload certificate; a substitute or stale key is rejected before Play mutation. Do not create or copy a JSON mutation key locally. The uploader reports bounded authentication, exact-track, edit-creation, and bundle-upload failures without printing access tokens.

### Invalid version code

Confirm the committed phone code is higher than every prior Play upload and matches `release-scope.json`.

### Invalid localization

Run `./scripts/validate-play-listing.sh`; only reviewed locales are publication inputs.

### Release not submitted

Inspect the production workflow's lifecycle query and receipt. Success requires `IN_REVIEW`, `APPROVED_NOT_PUBLISHED`, or `PUBLISHED`; a merely uploaded or not-sent release is not a successful submission.
