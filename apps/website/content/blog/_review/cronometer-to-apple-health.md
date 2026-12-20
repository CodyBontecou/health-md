# Connect Cronometer to Apple Health claim verification

Verified: 2026-12-20 by Claude (agent), method: traced. No Cronometer account, iPhone flow or Health.md export was run, and the Cronometer pages were not re-fetched in this build; claims follow the research brief's reading of the sources and the existing export guide (checked 2026-10-30).

## Claims

- [x] Setup path (More, Connect Apps & Devices, Apple Health, Connect Apple Health), mobile app only: https://cronometer.com/blog/apple-health/ (Mar 7, 2024) and https://support.cronometer.com/hc/en-us/articles/360020734212-Apple-Health-Apple-Watch. Path More → Connect Apps & Devices → Apple Health also in /blog/export-cronometer-data/.
- [x] Import/export table: copied from the March 7, 2024 article list; 13 nutrients unnamed. Labeled as 2024.
- [x] Backfill imports into Cronometer only; no history window promised: support page, same wording as /blog/export-cronometer-data/.
- [x] Double counting cause (Active Energy includes workout calories): forum threads https://forums.cronometer.com/discussion/3366/apple-calorie-duplication , /discussion/3980/double-counting , /discussion/comment/16590. Fixes 2-4 labeled user reports; recurrence after updates labeled user-reported. Second wearable (Oura) is stated as a possibility.
- [x] Import Sleep and read-only fix: Cronometer 2024 article.
- [x] Checklist: Cronometer Apple Health / Device Troubleshooting pages plus Apple Health permission docs (https://support.apple.com/guide/iphone/iph5ede58c3d/ios, wording as in the Withings ledger). "Open Cronometer so it syncs" and the Sharing → Apps path are general guidance; "no manual sync button documented" is an absence statement.
- [x] Health Connect: https://support.cronometer.com/hc/en-us/articles/22731903751316-Health-Connect (More → Connect Apps & Devices → Health Connect → Sync with Health Connect; Food and Water; stop and reconnect), as in /blog/export-cronometer-data/.
- [x] Health.md behavior (reads Apple Health/Health Connect, no Cronometer connection or CSV import, no meal rebuild) and the fictional row `Nutrition,Protein,120.0,g`: matches /blog/export-cronometer-data/ and /docs/reference/generated/core/summary-day.csv.
- [x] Privacy wording: local folder; Cloud pilot separate, opt-in, single-owner, not generally available.
- [x] Incoming links: export-cronometer-data, hub card in scripts/build-blog.mjs.
