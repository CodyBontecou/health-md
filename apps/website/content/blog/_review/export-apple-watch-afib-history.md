# AFib History guide claim verification

Verified: 2026-12-10 by Claude (agent), method: traced. No device run. Apple pages fetched 2026-12-10.

## Claims

- [x] Physician diagnosis required, under-22 not intended, 12 h/day 5 days/week wear, Heart Rate and Wrist Detection, setup path, Browse > Heart > AFib History, Favorites/Summary, "never 0%" / "2% or less", Highlights after six weeks, Export PDF, weekly Monday alert, no alert during AFib, irregular rhythm notifications turned off on setup, Low Power Mode and secondary iPhone causes, Life Factors list, do not change medication without doctor, latest iOS/watchOS without numbers: https://support.apple.com/en-us/108375
- [x] Irregular rhythm notifications: region availability, watchOS 5.1.2 or later, "occasionally check for an irregular heart rhythm": https://support.apple.com/en-us/120277. Who-it's-for not stated there, so the table says so.
- [x] Regions: linked to https://www.apple.com/watchos/feature-availability/, no countries listed.
- [x] Not claimed: the Apple IFU PDF could not be read by the fetch tool, so no claim relies on it and it is not cited.
- [x] Developer docs identifiers: https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier and /hkcategorytypeidentifier (identifiers traced to the catalog).
- [x] `afib_burden`, Heart, %, mostRecent, `afib_burden_percent` percent, daily latest, roll-up average; `irregular_heart_rhythm_event` source archive only: `apps/apple/docs/reference/generated/core/metric-catalog.md` lines 63, 67; `HealthMetrics.swift` line 434.
- [x] Summary CSV row `Heart,AFib Burden,…,%`: `apps/apple/docs/reference/generated/core/summary-day.csv` (fictional sample).
- [x] Lossless Health Records Apple-only; Cloud pilot wording: `docs-src/src/content/docs/export.md`.
- [x] Stored-value vs "2% or less" display not verified; page says so.
- [x] No export.xml layout claimed; no Health.md claim of recreating Apple's chart or Android support.
