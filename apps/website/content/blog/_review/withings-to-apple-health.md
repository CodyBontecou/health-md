# Connect Withings to Apple Health claim verification

Verified: 2026-12-15 by Claude (agent), method: traced. No Withings device, iPhone flow or Health.md export was run. Withings and Apple pages were fetched on 2026-12-15.

## Claims

- [x] Export path (Profile, gear icon, Export health data to Apple Health, Allow), manual refresh, no data types named, manual-step note, accounts created after October 13th asked to sign up for Withings+: Withings, https://support.withings.com/hc/en-us/articles/46746224229777-Partner-Apps-Apple-Health-Exporting-Withings-data-into-Apple-Health (checked 2026-12-15).
- [x] Withings+ rule (on or after October 13, 2026; earlier accounts unaffected; direct access always; no price shown): https://support.withings.com/hc/en-us/articles/23104637348241-Partner-Apps-What-is-Health-Connect (checked 2026-12-15).
- [x] Staff response (October 15, 2026; CSV/PDF for everyone; sync pauses and resumes): https://support.withings.com/hc/en-us/community/posts/51887047154577-Unacceptable-Apple-Health-Sync-is-now-behind-a-99-year-paywall-for-new-accounts. "Follows the account, not the device" is also stated in /blog/export-withings-data/ from the same thread.
- [x] Sync checklist (15 minutes, dashboard, refresh, re-run setting, permissions at Apps > Health > Data Access & Devices, restart if slider missing, Contact us): https://support.withings.com/hc/en-us/articles/203956733-Partner-Apps-Apple-Health-Data-Synchronization-Issues. The "Turn All Categories Off, uninstall, reinstall" reset did not appear in the fetched article, so it is left out.
- [x] Import steps (Share tab, Health under Apps, categories, Allow), steps from iOS tracker/Apple Watch only: https://support.withings.com/hc/en-us/articles/203728916-Partner-Apps-Apple-Health-Importing-Apple-Health-data-into-the-Withings-App.
- [x] Background App Refresh: labeled community tip, not from a Withings article. "Update app and iOS" is labeled general advice.
- [x] Step algorithm differences: Withings community search summary; stated as Withings noting it, low weight. Duplicate-source reasoning is inference.
- [x] Data source priority: Apple, https://support.apple.com/guide/iphone/iph5ede58c3d/ios (wording follows the Oura/WHOOP ledgers; not re-fetched).
- [x] Health.md behavior (own read permission, one file per day, no Withings account/CSV import, no bypass): matches /blog/export-withings-data/ and /apple-health-to-csv/.
- [x] Privacy wording: local folder; Cloud pilot separate, opt-in, single-owner, not generally available.
- [x] Incoming links: export-withings-data, oura-to-apple-health, export-apple-health-weight-data, hub card in scripts/build-blog.mjs.
