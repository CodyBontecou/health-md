# Connect WHOOP to Apple Health claim verification

Verified: 2026-12-13 by Claude (agent), method: traced. No WHOOP account, strap, iPhone flow or Health.md export was run.

WHOOP's support articles are JavaScript-rendered and were not re-read on 2026-12-13. Their content is carried from the existing ledger of /blog/export-whoop-data/ (articles read live in Mobile Safari on 2026-11-19) and the issue brief. The guide says "last read in full on 2026-11-19" and cites 2026-12-13 only as the date of this page. Only points in that ledger are stated.

## Claims

- [x] Opening path More → App Settings → Integrations → Apple Health → Connect → all or specific categories → Allow: WHOOP Apple Health Integration, https://support.whoop.com/s/article/Apple-Health-Integration?language=en_US (dated Apr 16, 2026; read 2026-11-19 per export-whoop-data ledger).
- [x] Written list (workouts auto-detected, active energy, heart rate, sleep, resting heart rate, respiratory rate, blood oxygen, steps if enabled): same article. Read list (workouts, routes, active energy, distance, mindful minutes, weight and height, heart rate): same article, per the export-whoop-data ledger. "Not necessarily written" is the same ledger's inference.
- [x] HRV not exported (SDNN vs RMSSD): same article FAQ "Why is my HRV missing in Apple Health?". HRV in Physiological Cycles CSV: WHOOP How to Export Your Data, https://support.whoop.com/s/article/How-to-Export-Your-Data?language=en_US.
- [x] WHOOP MG ECG and Blood Pressure Insights not exported: Apple Health article. Recovery/Strain/Sleep Performance absent from the written list: same list; "live in WHOOP, CSV, Developer API" per export article (Recovery, strain, sleep performance in CSV files) and the community Developer API reference. The guide does not claim the API returns those scores.
- [x] Steps per physiological cycle (wake to wake): https://www.community.whoop.com/t/step-count-now-available-in-the-whoop-developer-api/16424. Apple Health calendar-day counting and multi-source: trace to /blog/export-apple-health-steps-data/ (HealthKit daily statistics query).
- [x] Source priority and reorder: Apple, https://support.apple.com/guide/iphone/iph5ede58c3d/ios. "Data Sources & Access" label follows the Garmin guide. Duplicate workouts note: WHOOP Apple Health article FAQ (export-whoop-data ledger). Which source to put first is stated as the reader's choice, no recommendation of a device.
- [x] Troubleshooting: Health → Sharing → Apps → WHOOP is the same iOS pattern as the Fitbit guide, not executed. Strap/Bluetooth sync step is general reasoning (data must reach WHOOP first), not a WHOOP quote. Backfill: article makes no promise; the guide says only that.
- [x] Android: WHOOP Health Connect article, https://support.whoop.com/s/article/Google-Health-Integration-For-Android?language=en_US (dated Oct 6, 2025): path, exported list, not-synced list, membership dependence, per export-whoop-data ledger. Google Play link is the one used in that guide.
- [x] Health.md behavior (reads Apple Health, one CSV/JSON/Markdown file per day to a folder; no WHOOP CSV import or API; every source included; no Recovery/Strain): matches export-whoop-data and fitbit-to-apple-health ledgers and /apple-health-to-csv/.
- [x] Privacy wording follows site rule: local folder; Cloud pilot separate, opt-in, single-owner, not generally available.
- [x] Incoming links: export-whoop-data (body line under "1. Turn on WHOOP sharing" and related, replacing export-health-connect-to-obsidian), export-apple-health-steps-data, fitbit-to-apple-health, garmin-to-apple-health; hub card in scripts/build-blog.mjs.
