---
title: "How to export an Apple Watch ECG (PDF or raw waveform data)"
description: "Export an Apple Watch ECG as a PDF for your doctor in four steps, or as a daily JSON file with the saved voltage waveform, classification and average heart rate using Health.md."
lead: "To send one ECG to a doctor, export the PDF from the Health app. To keep the saved waveform as data you can open in Python or a spreadsheet, export it with Health.md's Lossless Health Records option."
date: "2026-11-28"
updated: "2026-11-28"
category: "Workflow guide"
related:
  - export-apple-health-heart-rate
  - export-apple-health-hrv
  - export-apple-watch-hypertension-notifications
platform: apple
draft: false
verified: "2026-11-28"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - ecg
  - apple-watch
  - export
---

**To send an Apple Watch ECG to a doctor, export it as a PDF from the Health app.** Open Health on your iPhone and follow these steps, based on Apple's [ECG support article](https://support.apple.com/en-us/120278):

1. Open the **Health** app and tap **Browse**.
2. Tap **Heart**, then **Electrocardiograms (ECG)**.
3. Pick the recording you want.
4. Tap **Export a PDF for Your Doctor**, then use **Share** to send or save it.

This exports one PDF per recording. If you instead want the numbers behind a recording, as a file you can analyze or archive, see [the data route below](#section-if-you-want-the-data-rather-than-a-picture-of-it).

## What an Apple Watch ECG recording contains

Apple's [`HKElectrocardiogram`](https://developer.apple.com/documentation/healthkit/hkelectrocardiogram) documentation describes the saved recording in HealthKit. It carries a classification, an average heart rate, a symptoms status, a sampling frequency and the number of voltage measurements. The voltage readings themselves are read separately through [`HKElectrocardiogramQuery`](https://developer.apple.com/documentation/healthkit/hkelectrocardiogramquery), which returns the voltage series for a recording. The recording is a single lead.

HealthKit holds only saved recordings. Neither Apple's documentation nor this guide describes a live feed of ECG data.

## PDF or data file: which one you need

| | PDF from the Health app | Data file from Health.md |
| --- | --- | --- |
| Best for | Showing a clinician | Analysis or archiving |
| Form | A rendered, fixed document | Machine-readable JSON |
| Scope | One recording per PDF | Recordings across a date range, one file per day |
| Contains the voltage numbers | No, a rendered tracing | Yes, as `voltage_measurements` |

## If you want the data rather than a picture of it

Health.md is an iPhone app that exports Apple Health data as files in a folder you choose. Electrocardiograms are an **archive-only** metric in the [generated metric catalog](/docs/reference/generated/core/metric-catalog/): they are written to the source archive, not as a summary value. That archive exists when **Lossless Health Records** is on, an Apple-only [Data Detail level](/docs/export/).

1. Install Health.md and grant it read access to Apple Health, including **Electrocardiograms** under Heart. [Your first iPhone export](/docs/iphone-first-export/) covers setup.
2. Choose **JSON** as the format and set Data Detail to **Lossless Health Records**.
3. Pick a short date range that includes the recording, choose a destination folder, and export.
4. Open the JSON file for that day. In `healthkit_record_archive`, find the entry in `records` whose `record_kind` is `electrocardiogram`.

Within that entry, `payload.fields` holds `classification`, `average_heart_rate` and `voltage_measurements`. This fictional, shortened sample uses only fields from Health.md's published [specialized records fixture](/docs/reference/generated/core/specialized-records/):

```json
{
  "record_kind": "electrocardiogram",
  "object_type_identifier": "HKDataTypeIdentifierElectrocardiogram",
  "start_date": "2026-03-15T00:20:00.125000000Z",
  "end_date": "2026-03-15T00:20:30.750000000Z",
  "payload": {
    "kind": "electrocardiogram",
    "type": "structured",
    "fields": {
      "average_heart_rate": { "type": "floating_point", "value": 72 },
      "classification": { "type": "string", "value": "sinus_rhythm" },
      "voltage_measurements": {
        "type": "array",
        "value": [
          { "type": "floating_point", "value": 0.12 },
          { "type": "floating_point", "value": 0.18 }
        ]
      }
    }
  }
}
```

A real file has a much longer `voltage_measurements` array and further fields on each record, such as the UUID, device and source details. [Canonical HealthKit records](/docs/reference/canonical-healthkit-records/) documents the record structure.

Because ECG is archive-only, it does not appear as a summary line in the Markdown or CSV daily summaries. With Lossless Health Records on, CSV carries the same canonical objects as JSON cells, per the canonical records reference. ECG files can be large, so export a short date range rather than years at once, as the [API endpoint guide](/docs/api-endpoint/) advises for ECGs.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Export your ECG recordings as data files with Health.md</a>

## Limits and gotchas

- **Apple only.** Android Health Connect has no equivalent record in Health.md, and Lossless Health Records is Apple-only.
- **Only what Apple exposes.** Health.md reads public HealthKit results; ECG lead internals that Apple does not expose are not inferred.
- **Recordings must be in Apple Health and readable.** Without read permission the export cannot include them. HealthKit can make denied read access look the same as no data, so an empty result does not prove a missing recording.
- **Integrity warnings.** The export can flag problems such as a missing voltage quantity or a count mismatch; see [query manifests and diagnostics](/docs/reference/query-manifests-and-diagnostics/). One ECG waveform failure does not remove other ECG records.
- **Not a medical device.** The file is a copy of what Apple saved. It is not a diagnosis, not a 12-lead ECG and not real-time streaming. If you have symptoms, follow Apple's guidance and contact a doctor.

If an ECG reading showed AFib, [AFib History](/blog/export-apple-watch-afib-history/) is the weekly burden estimate for people with a diagnosis.

For another heart alert, see [Apple Watch hypertension notifications](/blog/export-apple-watch-hypertension-notifications/), which are archive-only in Health.md.

## Privacy

ECG files are sensitive. Health.md writes local files to a folder you choose; follow [the local folder export workflow](/blog/export-health-data-without-the-cloud/) and check where that folder syncs. Do not paste payloads into issue reports, chats or logs. Health.md also has a separate Cloud pilot: it is opt-in, single-owner and not generally available, and the folder workflow above does not use it.

## FAQ

**Can I export all my ECGs at once with Apple's own tools?** The PDF route is one recording at a time. **Export All Health Data** creates the full archive instead; see [how to open and convert the XML export](/blog/apple-health-xml-export/). This guide does not describe what that archive holds for ECGs.

**Does the PDF include the raw numbers?** No. It is a rendered tracing. Use the data route above for the voltage values.

**Can I get live ECG data?** No. Only saved recordings are available through HealthKit, and Health.md exports saved records.

**What about heart rate?** A bpm value is a different thing from a waveform; see [exporting heart rate](/blog/export-apple-health-heart-rate/) and [HRV](/blog/export-apple-health-hrv/). For a document for a clinician more broadly, see [Apple Health data as a PDF](/blog/export-apple-health-data-pdf/), and for analysis in code, [Apple Health to Python](/blog/apple-health-to-python/).
