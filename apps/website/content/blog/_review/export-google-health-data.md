# Google Health export claim verification

Verified: 2026-12-07 by Claude (agent), method: traced.

Google's support pages returned a CAPTCHA redirect to the fetch tool on 2026-12-07, so they were NOT re-read live that day. Menu paths and claims come from the issue brief (which cites each Google page) and from the Google wording already verified in content/blog/export-fitbit-data.md and its ledger (read 2026-12-04). No Takeout archive, phone or account was used. The page's quick-answer date marks the page date, not a live re-check.

## Claims

- [x] Takeout with Google Health selected; Fitbit-login Data Export ("Export Your Account Archive" / Request Data; "Export a selection of your Fitbit data" with period, data types, file format); TCX via Fitness → activity → More → Export: https://support.google.com/googlehealth/answer/14236615?hl=en, as in the Fitbit ledger and brief.
- [x] Takeout delivery, ZIP/TGZ, split archives, archive_browser.html: https://support.google.com/accounts/answer/3024190. No folder/column names claimed.
- [x] Download all or a time period; deletion path Profile → Your data in Google Health → Deletion options: https://support.google.com/googlehealth/answer/14286982?hl=en, from the brief; not re-read live. Page's deletion answer is worded from it.
- [x] "Exporting does not delete": from the brief (Google's Takeout help says no).
- [x] May 7, 2026 announcement and Google Fit migration invitation: https://blog.google/products-and-platforms/products/google-health/google-health-app/, same wording as export-google-fit-data.md (ledger there).
- [x] Web API shutdown Oct 30, 2026; Health Connect/Apple Health unaffected: https://support.google.com/googlehealth/answer/14236613?hl=en, as in the Fitbit ledger.
- [x] Apple Health route, three months history, HRV and skin temperature read-only: https://support.google.com/googlehealth/answer/17037331, as in the Fitbit ledger (2026-12-04). Health Connect setup: https://support.google.com/googlehealth/answer/14506680?hl=en (Fitbit ledger).
- [x] Health.md boundaries (no Takeout reading, no Google/Fitbit API, no history migration), local folder workflow, CSV/JSON/Markdown formats: traced from the Fitbit guide and its ledger (Android ExportFormat enum). Cloud pilot wording copied from the standard site wording.
- [x] Links: out to Fitbit, Google Fit, Obsidian guides, /health-connect-export/, /apple-health-export/, /apple-health-to-csv/, /docs/android/, Google Sheets guide. In from export-fitbit-data and export-google-fit-data intro/section sentences, plus the Android hub card.
- [x] CTA: both store buttons after the verification step, conditional wording.
- [x] Inbound related link: export-samsung-health-data related now lists export-google-health-data (replacing local-first-health-data-architecture, which keeps other inbound links) so every guide has an inbound related link.
