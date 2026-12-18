# Connect Garmin to Health Connect claim verification

Verified: 2026-12-18 by Claude (agent), method: traced. No Garmin device, account or Android device was used. Garmin's FAQ https://support.garmin.com/en-US/?faq=JToBEy0jfe6pIygark2Ui5 returns HTTP 403 to automated fetch, so only what `_review/export-garmin-connect-data.md` records was restated (checked there 2026-10-30).

## Claims

- [x] Android 14+, one-way (Garmin writes, does not read), sharing after a successful device sync, example categories (steps, heart rate, sleep stages, weight), device/app/permission dependence: Garmin FAQ via _review/export-garmin-connect-data.md. No Garmin menu path, backfill, score or GPS claims; those are stated as "not listed" / not documented.
- [x] "Third-party guides say Read and Write": brief's research note; stated without naming a source.
- [x] Health Connect in system settings on Android 14+, permission screen, per-category permissions, app source check: Google https://support.google.com/android/answer/12201227 (linked, not re-fetched; exact menu paths deliberately omitted).
- [x] App priority exists in Health Connect: cited generally to Google's help; no exact menu path claimed.
- [x] 30-day history rule: https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data via _review/what-is-health-connect.md.
- [x] Health Connect vs Health Sync: Health Sync described only as a separate third-party app; no capability claims.
- [x] Health.md steps, formats, read permission, folder, one-day check; no Garmin account/FIT/archive; no Garmin-only filter: docs-src/src/content/docs/android.md and _review/export-garmin-connect-data.md.
- [x] Sample CSV exists: assets/samples/health-connect-summary-excerpt.csv (fictional).
- [x] Privacy wording per site rule: android.md Privacy model; Cloud pilot separate, opt-in, single-owner, not generally available.
- [x] Android platform: Google Play button only.
