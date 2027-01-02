# Apple ↔ Android Feature Parity Table

- **Status:** Living cross-reference. First compiled 2026-08-22 from both feature-doc trees (`apps/apple/docs/features/`, `apps/android/docs/features/`).
- **Purpose:** Pair the Apple and Android guides and preserve rationale for native/semantic differences. This is editorial navigation, not an independent availability, metric-count, pricing, or release ledger.
- **Authority:** The [unification policy](../architecture/cross-platform-unification-policy.md) governs intent; [product-capabilities.json](../../packages/contracts/product-capabilities.json) governs machine-readable capability classifications; code, tests, schemas, and configuration establish implementation. Consult those owners rather than inferring availability from a page or the markers below. Customer guidance has a separate audience in the website's `guides/platform-features.md`.
- **Rule:** Equivalent user outcomes require evidence. `platform-distinct` below describes an editorial/native-mechanism difference, not a machine-readable capability classification. Related-but-different values retain distinct identities (HealthKit HRV SDNN ≠ Health Connect/WHOOP RMSSD; Apple wrist temperature ≠ Health Connect skin temperature).

## Legend

| Marker | Meaning |
|---|---|
| ✅ | Dedicated feature page exists |
| 🟡 | Covered inside another page (folded) |
| 🔧 | Internal/runbook/contract doc only |
| — | No dedicated guide here; consult code and the capability ledger for availability |
| `shared` | Equivalent user outcome on both platforms |
| `platform-distinct` | Deliberately different mechanisms or data identities for the same need |
| `apple_only` / `android_only` | One platform; OS/API boundary documented |
| `planned` | Gap tracked with a concrete target |

## Setup & permissions

| Capability | Apple doc | Android doc | Parity | Notes |
|---|---|---|---|---|
| App languages | 🟡 String Catalogs (`HealthMd/Localizable.xcstrings`, checked by `scripts/validate-apple-localizations.py`) | 🟡 `res/values-*` (checked by `LocalizationContractTest`) | planned | iOS: English plus 22 languages, including Danish, Finnish, Norwegian Bokmål, Polish and Swedish. Android also has Hungarian, Turkish, Indonesian, Vietnamese and Thai (iOS: #1153) and Hebrew, Urdu, Tamil and Traditional Chinese (iOS: #1154). In iOS's other 17 languages, setup, the Automations subscription notice and other newer text are still English (`apps/apple/scripts/fixtures/older-language-gaps.json`). iPhone and Apple Watch widgets and Siri phrases are translated in the five languages named above and English elsewhere. Exported files don't change with the language. |
| First-run onboarding | ✅ `onboarding.md` | ✅ `onboarding.md` | shared | Different step flows; same outcome (permissions → destination → unlock → ready). Android onboarding offers a Shared Setup entry point. |
| Health data permissions | ✅ `healthkit-permissions.md` | ✅ `health-connect-permissions.md` | shared | HealthKit type requests vs Health Connect category grants; Android adds a rationale activity (Health Connect policy). |
| Destination selection | ✅ `vault-folder-selection.md` | ✅ `folder-destination.md` | shared | Obsidian vault/iCloud/Files vs SAF folder picker (Drive/OneDrive/Syncthing/Obsidian Sync). |
| Share My Setup | ✅ `share-my-setup.md` (needs QA) | ✅ `share-my-setup.md` (needs QA) | planned | Contract `shared-setup/v2` is pre-canonical pending device QA on both; v2 is the one and only profile contract since the 2026-09-05 sunset (ADR-0006: v1 removed, default writers emit v2 exclusively, v1 input rejected as unsupported). Android page added 2026-09-05. |
| Metric selection | ✅ `metric-selection.md` | ✅ `metric-selection.md` | shared | Coverage and selection identities are owned by the [shared metric registry](../../packages/healthmd-core-rust/crates/healthmd-core/registry/metric-registry-v1.json); align identities only where semantics are proven equivalent. |

## Export core

| Capability | Apple doc | Android doc | Parity | Notes |
|---|---|---|---|---|
| Manual date-range export | ✅ `manual-export.md` | ✅ `manual-export.md` | shared | Free-quota accounting on both (10 free actions). |
| Export preview | ✅ `export-preview.md` | ✅ `export-preview.md` | shared | Android raw-snapshot preview additionally runs provider-native reads with no upload. |
| Export profiles | ✅ `export-profiles.md` | ✅ `export-profiles.md` | shared | Named configs, independent destinations/schedules; profiles never change the public schema. |
| Multi-format single run | ✅ `multi-format-export.md` | ✅ `multi-format-export.md` | shared | MD + Bases + JSON + CSV counts as one export action on both. |
| Zip archive toggle | 🟡 in `multi-format-export.md` | ✅ `zip-export.md` | shared | One DEFLATE zip per folder run with the loose export's files, same file names on both. Off by default. Shared Setup v2 imports `platform_extensions.apple.export.archive_files` and re-exports it only when an Apple extension was preserved. |
| Open in Obsidian after an export | 🟡 in `manual-export.md` | 🟡 in `manual-export.md` | shared | With Obsidian installed, the export-finished view and the result sheet offer it when the run wrote to a folder on the device; never for Drive, API, gateway or Mac exports. Both open `obsidian://open?vault=<folder name>`. iOS also resolves a folder nested inside one of Obsidian's own vaults to that vault's name. |
| Export history & retry | ✅ `export-history-retry.md` | ✅ `export-history-retry.md` | shared | Room-backed history on Android. |
| Roll-up summaries | ✅ `rollup-summaries.md` | ✅ `range-summary.md` (requested range) | shared | Range summary, and Range summary only, are on both; off by default. Android writes `rollup-summary` v9 (v11 for morning-ends sleep) with the shared core, pinned to Apple's fixtures; frozen v4 / analytical v5 are unchanged. Folder exports only on Android. Weekly, monthly and yearly roll-ups remain Apple-only. |
| Scheduled exports | ✅ `scheduled-exports.md` | ✅ `scheduled-exports.md` | platform-distinct | APNs-preflighted local notifications vs WorkManager + optional exact alarm, boot recovery, missed-date recovery. |
| Scheduled Today Refresh | ✅ `scheduled-exports.md` | ✅ `scheduled-exports.md` | shared | Completed-day runs can also refresh today's partial file (`export.scheduled-today-refresh`): Apple runs best-effort same-day refresh occurrences (3/6/12 h), Android profile schedules mirror those slots, and the Android single schedule offers a "past complete days + today" window paired with its sub-day cadence. |
| Overlapping runs of one automation (Queue / Skip) | 🟡 "If runs overlap" on the automation page (`ProfileRunOverlapPolicy`) | ✅ `scheduled-exports.md` | shared | `automation.run-overlap-policy`. Per-automation, device-local choice outside the profile and Shared Setup, Queue by default. Apple waits in process and orders every queued run; Android chains WorkManager work (`APPEND_OR_REPLACE` for Queue, `KEEP` for Skip) and holds at most one waiting run, which re-checks what is due when it starts. |
| Only update days that changed (scheduled exports) | ✅ `scheduled-exports.md` | ✅ `scheduled-exports.md` | shared | `export.scheduled-incremental-days`. Per automation: on for new ones, off for those saved before the setting. A run writes the look-back days whose health data changed, days whose file is missing, and today and yesterday; the page shows the last run and **Re-export everything**. Apple tracks changes with HealthKit anchors, Android with Health Connect changes tokens. Android exports the full window for other health sources, raw snapshots and folder exports with a range summary. |
| Include today in automation ranges | ✅ `scheduled-exports.md`, `apple-shortcuts.md` | ✅ `scheduled-exports.md`, `automation-intents.md` | shared | `automation.include-today`, off by default. A schedule's **Include today** ends each range on the day of the run by adding it to the look-back days, so the next run rewrites that partial day. The on-demand last-days action (Shortcuts Include Today / `EXPORT_LAST_DAYS` with the `INCLUDE_TODAY` extra) keeps N days and ends them today. |
| Weekly Archive gap reminder | ✅ local notification (`WeeklyGapNotification`) | ✅ `archive.md` | platform-distinct | Both count the seven days before today with no archive and, when above zero, schedule one Sunday 09:00 reminder that carries only the count and is removed at zero. Tapping opens the Archive with Export now over the oldest-to-newest gap (default range once filled). Neither asks for notification permission for it. Apple uses a calendar-trigger local notification; Android a unique WorkManager one-shot (`weekly-gap-reminder`) on the export channel. |
| Automated triggers | ✅ `apple-shortcuts.md` (App Intents) | ✅ `automation-intents.md` (Tasker/adb broadcasts, launcher shortcuts) | platform-distinct | OS automation surfaces differ by design. Both can turn the scheduled export on or off (Shortcuts "Turn Scheduled Export On or Off" / `SET_SCHEDULE_ENABLED` broadcast) and read a day's summary without exporting (Shortcuts "Get Health Summary for a Date" / `GET_HEALTH_SUMMARY` broadcast). Android's summary is off until enabled in Settings, because any app can call the receiver, and its HRV extra is RMSSD (`HRV_RMSSD_MS`), not SDNN. |
| API endpoint export | ✅ `api-endpoint-export.md` | ✅ `api-endpoint-export.md` | shared | Both POST a JSON envelope to a user endpoint; Android adds encrypted header storage and stricter framing/proxy-header rules. Both pick, add, edit and delete saved endpoints on an automation's Output page; a new one is selected for the automation. On Android an edited one is too, and a URL that isn't saved shows as "Current endpoint (not saved)". |

## Export formats

| Capability | Apple doc | Android doc | Parity | Notes |
|---|---|---|---|---|
| Markdown export | ✅ `markdown-export.md` | ✅ `markdown-export.md` | shared | Same template tiers and frontmatter workflow. |
| Obsidian Bases export | ✅ `obsidian-bases.md` | ✅ `obsidian-bases.md` | shared | |
| JSON export | ✅ `json-export.md` | ✅ `json-export.md` | platform-distinct | Same `healthmd.health_data` family, independently versioned: Apple v13 (+ typed WHOOP section), Android frozen v4 + analytical v5; per-record detail successors Apple v12 and Android analytical v7 (selected by an explicit Detailed category override). Proposed unified v9. |
| CSV export | ✅ `csv-export.md` | ✅ `csv-export.md` | shared | |
| NDJSON raw output | — (raw via CLI `--raw-format ndjson`) | ✅ `raw-snapshots.md` | android_only | Raw snapshot artifact format. |
| Filename templates | ✅ `filename-templates.md` | ✅ `filename-templates.md` | shared | Same placeholder vocabulary, including `{YR}`. The optional filename prefix (`filenamePrefix`, default empty) uses the same sanitizer on both apps, pinned by `packages/contracts/filename-prefix/cases.json`; Shared Setup v2 does not carry it on either. On Android it is set on an automation's Output page only. |
| Folder organization | ✅ `folder-organization.md` | ✅ `folder-organization.md` | shared | `{year}/{month}`, `{year}/{quarter}`. "Format folders" (`organizeFormatsIntoFolders`, default off) puts each aggregate format under `Markdown/`, `Bases/`, `JSON/` or `CSV/` before the date folders and drops the Bases `-bases` suffix on both apps; pinned by `ExportSettingsPathTest`. |
| Frontmatter customization | ✅ `frontmatter-customization.md` | ✅ `frontmatter-customization.md` | shared | |
| Date/time/unit preferences | ✅ `date-time-units.md` | ✅ `date-time-units.md` | shared | Date, clock, and display-unit preferences. The date property can use a Custom pattern (default `{day}-{month}-{year}`) with the same placeholders, validation and ISO 8601 fallback on both apps, pinned by `packages/contracts/date-property-patterns/cases.json`; Shared Setup v2 refuses it, as it does EU Dash. Android JSON stays frozen v4/analytical v5 with canonical numerics while Apple documents the v8 time-context and structured-unit contract. |
| Markdown template customization | ✅ `markdown-template-customization.md` | 🟡 in `markdown-export.md` | shared | |
| Write modes | ✅ `write-modes.md` | ✅ `write-modes.md` | shared | Overwrite / append / update-merge. |
| Daily note injection | ✅ `daily-note-injection.md` | ✅ `daily-note-injection.md` | shared | |
| Daily notes only (no aggregate files) | ✅ `daily-note-injection.md` | 🟡 device-folder exports and previews (manual, scheduled and automation runs, with either sleep-day setting) and direct CLI generated files write only the daily note; Google Drive, API-endpoint and Agent Data gateway exports are unsupported and fail before any health read or upload. Every path reads `ExportSettings.outputPlan` | shared | History counts one file per day in this mode. A day whose note is skipped (missing with creation off, or nothing to add) is recorded as failed and not retried, as on iPhone. Shared Setup v2 imports `platform_extensions.apple.daily_notes.only` and re-exports it only when an Apple extension was preserved for the profile (Android does not fabricate Apple-only fields). |
| Data dictionary | ✅ `data-dictionary.md` + generated reference | ✅ `data-dictionary.md` | shared | Same file (`_healthmd_data_dictionary.json`), location and layout; keys, units, metric ids and schema version are each platform's own, Android's generated from the shared registry. On for new installs on both; Android installs from before it stay off. Android writes it for folder and Google Drive exports, not yet for direct CLI exports. Shared Setup v2 imports `platform_extensions.apple.export.include_data_dictionary` and re-exports it only when an Apple extension was preserved. |

## Advanced data

| Capability | Apple doc | Android doc | Parity | Notes |
|---|---|---|---|---|
| Individual entry tracking | ✅ `individual-entry-tracking.md` | ✅ `individual-entry-tracking.md` | shared | Workouts / sleep stages / vitals timestamped files. File names, category folders and the `type` property follow iPhone for new Android installs (`{date}_{time}_{metric}`, pinned by `packages/contracts/individual-entry-filenames/path-matrix.json`); installs that predate it keep the earlier Android names, and the short `body` and `reproductive` folders and types, via stored flags (`iphoneNaming`, `iphoneCategoryNames`). Workout notes still differ in `type` (iPhone `workout`, Android `workouts`). Workout notes with a GPS route also get a `<note>.route.json` sidecar and a `route_file` frontmatter key on both platforms (identical bytes); Android routes carry altitude and horizontal accuracy only (Health Connect has no speed or course). |
| Workout details | ✅ `workout-details.md` | ✅ `workout-details.md` | shared | Android correlates by time window; page documents HC limitations honestly. |
| Per-category export detail | ✅ `time-series-data.md` | ✅ `csv-export.md` | shared | Default level plus per-category overrides ([per-group-export-detail.md](per-group-export-detail.md)); Android-only sleep sessions (`export.sleep-session-detail`). |
| Lossless source archive | ✅ `time-series-data.md` (`healthmd.healthkit_records` v1) | — | apple_only | Health Connect records are not HealthKit objects; UUID/relationship semantics cannot exist (`apple.lossless-healthkit-archive`). |
| Raw API snapshots | — | ✅ `raw-snapshots.md` (+ contract docs) | android_only | Separate archival product: immutable provider-native JSON/NDJSON + manifests/checksums; Fitbit/Oura/WHOOP/Withings provider bytes. |
| Raw changes backend | — | 🔧 `raw-changes-v1.md` | android_only | Change tokens + deletion tombstones. |
| Cloud provider connections | 🟡 dormant prototypes in `third-party-integrations.md` | ✅ `cloud-providers.md` | platform-distinct | Apple: typed WHOOP provider sections in v8 (beta-flagged) + dormant prototypes. Android: provider-native raw snapshots via OAuth. Not aliased. |
| Mood / State of Mind | ✅ `mood-state-of-mind.md` | — | apple_only | Health Connect has no State of Mind record. |
| Medication dose events | ✅ in `export-schema.md` | — | apple_only | HealthKit medication catalog; HC PHR is not equivalent. |
| Wrist vs skin temperature | 🔧 generated metric catalog (`docs/reference/generated/core/metric-catalog.md`) | 🔧 HC records in export | platform-distinct | Apple Watch wrist temperature ≠ Health Connect skin-temperature deltas/baselines. |
| HRV | 🟡 `export-schema.md` + generated catalog | 🟡 `widgets.md` note + metrics | platform-distinct | HealthKit SDNN ≠ Health Connect RMSSD — never merged. |

## Devices & sync

| Capability | Apple doc | Android doc | Parity | Notes |
|---|---|---|---|---|
| Direct CLI pairing | ✅ `cli-direct-iphone.md` | ✅ `direct-cli.md` | shared | New clients share selector 3's universal QR and 20-digit code while preserving legacy Apple selector 1 / Android selector 2; application v1/v2 remain distinct. iPhone serves query v3; Android does not. |
| Direct CLI wake window | ✅ `cli-direct-iphone.md` + RFC-0005 | ✅ `direct-cli.md` + RFC-0005 | shared | The same bounded P1 wait lets opening either app unblock the in-flight request. |
| Direct CLI push wake | ✅ `cli-direct-iphone.md` + RFC-0005 | 🟡 RFC-0005 P3 | planned | Opt-in APNs doorbell is available for enrolled iPhones; Android FCM, Play/F-Droid degradation, and physical qualification remain a concrete P3 target. |
| Mac as destination | ✅ `mac-sync.md` | — | apple_only | Android's desktop story is the CLI (`../android-desktop-destination.md`). |
| Manual IP / Tailscale | ✅ `manual-ip-sync.md` | 🟡 in `direct-cli.md` | shared | Connect-by-address on both. |
| CLI-triggered export | ✅ `cli-mac-iphone-export.md` | 🟡 in `direct-cli.md` | shared | Mac app broker on Apple; CLI direct on Android. |
| Home-screen widgets | ✅ `widgets.md` | ✅ `widgets.md` | shared | Native widget families are documented in their owning guides; Android substitutes Steps for Stand Hours (no HC Stand Hours) and excludes lock-screen measurement widgets (no Apple-style redaction). |
| Watch/wearable | ✅ `watch-app.md` | ✅ `wear-os.md` (+ runbook `wear-os-implementation.md`) | platform-distinct | watchOS app+widgets vs Wear OS tiles/complications; both phone/watch-authoritative or phone-only sensing. Android's implemented Wear preview is unpublished; current Play releases hide setup and disable sync. Its concrete requalification target and gates are owned by `apps/android/release-scope.json` and the completion audit. |
| Export progress Live Activity | 🟡 in `scheduled-exports.md`/`widgets.md` | — | apple_only | No Android equivalent (foreground service notification instead — 🟡 in `direct-cli.md`). |
| Agent/MCP local surfaces | ✅ `agent-local-api.md`, `local-mcp.md`, `evidence-packets.md`, encrypted store/executor pages | — | apple_only | Loopback agent API and MCP hosting live on the Mac app; CLI/MCP client itself is cross-platform (see CLI inventory rows). |

## Reports, purchase, privacy

| Capability | Apple doc | Android doc | Parity | Notes |
|---|---|---|---|---|
| Clinician report (PDF) | ✅ `clinician-report.md` | ✅ `clinician-report.md` | shared | One v1 architecture spec governs both (root `docs/features/clinician-report-v1.md`); 11 metrics, same privacy model. |
| Monetization | ✅ `full-access-unlock.md` | ✅ `lifetime-unlock.md` | platform-distinct | StoreKit 2 individual/family lifetime and family upgrade vs Google Play one-time lifetime; no recurring Apple subscription. Same 10-free-action quota concept. |
| Local-first privacy | ✅ `privacy-local-first.md` | ✅ `privacy-local-first.md` | shared | User-directed destinations and private spools; the portable CLI has no retained typed-query corpus. |
| Community & feedback | ✅ `community-feedback.md` | 🟡 README/Play surfaces | shared | Discord/GitHub on both; email feedback is Apple-settings only. |

## Guide coverage and release gates

- Share My Setup guides exist on both platforms, but the capability remains planned until the [v2 physical-device matrix](../qa/shared-setup-v2.md) is qualified. Page existence and a v2-only writer are not availability approval.
- Android Wear has separate maintainer and public guides because implementation, distribution, and physical qualification are distinct. Follow its completion audit and release scope, not historical emulator receipts alone.
- Android roll-up guidance remains absent until its planned v9 writer exists; frozen v4/analytical-v5 behavior is not silently upgraded.
- Track work and completion in the issue tracker, not another completed-task list here.

## Maintenance

- When a feature page is added to either tree, add/update its row here and in both platform indexes.
- Let `product-capabilities.json` own classifications and targets. When an approved capability changes, update affected guide pointers and customer-facing explanations; do not maintain a second metric/configuration catalog here.
- Never mark a pair `shared` to close a doc gap; either document the real difference or fix the gap.
