# Sleep Score guide claim verification

Verified: 2026-12-06 by Claude (agent), method: traced. No device run. Apple pages read 2026-12-06; Health.md claims trace to repo files.

## Claims

- [x] Components/points (50/30/20), 13-night bedtime consistency, interruptions definition, bands (Very Low 0-40 ... Very High 96+), Sleep app + Info button, "appears after you wake up": https://support.apple.com/guide/watch/apded441a669/watchos
- [x] Health > Browse > Sleep, 0-100 rating, Track Sleep must be on, 30% charge, 1 hour wear, latest iOS/watchOS, not on Apple Watch For Your Kids: https://support.apple.com/108906
- [x] Supported models: NOT claimed (neither page lists them). Readiness: NOT claimed (no Apple source found).
- [x] watchOS 26.2 band change: MacRumors 2025-11-04, dated context only, not an Apple-behaviour source.
- [x] Developer forum threads 800403 / 799857: pages returned an error when fetched on 2026-12-06; their content is NOT quoted or claimed. Terra docs cited as secondary report only (title/summary read).
- [x] HealthKit docs page content could not be fully read on 2026-12-06; the page makes no claim that every HealthKit identifier lacks a score. Page says "found no" rather than "Apple has none". Sleep records and stages: existing sleep guide and https://developer.apple.com/documentation/healthkit/hkcategoryvaluesleepanalysis.
- [x] Score history in Health app: NOT claimed.
- [x] Metrics exist in the Sleep group: `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift:391-398` (Total Sleep, Bedtime, Wake Time, Deep Sleep, REM Sleep, Core Sleep, Awake During Sleep, Time in Bed). No Sleep Score metric (grep of apps/apple/HealthMd returned none).
- [x] Export steps and noon-to-noon rule: traced via export-apple-health-sleep-data guide and sleep-date-attribution docs.
- [x] Privacy: local folder workflow; Cloud pilot described as separate, opt-in, single-owner, not generally available.
