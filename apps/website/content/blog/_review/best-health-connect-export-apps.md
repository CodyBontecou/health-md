# Best Health Connect export apps claim verification

Verified: 2026-12-08 by Claude (agent), method: traced.

Documentation comparison only. No competitor app was installed or run. No prices are quoted; "not stated" means the cited page did not say.

## Claims

### Competitor claims

- [x] Android Scheduled export (Android 14+, ZIP backup to a cloud storage app, import/restore, health records not included, daily/weekly/monthly): https://support.google.com/android/answer/15323271 . Checked 2026-12-08 from the research brief's reading of the page plus the existing review `export-google-fit-data.md` (Android 14+ backup to a cloud provider); the page was not directly fetchable from the build sandbox (Google bot check), so the article keeps to those facts and tells readers to follow Google's own steps.
- [x] Health Data Export: Google Sheets or CSV, CSV saved to Downloads, Auto Export "every 12 or 24 hours" as example, Android 9+, categories activity/body measurements/cycle tracking/sleep/vitals, no price stated: https://teqxnology.github.io/health-data-export/ (fetched 2026-12-08). Sheets-by-Sheet-ID/Google sign-in detail from the brief. Play listing body was not retrievable; article says check it.
- [x] Health Sync: "sync your health and fitness data between popular apps and platforms"; Android list incl. Health Connect, Samsung Health, Garmin, Strava, Google Health (Fitbit); trial period linked; iOS one-time lifetime license; no file-export statement on home page: https://healthsync.app/ (fetched 2026-12-08).
- [x] HealthConnectExports: small Android app, bundles Health Connect data as JSON, sends to an HTTP server you specify; personal project, no plans for extra options/export methods: https://github.com/angeloanan/HealthConnectExports README (fetched 2026-12-08). "Open source" = public GitHub project; license not stated in what we read.
- [x] 30-day rule, history permission, own-data exception on Android 14+: https://developer.android.com/health-and-fitness/health-connect/read-data (sections "Read previously written data", "Read data older than 30 days"; fetched 2026-12-08).

### Health.md claims

- [x] Formats, SAF folders (Obsidian, Drive, OneDrive, Syncthing), profiles/schedules, Tasker/adb intents, Play first export free then trial/subscription/Lifetime, F-Droid unlimited and catalog pending, no account: `docs-src/src/content/docs/android.md`.
- [x] Cloud wording follows the site rule (opt-in, single-owner, not generally available): site privacy wording, `best-apple-health-export-apps.md`.
- [x] CSV sample: `assets/samples/health-connect-summary-excerpt.csv`.
- [x] No Apple Health import route: no source states one; article says none found.
