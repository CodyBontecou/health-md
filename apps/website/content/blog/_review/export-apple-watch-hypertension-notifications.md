# Hypertension notifications guide claim verification

Verified: 2026-12-09 by Claude (agent), method: traced. No device run. Apple pages fetched 2026-12-09.

## Claims

- [x] Models (Series 9+/Ultra 2+, not SE), Wrist Detection, 22+, not pregnant, no diagnosis, 30-day periods from setup, setup path via Health Checklist, "not all people ... receive a notification", not intended to diagnose, country availability, iPhone requirement deferred to page: https://support.apple.com/117296
- [x] 7-day cuff log twice daily, Browse > Heart > Blood Pressure, Add a Measurement, turn-off path, discuss with healthcare provider: https://support.apple.com/guide/watch/apd7c37bb802/watchos
- [x] HKCategoryTypeIdentifier lists hypertensionEvent: https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier (not re-read; identifier traced to catalog).
- [x] AHA Hypertension review (Cohen, 2026): used only for "not a BP measurement, PPG-based, probabilistic"; not re-read in this run, no figures quoted.
- [x] `hypertension_event`, Heart, source archive only, healthKit26_2, HKCategoryTypeIdentifierHypertensionEvent: `docs-src/src/content/docs/reference/generated/core/metric-catalog.md` line 69; `apps/apple/HealthMd/Shared/Models/HealthMetrics.swift`.
- [x] Lossless Health Records Apple-only; Cloud pilot wording: `docs-src/src/content/docs/export.md`, `reference/canonical-healthkit-records.md`.
- [x] Blood pressure daily/CSV export: content/blog/export-apple-health-blood-pressure.md.
- [x] No export.xml layout, field names or sample rows claimed.
