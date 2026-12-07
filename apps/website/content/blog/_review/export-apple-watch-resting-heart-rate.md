# Resting heart rate, walking average and Cardio Recovery guide claim verification

Verified: 2026-12-06 by Claude (agent), method: mixed (Apple/AHA pages fetched; product claims traced in source). No device run or screenshot.

## Claims

- [x] Heart Rate app on Apple Watch lets you view resting, walking, workout and post-workout heart rate: https://support.apple.com/en-us/120277. That page gives no measurement schedule, workout types or timing for these values, so the guide makes none; the Apple Watch User Guide and Health help pages fetched also did not.
- [x] HealthKit identifiers RestingHeartRate, WalkingHeartRateAverage, HeartRateRecoveryOneMinute: Apple developer pages linked in the guide (pages show titles only); `HealthKitManager.swift` lines 273-288 requests these types.
- [x] AHA: normal resting heart rate 60-100 bpm, seated or reclined, relaxed, feeling well: https://www.heart.org/en/health-topics/high-blood-pressure/the-facts-about-high-blood-pressure/all-about-heart-rate-pulse. No age charts or Cardio Recovery thresholds are given.
- [x] Health app paths (Browse → Heart → Cardio Recovery; Show All Data; Export All Health Data → export.zip/export.xml): Health app UI and https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios.
- [x] Latest sample per day: `HealthKitManager.swift` lines 3482-3486 and 3512 use `queryMostRecent`; the guide states it is not an average or every sample.
- [x] CSV labels: `CSVExporter.swift` lines 412-416 and 442-443; sample rows are lines 44, 45 and 53 of `docs-src/public/reference/generated/core/summary-day.csv` (fictional).
- [x] JSON keys: `JSONExporter.swift` lines 664-682. Markdown labels (Resting HR, Walking HR Average, Heart Rate Recovery): `MarkdownExporter.swift` lines 849-884. Frontmatter keys: `HealthMetricsDictionary.swift` lines 1188-1207.
- [x] Missing values omitted, not zero: exporters write rows only for non-nil values.
- [x] The "within your control" checks for Cardio Recovery (wear snugly, Heart Rate permission, end the workout on the watch) are general practical advice, not Apple-sourced claims about conditions.
- [x] Privacy wording follows site rules: local folder workflow, Cloud pilot separate, opt-in, single-owner, not generally available.
