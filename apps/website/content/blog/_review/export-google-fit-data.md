# Google Fit export claim verification

Verified 2026-12-16 by Claude (agent), method: traced. Google blog and Android Developers FAQ were fetched on this date; the Google Fit help pages (support.google.com) returned a bot check and could not be re-fetched, so their claims rest on the 2026-10-30 ledger and the brief's summary of those pages. No account, device, actual export, spreadsheet or visual QA.

## Claims

- [x] Google blog (https://blog.google/products-and-platforms/products/google-health/google-health-app/, May 7, 2026), fetched 2026-11-20: Google Health app "starts rolling out to all users on May 19"; "We'll invite Google Fit users to migrate their data into Google Health app later this year." Page does not give a migration date, data types or a Fit app shutdown date; the guide labels these unannounced.
- [x] Android Developers FAQ (https://developer.android.com/health-and-fitness/guides/health-connect/migrate/migration-faq), fetched 2026-11-20: Fit APIs incl. REST "will be deprecated in 2026"; no new sign-ups as of May 1, 2024. The guide says "deprecated", not a shutdown date.
- [x] Google Fit help https://support.google.com/fit/answer/3024190?hl=en (not re-fetchable 2026-11-20, bot check): Takeout steps (Deselect all, select Fit, Next step, delivery methods, one-time or every 2 months for 1 year, zip/tgz and size, Create export), expiry about 7 days, 5 downloads, no server deletion, archive_browser.html. Taken from the brief's description of the page and the prior ledger; reviewer should re-check against the live page. No Fit filenames or columns claimed.
- [x] Google Fit help https://support.google.com/fit/answer/12830119?hl=en: Profile/Settings/Health Connect/Sync Fit with Health Connect and Manage data and access/Connected apps (unchanged from 2026-10-30 ledger). No backfill claim beyond: guide says Health Connect does not backfill years of Fit history (guide-level caution, not a Google quote).
- [x] Android backup help https://support.google.com/android/answer/15323271?hl=en: Android 14+ Health Connect backup to a cloud provider, distinct from Takeout; unchanged. "Fit data is tied to the Google account" is the guide's framing, consistent with the Fit download help.
- [x] iPhone Fit help https://support.google.com/fit/answer/10066680 unchanged: Apple Health to Fit sharing only.
- [x] Fit vs Google Health separate Takeout products: consistent with the Fitbit guide, which cites https://support.google.com/googlehealth/answer/14236615?hl=en (not re-fetched).
- [x] Health.md claims: Health Connect source, CSV/JSON/Markdown, folder export, no Takeout import, no Google account connection; traced from existing Android guide and prior ledger (HealthConnectDataProvider). Cloud pilot wording per site rules. Sample CSV unchanged and not presented as Takeout.
- [x] Inbound links added in export-fitbit-data.md and export-health-connect-to-obsidian.md; build-blog.mjs hub link unchanged; no protected pages edited. apple-health-to-excel not linked.

## 2026-12-16 refresh claims

- [x] Google blog re-fetched 2026-12-16: "We'll invite Google Fit users to migrate their data into Google Health app later this year."; rollout May 19; no Fit shutdown mentioned. Basis for the dated "invitation start not announced" status.
- [x] Android Developers FAQ re-fetched 2026-12-16: Fit APIs incl. REST deprecated in 2026; sign-ups closed May 1, 2024; Fit APIs "will no longer be available for use" after the migration period (developer APIs, no Fit app date).
- [x] Limitation, not fetched: support.google.com pages (googlehealth 17068213 and 14236615, accounts 3024190) returned a bot check on 2026-12-16. The guide says 17068213 could not be loaded and takes no status from it. The archive_browser.html description reuses wording already in export-fitbit-data.md from the Takeout help ("explains the file formats and how to open them"). The import FAQ therefore asserts only "we found no documented way to import files into Google Health" and cites the May 7 post's invitation; it does not claim Google's help center says anything. Status statements name only the May 7 post and the Android Developers FAQ.
- [x] Opening route claims (Takeout with Google Health selected; More → Export for a TCX file) follow export-google-health-data.md. Health.md claims unchanged: no Takeout reading, no history migration, no Google account connection, no import into Google Health.
- [x] Separate-products section moved up with unchanged wording. Google Health guide already links back in its body; hub cluster already lists both guides.
