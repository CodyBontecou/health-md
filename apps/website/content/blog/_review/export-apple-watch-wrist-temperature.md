# Wrist temperature guide claim verification

Verified: 2026-11-28 by Claude (agent), method: traced. No device run. Apple page read 2026-11-28; Health.md claims trace to repo files.

## Claims

- [x] Models (Series 8 or later, any Ultra, SE 3), Sleep Focus 4 hours for about 5 nights, baseline after about 5 nights, "Needs More Data", Health → search Body Measurements → Wrist Temperature, Cycle Tracking quote, not a thermometer/medical device, "relative changes from your established baseline": https://support.apple.com/102674
- [x] Vitals app lists wrist temperature: https://support.apple.com/guide/watch/apd15aa7ed96 (quoted in respiratory-rate ledger); overnight vitals https://support.apple.com/120142; Track Sleep: https://support.apple.com/en-us/108906.
- [x] Absolute vs deviation as stored by HealthKit: NOT claimed. Developer page content was not available when fetched; page says so.
- [x] Metric: `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift:452` (°C, mostRecent, default on, identifier); `HealthMetricsDictionary.swift:1225-1226` (two decimals); `HealthKitRecordCatalog.swift:462` degC.
- [x] Catalog row, noon-to-noon note: `docs-src/.../metric-catalog.md` line 82 and line 16; JSON `vitals.wristTemperature`: `daily-json-fields.md:565`; CSV row `csv-row-contracts.md:255`; fictional example `metric-examples.md:762` (summary-day.csv does not exist in the repo).
- [x] Not-claimed: which day a night lands on; normal ranges; illness/fever.
- [x] Unquoted-by-Apple items are labelled as such. °F formula is arithmetic.
- [x] Privacy: local folder workflow; Cloud pilot described as separate, opt-in, single-owner, not generally available.
