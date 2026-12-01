---
title: "How to export Apple Health blood glucose readings to CSV or JSON"
description: "Apple Health has no glucose-only export. Use Export All Health Data (export.xml) or Health.md to save blood glucose as daily CSV, JSON or timestamped readings."
lead: "Apple Health cannot export blood glucose by itself. Here are three routes: the full export.zip, Health.md daily statistics, and individual timestamped readings."
date: "2026-12-01"
updated: "2026-12-01"
category: "Workflow guide"
platform: apple
related:
  - export-dexcom-data
  - export-apple-health-blood-pressure
  - export-apple-health-data-pdf
draft: false
verified: "2026-12-01"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - blood-glucose
  - csv
  - export
---

**The Health app has no button that exports blood glucose alone.** The native option is **Export All Health Data**, which produces an `export.zip` containing `export.xml` with every health type, glucose included. Health.md can instead write Blood Glucose to CSV, JSON or Markdown, one file per day, as a daily average/minimum/maximum or as individual timestamped readings.

This page covers the Apple Health **Blood Glucose** type itself, whatever app wrote to it: manual entries, a meter app or a CGM app. It does not interpret any value. For the Dexcom-specific route, including Clarity, see the [Dexcom export guide](/blog/export-dexcom-data/).

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## Check what is in Apple Health first

Any export can only contain what a source app wrote to Health. Before exporting:

1. In **Health**, open **Browse**, choose **Vitals** (or search for it), then **Blood Glucose**, then **Show All Data**.
2. Look at the dates, the **data source** on each entry and the unit your readings use (mg/dL or mmol/L).
3. If entries are missing, check the source app's own instructions. A source app needs permission to *write* Blood Glucose to Health, and that is separate from any permission you give an exporter to *read* it. Your meter or CGM maker is the authority on whether and how its app syncs; this page does not claim that any particular device does. For Dexcom G7, see the [Dexcom guide](/blog/export-dexcom-data/#section-connect-dexcom-g7-to-apple-health).

A day with no entries is not a zero reading: it means nothing was recorded in Health for that day.

## Route A: Export All Health Data (native)

On iPhone, open **Health → Summary**, tap your picture or initials, then choose **Export All Health Data**. Apple documents this in its [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).

The result is `export.zip`. It includes `export.xml`, which holds every type, not only glucose. Glucose appears as `Record` entries with type `HKQuantityTypeIdentifierBloodGlucose`, carrying the unit, start and end dates, and source name. Apple defines the type in the [HKQuantityTypeIdentifier.bloodGlucose reference](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/bloodglucose). When a source recorded a meal context, Apple's [`HKMetadataKeyBloodGlucoseMealTime`](https://developer.apple.com/documentation/healthkit/hkmetadatakeybloodglucosemealtime) metadata (preprandial or postprandial) can accompany the record; it is absent when the source did not set it.

The archive is XML, not a spreadsheet. See [opening export.zip and converting it](/blog/apple-health-xml-export/), or [filter it with Python](/blog/apple-health-to-python/) to keep only the glucose records.

## Route B: Health.md daily summary

Health.md reads the Apple Health data you authorize and writes selected metrics to files. It does not read the XML archive.

1. Follow the [first iPhone export guide](/docs/iphone-first-export/) to grant access and pick a writable folder in Files.
2. Select **Blood Glucose** in **Health Metrics** (Vitals) and grant its read access.
3. Choose **CSV** or **JSON**, pick one known day, and **Preview** before exporting.

Health.md calculates the daily average, minimum and maximum from the selected day's records and writes them in **mg/dL**. Per the [CSV row contracts](/docs/reference/generated/core/csv-row-contracts/), the CSV rows are in the Vitals category:

```csv
Date,Category,Metric,Value,Unit,Timestamp
2026-03-15,Vitals,Blood Glucose Avg,102.0,mg/dL
2026-03-15,Vitals,Blood Glucose Min,82.0,mg/dL
2026-03-15,Vitals,Blood Glucose Max,138.0,mg/dL
```

These are rows from the repository's fictional sample, not a real person's data. In JSON the keys under `vitals` are `bloodGlucoseAvg`, `bloodGlucoseMin` and `bloodGlucoseMax`. The older `bloodGlucose` key repeats the average; it is not a separate reading. Do not read the average as a latest value or reconstruct the day from three statistics.

## Route C: individual timestamped readings

Turn on **Detailed Time-Series** to also write the individual readings Health.md finds for that day. In JSON they appear as `vitals.bloodGlucoseSamples[]`, each with a UTC `timestamp`, a `value` and, where the source recorded one, a `metadata` object. The [daily JSON fields reference](/docs/reference/generated/core/daily-json-fields/) lists `metadata.meal`.

```json
"bloodGlucoseSamples": [
  {
    "metadata": { "meal": "breakfast" },
    "timestamp": "2026-03-15T00:50:00Z",
    "value": 102
  }
]
```

This is a fictional example of the file structure. In CSV, readings are **Blood Glucose Sample** rows with the same mg/dL unit and a Timestamp in the sixth field:

```csv
2026-03-15,Vitals,Blood Glucose Sample,102.0,mg/dL,2026-03-15T00:50:00Z
```

Which metadata keys and values appear depends on what the source app saved, so inspect your own file rather than assuming a meal tag exists.

## For a doctor's appointment

Health.md's **Clinician Report** can include Blood Glucose in a PDF you generate on your iPhone from **Settings → Profiles & Reports → Clinician Report**. The [clinician PDF guide](/blog/export-apple-health-data-pdf/) walks through choosing the period and measurements, and the difference between summary and individual readings. Review the PDF before you share it: it contains your health records and, if you enter one, your name. This page does not tell you what any value means; your clinician does.

## Open the files in a spreadsheet

CSV opens directly in Excel or Google Sheets: see [Apple Health to Excel](/blog/apple-health-to-excel/). Keep the Unit column with the values. Health.md writes mg/dL, so if you combine its files with another source that used mmol/L, convert deliberately and keep the original column. Also keep daily statistics and individual readings in separate series.

## Privacy

Files go to the folder you choose, and the core export needs no Health.md account. A folder synced by iCloud Drive or another provider is then governed by that provider. See [exporting health data without the cloud](/blog/export-health-data-without-the-cloud/). Health.md Cloud is a separate, opt-in, single-owner pilot that is not generally available, and the local folder workflow above does not use it.

## FAQ

**Why is there no glucose export button in Health?** Apple's built-in export covers all data as one archive, rather than a single type. Use Route A, or select only glucose in Health.md.

**Do before/after meal tags export?** Apple's meal-time metadata exists on records whose source set it, and Health.md writes available sample metadata (such as `metadata.meal`) with Detailed Time-Series. Records without a tag have none.

**Why are some days empty?** Nothing was recorded in Health for that day, the source has not synced, or Health.md lacks read access. Empty is not zero.

**mg/dL or mmol/L?** Health.md writes mg/dL. Health itself may show your preferred unit, so a number in the app can differ from the file's unit label.

**Can I export insulin too?** Health.md has a separate Insulin Delivery metric, written as a daily sum in IU. Select it separately; it is not part of Blood Glucose.

## Export your readings

Export your Blood Glucose readings to CSV, JSON or Markdown, by day, in a folder you choose.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>
