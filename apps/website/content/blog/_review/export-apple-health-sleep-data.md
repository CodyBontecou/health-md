# Claim ledger: How to export Apple Health sleep data

Verified: 2026-10-25
Verified by: Codex (agent)
Method: traced

Scope: website guidance, existing exported examples, and source/documentation tracing. No simulator, device, UI automation, new capture, or real health export was run for this article. Existing metric-selection image was inspected as a file; the caption identifies Sleep as off and does not claim a completed sleep export. Host tests and the site build validate publication, links, and sample consistency, not device behavior.

## Claims

- [x] Manual iPhone folder export needs authorized Apple Health data and a writable Files destination, not a Mac. Preview precedes Export Data; users inspect written/skipped/failed results and the destination. Evidence: `docs-src/src/content/docs/iphone-first-export.md`, `folder-vault.md`, and `apps/apple/HealthMd/Shared/Managers/VaultManager.swift`. No claim that preview proves a file write succeeded.
- [x] Sleep metrics and labels include Total Sleep, Bedtime, Wake Time, Deep Sleep, REM Sleep, and Core Sleep. Evidence: `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift` sleep definitions; `docs-src/src/content/docs/metrics.md`. Availability is qualified by permissions, source, OS and app version. Inspected image: `docs-src/public/assets/docs/iphone-first-export/metric-selection.webp`; its Sleep row is off, exactly as captioned.
- [x] Summary, Detailed Time-Series, and Lossless Health Records have distinct purposes; the latter is Apple-only. Evidence: `docs-src/src/content/docs/format.md`, section Data Detail and profiles, and the generated format/canonical-record references. The article does not promise a complete archive or every stage on every device.
- [x] Sleep belongs to its local start date; late synchronization can require re-exporting that day. Evidence: `docs-src/src/content/docs/sleep-date-attribution.md` and `content/blog/why-sleep-is-in-yesterdays-note.md`. Monday-to-Tuesday example deliberately matches that reference. Canonical start/end details are not reconstructed from a daily total.
- [x] The CSV names, seconds units, compatibility summary widths and timestamped Sleep Stage row match the producer. Evidence: `apps/apple/HealthMd/Shared/Export/CSVExporter.swift` Sleep block and `apps/apple/docs/reference/generated/core/summary-day.csv`, published byte-identically at `docs-src/public/reference/generated/core/summary-day.csv`. The new excerpt preserves original rows and their source order; it is explicitly fictional, partial and not a complete night. `27,900 / 3,600 = 7.75` hours.
- [x] Value is mixed-type; filter Category/Metric/Unit before numeric analysis, and preserve CSV quoting. Evidence: the reusable CSV header entry in `verified-snippets.md` and the same producer fixture. The selected stage value is text with a duration; its row is not an extra nightly total. A focused publication test checks the new excerpt against both producer and published fixture and the article's inline copy.
- [x] In-bed and detailed stage samples can overlap; Apple also has asleepUnspecified. Evidence: Apple's `HKCategoryValueSleepAnalysis` documentation, checked 2026-10-25: https://developer.apple.com/documentation/healthkit/hkcategoryvaluesleepanalysis. The article explains data representation without offering sleep-quality or medical interpretation.
- [x] Existing source data, selected date, authorization, metrics, synchronization, units and destination can explain empty/different results. Empty output does not establish a zero or a specific permission state. Evidence: `docs-src/src/content/docs/troubleshooting.md`, `iphone-first-export.md`, `sleep-date-attribution.md`, and `reference/query-manifests-and-diagnostics.md`. The article does not claim HealthKit reveals all read-denial states.
- [x] App read/write permissions can be reviewed in Apple Health; Apple's native Export All Health Data is XML. Evidence: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios, checked 2026-10-25. The article links the existing broad export guide rather than claiming Health.md converts an XML archive.
- [x] Five free export actions and a lifetime unlock match the current iPhone product explanation. Evidence: `docs-src/src/content/docs/paywall.md` and `apple-health-to-csv/index.html`. Exact localized purchase price is not asserted. App Store URL is the registry's verified URL.
- [x] Schedules are OS-controlled targets and depend on source synchronization/protected-data access. Evidence: `docs-src/src/content/docs/scheduling.md` and `apps/apple/docs/features/scheduled-exports.md`. No exact execution guarantee or newly tested schedule is claimed.
- [x] Android shares the start-day convention but stage identities, source statistics and profiles must not be silently equated. Evidence: `docs/architecture/cross-platform-unification-policy.md`, `docs-src/src/content/docs/sleep-date-attribution.md`, and `health-connect-export/index.html`. No mobile implementation or export contract changed.
- [x] Folder export has no Health.md server copy by default, while providers govern their own copies. The optional single-owner pilot retains intentionally uploaded API exports, with no public signup or automatic sync. Evidence: `privacy-policy.html`, current `apple-health-export/index.html`, and reusable privacy/provider entries in `verified-snippets.md`. The public privacy checker covers the new article's built HTML in addition to general prohibited-claim scanning.
- [x] Links use the existing canonical CSV, first-export, date, format, scheduling, troubleshooting, Obsidian, Android and privacy surfaces. The new blog slug is generated by the existing build; the page receives canonical metadata and BlogPosting JSON-LD. Evidence: `scripts/build-blog.mjs` and built-site link validation. The ledger itself is not published.

## Sleep-date clarification — 2026-10-27

- [x] Supersedes earlier unconditional local-start-date shorthand. Daily compatibility sleep summaries use a local noon-to-noon journal window; after-midnight sleep can belong to the previous journal date. Raw/canonical ownership and typed session timestamps are separate. Evidence: Apple HealthKitManager sleepWindow/fetchSleepData and Apple export-schema Day ownership; Android SleepJournalSummary and android-sleep-journal-summary.md; the reusable sleep registry entry. Existing CSV/JSON fixtures, calculations, app behavior and other article validation are unchanged. This correction was source-traced, not a new device or third-party app execution.

## Oura cross-link — 2026-11-19

- [x] One sentence added to "Before you start" linking /blog/export-oura-data/ for ring or other wearable sources. It claims only that the wearable's app must write sleep to Apple Health and that the Oura guide lists what Oura shares; Oura's Apple Health Integration page (read 2026-11-19) lists Sleep as exported to Apple Health. No other body or frontmatter change.

## Native-answer refresh — 2026-11-23

Verified: 2026-11-23. Method: mixed (source-traced; Apple pages checked, no device run). Scope: title, description, lead, new "short answer" table, new native export.xml section, three FAQ entries, one privacy-paragraph edit.

- [x] The Health app has no sleep-only export; Export All Health Data covers all data and yields export.zip with export.xml. Evidence: Apple Support https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios. The "no sleep-only option" statement is an absence claim based on that page describing only the all-data export.
- [x] Sleep records are `Record` elements with type `HKCategoryTypeIdentifierSleepAnalysis` and startDate/endDate/sourceName/value attributes. Evidence: https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier/sleepanalysis for the identifier; attribute names are the Apple Health export.xml Record format, also described in /blog/apple-health-xml-export/. The snippet is fictional.
- [x] Value names InBed, AsleepUnspecified, AsleepCore, AsleepDeep, AsleepREM, Awake correspond to HKCategoryValueSleepAnalysis cases inBed, asleepUnspecified, asleepCore, asleepDeep, asleepREM, awake. Evidence: https://developer.apple.com/documentation/healthkit/hkcategoryvaluesleepanalysis. That page is script-rendered and the fetch tool returned only the title, so the case list comes from the API as known, not a page excerpt. The `HKCategoryValueSleepAnalysis` prefix in XML is the export spelling. Only these six names are used.
- [x] In-bed intervals can overlap stage intervals; several sources can record one night; do not sum every row. Evidence: same Apple page (existing 2026-10-25 claim); the multi-source point is general HealthKit sample behavior and is phrased as a caution. No claim about how Apple's Sleep chart deduplicates.
- [x] Stage names Core, Deep, REM. Evidence: https://support.apple.com/guide/watch/track-your-sleep-apd830528336/watchos.
- [x] Bedtime/wake guidance (earliest start, latest end of asleep intervals for one source, journal-day rule). Evidence: /docs/sleep-date-attribution/ and the Health.md Bedtime/Wake definitions in `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift`. This is guidance for the native XML, not a claim about converter output.
- [x] Health.md exports the selected sleep metrics, 5 free export actions then a single lifetime unlock; native archive is free (Apple provides it without charge as a Health feature, no price on the Apple page). Evidence unchanged from earlier entries.
- [x] Privacy paragraph keeps the local folder workflow and the separate, opt-in, single-owner, not-generally-available Cloud pilot wording; only the native-archive sentence changed to a pointer.
- [x] Internal links added: /blog/apple-health-xml-export/, /blog/apple-health-export-xml-workout-distance/ (existing posts). Reciprocal sentence added to /blog/apple-health-xml-export/; /blog/why-sleep-is-in-yesterdays-note/ already links here.

## Respiratory rate inbound link — 2026-11-28

- [x] One contextual sentence links to /blog/export-apple-health-respiratory-rate/ in "If sleep data is missing or looks different". It only states that respiratory rate exports separately (see that guide's ledger). `updated` bumped.

## Pricing refresh — 2026-12-04

Method: traced. No device run.

- [x] Supersedes the earlier "five free export actions" / lifetime-only pricing claims above. The published pricing line now says weekly or yearly subscriptions, a 7-day free trial for eligible subscribers, or a one-time Lifetime purchase (or links to /docs/paywall/ for those terms). The iPhone app allows one free export before paid access (`PurchaseManager.freeExportLimit = 1` in `apps/apple/HealthMd/Shared/Managers/PurchaseManager.swift`); plans and trial terms follow `apps/apple/docs/features/full-access-unlock.md` and `docs-src/src/content/docs/paywall.md`. No price is asserted; the App Store shows localized prices.
