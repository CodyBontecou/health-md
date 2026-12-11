# Apple Watch Vitals app guide claim verification

Verified: 2026-12-11 by Claude (agent), method: traced. No device run. Apple article 120142 fetched 2026-12-11; other Apple pages as already verified in the respiratory-rate and wrist-temperature ledgers (2026-11-28).

## Claims

- [x] Overnight metric list, daytime vitals only Series 12/Ultra 4, HRV replaces sleep duration, 7 days typical range, outliers, multi-metric next-morning notification, LW/A or LS/A blood oxygen caveat, Health → Browse → Vitals, not for medical use: https://support.apple.com/120142 (quotes fetched 2026-12-11).
- [x] Same overnight list, Digital Crown detail: https://support.apple.com/guide/watch/apd15aa7ed96 (see respiratory-rate ledger).
- [x] "To receive sleep data, you must turn on Track Sleep with Apple Watch": https://support.apple.com/en-us/108906 (respiratory-rate ledger).
- [x] Loose-fit statement: respiratory-rate ledger (Apple quote there).
- [x] Metric IDs, categories, HK identifiers: `docs-src/src/content/docs/reference/generated/core/metric-catalog.md` rows heart_rate_avg/min/max, resting_heart_rate, respiratory_rate, blood_oxygen, wrist_temperature, hrv, sleep_total.
- [x] Sample rows: `docs-src/public/reference/generated/core/summary-day.csv` (2026-03-15 Vitals rows, copied verbatim, fictional).
- [x] Roll-up and noon-to-noon wording: metric-catalog.md intro paragraphs.
- [x] Not exportable: phrased as "Apple does not document an export of..."; not claimed as impossible. Health.md claim that it does not write ranges/outliers: no such field in the catalog or CSV row contracts.
- [x] export.xml holds records of each type: Health's Export All Health Data (apple-health-xml-export ledger).
- [x] Hypertension notifications: linked guide only, no claim beyond "supported models".
- [x] Privacy: local folder workflow; Cloud pilot per site rule.
