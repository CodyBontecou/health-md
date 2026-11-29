# Export Apple Watch Activity rings claim verification

Verified: 2026-11-25 by Claude (agent), method: traced.

No device run, export click-through or visual QA was performed. Claims trace to the generated metric catalog, CSV row contracts, docs source and Apple documentation. This job had no network access, so Apple pages were cited from the brief and were not opened.

## Claims

- [x] Native export path (Health → picture/initials → Export All Health Data, `export.zip`): https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios, as cited in the existing workouts ledger. `export.xml` as the large XML with records and workouts is traced in `_review/export-apple-health-workouts.md`.
- [x] HKActivitySummary carries Move, Exercise, Stand values and goals: https://developer.apple.com/documentation/healthkit/hkactivitysummary (from the brief; not fetched here). The post makes no claim about XML attribute names, and no real export was checked.
- [x] Table rows (Active Energy `active_calories` kcal sum; Exercise Time `exercise_minutes` min sum; Stand Hours `stand_hours` hours count; Stand Time `stand_time_minutes` min sum; Move Time `move_minutes` min sum): `docs-src/src/content/docs/reference/generated/core/metric-catalog.md` lines 33-38. Summary CSV labels and units in `csv-row-contracts.md`. HealthKit identifiers (appleExerciseTime, activeEnergyBurned, appleStandHour) match the catalog.
- [x] Activity Summary is archive only, with documented observed fields date and active_energy: metric-catalog row `activity_summary` ("Source archive only") and `specialized-records.md` Activity summary section. Goals, ring-closed and badges are therefore not daily fields; the post invents none.
- [x] CSV and JSON are one file per day; the CSV header and five-field summary rows: `docs-src/src/content/docs/format.md` lines 10-11 and `csv-row-contracts.md`. JSON units object: `daily-json-fields.md` (`$["units"][...]` for each key).
- [x] Steps (Health Metrics → Activity, choose format, Preview, writable folder, verify saved file) follow the same wording as `export-apple-health-steps-data.md` and `iphone-first-export.md`. Manual export needs no Mac: existing guides.
- [x] Source/time-zone/iPhone-only caveats are hedged; no promise of an exact match with the Fitness app. "No documented Fitness export" is stated as the absence of a documented one; Apple documents the export in Health (Apple Support link above). iPhone-only Move data is hedged.
- [x] Excel path: `/apple-health-to-csv/` combiner (FAQ: appends Health.md CSV files locally) and `/blog/apple-health-to-excel/`; links not duplicated.
- [x] Privacy: local folder export workflow; Cloud pilot described as separate, opt-in, single-owner, not generally available, per repository notes.
- [x] Pricing: the brief asked for "5 free export actions, followed by a single lifetime unlock", but `docs-src/src/content/docs/paywall.md` says there is no local free-export allowance and lists weekly/yearly/Lifetime access. The post therefore links to /docs/paywall/ and makes no free-allowance claim. App Store URL from the brief.
- [x] Apple Support Activity rings page was not cited: it could not be opened in this job to verify the URL.
