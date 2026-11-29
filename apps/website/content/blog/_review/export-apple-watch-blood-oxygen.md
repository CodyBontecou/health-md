# Blood oxygen guide claim verification

Verified: 2026-11-29 by Claude (agent), method: traced. No device run. Apple pages read 2026-11-29; Health.md claims trace to repo files.

## Claims

- [x] Saved in Health on iPhone; on-demand/background; Respiratory > Blood Oxygen; Series 6+/Ultra; not SE/Kids; regions; 18+; 15 seconds; Sleep Focus/Theater Mode; Track Sleep; failure causes; 150 bpm; LW/A or LS/A bought on/after January 18, 2024; medical-use quote: https://support.apple.com/120358
- [x] Aug 14, 2025; measured and calculated on paired iPhone; Respiratory section; Series 9, 10, Ultra 2; no impact on earlier units or outside US: https://www.apple.com/newsroom/2025/08/an-update-on-blood-oxygen-for-apple-watch-in-the-us/ (no part numbers there; part number path deliberately omitted, page defers to Apple's identification article).
- [x] Blood oxygen in Vitals overnight metrics: https://support.apple.com/guide/watch/apd15aa7ed96
- [x] Setup reference: https://support.apple.com/guide/watch/apdaf17aa5ef (linked only).
- [x] Export All Health Data steps: https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios (as in apple-health-xml-export ledger).
- [x] Type identifier and fraction storage: `apps/apple/HealthMd/Shared/ClinicianReport/AppleClinicianReportSourceAdapter.swift:161`; https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/oxygensaturation (linked; page not rendered, fraction claim rests on the code comment).
- [x] Keys and percent: `docs-src/src/content/docs/reference/generated/core/metric-catalog.md` row blood_oxygen; frontmatter whole-percent: `apps/apple/HealthMd/Shared/Export/HealthMetricsDictionary.swift:1173-1180`.
- [x] CSV rows and unit: `apps/apple/HealthMd/Shared/Export/CSVExporter.swift:462-469,512-514`; `csv-row-contracts.md` lines 232-235, 521-524.
- [x] PDF post lists oxygen saturation: `content/blog/export-apple-health-data-pdf.md:61`.
- [x] Examples are fictional. No normal ranges, no court speculation.
- [x] Cloud pilot described as separate, opt-in, single-owner, not generally available; local folder workflow only.
- [x] Third-party SpO2 FAQ: only states the shared HealthKit type; no specific apps claimed. Android: not claimed beyond "no"; see linked comparison post.
