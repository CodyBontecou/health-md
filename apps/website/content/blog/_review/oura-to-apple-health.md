# Connect Oura to Apple Health claim verification

Verified: 2026-12-15 by Claude (agent), method: traced. No Oura ring, iPhone flow or Health.md export was run. Oura and Apple pages were fetched on 2026-12-15.

## Claims

- [x] Eligibility (Gen2; Gen3 or later with active membership; iOS only), menu path, Connect to Health, Save Mindful Minutes to Health, later permissions at Settings → Health → Data Access & Devices → Oura, last updated December 2, 2026: Oura, https://support.ouraring.com/hc/en-us/articles/360025438734-Apple-Health-Integration (checked 2026-12-15).
- [x] Written list (incl. heart rate one-minute intervals, average nighttime respiratory rate, three workout sources, active energy excluding BMR) and read list: same article. "Not listed" for scores, HRV, temperature: absent from both lists in that article.
- [x] Rings note (Move, Exercise, Stand limitation), calorie/BMR note: same article.
- [x] Sync timing, Background App Refresh, Low Power Mode, open both apps daily, reset, restart, Date Added, locked profile fields, back up and reinstall: same article.
- [x] Health Connect lists HRV and distance as written: Oura, https://support.ouraring.com/hc/en-us/articles/10786105824531-Health-Connect-by-Android-Integration (last updated August 19, 2026; checked 2026-12-15).
- [x] Health app profile picture → Privacy → Apps → Oura: taken from the issue brief; not on the fetched Oura article. Same path pattern as Apple's Health privacy settings; not executed.
- [x] Data source priority (Data Sources & Access, reorder per category): Apple, https://support.apple.com/guide/iphone/iph5ede58c3d/ios (path wording follows the WHOOP guide ledger; not re-fetched).
- [x] Duplicates between Oura and Apple Watch: reasoning from both writing sleep, heart rate and workouts; Oura lists these as written. Steps sources: /blog/export-apple-health-steps-data/.
- [x] Oura's first-sync history is stated as not documented.
- [x] Health.md behavior (own read permission, one CSV/JSON/Markdown file per day to a chosen folder; no Oura download import or API; every source included; no scores): matches /blog/export-oura-data/ and /apple-health-to-csv/.
- [x] Privacy wording: local folder; Cloud pilot separate, opt-in, single-owner, not generally available.
- [x] Incoming links: export-oura-data (On iPhone, related), whoop/garmin/fitbit cross-link lines, export-apple-health-sleep-data, hub card in scripts/build-blog.mjs.
