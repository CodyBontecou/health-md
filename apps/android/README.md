# Health.md for Android

## Wear OS companion (deferred)

The separately buildable `:wear` module remains in development, but it is **not included in the current Google Play release**. The phone app does not advertise Wear capabilities, start Data Layer synchronization, or show Wear settings while publication is deferred. `release-scope.json` records the phone-only `3.5.0` boundary and targets Wear requalification for `1.10.0`. See `docs/features/wear-os-completion-audit.md` for the outstanding physical-device work.

> **Health Connect to Markdown, JSON, NDJSON, CSV, and Obsidian Bases — private files you control.**

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Android%209%2B%20%7C%20Health%20Connect-lightgrey)](#tech-stack)
[![Kotlin](https://img.shields.io/badge/kotlin-2.1-purple)](#tech-stack)
[![Jetpack Compose](https://img.shields.io/badge/ui-Jetpack%20Compose-4285F4)](#tech-stack)

Health.md for Android turns Health Connect into a local-first health journal. Pick the metrics you care about, preview the output, then export clean Markdown, JSON, CSV, or Obsidian Bases YAML to a folder on your device, an Obsidian vault, any Android document provider, a paired standalone Health.md CLI, or an HTTP(S) API endpoint you control. No accounts and no Health.md health-data cloud.

**[🌐 healthmd.isolated.tech](https://healthmd.isolated.tech)** · **[▶️ Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android)** · **[📚 Docs](docs/)** · **[🐛 Issues](https://github.com/CodyBontecou/health-md/issues)** · **[💬 Discord](https://discord.gg/jNRWSSSz4N)** · **[⭐ Star this repo](https://github.com/CodyBontecou/health-md)**

This component lives at `apps/android` in the Health.md monorepo. Run Gradle commands from this directory, or use the convenience targets in the repository-root `Makefile`.

## Distribution channels

Both variants use the same application ID (`com.healthmd.android`), version, Health Connect capture, exporters, schemas, automation protocol, widgets, and Direct CLI protocol.

| Capability | Google Play | F-Droid |
| --- | --- | --- |
| Access model | One free manual export, then a Play subscription (weekly or yearly, seven-day trial) or Lifetime purchase | Full access included; no purchase or restore UI |
| Health sources | Health Connect plus optional direct Fitbit, Oura, WHOOP, and Withings providers | Health Connect only |
| Wear OS companion | Deferred; not in the current Play release | Unavailable |
| Review, attribution, onboarding telemetry | Play review and bounded first-party telemetry are available/configuration-gated | Not compiled in; no Health.md telemetry or telemetry identity/state |
| Release artifact | Signed `app-play-release.aab` | Unsigned `app-fdroid-release-unsigned.apk`, signed by F-Droid |

Google Play and F-Droid sign the package with different keys. Switching channels requires uninstalling the installed app first; Android will remove local app state, and Health.md does not promise purchase or state migration across channel signatures. On Android 9–13, Health Connect must be available as the separate system/provider app; Android 14 and later include Health Connect in the system.

## Screenshots

<table>
  <tr>
    <td align="center"><img src="play-store-screenshots/screenshots/screen-export.png" alt="Export Health Connect data" width="260"></td>
    <td align="center"><img src="play-store-screenshots/screenshots/screen-metrics.png" alt="Choose Health Connect metrics" width="260"></td>
    <td align="center"><img src="play-store-screenshots/screenshots/screen-schedule.png" alt="Automate scheduled exports" width="260"></td>
  </tr>
  <tr>
    <td align="center"><strong>Export Health Connect data</strong></td>
    <td align="center"><strong>Choose the metrics you want</strong></td>
    <td align="center"><strong>Automate scheduled exports</strong></td>
  </tr>
</table>

## Features

### Health Connect Export

Read Health Connect data on Android and write it to plain files. Health.md supports 106 selectable Health Connect metrics across sleep, activity, heart, respiratory, vitals, body measurements, nutrition, mobility, mindfulness, reproductive health, planned/completed workouts, and feature-gated medical resources.

### Obsidian-Native Journaling

Export daily notes directly into an Obsidian vault or synced folder, use date placeholders in folder paths, customize Markdown templates, inject health sections into existing daily notes, and emit Obsidian Bases frontmatter so your health data becomes queryable in database views.

### Multiple File Formats

Choose any combination of:

- **Markdown** — readable daily summaries with optional frontmatter
- **Obsidian Bases** — YAML/frontmatter-first notes for database queries
- **JSON** — structured payloads for analysis, automation, and the Health.md Obsidian plugin
- **CSV** — one row per metric or timestamped sample for spreadsheets and notebooks

One compatibility export action can write multiple formats for multiple days.

### Raw API Snapshots

Raw API Snapshot is a separate export product for migration and archival workflows. It writes one immutable, versioned JSON or NDJSON artifact for the selected range without converting native records into daily `HealthData` summaries.

- Health Connect snapshots preserve every field exposed by the pinned AndroidX API, including native identity and metadata, nanosecond timestamps, nullable source offsets, raw enum values, nested samples/stages/routes/planned-workout structures, and exact FHIR JSON.
- In the Google Play build, Fitbit, Oura, WHOOP, and Withings snapshots preserve exact successful provider response bytes and disclose endpoint pagination and server-side aggregation. These direct cloud providers are absent from the F-Droid build rather than normalized or silently replaced with Health Connect.
- Every artifact ends with a manifest containing per-type status, issues, counts, and checksums. Folder exports also receive a `.sha256` sidecar.
- Raw snapshots can be previewed without a configured destination. Preview performs the provider-native read in private no-backup storage, keeps only bounded head/tail text in memory, and deletes the temporary artifact.
- Raw API uploads require HTTPS, stream from private no-backup storage, and never follow redirects.

A raw snapshot is API-complete for the app’s pinned provider API, not a transactional provider-database backup. It cannot recover inaccessible records, original units the API does not expose, deleted records, or fields unknown to the installed SDK. The separately versioned `healthmd.raw-changes` backend uses Health Connect change tokens and deletion tombstones for future incremental archive workflows.

See [Raw snapshot v1](docs/export-contract/raw-snapshot-v1.md), [raw record v1](docs/export-contract/raw-record-v1.md), and [raw changes v1](docs/export-contract/raw-changes-v1.md).

### Metric Selection & Formatting

Search metrics, enable categories, choose units, customize metric names, control filename templates (`{date}`, `{year}`, `{month}`, `{weekday}`), organize exports into folders with placeholders like `{year}/{month}` or `{quarter}`, and optionally include Android compatibility keys for existing scripts.

### Individual Entry Tracking

Alongside daily summaries, Health.md can create timestamped files for individual records:

- **Workouts** with duration, calories, distance, route status, splits, metadata, and granular samples when Health Connect provides them
- **Sleep stages** and other timestamped samples for graph reconstruction
- **Vitals** such as blood pressure, blood glucose, body temperature, and weight readings

Example output:

```text
vault/
├── Health/
│   └── 2026-02-05.md
└── entries/
    ├── workouts/
    │   └── 2026_02_05_0700_workouts.md
    ├── sleep/
    │   └── 2026_02_05_2230_sleep_rem.md
    └── vitals/
        └── 2026_02_05_0900_blood_pressure.md
```

### Automation & Shortcuts

Schedule exports with WorkManager, recover missed scheduled dates, retry from export history, and trigger exports from Tasker, adb, or other automation tools through explicit broadcast intents. Launcher shortcuts open Export, Schedule, and History.

### Home-Screen Widgets

Add responsive Health Summary, Activity, Heart Range, and Sleep widgets to the Android home screen. Widgets read only their required Health Connect categories, share a minimal 14-day no-backup snapshot, and show seven-day sleep and heart charts. One local WorkManager pulse reconciles permission revocations and stale copy; it reads Health Connect in the background only when optional background access is granted. Android has no Stand Hours record, so Activity uses Steps as its third ring. Health.md excludes measurement-bearing widgets from Android lock-screen hosts because Android cannot provide Apple-style sensitive-value redaction.

See [Android home-screen widgets](docs/features/widgets.md).

### Export Destinations

Android file exports use the Storage Access Framework, so users can choose local folders or provider-backed folders exposed by Google Drive, OneDrive, Syncthing, Obsidian Sync, or another document provider.

Compatibility API export sends one `healthmd.api_export` JSON envelope to a user-configured HTTP or HTTPS endpoint. It supports optional encrypted Bearer/Basic authorization and validated request headers, standard HTTP redirects, manual uploads, scheduled WorkManager uploads, partial-date diagnostics, and target-aware retries. HTTP traffic is not encrypted in transit.

Raw API Snapshot delivery uses a separate streaming contract. It requires HTTPS, rejects redirects, includes schema/export/checksum headers, and deletes the temporary private artifact after the upload attempt. Unsafe framing and proxy header overrides remain blocked for both products.

### Standalone Direct CLI

The Android app can pair with the cross-platform `healthmd` CLI by scanning its universal in-app QR
or entering the LAN/Tailscale address manually. The CLI listens on the computer; Android connects outbound and streams either a
validated provider-native raw snapshot or the same generated Markdown/JSON/CSV/Bases content used by
folder exports.

```bash
healthmd direct pair
healthmd export --raw --yesterday --provider health_connect --raw-format ndjson
healthmd export --yesterday --destination "$HOME/Documents/HealthVault"
```

Pair from **Settings → Direct CLI** by scanning the QR or entering its shared 20-digit code. The same selector-3 QR/code works on iOS and Android; manual entry remains available without camera permission. Pairing and every command are explicit user actions.
The direct session uses authenticated encryption, Android Keystore-backed trust, a visible data-sync
foreground service, resumable seven-day transfer jobs, private no-backup spools, and exact artifact
checksums. It is not a schedule/automation target and never sends health data through a Health.md
cloud service. See [Android desktop destination strategy](docs/android-desktop-destination.md).

## Access and pricing

The **Google Play build** includes one free manual export action. Unlimited manual exports, scheduling, automation, recovery, and Direct CLI export need paid access through Google Play Billing: an Individual weekly or yearly subscription (eligible subscriptions include a seven-day store-backed trial) or a one-time Lifetime purchase. Existing paid and grandfathered permanent access is kept. The free counter tracks export actions, not files. Details: [Lifetime unlock](docs/features/lifetime-unlock.md).

The **F-Droid build** includes full access with no payment, counter, paywall, purchase, or restore flow. This channel difference does not change export bytes or public protocols.

## Tech Stack

- **Language:** Kotlin 2.1
- **UI:** Jetpack Compose + Material 3; Jetpack Glance home-screen widgets
- **Minimum Android:** 9.0 / API 28
- **Compile SDK:** 36
- **Health data:** AndroidX Health Connect Client 1.2.0-alpha02
- **Purchases:** Google Play Billing 8.3 in the Play variant only; full access is included in F-Droid
- **Automation:** WorkManager, boot recovery, launcher shortcuts, explicit broadcast intents
- **QR scanning:** CameraX + ZXing Core in both Play and F-Droid variants; no Google-only scanner service
- **Storage:** Storage Access Framework, DataStore Preferences, Room, private Direct CLI spools
- **Dependency injection:** Hilt + KSP
- **Serialization:** kotlinx.serialization JSON

### Frameworks Used

| Framework | Purpose |
|-----------|---------|
| Health Connect | Health permission flow, aggregate reads, records, historical/background access |
| Jetpack Compose / Material 3 | Android interface, onboarding, export, settings, paywall, and schedule screens |
| Jetpack Glance | Responsive Health Summary, Activity, Heart Range, and Sleep home-screen widgets |
| Navigation Compose | Screen routing and nested settings flows |
| Hilt | Dependency injection for repositories, managers, workers, and view models |
| WorkManager | Scheduled exports, retry/recovery behavior, and reboot rescheduling |
| DataStore Preferences | Export settings, folder URIs, purchase state, and local flags |
| Room | Export history database and retry diagnostics |
| Google Play Billing (Play only) | One-time lifetime unlock |
| Play In-App Review (Play only) | Review card after full successful exports (a visible manual success, or the next settled Archive visit after a scheduled success); Settings › App & support also links to the Play listing |
| Google Play Install Referrer (Play only) | First-party campaign-install attribution without a general analytics SDK |
| kotlinx.serialization | JSON export contracts and persisted settings models |
| Timber | Debug logging |

## Project Structure

```text
app/
  src/main/                           # Shared Health Connect, export, UI, protocol, and automation code
    java/com/healthmd/
      automation/                    # Explicit Tasker/adb broadcast receiver
      data/
        export/                       # Markdown, JSON, CSV, Bases, daily-note, individual-entry exporters
        health/                       # Health Connect manager, provider catalog, and failure classification
        history/                      # Room export-history persistence
        scheduler/                    # WorkManager scheduled exports and recovery
        settings/                     # DataStore-backed user settings
        storage/                      # Storage Access Framework file writes
      di/                             # Hilt modules
      domain/
        billing/                      # Freemium/export accounting policies
        export/                       # Export orchestration policy
        model/                        # Health data, metrics, export settings, templates, history
        repository/                   # Repository interfaces
      rawexport/                     # Versioned raw snapshot models, mappers, spool, storage, and API client
      rawchanges/                    # Incremental Health Connect changes/tombstone backend
      widget/                        # Glance providers, minimal snapshot, setup, and refresh pipeline
      presentation/
        common/                       # Shared Compose controls
        export/                       # Export screen and preview/progress UI
        history/                      # Export history and retry UI
        i18n/                         # Localized metric/category labels
        metrics/                      # Metric selection UI
        navigation/                   # Compose navigation graph
        onboarding/                   # First-run setup flow
        paywall/                      # Lifetime unlock screen
        release/                      # In-app release notes
        schedule/                     # Scheduled export UI
        settings/                     # Advanced settings, format, frontmatter, daily notes
        theme/                        # Design tokens and Material theme
    res/                              # Icons, strings/localizations, shortcuts, themes
  src/play/                           # Billing, telemetry, OAuth providers, Play review, and dormant Wear code
  src/fdroid/                         # Included access and no-op/absent Play integrations
  src/test/java/com/healthmd/         # Shared unit and export-contract tests
  src/playTest/java/com/healthmd/     # Play integration tests
  src/fdroidTest/java/com/healthmd/   # F-Droid entitlement/privacy/absence tests

docs/                                 # Export-contract docs, parity notes, automation, accessibility
fastlane/                             # Non-publishing local validation helpers
play-console/                         # Play Console listing assets and screenshots
play-store-screenshots/               # Marketing screenshot generator and rendered screenshots
gradle/                               # Gradle wrapper and version catalog
```

## Build and sideload the free (F-Droid) variant

The free variant has full access, no purchase flow, no telemetry and no Google Play services. It is built from this repository; the [F-Droid listing](fdroid/README.md#publication-status) is still pending, so until it goes live you can build and install it yourself. You need a computer (Linux or macOS) and an Android 9+ phone.

1. **Install the tools.** JDK 17, the Android SDK (command-line tools are enough) with NDK `27.1.12297006` (r27b), Git, and a Rust toolchain from [rustup.rs](https://rustup.rs).
2. **Add the Rust Android targets and `cargo-ndk`:**

   ```bash
   rustup default 1.88.0
   rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android i686-linux-android
   cargo install cargo-ndk --version 4.1.2 --locked
   ```

3. **Get the source at a release tag** and tell Gradle where the SDK is:

   ```bash
   git clone https://github.com/CodyBontecou/health-md.git
   cd health-md
   git checkout android/v3.5.8      # or any later android/v* tag
   cd apps/android
   echo "sdk.dir=$HOME/Android/Sdk" > local.properties   # adjust to your SDK path
   ```

4. **Build.** The unsigned release APK lands in `app/build/outputs/apk/fdroid/release/`:

   ```bash
   ./gradlew :app:assembleFdroidRelease
   ./scripts/verify-fdroid-artifact.sh   # optional: checks for proprietary dependencies
   ```

   For a quick test build that Android installs without extra signing, use `./gradlew :app:assembleFdroidDebug` instead (`app/build/outputs/apk/fdroid/debug/app-fdroid-debug.apk`).
5. **Sideload.** Enable USB debugging on the phone, connect it, and run `adb install -r app/build/outputs/apk/fdroid/debug/app-fdroid-debug.apk`. Alternatively copy the APK to the phone and open it, allowing "Install unknown apps" for your file manager. To install the unsigned release APK, sign it first with `apksigner` and your own key.
6. **Switching from Google Play** requires uninstalling that copy first because the signing keys differ (see [Distribution channels](#distribution-channels)). On Android 9–13 also install Health Connect.

## Build Targets

| Gradle target | Application ID / namespace | Platform |
|---------------|----------------------------|----------|
| `:app:assemblePlayDebug` | `com.healthmd.android` / `com.healthmd` | Google Play debug APK |
| `:app:bundlePlayRelease` | `com.healthmd.android` / `com.healthmd` | Signed Google Play AAB |
| `:app:assembleFdroidDebug` | `com.healthmd.android` / `com.healthmd` | F-Droid debug APK |
| `:app:assembleFdroidRelease` | `com.healthmd.android` / `com.healthmd` | Unsigned F-Droid release APK |
| `:app:testPlayDebugUnitTest` / `:app:testFdroidDebugUnitTest` | `com.healthmd` | Shared plus channel-specific JVM tests |
| `:app:connectedPlayDebugAndroidTest` / `:app:connectedFdroidDebugAndroidTest` | `com.healthmd.android` | Instrumented Android tests |

## Setup

1. Install Android Studio with JDK 17 and the Android SDK.
2. Open this repository in Android Studio and let Gradle sync.
3. Use a Health Connect-capable device or emulator.
4. Run the debug app and grant Health Connect permissions.
5. Choose an export folder through Android's folder picker.
6. Optional: choose an Obsidian vault or synced provider folder if your document provider exposes write access through the Storage Access Framework.

### Build from CLI

```bash
# Default developer/device channel
./gradlew :app:assemblePlayDebug
./gradlew :app:installPlayDebug

# Google Play release bundle
./gradlew :app:bundlePlayRelease

# F-Droid builds (release output intentionally remains unsigned)
./gradlew :app:assembleFdroidDebug
./gradlew :app:assembleFdroidRelease
./scripts/verify-fdroid-artifact.sh

# From the repository root
make android-play-debug
make android-fdroid-debug
make android-fdroid-release
```

Google Play release signing is loaded from `local.properties` and must never be committed. `fdroidRelease` ignores these credentials and remains unsigned:

```properties
RELEASE_STORE_FILE=health-md-release.jks
RELEASE_STORE_PASSWORD=...
RELEASE_KEY_ALIAS=...
RELEASE_KEY_PASSWORD=...
```

First-party campaign attribution is disabled for central reporting unless the deployed Cloudflare ingestion base URL is supplied. The production token is abuse throttling, not a true secret:

```bash
./gradlew :app:assemblePlayDebug \
  -PCAMPAIGN_ATTRIBUTION_ENDPOINT_URL=https://healthmd.app \
  -PCAMPAIGN_ATTRIBUTION_INGEST_TOKEN=replace-with-throttling-token
```

The same names may be supplied as environment variables. Release builds require HTTPS; debug builds allow HTTP only on localhost. See [First-party campaign attribution](docs/campaign-attribution.md).

### Google Play release

The current release is phone-only. Play publication is owned by protected workflows, not local Gradle, Fastlane, browser, or script mutation commands. `.github/workflows/android-release.yml` builds the exact annotated-tag phone source and uploads it to Internal Testing (`.github/workflows/android-play-release.yml` does the same for a `main` dispatch that supplies the version as inputs); `.github/workflows/android-promote-production.yml` promotes that exact version code to production and submits it for review. The Wear module is not built or uploaded by either workflow.

```bash
./gradlew :app:bundlePlayRelease
```

See `release-scope.json`, `PLAY_STORE_COMMANDS.md`, `PLAY_STORE_SETUP.md`, `GRADLE_PLAY_PUBLISHER_SETUP.md`, and `GOOGLE_PLAY_BILLING_SETUP.md` for the release contract.

## Testing

F-Droid and Wear test/build execution is paused in the default local and CI
runners while those builds are not distributed. Shared wearable-contract tests
remain active for the phone consumer. Explicit Gradle targets remain available
for deferred-channel development.

Run the Play unit and export-contract suite plus shared module tests from the
repository root:

```bash
make test-android
```

Focused commands:

```bash
./gradlew :app:testPlayDebugUnitTest --tests com.healthmd.export.PluginCompatibilityValidationTest
./gradlew :app:lintPlayDebug
./scripts/run-ci-instrumentation.sh

# Hermetic Direct CLI Compose workflow coverage on a connected device/emulator
./gradlew :app:connectedPlayDebugAndroidTest \
  -Pandroid.testInstrumentationRunnerArguments.class=com.healthmd.presentation.directcli.DirectCliScreenTest
```

The scheduled-export notification cancellation tests are manual, host-driven QA and are skipped by
ordinary instrumentation runs. They require a slow endpoint exposed through `adb reverse`, a real
notification-action tap, and (for profile cancellation) Health Connect background-read permission.
Enable them only while driving that setup explicitly:

```bash
./gradlew :app:connectedPlayDebugAndroidTest \
  -Pandroid.testInstrumentationRunnerArguments.scheduledExportCancellationQa=true
```

The opt-in Direct CLI network E2E drives the real **Settings → Direct CLI** UI, foreground service,
Android Keystore trust, selector-3 pairing, selector-2 trusted reconnect, Rust authenticated
transport, v2 application negotiation, the foreground notification and its Disconnect action,
status, forget, and rejection-only selector-2 fallback against an emulated legacy CLI. It deliberately
requests no export and records no health payload. The
script installs `com.healthmd.android.e2e`, never mutates `com.healthmd.android`, and uninstalls the
isolated app after the run:

```bash
ANDROID_SERIAL=2C061FDH200CJN \
HEALTHMD_ANDROID_E2E_HOST=<computer-LAN-or-Tailscale-address> \
  ./scripts/run-direct-cli-ui-e2e.sh
```

Set `HEALTHMD_ANDROID_E2E_FLAVOR=fdroid` to drive the same gate against the F-Droid flavor; both flavors also open the granted-camera QR scanner, confirm manual entry survives rotation, and require the runtime camera-denial dialog flows to stay on the manual physical QA gate.

Use `10.0.2.2` as the host for an Android emulator. The script starts the matching ignored Rust
listener automatically, creates an ephemeral 20-digit code, bounds both sides with timeouts, and
retains only health-free pass/fail markers.

The export-contract tests verify Android compatibility output against the iOS Health.md schema and obsidian-health-md plugin, plus raw snapshot/record/change schemas, field ledgers, deterministic checksums, pagination, privacy boundaries, and crash-safe incremental state transitions.

## Permissions & Entitlements

Health.md requests permissions only when a feature needs them:

- **Health Connect read access** — required to export selected health categories
- **Health Connect historical access** — used for large manual exports beyond the normal read window
- **Health Connect background access** — used only when scheduled exports are enabled or installed widgets need background refresh
- **Notifications** — optional status notifications for completed or failed scheduled exports
- **Camera** — optional and requested only after **Scan pairing QR**; QR frames are decoded on-device and never saved or uploaded
- **Boot completed** — reschedules exports after device restart
- **User-selected files** — writes to folders chosen through Android's Storage Access Framework
- **Explicit automation receiver** — allows Tasker/adb integrations without implicit broadcast triggers

## Privacy

Health data stays local-first:

- Health Connect records are read on Android and written directly to folders you choose.
- Exports can target local/provider-backed folders or an HTTP(S) API endpoint explicitly configured by the user; Health.md does not run a health-data cloud.
- In the Play build, optional direct cloud-provider imports use provider OAuth tokens stored on-device and send requests directly to that provider's API. The providers and OAuth callbacks are absent from F-Droid.
- Scheduled exports and installed widgets run locally through WorkManager and use Health Connect background access only when you enable scheduling or allow background widget refresh.
- Export history and settings are stored locally with Room and DataStore.
- Widget measurements are reduced to a bounded 14-day snapshot in credential-protected no-backup storage and deleted after the final widget is removed.
- Direct CLI pairing QR frames are decoded in memory on-device; Health.md does not save or upload camera images or register the QR handoff as an external pairing link.
- In the Play build, billing is handled by Google Play; health samples and exported files are not sent to a Health.md server. API Endpoint records travel directly to the user-configured service.
- The F-Droid build has no Health.md telemetry: attribution and onboarding analytics code, dependencies, endpoints, workers, identifiers, and state stores are not compiled into its APK. User-configured API destinations and explicit Direct CLI sessions remain product features, not Health.md telemetry.
- The Play build uses no third-party analytics or attribution SDK. It has two separate, bounded first-party systems: campaign-install attribution and coarse onboarding/pricing analytics.
- Campaign attribution sends only random app-install/event UUIDs, app version/build, optional Play timestamps, and sanitized campaign token/source/medium/content metadata to a configured first-party Cloudflare endpoint.
- Onboarding analytics sends random app-install/event UUIDs plus allowlisted coarse page, skip, folder-selection, free-choice, purchase-tap, and completion milestones. Properties are limited to app version/build, Android platform, coarse onboarding step/context, bounded local free-export counts when safely available, and an allowlisted product ID on purchase taps.
- Neither system sends health data or permission details, folder URI/name/path, raw referrers, Advertising ID, Android ID, hardware identifiers, exports, account/user text, prices, or raw errors. Their private install-scoped DataStores are excluded from backup and device transfer.
- Pending onboarding analytics is capped at 50 events. Network-constrained WorkManager delivery and stable event UUIDs make both systems non-blocking and retry-safe.
- Validated first-party analytics rows expire after at most 13 months; D1 rows omit raw IP addresses, full User-Agents, request URLs, headers, and unvalidated bodies.
- Feedback, GitHub issues, and Discord links are user-initiated. Play review prompts are user-initiated and absent from F-Droid.

If you want the strictest local setup, use manual Device Folder exports, choose a local-device folder, leave API Endpoint unconfigured, and disable Scheduled Exports.

## Documentation

- [Distribution channel guide](docs/distribution-channels.md) — Play/F-Droid capability matrix, installation, switching, build, and release rules
- [F-Droid dependency and asset license audit](fdroid/dependency-license-audit.md) — source-boundary and notice evidence
- [Feature documentation index](docs/features/index.md) — the canonical per-feature page inventory (mirrors the Apple feature docs tree), with setup, export, formats, automation, devices, purchase, and privacy guides
- [API Endpoint export](docs/api-endpoint-export.md) — compatibility HTTP(S) JSON uploads, encrypted custom headers, scheduling, and privacy
- [Google Drive export](docs/google-drive-export.md) — mobile Picker setup, direct Drive uploads, durable schedules/recovery, and release gates
- [Raw snapshot v1](docs/export-contract/raw-snapshot-v1.md) — API-complete snapshot semantics, manifests, checksums, and limitations
- [Raw record v1](docs/export-contract/raw-record-v1.md) — native record and provider-payload wire contract
- [Raw changes v1](docs/export-contract/raw-changes-v1.md) — incremental Health Connect upsertions, deletion tombstones, and chain durability
- [First-party campaign attribution](docs/campaign-attribution.md) — Install Referrer validation, deployed Cloudflare/D1 contract, privacy, retention, and Play Data Safety checklist
- [Onboarding analytics](docs/onboarding-analytics.md) — anonymous app milestones on Google Play: Android mapping of the [contract](../../docs/analytics/app-milestones.md), consent UI, local state, and Data safety notes
- [Android automation intents](docs/android-automation-intents.md) — Tasker/adb broadcast actions and examples
- [Android desktop destination strategy](docs/android-desktop-destination.md) — SAF/API destinations and encrypted standalone CLI sessions
- [Accessibility audit](docs/accessibility-android.md) — TalkBack and large-font notes
- [Android ↔ Obsidian plugin compatibility report](docs/export-contract/compatibility-report.md) — JSON, Markdown/Bases, and CSV validation status
- [Android/iOS export gap matrix](docs/export-contract/android-ios-gap-matrix.md) — parity plan and platform-specific differences
- [Health Connect phase 2 mapping](docs/export-contract/health-connect-phase2-mapping.md) — Health Connect field mapping details
- [Health provider support](docs/health-provider-support.md) — supported Android/wearable ecosystems and direct-import requirements
- [Health provider beta test checklist](docs/provider-beta-test-checklist.md) — tester flow and redacted diagnostics guidance for provider verification
- [Workout details](docs/features/workout-details.md) — workout export fields, route status, splits, and granular samples
- [Android home-screen widgets](docs/features/widgets.md) — widget parity, permissions, refresh, freshness, and privacy

## Contributing

Bug reports, feature ideas, docs fixes, and pull requests are welcome. Open an issue with the Android workflow you are trying to build, the export format you need, or the Health Connect category you want Health.md to support next.

## License

Health.md is licensed under the [GNU Affero General Public License v3.0](LICENSE). The AGPL ensures that modified versions — including hosted services — must also publish their source, preserving the local-first privacy promise.
