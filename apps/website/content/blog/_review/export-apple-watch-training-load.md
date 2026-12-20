# Training Load guide claim verification

Verified: 2026-12-09 by Claude (agent), method: traced. No device run.

## Claims

- [x] 7-day vs 28-day definition, well below to well above scale, Activity app > Workload button > Digital Crown, tap load below graph, Filter button, link to "Rate your effort", no reasons for blank listed: https://support.apple.com/guide/watch/apde4c07a6cf (fetched 2026-12-09)
- [x] Effort estimated after cardio workouts, edit via Digital Crown/Done, Effort in summary, Fitness app > Sessions > workout > Effort: Apple Watch User Guide "End and view a summary of your workout" (found via search result summary; the page itself was not fully readable in our fetch, so wording is kept general and no 1-10 scale or strength/yoga claim is made).
- [x] "Apple ties calculation to effort rating": training load page links to Rate your effort; stated softly.
- [x] Identifiers, iOS 18: `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift` lines 424-425 (isArchiveOnly true, healthKit18); catalog rows 53-54 in `docs-src/.../generated/core/metric-catalog.md`.
- [x] physical_effort kcal/hr/kg, HKQuantityTypeIdentifierPhysicalEffort: catalog line 43.
- [x] Workout effort relationship query and linking effort samples to workouts: `apps/apple/HealthMd/Shared/Protocols/SystemHealthStoreAdapter+CanonicalWorkouts.swift` lines ~336-352, 657-695.
- [x] Developer links are references only; "no Training Load data type" is limited to the pages checked and the catalog (grep of catalog).
- [x] Lossless Health Records Apple-only archive: `export.md`, `canonical-healthkit-records.md`, `format.md` (as in breathing-disturbances ledger).
- [x] Export All Health Data: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios
- [x] Cloud pilot wording matches canonical-healthkit-records.md.
- [x] No XML attributes, no training advice, no Apple algorithm claims.
