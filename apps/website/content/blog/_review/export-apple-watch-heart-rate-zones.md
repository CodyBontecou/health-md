# Heart rate zones guide claim verification

Verified: 2026-12-11 by Claude (agent), method: traced. No device run.

## Claims

- [x] Zones are a percentage of max heart rate, automatically calculated, personalized from health data, date of birth required, Digital Crown Heart Rate Zone view, Manual edit paths on watch and iPhone, only zones 2-4 editable, Fitness > Sessions > workout > Show More > estimated time in each zone graph: https://support.apple.com/guide/watch/view-heart-rate-zones-apd897dccddf/watchos (fetched 2026-12-11).
- [x] "Apple publishes no formula": the page states none; stated as absence on that page only. Third-party methods labelled as such, not attributed to Apple.
- [x] Heart rate is a sample type, no zone type in pages checked: developer.apple.com HKQuantityTypeIdentifier.heartRate and HKWorkout.
- [x] Health.md zones: `apps/apple/HealthMd/Shared/Models/HealthData.swift` `heartRateZones(maxHeartRateReference: 174)`: reference = max(174, observed max); percentages 0.50..1.00; labels Recovery/Aerobic/Tempo/Threshold/Max; interval until next sample, clipped to startTime+duration.
- [x] Markdown summary line and Zone/Label/Range/Time table: `Export/MarkdownExporter.swift` ~1262-1280.
- [x] `heart_rate_zones` frontmatter zoneN with label, range, seconds, duration: `Export/ExportHelpers.swift` 305-312.
- [x] Entry notes: `Managers/IndividualEntryExporter.swift` 444 (frontmatter) and 561-570 (table under "## Heart Rate Zones").
- [x] JSON workout `timeSeries.heartRate` with timestamp and value: `Export/JSONExporter.swift` ~1148-1160. No zone output in JSON (grep of JSONExporter/CSVExporter: no zone code).
- [x] Sample table and Python are fictional and labeled; ranges match the code for a 174 reference: boundaries round(174*p) = 87, 104, 122, 139, 157, 174; upper bound = next boundary - 1, last = 174 (HealthData.swift 1359-1363) giving 87-103, 104-121, 122-138, 139-156, 157-174.
- [x] Sample-gap and paused-time explanations follow the HealthData.swift loop; wrist-reading note is general, no numbers.
- [x] Privacy/Cloud wording matches the other Apple Watch guides.
- [x] No training or medical advice, no Apple formula claim.
