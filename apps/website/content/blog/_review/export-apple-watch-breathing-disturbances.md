# Breathing disturbances guide claim verification

Verified: 2026-12-04 by Claude (agent), method: traced. No device run. Apple pages read 2026-12-04; Health.md claims trace to repo files.

## Claims

- [x] Accelerometer, Elevated/Not Elevated, 30-day evaluation, 18+ and not diagnosed, Track Sleep required, 10 nights in 30 days, Browse > Respiratory > Breathing Disturbances, past month/6 months/year, Export PDF on notification, Browse > Respiratory > Set Up route, "not intended to diagnose" quote, supported models deferred to page: https://support.apple.com/120031
- [x] Health Checklist setup steps, feature not available in all countries/regions, notification includes PDF, not for under 18: https://support.apple.com/guide/watch/apd4e7713562/watchos
- [x] Validation document link only (not read for claims): https://www.apple.com/health/pdf/sleep-apnea/Sleep_Apnea_Notifications_on_Apple_Watch_September_2024.pdf
- [x] Identifiers and developer links: metric-catalog.md lines 78-79 (not rendered from Apple developer pages; no attribute spellings claimed).
- [x] Source archive only, iOS 18 (healthKit18), count / unitless, Respiratory: `docs-src/src/content/docs/reference/generated/core/metric-catalog.md` rows sleeping_breathing_disturbances, sleep_apnea_event.
- [x] Lossless Health Records Apple-only archive: `docs-src/src/content/docs/export.md` line 46, `reference/canonical-healthkit-records.md`, `format.md`.
- [x] Export All Health Data: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios
- [x] "Search called Browse" worded as "(called Search in some versions)"; low risk, menu caution stated.
- [x] Cloud pilot wording matches canonical-healthkit-records.md line 88.
- [x] No model list, no XML attributes, no normal ranges or interpretation.
