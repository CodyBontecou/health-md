# Connect Withings to Health Connect claim verification

Verified: 2026-12-20 by Claude (agent), method: traced (the claim wording was traced against earlier ledgers and the brief on this date; the Withings pages themselves were not re-fetched). Withings pages were last read 2026-12-15 (_review/withings-to-apple-health.md) and 2026-10-30 (_review/export-withings-data.md). No Withings device, Android flow or Health.md export was run.

## Claims

- [x] Export steps (Profile, Settings gear, Export health data to Health Connect, Next, Edit Permissions > Withings, Allow, Done; manual Health Connect steps not imported): https://support.withings.com/hc/en-us/articles/27322856325905-Partner-Apps-Health-Connect-Exporting-Withings-data-into-Health-Connect (via brief and _review/export-withings-data.md).
- [x] Withings+ rule (on or after October 13, 2026; earlier accounts exempt; direct access always; no price): https://support.withings.com/hc/en-us/articles/23104637348241-Partner-Apps-What-is-Health-Connect.
- [x] Staff reply (October 15, 2026; cutoff follows the account; CSV/PDF for everyone): https://support.withings.com/hc/en-us/community/posts/51887047154577-Unacceptable-Apple-Health-Sync-is-now-behind-a-99-year-paywall-for-new-accounts.
- [x] Import path (Share tab, Health Connect under Apps) from Withings' "Importing Health Connect data into the Withings App" article per the brief; not linked because the exact URL was not available.
- [x] Google Fit link ended May 6, 2024: Withings "Linking my Google Fit account" article per the brief; also no exact URL, not linked.
- [x] No data types listed by Withings: stated as absence; no list invented. Partial-sleep wording is "some users report", unsourced by design, no Reddit cited.
- [x] Android 14+ Settings vs separate app on 13 and earlier: https://support.google.com/android/answer/12201227 (same wording as _review/fitbit-to-health-connect.md; not re-fetched).
- [x] 30-day older-data rule: https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data.
- [x] Health.md behavior (Health Connect source, read permission, CSV/JSON/Markdown, folder, no Withings account/CSV import/bypass): matches /blog/export-withings-data/ and docs-src android guide. Sample CSV assets/samples/health-connect-summary-excerpt.csv exists.
- [x] Privacy wording: local folder; Cloud pilot separate, opt-in, single-owner, not generally available.
- [x] Incoming links: export-withings-data (body link and related), withings-to-apple-health, Android hub card in scripts/build-blog.mjs.
- Withings' syncing-issues article (login redirect) and Reddit are deliberately not cited.
