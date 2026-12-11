# Apple Watch calories guide claim verification

Verified: 2026-12-11 by Claude (agent), method: traced. No device run.

## Claims

- [x] MAPE 4.43% heart rate, 8.17% steps, 27.96% energy expenditure; 56 studies; journal Physiological Measurement: Ole Miss release https://olemiss.edu/news/2025/06/apple-watch-accuracy-study/index.html (direct fetch returned 403; figures, 56 studies and journal were read in the MedicalXpress copy https://medicalxpress.com/news/2025-06-wearable-tech-results-varying-accuracy.html). The paper itself (Choe & Kang, 2025) was not opened; the page says it quotes the news release.
- [x] Shcherbina et al. 2017, J Pers Med 7(2):3, https://pmc.ncbi.nlm.nih.gov/articles/PMC5491979/ (fetched): seven devices incl. Apple Watch, 60 volunteers, quote "No device achieved an error in EE below 20 percent". No other figure quoted.
- [x] Apple personal-info use and calibration (outdoor walk/run, ~20 minutes, calibration continues, improves calorie accuracy in Workout): https://support.apple.com/en-us/HT204516 (fetched 2026-12-11). Wrist detection was not on that page and is not claimed.
- [x] Names, keys, units, sum aggregation, HK identifiers: `docs-src/.../metric-catalog.md` lines 34-35 and `HealthMetrics.swift` 404-405. Dietary Energy kcal: catalog line 117.
- [x] CSV rows `Activity,Active Calories,…,kcal` and `Activity,Basal Energy,…,kcal`: `apps/apple/HealthMd/Shared/Export/CSVExporter.swift` 344-348 (the brief's docs/reference/generated/core/summary-day.csv does not exist in this repo).
- [x] Native export path: Apple Support share-health-data guide, as cited in existing ledgers. Record type names follow the HealthKit identifiers above.
- [x] Move ring corresponds to Active Energy; sources/time-zone caveats; one file per day; no ring goals: `_review/export-apple-watch-activity-rings.md`. Health.md does not export goals (the existing page says goals are not daily fields).
- [x] Definitions of Active/Resting Energy follow the brief; Apple's HealthKit pages and Apple Watch activity pages returned no definition text in this job, so no Apple quote is attributed.
- [x] Dropped as unsourced: energy-unit change, Health app navigation paths, calories while not wearing the watch, FIU study.
- [x] Fictional table labeled fictional; no medical or weight-loss advice.
- [x] Privacy: local folder workflow; Cloud pilot separate, opt-in, single-owner, not generally available.
