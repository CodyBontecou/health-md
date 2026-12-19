# Connect Strava to Apple Health claim verification

Verified: 2026-12-16 by Claude (agent), method: traced. No Strava account, iPhone flow or Health.md export was run. The two Strava articles were fetched on 2026-12-16 (summarized by the fetch tool, not verbatim).

## Claims

- [x] Menu path (You tab settings icon, Manage Apps and Devices, Health, plus icon, Health Access page), Send to Health, sent data (route information, activity type, distance, time, calories), other-company routes (Garmin, Zwift) not synced, permissions via Health app Sources > Strava: https://support.strava.com/en-us/articles/15402024-apple-health-and-strava (checked 2026-12-16).
- [x] Apple Health to Strava (Apple Workout app only, past 30 days, other companies' apps not synced, Automatic Uploads, Import, Connect with Health, Settings > Apps > Health > Data Access and Devices > Strava, duplicate-check advice): same article.
- [x] Force-close Health, open Strava, pull down on You feed: same article (paraphrased, not quoted).
- [x] Heart rate, history backfill, Activity rings, duplicate removal: not documented in the article; page says so.
- [x] Health Connect path, sent/received data, Android 13 prerequisite, troubleshooting: https://support.strava.com/en-us/articles/15401554-health-connect-and-strava (checked 2026-12-16).
- [x] Strava Apple Watch app and Apple Fitness+ articles: named only, from the Apple Health article's related list; no URLs claimed.
- [x] The Strava community hub post was not fetched; no claim rests on it.
- [x] "Update Strava and iOS" and "delete the app is not a documented fix": labeled general advice.
- [x] Health.md behavior (reads health store, daily CSV/JSON/Markdown, no Strava account/archive/GPX/FIT/TCX): matches /blog/export-strava-data/ and /apple-health-to-csv/.
- [x] Privacy wording: local folder; Cloud pilot separate, opt-in, single-owner, no public signup, not generally available.
- [x] Incoming links: export-strava-data, garmin/fitbit/whoop/oura/withings guides, hub card in scripts/build-blog.mjs.
