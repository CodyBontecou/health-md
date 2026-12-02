# Nutrition export claim verification

Verified: 2026-12-02 by Claude (agent), method: traced. No device run. Apple support pages could not be re-fetched in this session (no network tool); links come from the brief and existing guides.

## Claims

- [x] Field names and units (`dietary_calories` kcal, `protein_g`, `carbohydrates_g`, `fat_g`, `saturated_fat_g`, `fiber_g`, `sugar_g`, `sodium_mg`, `cholesterol_mg`, `water_l` L, `caffeine_mg`, `vitamin_d_ug`, `iron_mg`; daily sum) and `HKQuantityTypeIdentifierDietary*` mapping: `apps/website/docs-src/src/content/docs/reference/generated/core/metric-catalog.md` L117-155.
- [x] Water and caffeine summed per day: `HealthKitManager.swift` L3777-3778 (`sum("dietary_water"...)`, `sum("dietary_caffeine"...)`).
- [x] CSV labels (Dietary Energy, Protein, Water L, Caffeine) and JSON `nutrition` keys: `apps/apple/docs/reference/generated/core/summary-day.csv` L90-102, `summary-day.json` L280-294 (fictional sample).
- [x] Export All Health Data path and export.zip/export.xml: Apple Health sharing guide https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios, as in export-apple-health-blood-glucose.
- [x] Sample `<Record>` line is illustrative with fictional values; attribute layout follows the common export.xml form, not traced to a real file.
- [x] Not traced (Apple UI, not re-checked): Health → Browse → Nutrition → Show All Data; Data Sources & Access. Phrased as a check ("or search"), no claim of exact labels. The brief's data-source-priority URL was not verified, so it is not cited.
- [x] Source-app claims delegated to existing guides (MyFitnessPal, Cronometer); none restated.
- [x] No meal/food export claim; no interpretation of values or advice.
- [x] Privacy wording: local folder, no account, provider copies separate, Cloud pilot separate/opt-in/single-owner/not generally available.
