# HealthKit Permissions

## Status

- **Docs status:** draft
- **Video priority:** high
- **Primary screen:** Onboarding → Health Data Access; Export → Health Metrics
- **Source files:** `HealthMd/Shared/Managers/HealthKitManager.swift`, `HealthMd/Shared/Managers/HealthKitRecordCatalog.swift`, `HealthMd/iOS/Views/MetricSelectionView.swift`

## What it does

HealthKit permission controls which Apple Health values Health.md may read on iPhone. Metric Selection independently controls which summaries and lossless source records Health.md requests/exports.

Health.md uses public HealthKit/WorkoutKit APIs only. Normal local exports do not upload health data to a Health.md server.

> **Clinical Health Records:** the iOS/iPadOS app declares the `health-records` and Apple-approved `verifiable-health-records` entitlements. Clinical Records and Clinical Documents are opt-in categories: Apple's separate Health Records prompt appears only after you enable one of their metrics, never in the general **Grant Access** request. Apple offers Health Records only in supported regions; where `HKHealthStore.supportsHealthRecords()` is false the categories report `unsupported`.

## Standard setup

1. During onboarding, tap **Grant Access**.
2. Choose readable categories in Apple's Health sheet.
3. Open **Export → Health Metrics** and choose what to export.
4. Leave **Lossless Health Records** on if you need canonical source records.
5. Revisit Apple Health → Apps → Health.md to adjust ordinary read permissions.

## Permission privacy

For many read types, HealthKit intentionally does not tell an app whether access was denied. A denied read can look like a successful query with zero records. Health.md reports the public result and cannot bypass or reliably distinguish that privacy behavior.

Therefore:

- `success` + `record_count: 0` means the query completed empty from the app's perspective;
- it is not proof the user has no Health data;
- `failure`, `unsupported`, `skipped`, and `cancelled` remain distinct diagnostics;
- partial capture is never labeled complete.

## Separate authorization and capabilities

Some selected data is not covered by onboarding's standard read sheet:

| Data | Behavior |
|---|---|
| Medications | Apple's per-medication selector on iOS 26+; only selected medications are read. |
| Vision prescriptions | Apple's per-object selector on supported runtimes. |
| Clinical records | Apple's separate Health Records sheet, requested only when a Clinical Records metric is enabled (iOS/iPadOS only). |
| CDA and verifiable clinical documents | Apple's one-time document/record selector, opt-in (iOS/iPadOS only). |
| WorkoutKit schedules | Separate read-only capability path, no ordinary HealthKit prompt. |

Available special categories are opt-in and excluded from broad Select All/default category enablement. Unsupported runtime APIs are reported `unsupported`; ungranted/unprompted special access is `skipped` rather than successful empty.

ECG, audiogram, heartbeat series, scored assessments, State of Mind, quantities, categories, correlations, workouts, routes, Activity summaries, and characteristics use their applicable standard/runtime-aware HealthKit paths.

## Source completeness

With Lossless Health Records on, JSON/CSV includes a query manifest showing exact type, operation, interval, status, count, and safe error detail. One failed child query retains successful siblings and marks the archive `partial`.

When canonical archive capture is off, output says `raw_capture_status: not_requested`. Detailed Time-Series may still retain selected compatibility samples; that status describes only the archive.

## Tips

- When an export reports authorization-not-determined errors, Export Permission Guidance identifies the affected types where possible and offers Request Access. It cannot identify privacy-hidden read denials from successful empty queries.

- Grant only categories you want Health.md to read.
- Opt into medications and vision prescriptions deliberately.
- Check the manifest instead of inferring permission from a missing field.
- Keep both apps current for Connected Mac capability negotiation.
- Device lock protects HealthKit and can block scheduled/CLI reads until unlocked.

## Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| Ordinary metric missing | Permission off, metric off, no data, or read hidden | Check Health app, selection, and manifest. |
| Empty query despite known data | HealthKit may be hiding denied read access | Revisit Apple Health permissions; Health.md cannot distinguish denial. |
| Medication/Vision locked | Unsupported OS or selector incomplete | Use supported OS and complete separate selection. |
| Clinical record metric unavailable | Health Records are unsupported in this region/device, or you are on watchOS/macOS | Enable it on an iPhone or iPad in a supported region; clinical records are never read on Mac directly. |
| Archive partial | One requested branch failed/skipped/unsupported/cancelled | Inspect manifest and retry recoverable paths. |
| Scheduled export cannot read | Device locked/protected | Unlock and use pending recovery. |

## Video outline

- **Suggested title:** Understand Apple Health Permissions and Empty Results
- **Hook:** “A missing sample can mean no data, no selection, or a privacy-hidden denial.”
- **Demo flow:** ordinary authorization, metric selection, available medication/vision selectors, and manifest outcomes; show the opt-in Clinical Records prompt and a clinical export.

## Implementation notes

- `HealthKitRecordCatalog` derives standard authorization from reviewed runtime-available descriptors.
- `HealthKitManager` keeps standard, medication, vision, document, verifiable, and WorkoutKit paths separate; the document/clinical paths are compiled in only for the iOS app (`HEALTHMD_HEALTH_RECORDS_ACCESS`, `HEALTHMD_VERIFIABLE_HEALTH_RECORDS_ENTITLEMENT`), and clinical types are excluded from the broad authorization request.
- Errors are isolated and safely described without logging clinical content/PHI.
- macOS does not query HealthKit; iPhone prepares local/API/Connected Mac records.

All Time export and preview actions rediscover readable coverage for the selected metrics before admission. Capture uses those resolved bounds without changing saved date preferences. A failed earliest-date query or empty discovery blocks the action. Selected metrics with no queryable history (clinical records, attachments, and types the build or OS lacks) do not block it; they export for the range the other metrics establish. The Export tab and Export now sheet describe the resolved All Time range for day counts and size estimates, but that display never admits an export; limited or unknown history authorization remains separately disclosed and never becomes a claim of full access. A changed selection or cancelled action cannot admit a stale result.
