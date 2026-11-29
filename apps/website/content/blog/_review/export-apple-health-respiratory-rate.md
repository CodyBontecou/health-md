# Respiratory rate guide claim verification

Verified: 2026-11-28 by Claude (agent), method: traced. No device run. Apple pages read 2026-11-28; Health.md claims trace to repo files.

## Claims

- [x] Vitals lists overnight respiratory rate; Series 12/Ultra 4 HRV replaces sleep duration; "not intended for medical use": https://support.apple.com/guide/watch/apd15aa7ed96 and https://support.apple.com/120142 (7 days to establish typical range; sleep must be set up with Sleep Focus; loose fit quote; Digital Crown; daytime vitals only Series 12/Ultra 4).
- [x] Health path Search → Respiratory → Respiratory Rate → Show More Respiratory Rate Data; Sleep entry range; "Respiratory Rate measurements are not intended for medical use"; turn-off paths; breathing rate wording: https://support.apple.com/guide/watch/track-your-sleep-apd830528336/26/watchos/26. Search button called Browse in older versions: Apple search summary of the same page (not re-confirmed verbatim; worded as Apple's sleep article calls it, low risk).
- [x] Track Sleep with Apple Watch required, 1 hour per night, under-13 unavailable, Comparisons quote: https://support.apple.com/en-us/108906.
- [x] Health → Browse → Vitals: https://support.apple.com/120142. Regional wording differences: stated as a caution only.
- [x] Export All Health Data: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios (as in apple-health-xml-export ledger).
- [x] Identifier and `count/min`: `apps/apple/HealthMd/Shared/Managers/HealthKitRecordCatalog.swift:412`. Apple's developer page was not renderable, so the page attributes the unit to Health.md's table, not Apple.
- [x] Keys, unit, default yes, summaries need qualifying data, noon-to-noon sleep note: `docs-src/src/content/docs/reference/generated/core/metric-catalog.md` row respiratory_rate and line 16; `HealthMetrics.swift:442`.
- [x] JSON fields: `daily-json-fields.md` lines 555-559. CSV rows: `csv-row-contracts.md` lines 251-254, 540-543.
- [x] Frontmatter sample is fictional; keys match catalog.
- [x] No normal range given. Daytime answer is limited to Apple's text read; no model/country claims.
- [x] Privacy: local folder workflow only; no Cloud claims.
