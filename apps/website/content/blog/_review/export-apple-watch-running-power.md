# Apple Watch running power guide claim verification

Verified: 2026-12-02 by Claude (agent), method: mixed.

No device run or screenshot. Apple pages were read on 2026-12-02; Health.md claims trace to repository source and generated fixtures.

## Claims

- [x] Form metrics and their definitions/units; running power measured during an Outdoor Run; where metrics appear (Metrics 2 view, power view); no watch models named; metrics can be changed per view: https://support.apple.com/guide/watch/apd1f24d4d35/watchos (read 2026-12-02).
- [x] Outdoor Run started from the Workout app; completed workouts viewable in the Fitness app on iPhone; running power listed among metrics: https://support.apple.com/guide/watch/apd73a43493f/watchos (read 2026-12-02).
- [x] Export All Health Data, export.zip, export.xml: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios.
- [~] HealthKit identifiers: the developer.apple.com pages render client-side and their body text could not be fetched; identifiers are traced to `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift` lines 477-481 and `SystemHealthStoreAdapter.swift`. Page makes no claim about Apple's introduction versions or unit attributes in export.xml. Health app search by name is hedged; no Apple page was read for category paths.
- [x] Daily averages (discreteAvg, enabled by default): HealthMetrics.swift 477-481; `HealthKitManager.swift` ~3896-3907 (queryAverage over the day).
- [x] CSV rows and units (Running Speed m/s etc.): `CSVExporter.swift` lines ~717-729; sample rows from `docs-src/public/reference/generated/core/summary-day.csv` lines 127-131 (fictional; timestamp column omitted there as in the file). JSON `runningPowerW`: `JSONExporter.swift` line 977.
- [x] Per-workout averages for running workouts, including Running Avg Power: `SystemHealthStoreAdapter.swift` lines ~1090-1105 (case .running, workout predicate), `CSVExporter.swift` line ~794-795, csv-row-contracts.md lines 275-280.
- [x] No training advice, no value ranges; blank-metric cause limited to what Apple documents; comparison paragraph limited to "may not match other devices". Privacy wording follows site rules.
