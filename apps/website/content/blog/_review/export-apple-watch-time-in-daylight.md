# Time in Daylight guide claim verification

Verified: 2026-12-05 by Claude (agent), method: traced. No device run.

## Claims

- [x] Browse → Other Data → Time in Daylight; Motion Calibration & Distance; "automatically estimates how much time you spend outdoors in daylight each day"; turn-off paths on watch (Settings → Privacy & Security → Health) and iPhone (Watch app → My Watch → Privacy): https://support.apple.com/guide/watch/see-time-in-daylight-apd3ab22534c/watchos (fetched 2026-12-05; page lists no models or watchOS versions, so none are claimed).
- [x] Export All Health Data: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios
- [x] Record type `HKQuantityTypeIdentifierTimeInDaylight`: `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift:610` (id time_in_daylight, Other, min, cumulative). Developer page was not readable when fetched, so it is not cited.
- [x] Daily sum: `HealthKitManager.swift:4170` (querySum). Whole number: `HealthMetricsDictionary.swift:1534` (`Int(v)`), key `:269`.
- [x] `other.time_in_daylight_min`: `docs-src/.../generated/core/daily-json-fields.md:226`; catalog row `metric-catalog.md:230`; fictional example `metric-examples.md:2676`.
- [x] Missing vs zero: `HealthData.swift:899` (nil when no data). iPhone only: Health.md Apple app.
- [x] Not claimed: Android/Health Connect, models, watchOS version, launch date, benefits, accuracy.
- [x] XML excerpt is fictional and labelled.
- [x] Privacy: local folder workflow; Cloud pilot separate, opt-in, single-owner, not generally available.
