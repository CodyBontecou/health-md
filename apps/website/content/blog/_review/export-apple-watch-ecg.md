# Apple Watch ECG export claim verification

Verified: 2026-11-28 by Claude (agent), method: traced.

No device, Health app click-through, ECG capture or visual QA was performed. Claims are traced to repo docs, the generated fixture and Apple's pages named below. Apple pages were not re-fetched in this run; the Health app steps are those given in the issue brief from Apple's support article.

## Claims

- [x] Native PDF route (Health → Browse → Heart → Electrocardiograms (ECG) → recording → Export a PDF for Your Doctor → Share), one PDF per recording: Apple Support https://support.apple.com/en-us/120278. No claim about PDF content beyond "rendered tracing".
- [x] HKElectrocardiogram properties (classification, average heart rate, symptoms status, sampling frequency, number of voltage measurements) and voltage series via HKElectrocardiogramQuery, single lead: https://developer.apple.com/documentation/healthkit/hkelectrocardiogram and https://developer.apple.com/documentation/healthkit/hkelectrocardiogramquery. Guide does not interpret values or compare to clinical ECGs; "saved recordings only" follows the HealthKit model (no live stream in these APIs).
- [x] ECG metric `electrocardiograms`, category Heart, "Source archive only": `docs-src/public/reference/generated/core/metric-catalog.md` line for electrocardiograms; `HealthMetrics.swift` definition has isArchiveOnly: true, identifier HKDataTypeIdentifierElectrocardiogram.
- [x] Lossless Health Records is the Apple-only canonical archive Data Detail level: `docs-src/src/content/docs/export.md`, `format.md`. JSON embeds it as `healthkit_record_archive` with `records`: `reference/daily-records.md`, `reference/integration-recipes.md`. With the archive off JSON has no archive: `reference/export-formats.md`.
- [x] JSON sample uses only fixture fields (record_kind, object_type_identifier, start_date, end_date, payload.kind/type/fields.average_heart_rate/classification/voltage_measurements with type/value wrappers); values are the fixture's fictional ones: `docs-src/public/reference/generated/core/specialized-records.md` (Electrocardiogram section). Fields omitted from the sample are noted as omitted.
- [x] CSV carries the canonical objects as JSON cells when the archive is on: `reference/canonical-healthkit-records.md` description. Not shown in Markdown/CSV summaries because archive-only (catalog).
- [x] Large ECG files, use short ranges: `api-endpoint.md` line 67 ("reduce the date range for ... ECGs"). Payloads should not be pasted into reports: `cli.md` line 272 and `reference/api-and-cli.md`.
- [x] Limits: public-API-only and ECG lead internals not inferred: `canonical-healthkit-records.md` (Public API limits); denied read access can look like empty results, one ECG waveform failure does not delete other ECG records, integrity warnings: `reference/query-manifests-and-diagnostics.md`. Guide hedges the specific warning examples ("such as").
- [x] Android: Lossless archive is Apple-only and Android does not build a HealthKit archive: `export.md`. Post is platform: apple, Apple badge only.
- [x] Privacy: local folder workflow and the separate opt-in, single-owner, not-generally-available Cloud pilot follow the existing ledger-backed guides (`export-apple-health-heart-rate`, `export-health-data-without-the-cloud`). No claim of no cloud.
- [x] FAQ: Export All Health Data exists per Apple's guide (https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) and is covered by `apple-health-xml-export`; no claim about ECG contents of export.zip. App Store URL from the existing guides.
- [x] Internal links resolve to published posts/docs; inbound sentences added to export-apple-health-heart-rate and export-apple-health-hrv.
