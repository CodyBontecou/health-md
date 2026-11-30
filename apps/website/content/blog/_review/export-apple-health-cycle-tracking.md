# Apple Health Cycle Tracking export claim verification

Verified: 2026-11-30 by Claude (agent), method: traced.

No device run was possible (no iPhone, simulator or cycle data). Apple's Export All Health Data and Cycle History PDF were NOT executed; the post says so and makes no claim about the contents of either beyond Apple's text. Samples come from synthetic generated fixtures.

## Claims

- [x] PDF path and range: Health > Browse > Cycle Tracking > Your Cycles > Cycle History > Export PDF; last 12 months, or a single cycle. Source: https://support.apple.com/en-us/120356 (read 2026-11-30). The page does not say whether symptoms are in the PDF; the post says so and doesn't claim either way.
- [x] Watch logging: Cycle Tracking app, Log > Period > flow level; other categories for symptoms/spotting; entries appear in the Cycle log on iPhone. Source: https://support.apple.com/guide/watch/apd26429adf0 (read 2026-11-30). "No separate export on the watch" is an inference: the post only states exports start from the iPhone, where the data is in Health.
- [x] Export All Health Data steps: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios (as cited in the State of Mind guide); export.zip/export.xml covered by apple-health-xml-export.
- [x] HK identifiers: menstrualFlow, intermenstrualBleeding, ovulationTestResult, cervicalMucusQuality, sexualActivity, basalBodyTemperature match `healthKitIdentifier` values in `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift` (lines 541-545) and `metric-catalog.md` lines 72, 161-165. Developer URLs follow Apple's documentation URL scheme; not fetched. Statement that category records store a code (not text) is general HealthKit behaviour (HKCategorySample.value is an integer); "start and end date and the app that wrote it" is general HKSample behaviour.
- [x] Daily keys menstrual_flow (latest category), intermenstrual_bleeding (spotting count), ovulation_test, cervical_mucus, sexual_activity (count), basal_body_temperature (°C, latest): `metric-catalog.md` rows above (aggregation mostRecent/count). Metric display names (Menstrual Flow, Spotting, Ovulation Test Result, Cervical Mucus Quality, Sexual Activity, Basal Body Temperature) match the catalog.
- [x] Samples: Markdown keys from `summary-day.md` lines 21, 50, 85, 143, 155, 176; CSV rows verbatim from `summary-day.csv` lines 77, 186-190 (ordered: Vitals first); JSON `reproductiveHealth` object from `summary-day.json` lines 308-314 and `basalBodyTemperature` at line 600.
- [x] Source archive only list: `metric-catalog.md` lines 166-176 (contraceptive, pregnancy, pregnancy test, progesterone test, lactation, bleeding during/after pregnancy, irregular/infrequent/prolonged periods, persistent intermenstrual bleeding). "Source archive only" taken as the catalog says; /docs/format/ linked for detail settings.
- [x] Menu path Export > Health Metrics > Reproductive Health follows the category name (`HealthMetrics.swift` line 31) and the path used in the State of Mind guide; not clicked through on a device.
- [x] Predictions/fertile window/ovulation estimates: grep of HealthKitManager.swift and the metric catalog found no such metric; the post says none are exported as such and doesn't claim what Apple's files contain. Apple's wrist temperature statement is not repeated; linked to the wrist temperature guide.
- [x] Clue: https://support.helloclue.com/hc/en-us/articles/20199556038813 cited only as the description of what Clue shares; details live in export-clue-data.
- [x] Local storage / Cloud pilot wording matches the State of Mind guide and site rules; no claim that Health.md has no cloud.
- [x] Inbound links added in export-apple-watch-wrist-temperature, export-clue-data, export-apple-health-data-pdf; added to the CSV/analysis cluster in scripts/build-blog.mjs.
- [x] Inbound related link: export-apple-health-state-of-mind `related` swaps export-apple-health-data-to-obsidian (still linked from its body and 10 other guides) for this guide, as test/blog-related-guides.test.mjs requires every guide to have one.
