# Apple Health to Python claim verification

Verified: 2026-10-27 by Codex (agent), method: mixed.

## Claims

- [x] Daily Summary CSV header, five/six-field rows, mixed Value strings and actual Activity/Steps/count identifiers follow the reusable CSV contract in verified-snippets.md. Evidence: Apple CSVExporter.swift and generated core summary-day.csv, lossless-day.csv and provider-day.csv. No exporter, schema, native behavior or Android equivalence is changed.
- [x] Setup, selected metrics, YYYY-MM-DD format, one file per day, no Mac requirement and 5 free actions follow the existing CSV hub, iPhone-first-export guide, Steps guide and their evidence. The app-store URL matches the reusable registry. These setup steps were source-traced; no device or UI export was run.
- [x] Python csv.reader, strict parsing, newline handling and utf-8-sig decode follow https://docs.python.org/3/library/csv.html and https://docs.python.org/3/library/codecs.html. Date arithmetic follows https://docs.python.org/3/library/datetime.html#date-objects; Decimal arithmetic and formatting follow https://docs.python.org/3/library/decimal.html. Standard library imports only; no pandas or notebook dependency. Windows launcher documentation: https://docs.python.org/3/using/windows.html. The executable Python fence is exercised directly by test/blog-python-recipe.test.mjs, not a duplicate implementation.
- [x] The executable recipe selects only untimed daily Activity/Steps/count rows, checks exact headers and five/six-field shape, validates ISO calendar dates and nonnegative integral count text, rejects duplicate dates and reports only recorded days. The producer summary, lossless and provider fixtures run through it. Synthetic multi-file, missing-day, zero, mixed-metric, quoted/multiline JSON, duplicate, invalid date/count, repeated header and malformed-input cases are executed in the website test. No output is printed before validation succeeds. Shell redirection can still create/truncate its output file; the guide explicitly requires a new file and checking failure status.
- [x] The fictional summary fixture has 2026-03-15 / 12500 steps; executed recipe returns Monday 2026-03-09, one recorded day, sum 12500, average 12500.00. Additional fictional dates test Monday boundaries and sorted weeks. Empty/missing dates are not filled with zero; explicit zero rows count as recorded. This is arithmetic over exported rows, not medical advice or evidence of completeness.
- [x] Browser combiner link and scope follow assets/csv-combiner-core.js and its tests. It preserves duplicates; the Python recipe fails on repeated selected dates. No canonical records, sample rows, weekly or monthly rollups should be summed with daily summaries. The recipe assumes user-selected daily Summary exports and cannot prove their provenance.
- [x] Local folder/account/server/provider and optional pilot boundaries reuse verified-snippets.md, current privacy-policy.html and the CSV page. The example imports no networking or storage SDK, only reads named files and prints stdout/stderr. The public privacy check explicitly covers this article. No personal health data, network export or device QA was used.
- [x] Existing blog build supplies title, description, canonical, BlogPosting/BreadcrumbList, related guides, directory and sitemap publication. Inbound links come from the CSV hub, guides directory and steps recommendations. Full website tests/build and live publication checks validate these surfaces; they do not prove indexing, ranking or traffic.

## Workout distance inbound link — 2026-11-19

- [x] One contextual sentence links to /blog/apple-health-export-xml-workout-distance/ from the opening note on Apple's XML archive. The linked tutorial's format claims are traced in its own ledger (`_review/apple-health-export-xml-workout-distance.md`). This page's existing claims are unchanged; `updated` not bumped.

## Pricing refresh — 2026-12-04

Method: traced. No device run.

- [x] Supersedes the earlier "five free export actions" / lifetime-only pricing claims above. The published pricing line now says weekly or yearly subscriptions, a 7-day free trial for eligible subscribers, or a one-time Lifetime purchase (or links to /docs/paywall/ for those terms). The iPhone app allows one free export before paid access (`PurchaseManager.freeExportLimit = 1` in `apps/apple/HealthMd/Shared/Managers/PurchaseManager.swift`); plans and trial terms follow `apps/apple/docs/features/full-access-unlock.md` and `docs-src/src/content/docs/paywall.md`. No price is asserted; the App Store shows localized prices.
