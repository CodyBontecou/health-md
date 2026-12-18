# What is Health Connect? claim verification

Verified: 2026-12-17 by Claude (agent), method: traced. No device run.

Limitation: support.google.com pages (12201227, 13770320, 15323271) redirected to a Google bot check on 2026-12-17 and could not be read. The Play listing returned no readable text. The page links them but makes no claim that depends on their wording; Scheduled export claims reuse the existing ledger `best-health-connect-export-apps.md`.

## Claims

- [x] Stores and structures health and fitness data; apps read/write the user's on-device store; "with permission from your users": https://developer.android.com/health-and-fitness/health-connect (fetched 2026-12-17) and availability page below.
- [x] Android 9 (API 28)+ with Google Play services; Android 14+ part of the system, in Settings; Android 13 and lower a Play Store app; cannot be uninstalled on Android 14; the three Settings > Security & Privacy > Privacy paths: https://developer.android.com/health-and-fitness/guides/health-connect/plan/availability (fetched 2026-12-17).
- [x] 30-day default, history permission, errors otherwise; Android 14+ no limit reading own data, Android 13 and lower 30 days for any data; deleted/reinstalled app window restarts; background reads need extra permission; on-device steps on Android 14 once an app has READ_STEPS: https://developer.android.com/health-and-fitness/health-connect/read-data (fetched 2026-12-17).
- [x] Scheduled export: ZIP backup to cloud storage app, Android 14+, restore by import: https://support.google.com/android/answer/15323271 via existing ledger `_review/best-health-connect-export-apps.md` (not re-fetchable).
- [x] "Not a tracker", "no cloud sync stated", "no encryption claim", "free?" "price not read": absence of statements on pages read; page states these as unverified rather than asserting.
- [x] Oura Health Connect integration page and Samsung setup article links: already cited in `_review` of export-oura-data / export-samsung-health-data; only existence of integration claimed.
- [x] Google Fit shares to Health Connect; Samsung Health writes to Health Connect when allowed: existing ledgers for export-google-fit-data and export-samsung-health-data.
- [x] Health.md steps, formats, folder picker, no account, first export free then trial/subscription/Lifetime, Cloud pilot wording: `docs-src/src/content/docs/android.md` (First export, Privacy model).
- [x] Health Data Export as another reading app: `_review/best-health-connect-export-apps.md`.
