# Connect Fitbit (Google Health) to Health Connect claim verification

Verified: 2026-12-18 by Claude (agent), method: traced. Google's help pages returned a CAPTCHA redirect to automated fetch, so they were not re-read in this pass. Claims restate the brief and existing ledgers (_review/export-fitbit-data.md, re-read there 2026-11-18). The full read/write table was NOT copied; only the brief's four example rows appear, with a link to Google's table for the rest. Add the rest only after reading Google's page.

## Claims

- [x] Rename to Google Health, Android 9+, adult Google Account, both directions, menu path and setup steps: https://support.google.com/googlehealth/answer/14506680?hl=en via the brief and _review/export-fitbit-data.md.
- [x] Example rows (route/speed/cadence written; oxygen saturation read; mental wellbeing session duration read only; cycle writes only periods, flow, intermenstrual bleeding): as given in the brief from Google's table; not independently re-read.
- [x] Fix checklist messages (Synced/Syncing, manual sync, Update Health Connect, Review your permissions, NEW, Something went wrong, disconnect keeps permissions): from the brief's summary of Google's troubleshooting notes; not re-read.
- [x] Scores (Readiness, Sleep Score, Stress, Active Zone Minutes) stated as "not listed", never "blocked".
- [x] Web API end Oct 30, 2026; Health Connect unaffected: https://support.google.com/googlehealth/answer/14236613?hl=en via _review/export-fitbit-data.md (2026-11-18).
- [x] Health Connect in system settings on Android 14+; data source priority: https://support.google.com/android/answer/12201227 and /12990553 (linked, not re-fetched).
- [x] 30-day rule: Android developer docs via _review/garmin-to-health-connect.md.
- [x] Health.md behavior (read Health Connect, CSV/JSON/Markdown/Obsidian Bases, folder, no Fitbit API/Takeout): docs-src android.md and _review/export-google-health-data.md.
- [x] Privacy wording per site rule; Google Play button only; sample CSV exists.
- [x] FAQ answers limited to what linked pages and the brief say. Incoming links added in fitbit-to-apple-health, export-fitbit-data, export-google-health-data, garmin-to-health-connect, oura-to-health-connect, plus the Android hub card.
