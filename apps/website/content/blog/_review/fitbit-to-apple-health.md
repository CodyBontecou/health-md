# Connect Fitbit to Apple Health claim verification

Verified: 2026-12-13 by Claude (agent), method: traced. No Google account, Fitbit device or iPhone flow was run.

Google's help page https://support.google.com/googlehealth/answer/17037331 returned a Google bot-check redirect to automated fetch on 2026-12-13, so it was not re-read directly. Its claims are carried from the existing guide /blog/export-fitbit-data/ and its ledger (page read 2026-12-04) and the issue brief, which lists the same page. Only those points are stated.

## Claims

- [x] Requirements (iOS 16.4+, Google Account, Fitbit accounts moved first, internet) and menu path Connections → Apps and services → Add connections → Apple Health → Get started → Agree → Turn All Categories On or pick → Allow → Done: Google page above (via the 2026-12-04 ledger and brief).
- [x] Direction table: both-way categories and read-only skin temperature and HRV: same page. No category added beyond Google's list. Scores (Readiness, Sleep Score, Active Zone Minutes) only stated as not listed.
- [x] Three-month history, reinstall requires reconnect, disconnect keeps permissions until removed in Apple Health: same page. Removal path Health → Sharing → Apps → Google Health is the brief's wording, not executed.
- [x] Troubleshooting ("New data types available", "Couldn't connect with Apple Health"): from the brief's summary of Google's page; not independently re-read.
- [x] August 2026 date: MacRumors https://www.macrumors.com/2026/08/03/fitbit-apple-health-syncing/, dated 2026-08-03, date only.
- [x] Source priority: Apple, https://support.apple.com/guide/iphone/iph5ede58c3d/ios (also used by the Garmin guide ledger).
- [x] Health app check path and Health.md behavior (reads Apple Health, daily CSV/JSON/Markdown to a folder; no Takeout, no Fitbit/Google API): trace to /blog/export-fitbit-data/ ledger and /docs/iphone-first-export/.
- [x] Privacy wording follows site rule: local folder; Cloud pilot separate, opt-in, single-owner, not generally available.
- [x] Android pointer and Takeout/TCX: only a link to /blog/export-fitbit-data/; nothing restated.
- [x] Inbound related link: added fitbit-to-apple-health to export-fitbit-data related (replacing export-health-connect-to-obsidian; required by test/blog-related-guides.test.mjs); in-body links added to export-fitbit-data and garmin-to-apple-health; hub card link in scripts/build-blog.mjs.
