# Walking Steadiness guide claim verification

Verified: 2026-12-10 by Claude (agent), method: traced.

No device run or screenshot. Apple pages were fetched on 2026-12-10; Health.md claims trace to repository source and generated reference files.

## Claims

- [x] Definition, iPhone 8 or later, phone near waist, steady on flat ground, height set, sample every 7 days (longer if not enough mobility data), wheelchair status on = not recorded: https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/applewalkingsteadiness
- [x] OK / Low / Very Low descriptions (normal range / below normal / considerably below normal); the page states no percentages, so none are given: https://developer.apple.com/documentation/healthkit/hkapplewalkingsteadinessclassification
- [x] Show Information explains the levels, notification if steadiness becomes or stays low, setup path (Summary, profile, Health Checklist, Set Up for Walking Steadiness Notifications), exercises path, sharing notifications with someone close, iPhone 8 or later, pocket or holster near waist: https://support.apple.com/guide/iphone/monitor-your-walking-steadiness-iphff1bf03ed/ios. The guide section does not mention falls, so the page makes no fall-risk claim.
- [x] Apple Watch: stated only as "not described in the sources used"; no claim a watch cannot record it.
- [x] Export All Health Data route: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios. Identifiers `HKQuantityTypeIdentifierAppleWalkingSteadiness` and `HKCategoryTypeIdentifierAppleWalkingSteadinessEvent`: `apps/apple/docs/reference/generated/core/metric-catalog.md` lines 93 and 102.
- [x] Field `walking_steadiness_percent`, percent, daily latest, roll-up latest, JSON `mobility.walkingSteadinessPercent`: metric-catalog.md; `daily-json-fields.md`; `metric-examples.md`. Sample row `2026-03-15,Mobility,Walking Steadiness,92.0,%`, Markdown `- **Walking Steadiness:** 92.0%`, JSON `92`: `summary-day.csv` line 126, `summary-day.md`, `summary-day.json` (fictional). Value is percent (`HealthMetricsDictionary.swift` ~1415 multiplies the 0-1 value by 100).
- [x] Empty days are blank, not carried forward: `HealthKitManager.swift` fetchMobilityData uses `queryMostRecent` with a predicate bounded to the calendar day (`compatibilitySamplePredicate`, start to end of day), sorted by end date descending, limit 1; nil results are not written (exporters check for non-nil: CSVExporter ~713, MarkdownExporter ~1161).
- [x] Event type "Source archive only" (no daily field): metric-catalog.md line 102; archive requires Lossless Health Records, as described in the existing noise-levels and ECG guides and `/docs/export/`.
- [x] Privacy wording follows site rules: local folder workflow; Cloud pilot separate, opt-in, single-owner, not generally available.
