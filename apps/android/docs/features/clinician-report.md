# Clinician Report

## Status

- **Docs status:** draft
- **Video priority:** medium
- **Primary screen:** Settings → Clinician Report
- **Source files:** `app/src/main/java/com/healthmd/presentation/clinicianreport/ClinicianReportScreen.kt`, `app/src/main/java/com/healthmd/presentation/clinicianreport/ClinicianReportViewModel.kt`, `app/src/main/java/com/healthmd/data/clinicianreport/`, `app/src/main/java/com/healthmd/domain/clinicianreport/`

## What it does

Build a private, factual health summary PDF to hand to a clinician. Pick a period (7/30/90 days or custom), choose measurements, optionally add a display name, preview the factual summary, then generate a tagged PDF **entirely on this device** and share or save it.

## Who it is for

- Appointments: one tidy document instead of scrolling Health Connect apps
- Anyone who wants summary-only (compact) or summary + readings (tables) detail
- Not a diagnosis tool — descriptive facts and coverage only, no risk scores or interpretation

## Where to find it

1. Open **Settings**.
2. Tap **Clinician Report** ("Create a private health summary PDF to share with a clinician").
3. Choose the **Report Period**, **Health Measurements**, detail level, and optional display name, then **Preview**.

## Prerequisites

- Health Connect permission for the selected measurements, regardless of the provider selected for ordinary exports
- No export folder needed — the report is self-contained
- For **Lab Results**: a phone whose Health Connect supports medical records, lab results stored there by a connected app, and permission to read them

## Setup

1. Grant the categories you want reflected.
2. Pick the period and measurements (select at least one measurement to preview).
3. Preview → generate → share or save the PDF.

## Example output

A multi-page tagged PDF: title and period, per-measurement sections with counts, coverage, median/range/latest, optional timestamped reading tables with source labels, and a missingness disclosure. The filename uses the locale-neutral form `<title>_<ISO-start>_<ISO-end>.pdf`; the display name never enters the filename.

## Lab results

**Lab Results** is off until you turn it on. It adds one table, also in summary-only reports: date, test, result with unit, reference range and the lab's own flag. Nothing is averaged or interpreted.

- Only Health Connect's laboratory category is read, never another medical category.
- A result the lab withdrew is left out. A preliminary result says so.
- A result that is free text could name people, so the report shows "Not shown. See the original lab report." instead.
- If the phone does not support medical records, or reading lab results is not allowed, the report says that instead of implying there are none. A failed read has its own note.
- Like the rest of the report, lab results stay on the phone until you share or save the PDF.

## Tips

- Coverage is honest: "no data" means no data was available to Health.md for that period — never that a measurement didn't happen.
- Configuration freezes while preview/rendering is busy; Back cancels without confirmation.
- Blood-pressure rows come only from properly paired systolic/diastolic records.

## Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| "Select a measurement" | Nothing selected | Tick at least one measurement |
| Section says no data | Permission missing or empty period | Check Health Connect permissions; widen the range |
| Lab results are missing | The phone has none, does not support them, or may not read them | Read the note at the top of the report; allow lab results in Health Connect |
| Controls disabled | Preview or render in progress | Wait, or Back to cancel |

## Video outline

- **Suggested title:** One PDF Your Doctor Will Actually Read
- **Hook:** "Choose 30 days. Get one document."
- **Demo flow:** pick period + measurements → preview → generate → share.
- **Key screenshot/recording moments:** period chips, preview scroll, share sheet.
- **CTA / next video:** Export History & Retry.

## Implementation notes

Lab results have their own read (`data/labs/HealthConnectLabRecordsSource`) and are normalized by `domain/labs/LabResults`, the same code that prepares a clinic's lab message. The clinic's 90-day window does not apply here: the report uses its own period.

Four layers: configuration (`ReportConfiguration`, `ReportDateRangePreset`), data source (`data/clinicianreport/` resolving the device-local sleep attribution once through `HealthRepository.resolveCaptureContext`, then reading only the concrete `HealthConnectDataProvider` with that attribution and a pinned `ZoneId`; cloud/all-connected export preferences are neither read nor changed — period aggregates are skipped in report mode because Health Connect has no `ZoneId` request; granular reads group from pinned instants and steps aggregate per exact zoned local day), normalized model + generator (`domain/clinicianreport/`), and the PDFBox-Android renderer with a genuine logical structure tree (`AndroidClinicianReportPdfRenderer`; tagged PDF, not a PDF/UA claim). Files live under `cacheDir/clinician-reports`, are published by atomic rename, and partial artifacts are deleted on cancellation. Configuration (including display name) is never persisted or added to export history. Architecture spec: [Clinician Report v1](../../../../docs/features/clinician-report-v1.md).
