# Apple Health XML export claim verification

Verified: 2026-11-28 by Codex (agent), method: traced.

This is a documentation-traced explainer. No device export, archive extraction, converter installation/execution, comparative benchmark, browser/device QA or screenshots were performed. The new page processes no uploaded file. The fictional interval is authored for explanation, not a fixture from a real archive or a complete XML schema example.

## Claims

- [x] Apple Health exports XML through Health → Summary → profile → Export All Health Data. Evidence checked 2026-10-27: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios . The selected metric/date workflow is Health.md's separate picker (`apple-health-export/index.html`, `docs-src/src/content/docs/export.md`), not a native archive conversion feature.
- [x] Native export ZIP and export.xml naming, converter inputs/outputs and example record fields are documented by the converter author: https://github.com/muquit/applehealth2csv . Its README accepts ZIP or XML, shows per-metric CSV/JSON output and sourceName, type, unit, creationDate, startDate, endDate and value. No current-schema completeness, reliability, endorsement benchmark, or execution claim is made. No download/install command or real health record is copied into this article.
- [x] ZIP extraction instructions follow the owning OS vendors: iPhone Files https://support.apple.com/102532 ; Mac Finder https://support.apple.com/guide/mac-help/zip-and-unzip-files-and-folders-on-mac-mchlp2528/mac ; Windows Extract All https://support.microsoft.com/en-us/windows/experience/storage-filemanagement/zip-and-unzip-files . Extraction does not transform XML into CSV. These are documented workflows, not UI-qualified steps.
- [x] Health.md reads authorized device data, writes selected daily CSV/JSON/Markdown/Bases output, and does not import native XML archives. Evidence: `apple-health-export/index.html`, `docs-src/src/content/docs/export.md`, `format.md`, `daily-notes.md`. Lossless Health Records is a separate selected-source-record representation with capture status, not Apple XML or a private database copy: `docs-src/src/content/docs/reference/canonical-healthkit-records.md` and the public format reference. No export contract or native capability changes.
- [x] The CSV sample is synthetic and has Health.md's own row contract, not the converter's format. Evidence: `apps/apple/docs/reference/generated/core/summary-day.csv`, the published byte-identical reference, and `docs-src/src/content/docs/reference/export-formats.md`. The authored 25-step interval at 09:00–09:05 is explicitly fictional and not a day total; no measurement or source completeness is inferred. Existing sleep, steps and CSV guides establish the need to distinguish aggregates, samples, units and overlapping records.
- [x] Five export actions followed by lifetime access is the documented Apple offer: `docs-src/src/content/docs/paywall.md`. The app/store link is the existing verified Health.md destination. Android has its own guide and is not presented as an XML-compatible or semantically identical producer.

## Publication and measurement

One new English blog URL owns the existing-archive/open-export.xml intent. The existing export hub still owns the broad Apple Health export workflow; the CSV hub owns fresh selected CSV. Both hubs and the guide directory link contextually to this page. The fixed `xml_export` acquisition ID reuses existing page-view, CSV sample and store events, with no raw URLs, health values, visitor IDs or new event type. Deploy the updated campaign Worker from committed source before pushing main to publish the page. No D1 migration is required.

This is the next documented acquisition experiment, not a claim of verified search volume, rankings or conversion lift. Publication evidence and measurement notes belong in the primary checkout's ignored `.pi/seo-xml-export-oct27/`, not the deployed site.

## Workout distance inbound link — 2026-11-19

- [x] One contextual sentence links to /blog/apple-health-export-xml-workout-distance/ from "3. Understand what an XML record means". The linked tutorial's format claims are traced in its own ledger (`_review/apple-health-export-xml-workout-distance.md`). This page's existing claims are unchanged; `updated` not bumped. The first `related` recommendation changes from apple-health-to-excel (still a related recommendation on 11 other guides) to the workout distance tutorial, which needs an inbound related link.

## Refresh — 2026-11-28

Answer-first refresh. Traced only: no network access, archive, converter or device was used in this pass, so external pages were not re-fetched.

- [x] Answer-first bullets (open, view, convert, choose) restate claims already ledgered above: unzip per the OS vendor guides, XML is not CSV, rename does not convert, local vs online handling. No new capability claim.
- [x] HealthKit identifiers `HKQuantityTypeIdentifierStepCount`, `HeartRate`, `BodyMass` and `HKCategoryTypeIdentifierSleepAnalysis` are cited to Apple Developer documentation: https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/stepcount , .../hkquantitytypeidentifier/heartrate , .../hkquantitytypeidentifier/bodymass , .../hkcategorytypeidentifier/sleepanalysis . The bodymass and sleepanalysis URLs are already cited in the weight and sleep guides; the stepcount and heartrate URLs follow the same documented path pattern and were not re-fetched in this pass. The page makes no claim about where values sit in the XML beyond what the linked guides trace (workout distance via its tutorial ledger).
- [x] The metric chooser links point to existing guides: workout distance, steps, heart rate, weight, sleep and walking asymmetry; each guide keeps its own ledger.
- [x] "View it without converting": a text editor can show XML; large archives can stall a browser tab; pasting into a chat or web form may upload it; Apple's export is a file archive with no built-in viewer. General guidance, no file sizes stated. Basis: Apple's Health sharing guide describes the export as a share-sheet file; no viewer is documented there.
- [x] Converter table lists generic categories only (local command-line, in-browser, uploading service, fresh Health.md export) with what-to-check items. applehealth2csv is the only named tool; its documentation date remains October 27, 2026 because it was not re-checked here, and the page says so. Fresh Health.md export row: `docs-src/src/content/docs/export.md`; Health.md does not import archives.
- [x] FAQ "totals don't match": overlapping sources and interval-vs-daily-total follow the existing step 3 caution and fictional 25-step interval; no measured discrepancy is claimed. FAQ "export viewer" points to the two routes without endorsing an app.
- [x] Inbound sentences added to `export-apple-health-steps-data.md` and `export-apple-health-heart-rate.md`; their own claims are unchanged. The workout-distance tutorial and Excel guide still link here.
- [x] Closing CTA wording changed for the fresh-export route; the five-export-actions offer and purchase-details link are unchanged from the earlier ledgered claim.

## Steps inbound link — 2026-11-28

- [x] One sentence after the fictional 25-steps example links to /blog/export-apple-health-steps-data/ for a daily step total and the double-counting explanation, which is sourced in that guide's ledger (Apple source-priority page, StepCount documentation). No new claim here.

## Pricing refresh — 2026-12-04

Method: traced. No device run.

- [x] Supersedes the earlier "five free export actions" / lifetime-only pricing claims above. The published pricing line now says weekly or yearly subscriptions, a 7-day free trial for eligible subscribers, or a one-time Lifetime purchase (or links to /docs/paywall/ for those terms). The iPhone app allows one free export before paid access (`PurchaseManager.freeExportLimit = 1` in `apps/apple/HealthMd/Shared/Managers/PurchaseManager.swift`); plans and trial terms follow `apps/apple/docs/features/full-access-unlock.md` and `docs-src/src/content/docs/paywall.md`. No price is asserted; the App Store shows localized prices.
