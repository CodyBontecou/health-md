# Apple Watch VO2 max guide claim verification

Verified: 2026-11-25 by Claude (agent), method: traced.

No device run or screenshot was performed. Apple claims cite Apple's support article read on the verification date; Health.md claims trace to repository source and generated fixtures.

## Claims

- [x] Cardio Fitness is an estimate of VO2 max from heart rate and motion sensor data; range 14-65 mL/kg/min; classifications for 20 and older; inputs age, sex, weight, height, medications; overestimate caveat: https://support.apple.com/en-us/108790.
- [x] Only Outdoor Walk, Outdoor Run and Hiking count; indoor and gym-equipment workouts do not; Apple Watch Series 3 or later; 24 hours of wear plus several workouts and passive measurements before the first estimate: https://support.apple.com/en-us/108790.
- [x] Health path (Browse, Heart, Cardio Fitness; iPad sidebar), low-fitness notifications, and the Update under Update Your Data option: https://support.apple.com/en-us/108790. No refresh schedule is claimed; forum fixes are deliberately omitted.
- [x] Export All Health Data route, export.zip and export.xml: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios. Identifier HKQuantityTypeIdentifierVO2Max: https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/vo2max and `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift` (vo2_max, "Cardio Fitness", mL/kg/min, mostRecent, isEnabledByDefault true).
- [x] Latest sample with start before end of day; carried forward = start before start of day; age = start of day minus sample start (0 floor): `apps/apple/HealthMd/Shared/Managers/HealthKitManager.swift` lines ~3258-3296.
- [x] CSV row names, JSON field names and Markdown line/sub-bullet wording: `apps/apple/docs/reference/generated/core/csv-row-contracts.md`, `MarkdownExporter.swift` lines ~807-829 and `docs-src/public/reference/generated/core/summary-day.md`. The CSV excerpt is the header plus lines 34-39 of `docs-src/public/reference/generated/core/summary-day.csv` (fictional, day 2026-03-15).
- [x] Missing values omitted rather than zero: exporters write rows only for non-nil values (HealthKitManager sets vo2Max only when a sample exists).
- [x] No Android claim, no reference ranges and no medical interpretation are made. Privacy wording follows site rules: local folder workflow, Cloud pilot separate, opt-in, single-owner, not generally available.
