---
title: "Apple Health XML export: open export.zip and convert to CSV"
description: "Open export.zip and convert export.xml to CSV: unzip a copy, pick a converter, and know when a fresh selected export is the easier route."
lead: "Already have an Apple Health archive? Keep the original, open a copy, and choose whether you need its source records or a fresh export of selected dates and metrics."
date: "2026-10-27"
updated: "2026-11-28"
category: "Export guide"
related:
  - best-apple-health-export-apps
  - export-health-data-without-the-cloud
  - export-apple-health-state-of-mind
draft: false
verified: "2026-11-28"
verified_by: "Codex (agent)"
verified_method: traced
tags:
  - apple-health
  - xml
  - csv
  - export
---

**Apple Health's built-in export produces XML, not a ready-made spreadsheet.** If you already have `export.zip`, keep the original and work from a copy. If you only need selected dates and metrics in CSV, a fresh export from the iPhone skips the XML.

- **Open it:** unzip a copy of `export.zip` and look for `export.xml` ([step 2](#section-2-open-the-zip-and-find-export-xml)).
- **View it:** a text editor can show the XML, but that does not give you rows ([view without converting](#section-2-open-the-zip-and-find-export-xml)).
- **Convert it:** you can't rename `export.xml` to `.csv`; use a parser or converter. A local one keeps the archive on your computer, while an online one may upload it ([step 4](#section-4-convert-an-existing-archive-or-make-a-fresh-csv)).
- **Choose:** have an archive → steps 2–4. Want selected days as CSV → make a fresh export.

**Health.md does not import or convert Apple's XML archive.** It reads the Apple Health data you authorize on your device and writes selected CSV, JSON, Markdown, or Obsidian files. The archive workflow below is separate.

<a class="button" href="/docs/reference/generated/core/summary-day.csv">Try a fictional CSV sample</a>

This sample is Health.md output, not a conversion of your XML. It contains fictional values and can help you check a spreadsheet import before using personal records.

Looking for programmatic access instead? Apple Health has no web API; see [Does Apple Health have an API?](/blog/apple-health-api/) for the real routes. Want the result in Excel or Python? See [Apple Health to Excel](/blog/apple-health-to-excel/) or [Apple Health to Python](/blog/apple-health-to-python/).

## 1. Create or locate the Apple Health archive

On iPhone, open **Health → Summary**, tap your picture or initials, then choose **Export All Health Data**. When the share sheet appears, choose where to save or send the export. Apple's [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) documents this XML export.

This built-in action is for the archive. It does not offer the metric and date selection used in Health.md's export picker. If you want that workflow instead, go to [export Apple Health to CSV](/apple-health-to-csv/).

## 2. Open the ZIP and find export.xml

The [applehealth2csv project's documentation](https://github.com/muquit/applehealth2csv) describes the native `export.zip` archive and its `export.xml` file. Keep any other extracted files with the archive rather than assuming the XML is the only useful output.

Looking for heart rate? Readings are `HKQuantityTypeIdentifierHeartRate` records; if you only want heart rate, you can [export only heart rate as daily CSV](/blog/export-apple-health-heart-rate/) instead. Looking for body weight? Each weigh-in is a `HKQuantityTypeIdentifierBodyMass` record; see [finding weight in export.xml](/blog/export-apple-health-weight-data/). Looking for one specific identifier? The [walking asymmetry guide](/blog/export-apple-health-walking-asymmetry/) lists the `HKQuantityTypeIdentifier` names for the mobility metrics.

- **On iPhone:** find the ZIP in Files and tap it to uncompress it. Open the resulting folder and look for `export.xml`. See [Apple's ZIP instructions](https://support.apple.com/102532).
- **On Mac:** double-click the ZIP in Finder, then inspect the extracted folder. See [Apple's Mac unzip guide](https://support.apple.com/guide/mac-help/zip-and-unzip-files-and-folders-on-mac-mchlp2528/mac).
- **On Windows:** right-click the ZIP, choose **Extract All**, and follow the prompts. See [Microsoft's extraction instructions](https://support.microsoft.com/en-us/windows/experience/storage-filemanagement/zip-and-unzip-files).

Uncompressing a file does not convert its data.

### Looking for one metric?

Each guide below covers one kind of data. The identifier names come from Apple's HealthKit developer documentation.

<div class="article-table-scroll" role="region" aria-label="Guides by metric" tabindex="0">

| You want | HealthKit identifier | Guide |
|---|---|---|
| **Workout distance** | Workouts are separate `<Workout>` elements | **[How to find workout distance in export.xml](/blog/apple-health-export-xml-workout-distance/)** |
| Steps | [`HKQuantityTypeIdentifierStepCount`](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/stepcount) | [Export Apple Health steps data](/blog/export-apple-health-steps-data/) |
| Heart rate | [`HKQuantityTypeIdentifierHeartRate`](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/heartrate) | [Export Apple Health heart rate](/blog/export-apple-health-heart-rate/) |
| Weight | [`HKQuantityTypeIdentifierBodyMass`](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/bodymass) | [Finding weight in export.xml](/blog/export-apple-health-weight-data/) |
| Sleep | [`HKCategoryTypeIdentifierSleepAnalysis`](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier/sleepanalysis) | [Export Apple Health sleep data](/blog/export-apple-health-sleep-data/) |
| Walking asymmetry | `HKQuantityTypeIdentifier` names for mobility metrics | [Walking asymmetry guide](/blog/export-apple-health-walking-asymmetry/) |
| Noise and headphone levels | `HKQuantityTypeIdentifierEnvironmentalAudioExposure`, `HKQuantityTypeIdentifierHeadphoneAudioExposure` | [Export noise and headphone levels](/blog/export-apple-health-noise-levels/) |

</div>

### View it without converting

A text editor can show the XML, but opening the file is different from producing usable spreadsheet rows. Large archives can stall a browser tab, and pasting the contents into a chat or web form may upload them. Apple's export is a file archive with no built-in viewer.

## 3. Understand what an XML record means

XML stores named fields and can contain nested information. A record's type, unit, source, and start and end times matter when turning it into a table. The converter's [documented record output](https://github.com/muquit/applehealth2csv#how-to-use) illustrates those fields. Workouts are separate `<Workout>` elements whose distance can sit in a child element or an attribute; see [how to find workout distance in export.xml](/blog/apple-health-export-xml-workout-distance/). For sleep records specifically, see the [sleep export guide](/blog/export-apple-health-sleep-data/). For per-workout CSV or JSON instead, see [exporting Apple Fitness and Apple Health workouts](/blog/export-apple-health-workouts/).

For example, an interval with **25 steps**, unit **count**, from **09:00 to 09:05** describes one fictional interval. It is not automatically a daily step total. Preserve the unit and time offset, and decide how records should be grouped before calculating a daily or weekly summary. For a daily step total and why adding every StepCount row double counts, see [how to export steps from Apple Health](/blog/export-apple-health-steps-data/).

Do not combine overlapping sources or repeated exports as if every row were an additional independent measurement. A converted table's row count alone does not establish complete coverage or the same totals shown in the Health app.

## 4. Convert an existing archive, or make a fresh CSV

<div class="article-table-scroll" role="region" aria-label="Choose an XML archive or selected CSV workflow" tabindex="0">

| Option | Where your archive goes | What to check |
|---|---|---|
| Local command-line converter | Stays on your computer | Supported record types, preserved fields, units, timestamps, and any errors |
| Web page that processes in the browser | Should stay in the tab, but confirm in its own documentation | Whether it states that nothing is uploaded, and how it handles a large file |
| Web service that uploads | Sent to someone else's server | Upload and retention terms, who can access the file, and deletion options |
| Fresh Health.md export | No archive involved; reads authorized data on your iPhone | One known day, selected detail, destination, and actual saved file |

</div>

One separate command-line option is [applehealth2csv](https://github.com/muquit/applehealth2csv). Its documentation describes local conversion from `export.zip` or `export.xml` to CSV or JSON and shows separate metric files. Follow that project's installation and usage instructions. We last checked its documentation on October 27, 2026 and did not re-check it when refreshing this page; we have not executed the converter or verified its compatibility with every current Apple record type.

For a fresh Health.md export, authorize the metrics you need, select **CSV**, choose one completed day and a destination, then preview and export. Health.md writes daily CSV files. Use the [CSV import walkthrough](/apple-health-to-csv/) for Excel, Sheets, or Numbers, or the [Obsidian walkthrough](/blog/export-apple-health-data-to-obsidian/) for notes.

The free CSV sample above has Health.md's own row contract. A third-party converter can produce different columns and files; do not apply Health.md column formulas to it without checking the headers.

## 5. Verify the output before expanding the range

1. Choose one metric and one date you can check in Apple Health.
2. Confirm whether the output contains individual readings, intervals, or daily aggregates. Keep different representations separate.
3. Check the unit, date, time offset, missing values, and source fields retained by the tool. Missing output is not a measured zero.
4. Inspect conversion warnings and unsupported types. Keep the original archive even after a small result looks correct.
5. Only then combine dates or build charts. Keep an untouched copy of the converted output so you can revisit the transformation.

If a fresh device export is empty or a file was not saved, use the [missing-data troubleshooting checklist](/docs/troubleshooting/). It distinguishes source access, date selection, detail level, and destination failures.

## Common questions

### Can I rename export.xml to CSV?

No. Renaming changes the filename, not the XML structure. Use a compatible parser or converter for an existing archive, or create a fresh CSV export from the device.

### Why don't my converted totals match the Health app?

Records can overlap across sources, and a row is an interval, not a daily total. Summing every converted row can count the same activity more than once. Compare one metric on one known date, and see the de-duplication caution in step 3.

### Does the export include my mood logs?

Check by searching `export.xml` for `StateOfMind`; some users report State of Mind entries missing. See [exporting State of Mind](/blog/export-apple-health-state-of-mind/) for the check and a fresh-export route that keeps labels and associations.

### Is there an Apple Health export viewer?

Apple's export is a file archive with no built-in viewer. You have two routes: unzip a copy and convert `export.xml` with a tool you trust, or make a fresh selected export from the iPhone as CSV, JSON, Markdown or Obsidian files.

### Can Health.md open an old export.zip?

No. Health.md's selected-data workflow reads authorized Apple Health data on the iPhone. It does not turn an old archive into new files. Use an archive-compatible tool if those historical files are your only source.

### Is Apple's XML archive the same as Health.md Lossless Health Records?

No. Lossless Health Records is Health.md's separate, Apple-only representation of selected public source records, with its own capture status and versioned contract. It is not Apple's XML archive or a copy of Apple's private database. See the [canonical record reference](/docs/reference/canonical-healthkit-records/).

### Do I need to upload the archive?

A local converter can process it on your computer. An online service may handle the file differently; check whether it uploads or retains data before choosing it. This Health.md page has no file upload or XML processing tool.

If selected days and metrics are what you need, [try Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969). It offers weekly or yearly subscriptions, with a 7-day free trial for eligible subscribers, or a one-time Lifetime purchase; see [purchase details](/docs/paywall/). For Android data, use the separate [Health Connect export guide](/health-connect-export/).
