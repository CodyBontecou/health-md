# GitHub Actions CI and release pipeline

## Required pull-request gate

Require **`CI / CI`** after this change lands. The previous seven component contexts
must be removed from branch protection in the same rollout; they no longer run as
separate PR workflows. Branch protection is external configuration and is not changed
by this patch. Keep the existing requirements until the replacement workflow is
available, then switch them together to avoid pending checks or an unprotected gap.

`.github/workflows/ci.yml` uses one Linux runner and runs six portable regression groups
concurrently on every PR and main/testing push. Every group must pass from current,
clean source within 90 seconds, and the complete workflow must fit 300 seconds including
queue, checkout, toolchain setup, dependencies, caches and reporting. The final gate
runs in the same job, avoiding another runner assignment and artifact transfers.

`CI` runs on every pull request with no `paths:` filter, so as the only required
check it always reports. It covers contracts, the shared Rust core, the CLI operations
crate, Practice, Wake and the Obsidian consumer. It does not compile or test the native
Apple (iOS, macOS, watchOS) or Android apps, and it does not build the website; those
run in `nightly.yml` (nightly on main and on demand, reported to a `ci-nightly` issue,
never a merge gate) and in the isobot runner's own pre-PR checks.

Dependabot (`.github/dependabot.yml`) opens weekly PRs for GitHub Actions, npm, Gradle
and Cargo, with minor and patch updates grouped per ecosystem and directory.

See [the retained test strategy](../../docs/qa/two-minute-ci.md) for exact coverage,
retired native/browser/build surfaces, local commands and timing evidence. No retired
regression matrix is moved to nightly or hidden in release qualification. Compatibility
wrappers preserve `release_sha` and `full_qualification` interfaces while invoking this
same portable gate. Store signing/packaging and release identity checks remain intact.

Checkout is shallow and blob-filtered, omitting binary media. Cargo workspaces and npm
components remain isolated. Cached compilation never supplies a passed test result.
Explicit cache saving occurs before the final timing gate; no cache post-action runs
later. Hosted completion timestamps, not local runtime alone, establish success.

## Android SDK setup

Every Android workflow explicitly passes `packages: platform-tools` to the pinned `setup-android` action. Its default, `tools platform-tools`, requests the removed legacy `tools` package and fails before Gradle runs. The action still installs command-line tools and accepts SDK licenses; each job installs its NDK, build tools, and emulator images separately as needed. `apps/android/scripts/tests/test_android_workflow_action_pins.py` guards this override as well as action pins.

## Android release trigger

Android `1.9.3` is a phone-only Google Play release. `apps/android/release-scope.json` records the active artifact and explicitly defers Wear OS publication. The phone build does not advertise a Wear capability, start Wear synchronization, or expose Wear settings.

`.github/workflows/android-release.yml` builds from an annotated `android/v<version>` tag. The tag must peel to a commit reachable from `origin/main`; its version must match `app/build.gradle.kts` and `release-scope.json`. The workflow runs the portable CI gate against that exact SHA. A `google-play-qa` job reconstructs signing material only under `$RUNNER_TEMP`, requires the registered Play upload certificate, builds and inspects the phone AAB, removes the private key, and retains the signed artifact. A separate `google-play` job downloads that exact digest, re-verifies its signer and source identity, retains a SHA/tag/run-attempt/AAB-digest-bound intent, and only then requests a short-lived Play token and uploads to `internal`. A lost commit response is reconciled against the exact track instead of retrying the non-idempotent commit.

After Internal Testing succeeds, dispatch `.github/workflows/android-promote-production.yml` **from the exact annotated release tag** with the semantic version and phone version code. It requires the same tag/main/version bindings, retains a pre-mutation intent, verifies that the exact code is active on `internal` and that production has no newer code, applies the reviewed English listing while promoting that artifact to `production` (only when the repo changed it since the previous release; if Play holds text from neither, such as an isobot ASO edit whose sync PR hasn't merged, `apps/android/scripts/play-listing-guard.py` stops the promotion instead of overwriting it), and submits the single edit for review. Success requires Google Play to report `IN_REVIEW`, `APPROVED_NOT_PUBLISHED`, or `PUBLISHED`. The workflow retains an attempt-qualified production receipt.

Both mutation workflows use the tag-restricted `google-play` environment and exchange GitHub's job-scoped OIDC assertion for a short-lived Google access token. No long-lived Google service-account key is materialized. Configure these protected `google-play` environment variables:

| Variable | Used for |
| --- | --- |
| `GOOGLE_PLAY_WORKLOAD_IDENTITY_PROVIDER` | Fully qualified Google Workload Identity provider resource |
| `GOOGLE_PLAY_SERVICE_ACCOUNT` | App-scoped Play publisher service account impersonated by the provider |

The separately tag-restricted `google-play-qa` environment contains the upload-signing secrets used only by the release build job. The Play-mutation job cannot read them:

| `google-play-qa` secret | Used for |
| --- | --- |
| `ANDROID_RELEASE_KEYSTORE_BASE64` | Existing Play upload keystore |
| `RELEASE_STORE_PASSWORD` | Upload-keystore password |
| `RELEASE_KEY_ALIAS` | Upload-key alias |
| `RELEASE_KEY_PASSWORD` | Upload-key password |

The normal execution ref is the exact `android/v<version>` release tag. If an already-created immutable release needs a workflow-infrastructure-only recovery, an administrator may add and retain an annotated, main-reachable `android/recovery/*` tag for the fixed workflow revision and pass the original `release_tag` plus a successful exact-SHA Android CI run ID/attempt. The recovery verifies every required job in that retained CI attempt instead of spending a second run on unchanged product source. It still checks out and builds only the original release tag's source. Intent and result receipts bind the release SHA, qualification run, and recovery workflow SHA. Recovery tags must never contain product or artifact changes.

### Dispatch-driven Play release

`.github/workflows/android-play-release.yml` ("Android Play release") implements the owner's release-bot (isobot) Play release contract. It runs only by `workflow_dispatch` from the default branch with string inputs `version_code` (positive, at most 2100000000, and below the repository's 1000000 phone cap), `version_name` (`MAJOR.MINOR.PATCH`), optional `release_notes` (en-US, at most 500 characters; empty uses the committed `default.txt`), and optional `isobot_id`. The run name is `Android Play release <version_name> (<version_code>) <isobot_id>`; runs share the `android-play-release` concurrency group, and the Play upload job also joins `android-google-play-mutation`.

It builds exactly the dispatched SHA without a version-bump commit: Gradle receives `-Phealthmd.playVersionCode` and `-Phealthmd.playVersionName`, which override the committed `defaultConfig` literals only for that build. Qualification, the F-Droid clean build, the `google-play-qa` signing job and the `google-play` Workload Identity upload job are copies of `android-release.yml`; `apps/android/scripts/tests/test_android_play_release_dispatch.py` keeps them identical apart from the version source. The upload job retains the same SHA/AAB-bound intent and result receipts (with the input notes' source and digest) and the `play-release` artifact (`play-release.json`: `packageName`, `versionCode`, `versionName`, `track: internal`, `sha`). A final job with `contents: write` creates the annotated `android/v<version_name>` tag at the dispatched SHA, carrying `Play-Version-Code`/`Play-Version-Name` trailers that `android-announce.yml` reads; an existing tag is never moved. Tags pushed with `GITHUB_TOKEN` do not start `android-release.yml`. Production promotion is outside this workflow. Because the tagged `build.gradle.kts` keeps its older committed version, the tag-based `android-promote-production.yml` and F-Droid's tag-based update check do not apply to these releases until a later commit bumps the committed version.

Owner configuration: both `google-play-qa` and `google-play` must also allow deployments from the `main` branch (they allow only `android/v*` and `android/recovery/*` tags today). The Google Workload Identity provider `google-play` (pool `github-health-md`) admits `android/*` tags, and `refs/heads/main` only for `.github/workflows/android-play-release.yml` and `.github/workflows/android-family-beta.yml` (condition widened 2026-12-26 for the family beta). A new workflow that uploads from `main` must be added to that condition's `workflow_ref` list. No new secrets or variables are needed.

### Android family beta

`.github/workflows/android-family-beta.yml` ("Android family beta") is a manual `workflow_dispatch` from `main` that builds the Play bundle from `ref` (default `cloud`; also a `cloud-*` branch or a full SHA on `cloud`, resolved through Git without checking it out in the validation job) and uploads it to the closed testing track `Family beta` only (owner ruling 2026-12-26; the family beta stays off the internal track because isobot's train replaces it). Inputs: `track` must be exactly `Family beta`; `version_code` must be 57 to 999999 (56 was the highest phone code on Play); `version_name` must be in the family beta train `4.90.x` (default `4.90.0`); `release_notes` is the en-US text (1 to 500 characters). It reuses the exact-SHA Android CI qualification, the `google-play-qa` signing job (registered upload certificate) and the `google-play` Workload Identity upload with `upload-google-play-phone-release.sh`, which allowlists `internal` and `Family beta` and takes the uploader from the workflow's own `main` revision. The build also checks that the bundle contains `https://cloud.healthmd.app` and no staging host. The commit sends the change for review. It creates no tag and changes no testers, listing, internal or production release; the owner manages the track and its testers in Play Console. `apps/android/scripts/tests/test_android_family_beta.py` guards the inputs and the track allowlist. The signed bundle is uploaded as an artifact named for the attempt that built it, and the publish job downloads it by the name the build job outputs, so "Re-run failed jobs" on a failed publish reuses the original signed bundle instead of looking for a new attempt's artifact.

`.github/workflows/android-google-play-access-audit.yml` is a protected diagnostic for these boundaries. Its `google-play` job retains intent, records exact Internal/generated-artifact state, inserts and immediately deletes one empty Play edit without committing it, and retains a receipt. Its `google-play-qa` job exposes only public certificate digests and proves the protected keystore matches the registered upload certificate before deleting the temporary key file. It has no artifact upload, track/listing update, edit-commit, or review-submission operation.

Campaign-attribution build values are `CAMPAIGN_ATTRIBUTION_ENDPOINT_URL` and `CAMPAIGN_ATTRIBUTION_INGEST_TOKEN`. Only the `google-play-qa` build jobs read them, so they belong in that environment (repository-level copies still work until they are moved).

Gradle Play Publisher remains removed, and local/browser Play mutation remains unsupported. The Wear evidence, screenshot, recovery, and paired-track workflows stay in the repository as dormant implementation work for a future release; they are not invoked by, and do not gate, the phone-only release. Before any future Wear publication, restore separate QA/production environments and complete the physical Pixel Watch/Samsung, battery, lifecycle, screenshot, signer, and independent-review contract documented under `apps/android/docs/features/`.

Google Play does not expose an App Store Connect-style release webhook. `.github/workflows/android-announce.yml` checks the read-only production release-summary endpoint and announces only after the exact release is `PUBLISHED`.

## Secrets and environments

Release, signing, store and deploy secrets live in GitHub environments, each limited to the refs its jobs run from. None has required reviewers, because isobot triggers releases unattended.

| Environment | Deployment refs | Jobs |
| --- | --- | --- |
| `app-store` | `main`, `v*` tags | `release-ios`/`release-macos` `release`, `apple-announce` `promotion-gate`, `apple-review-state`, `apple-review-status`, `apple-submit-version`, `apple-cancel-review-submission` |
| `apple-announce` | `main` | `apple-announce` `announce` |
| `homebrew-tap` | `healthmd-cli/v*` tags | `cli-release` `publish-homebrew-formula` |
| `cli-signing`, `cli-release` | `healthmd-cli/v*` tags | `cli-release` signing and finalize jobs (required reviewers) |
| `crates-io` | `main` | `cli-publish-crates` |
| `google-play`, `google-play-qa` | `main`, `android/v*`, `android/recovery/*` | Android release, promotion, screenshots, access audit |
| `google-play-announce` | `main` | `android-announce` |
| `google-play-production`, `wear-evidence-submission` | `main`, `android/v*`, `android/recovery/*` | Dormant Wear evidence and recovery workflows |

An environment secret overrides a repository secret of the same name, so `secrets.NAME` keeps working while a secret moves from the repository to its environment. `HEALTHMD_ASC_APP_ID` is read in workflow-level `env:` and is not sensitive (it is the public App Store ID), so it stays a repository secret.

`android-announce.yml` uses Workload Identity Federation when its environment defines `GOOGLE_PLAY_WORKLOAD_IDENTITY_PROVIDER` and `GOOGLE_PLAY_SERVICE_ACCOUNT`, and otherwise the `PLAY_CONSOLE_KEY_JSON` key. `cli-publish-crates.yml` already supports crates.io trusted publishing (`authentication: trusted-publishing`).

Every external action is pinned to a commit SHA with its tag in a comment; Dependabot updates the pins. Pass dispatch payloads and free-text inputs to scripts through `env:`, never as `${{ }}` inside `run:`.

## Apple release trigger

Health.md ships iOS and macOS builds to App Store Connect from GitHub Actions.

The canonical release path starts from a draft GitHub Release whose tag starts with `v` (for example `v3.0`). After creating the draft against the exact committed and pushed `origin/main` SHA, dispatch both workflows with that tag through `workflow_dispatch`:

- `.github/workflows/release-ios.yml`
- `.github/workflows/release-macos.yml`

Dispatch from `main` with `release_tag=v<version>`. Apple versions use `v<major>.<minor>[.<patch>]`; the tag must exist on `origin`, its commit and the workflow commit must be reachable from `origin/main`, and the tag version must match every committed `MARKETING_VERSION` in `apps/apple/HealthMd.xcodeproj`. The resolver also requires an existing draft GitHub Release before qualification for a non-dry-run manual submission. It never creates a source ledger after an upload.

Before building, each workflow resolves the tag to an immutable SHA and invokes the portable CI gate through `apple-ci.yml` against it. The qualification job grants `contents: read` for source access and `actions: read` for the final run-timing check; Android release qualification grants the same permissions. The release job checks out **that same SHA**, not the dispatch branch head. All six portable regression groups and the final timing gate must pass; failed, cancelled, or skipped qualification blocks the release. Native tests, UI regressions, coverage, connectivity-package tests, and historical workflow-policy suites are explicit diagnostics, not release qualification requirements. Release callers and reusable CI have distinct concurrency namespaces. Exact-SHA qualification groups are isolated by caller and run ID and cannot cancel their parent or another release; ordinary branch CI still cancels superseded runs.

Workflow-only recovery may dispatch newer `main` workflow code with the original `release_tag`. The release tag must be an ancestor of that workflow SHA, and the diff may change only `.github/workflows/`, `.github/actions/`, or `.github/scripts/`. Qualification and archives still use the original tag's product source, without an overlay from newer `main`. A product, dependency, build-script, version, or metadata fix needs a newly committed and tagged release; never move an existing release tag. Recovery can load the current workflow's source-policy script from Git into `$RUNNER_TEMP` even when the original tag predates that script.

To repair a missing Developer ID ZIP on an existing draft, dispatch `release-macos.yml` from `main` with `release_tag=v<version>`, `skip_asc_upload=true`, and `skip_asc_submit=true`. This asset-only mode permits later product changes on workflow `main` because it qualifies and archives only the immutable original tag; it never overlays the later source. Both flags are required for the exception. App Store packaging, ASC upload and review submission stay disabled, and the ZIP is attached to the existing draft without publishing it. Normal store recovery retains the workflow-only diff requirement.

Both release jobs recheck the clean, qualified checkout and pushed tag object at checkout, immediately before and after archiving, and before publication. Staged, unstaged, and non-ignored untracked files fail closed; ignored build products are allowed. The macOS workflow does not remove package references or otherwise edit the tagged project to avoid package networking. Any required project change must be committed, qualified, and released as new source. Summaries record the archived source SHA separately from the executing workflow SHA.

Keep the GitHub Release as a draft while App Store review is in progress. The ASC approval webhook and `apple-announce.yml` publish it. Human publication remains a legacy fallback, not the canonical submission path. Non-Apple tags (`healthmd-cli/v*`, `android/v*`) and bot-authored publications skip resolution, qualification, and release jobs, so they do not launch duplicate Apple release qualification runs. Untagged branch dispatch is supported only with `dry_run=true`: it qualifies and archives the exact dispatch SHA and cannot upload or submit. The signing job runs in the `app-store` environment, which accepts only `main` and `v*` tags, so dispatch dry runs from `main`; a dry run from another branch stops at that job.

The historical Apple policy tests remain available as explicit diagnostics; some still describe the retired native CI layout and are not part of the portable gate. The release-source tests exercise immutable source identity without signing or a native build (Python with `PyYAML==6.0.3`, Git, Bash, and jq):

```sh
python3 -m unittest discover -s .github/scripts/tests -p 'test_apple_release_source.py' -v
actionlint .github/workflows/ci.yml .github/workflows/apple-ci.yml .github/workflows/release-ios.yml .github/workflows/release-macos.yml
```

The tests use local synthetic Git remotes and a stubbed release-record read; they never dispatch workflows, push, access signing credentials, or perform store operations.

## What the workflows do

1. Build and sign the iOS `.ipa` and macOS App Store `.pkg`.
2. Upload each build to App Store Connect with `asc builds upload`.
3. Discover the processed ASC build through the builds API rather than treating an upload operation ID as a build ID.
4. Create or reuse the matching ASC version, apply locale-specific `metadata/version/<version>/*.json` release notes, validate it, and submit it for review.
5. Attach the notarized macOS Developer ID zip to the draft GitHub Release.
6. Wait for the ASC approval webhook (`apple-announce.yml`) to publish the release, publish the macOS zip to isolated.tech, record the release and note history in the internal registry, and post Discord announcements.

Bot-authored release publishes are skipped so legacy draft releases promoted by `apple-announce.yml` do not redeploy the same build.

## Required repository secrets

These are configured under Settings → Secrets and variables → Actions:

| Secret | Used for |
| --- | --- |
| `APPLE_CERTIFICATE_P12` | Combined signing identities for iOS, Mac App Store, Developer ID, and installer signing |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the `.p12` bundle |
| `APPLE_TEAM_ID` | Apple Developer Team ID |
| `IOS_APP_STORE_PROVISIONING_PROFILE` | Base64-encoded iOS App Store provisioning profile |
| `MAC_APP_STORE_PROVISIONING_PROFILE` | Base64-encoded Mac App Store provisioning profile |
| `APPLE_ID` | Apple ID for notarization |
| `APPLE_ID_PASSWORD` | App-specific password for notarization |
| `ASC_KEY_ID` | App Store Connect API key id |
| `ASC_ISSUER_ID` | App Store Connect issuer id |
| `ASC_API_KEY_P8` | Base64-encoded ASC `.p8` private key |
| `HEALTHMD_ASC_APP_ID` | App Store Connect app id |
| `ISOLATED_API_KEY` | isolated.tech publish from `apple-announce.yml` |
| `SPARKLE_ED_PRIVATE_KEY` | Sparkle signing for isolated.tech publish |
| `DISCORD_BOT_TOKEN` | Apple and Android Discord release announcements |
| `INTERNAL_RELEASE_API_TOKEN` | Authenticated release-registry ingestion |

Optional repository secret:

| Secret | Used for |
| --- | --- |
| `LLM_WIKI_DISPATCH_TOKEN` | Launch-checklist dispatch from `apple-announce.yml` |

Required repository variable:

| Variable | Used for |
| --- | --- |
| `ISOLATED_APP_SLUG` | isolated.tech app slug |
| `INTERNAL_RELEASE_API_URL` | Release-registry ingestion endpoint |

## Standalone CLI release signing

`healthmd-cli/v<version>` tags run `.github/workflows/cli-release.yml`. The workflow rebuilds and
qualifies the exact tag SHA, then pauses at the protected `cli-signing` environment before it can
use external signing identities. It Developer ID-signs both macOS executables, notarizes and staples
per-architecture DMGs, tests signed Keychain upgrade continuity, publishes the committed signer
ledger, regenerates all post-signing checksums, and keyless-signs `sha256.sum` with the workflow's
GitHub OIDC identity. Windows Authenticode is ledger-gated: while
`apps/cli/release-identities.json` records `pending_external_certificate_provisioning`, the Windows
signing jobs skip and the archive/installer ship unsigned with Sigstore-checksum integrity only;
when the ledger records a `qualified` publisher, both Windows executables and the PowerShell
installer are Authenticode-signed and native jobs require an exact match with the protected
variable. Native runners verify every extracted macOS signature (and every Windows signature once
qualified). The generated Homebrew formula is normalized in an isolated tap before the checksum
closure is signed. The remote draft assets are then compared byte-for-byte with the qualified
workflow artifacts before the separate protected `cli-release` environment can publish them.
After publication, the sealed formula clean-installs on every supported macOS/Linux architecture,
preserves the signed binaries byte-for-byte, and completes an installed MCP handshake before a
serialized, anti-rollback tap job pushes and remotely rechecks the exact formula blob.

The repository variables, `cli-signing` environment secrets, rollback/key-compromise/crates-yank/
Homebrew runbooks, and mobile compatibility requirements are documented in
[`releasing.md`](../../apps/cli/docs/releasing.md) and
[`architecture.md`](../../apps/cli/docs/architecture.md). Complete one health-free
[`release-evidence-template.md`](../../apps/cli/docs/release-evidence-template.md) per candidate.
Azure uses an environment-scoped federated credential and the minimum Artifact Signing Certificate
Profile Signer role; it does not use a client secret. Pull requests
never receive signing credentials. CLI distribution builds run on release tags only. A missing signing
input, rejected notarization, absent timestamp, checksum mismatch, stale/extra draft asset, or
credential-upgrade failure leaves the release in draft state.

## Direct CLI wake Worker

The Wake group in `.github/workflows/ci.yml` runs `scripts/ci/wake.sh` on every PR and
main/testing push as part of `CI / CI`. It installs the component's locked Node dependencies,
runs the cross-language-pinned HMAC and notification policy tests, and type-checks the Worker.
Wrangler dry-run bundling remains an explicit diagnostic, outside the portable gate.

The live Worker remains an independently deployed, notification-only service with its own D1 and
APNs secrets. Deployment is not coupled to CLI artifact publication and must use committed, pushed
`origin/main` source under `apps/wake`; see its component README and AGENTS file. No workflow in this
repository routes health data through the Worker.

## Release steps

1. Resolve a remote-safe build number with `asc builds next-build-number` for both platforms.
2. Bump `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION`, update `apps/apple/CHANGELOG.md`, in-app notes, canonical metadata, and `apps/apple/fastlane/metadata/en-US/release_notes.txt`.
3. Test from a clean worktree, commit, and push the exact source to `origin/main`.
4. Create the `v<version>` tag and a **draft** GitHub Release targeting that exact commit. Its body is the canonical customer-facing release note.
5. Dispatch both workflows with `release_tag=v<version>`. Use `skip_asc_submit=true` when upload and validation/submission should be handled as separate phases.
6. Confirm `asc validate` passes for `IOS` and `MAC_OS`, then submit both versions for review.
   Every submission path here (`release-ios.yml`, `release-macos.yml`,
   `apple-submit-version.yml`) turns on a 7-day phased release before submitting and fails
   unless `asc versions phased-release view` returns a record. Set the
   `skip_phased_release` input only for an urgent fix the owner wants to reach everyone at
   once. The isobot release train submits the same way from its own runner.
7. Leave the GitHub Release as a draft. `apple-announce.yml` publishes it after ASC approval.

For a no-upload smoke test, run either workflow manually with `dry_run=true`.
