# Connect MyFitnessPal to Apple Health claim verification

Verified: 2026-12-16 by Claude (agent), method: traced. No account, iPhone flow or Health.md export was run. MyFitnessPal's support site returned HTTP 403 to the fetch tool, so its article was NOT read directly; claims rest on the already-reviewed export guide.

## Claims

- [x] Menu path (More/profile, Settings, Sharing & Privacy, HealthKit Sharing), food as meal summaries, no caffeine/vitamin A/original timestamps, weight both ways, exercise and sleep inbound, shared-phone account warning: https://support.myfitnesspal.com/hc/en-us/articles/360032271092-Apple-Health-connection-and-syncing as already verified in content/blog/_review/export-myfitnesspal-data.md (2026-10-30, article updated Aug 25 2026). Not re-fetched.
- [x] "Exercise logged in MyFitnessPal does not go to Apple Health": derived from the inbound-only exercise statement above; the brief says MyFitnessPal states it.
- [x] Data Access & Devices path: stated per the brief and the export guide (later changes in iPhone Health access settings); Apple's page was not conclusively read. Apps entry on newer iOS matches strava-to-apple-health.md.
- [x] Not documented / left out: manual sync, midnight rule, steps direction, water, history backfill, duplicate removal, calorie adjustment. Page says "doesn't say" or makes no claim.
- [x] Reinstall/backup warning and support form: from the brief's ordering of MyFitnessPal's list; not independently read.
- [x] Android: pointers only to export-myfitnesspal-data and /health-connect-export/; no new claims.
- [x] Health.md behavior: reads Apple Health, daily CSV/JSON/Markdown; no account connection, no paid export unlock, no meal times.
- [x] Privacy wording: local folder; Cloud pilot separate, opt-in, single-owner, no public signup, not generally available.
