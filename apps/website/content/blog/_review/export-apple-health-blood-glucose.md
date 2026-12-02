# Blood-glucose export claim verification

Verified: 2026-12-01 by Claude (agent), method: traced. No device run; claims traced to source and generated docs. Apple links taken from the brief; not re-fetched.

## Claims

- [x] Fetch of daily avg/min/max, Detailed Time-Series samples: `HealthKitManager.swift` ~L3661-3683 (metric `blood_glucose`, `queryQuantitySamples`). Picker name "Blood Glucose", category Vitals, unit mg/dL: `Models/HealthMetrics.swift` L456. mg/dL unit constant: `Utilities/HKUnits.swift`.
- [x] CSV labels Blood Glucose Avg/Min/Max/Sample, mg/dL, UTC Timestamp: `CSVExporter.swift` L502-519; `apps/apple/docs/reference/generated/core/summary-day.csv` L70-74 and `csv-row-contracts.md`.
- [x] JSON keys bloodGlucoseAvg/Min/Max, legacy `bloodGlucose` = avg, `bloodGlucoseSamples` with timestamp/value/metadata: `JSONExporter.swift` L768-799, `HealthData.swift` L372; `summary-day.json` L601-612 (fictional sample, meal "breakfast"); `daily-json-fields.md` L478-485 (`metadata.meal`).
- [x] Clinician Report includes blood glucose: `ClinicianReportModels.swift` L123/L139; UI path Settings → Profiles & Reports → Clinician Report and summary/individual readings as in the existing PDF guide (export-apple-health-data-pdf).
- [x] Insulin Delivery metric `insulin_delivery`, IU, cumulative: `HealthMetrics.swift` L614; JSON `other.insulin_delivery_iu`.
- [x] Export All Health Data steps and export.zip/export.xml: Apple Health sharing guide (https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios), same as apple-health-xml-export. XML record type and meal-time key follow Apple's HealthKit references listed in the brief. The exact XML attribute layout and how Apple's meal enum maps to `metadata.meal` were not traced; the page says only that meal data can accompany records when the source set it.
- [x] Health app path Browse → Vitals → Blood Glucose → Show All Data: not traced to source (Apple UI); phrased as a check with "or search".
- [x] No claim that any meter or CGM (including Libre) writes to Apple Health. Dexcom is delegated to the existing Dexcom guide, which cites Dexcom's own FAQ.
- [x] Privacy wording follows export-apple-health-blood-pressure ledger: local folder, no account, provider copies separate, Cloud pilot separate/opt-in/single-owner/not generally available.
- [x] No interpretation of values; example values are fictional.
