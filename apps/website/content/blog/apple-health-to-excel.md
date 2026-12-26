---
title: "Export Apple Health data to Excel: daily CSV or export.zip"
description: "Export Apple Health to Excel as CSV with Health.md on iPhone, or convert Apple's export.zip. Build a one-row-per-day table and check it against a sample."
lead: "Export CSV from your iPhone with an app such as Health.md and import it with Data → From Text/CSV, or convert export.xml if you already have Apple's export.zip. Then pivot the long file into one row per day."
date: "2026-10-25"
updated: "2026-12-26"
category: "Workflow guide"
platform: apple
related:
  - apple-health-to-google-sheets
  - export-apple-health-steps-data
  - apple-health-to-notion
draft: false
verified: "2026-12-26"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - excel
  - csv
  - export
---

**To get Apple Health data into Excel, export it as CSV from your iPhone with an app such as Health.md, then open it with Data → From Text/CSV. If you already have Apple's export.zip, convert export.xml to CSV first.** Apple Health has no Excel or CSV option for a full export; **Export All Health Data** produces XML.

Health.md writes CSV, not `.xlsx`, and it does not convert an existing `export.zip`. Your first Health.md export is free (later ones need a trial, subscription or Lifetime purchase; see [plans](/docs/paywall/)). Want Google Sheets instead? Use the [Apple Health to Google Sheets guide](/blog/apple-health-to-google-sheets/).

| What you have or want | Best route |
| --- | --- |
| I want **daily totals** (steps, sleep, weight) in a sheet | Health.md daily CSV: follow the [fast path](#section-fast-path-from-iphone-to-excel), then [pivot it to one row per day](#section-one-row-per-day-one-column-per-metric) |
| I want **every entry for one day** | Health.md [Detailed Time-Series CSV for a single day](#section-every-entry-for-one-day) |
| I already have **export.zip** from the Health app | [Convert it locally](#section-if-you-already-have-export-zip), filtering the record type you need |
| I want **new days added regularly** | [Schedule exports](/blog/automatically-export-apple-health-data/), then import the folder |
| I use **Google Sheets** instead | [Apple Health to Google Sheets](/blog/apple-health-to-google-sheets/) |

## Fast path: from iPhone to Excel

1. Install Health.md on the iPhone with your Apple Health data, tap **Connect Apple Health**, authorize the metrics you need and choose a writable folder in Files.
2. Open **Automations**, choose the automation, set **Formats** to **CSV** (the default is Markdown, so do this before your free first export) and pick the metrics under **Metrics**.
3. Tap the round **Export now** button, choose **Yesterday**, and tap **Preview** to check the date, metric names and units.
4. Export, then move the file from your Files folder to your computer.
5. In desktop Excel, choose **Data → From Text/CSV**, set the delimiter to **Comma** and the file origin to **UTF-8**, then load it. Details are in [section 2](#section-2-import-csv-into-excel-without-changing-the-raw-values).

For the full setup, see [your first iPhone export](/docs/iphone-first-export/).

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

The first export is free; after that Health.md offers weekly or yearly plans (7-day trial for eligible subscribers) or a one-time Lifetime purchase. See [plans, trials and restore](/docs/paywall/). You need desktop Excel for the import; a Mac is not required to create the export.

## One row per day, one column per metric

Health.md's CSV is a "long" file: one metric per row. The table you probably want is wide. Using the fictional [combined sample CSV](/assets/downloads/spreadsheet-sample/combined.csv), the result looks like this:

| Date | Steps | Sleep hours |
| --- | ---: | ---: |
| 2026-09-28 | 6,420 | 7.25 |
| 2026-09-29 | 8,150 | 7.50 |
| 2026-09-30 | 7,230 | 6.75 |
| … | … | … |
| 2026-10-07 | 6,300 | 6.90 |
| 2026-10-08 | 9,850 | *(blank)* |

To build it from your own combined CSV (see [step 4](#section-4-combine-days-then-build-a-weekly-pivottable) for combining days):

1. Import as text (steps in [section 2](#section-2-import-csv-into-excel-without-changing-the-raw-values)) and keep only the numeric metric rows you want, for example `Metric = Steps` and `Metric = Total Duration`. Add the **Numeric value** and **Calendar date** helper columns from [section 3](#section-3-make-a-steps-table-from-the-matching-rows).
2. Add a column **Daily value**: `=IF(G2="","",IF(C2="Total Duration",G2/3600,G2))`. Sleep is stored in seconds; dividing by 3600 gives hours.
3. Check that each Calendar date has at most one row per metric. If a pair appears twice, you have overlapping exports; remove the extra before summing.
4. Select the table and choose **Insert → PivotTable**. Put **Calendar date** in Rows, **Metric** in Columns and **Daily value** in Values, set to **Sum** ([Microsoft's PivotTable guide](https://support.microsoft.com/en-us/excel/sum-values-in-a-pivottable)). With at most one row per date and metric, Sum equals the recorded value.

A date with no row for a metric shows an empty cell, not zero: that is missing data. We have not run this pivot in Excel; it is traced from Microsoft's documentation.

**Check your work against the sample.** The sample has **28 dates**, **249,630 total steps**, and a blank (not zero) sleep cell for **October 8, 2026**. If your pivot of `combined.csv` matches, your setup is right.

## Try the 28-day spreadsheet sample

[Download the complete sample pack](/assets/downloads/healthmd-spreadsheet-sample.zip), or open the [Excel workbook](/assets/downloads/spreadsheet-sample/healthmd-health-data-sample.xlsx) on its own. No app installation or health permissions are needed to inspect these fictional files.

The pack includes **28 daily CSVs**, a [combined CSV](/assets/downloads/spreadsheet-sample/combined.csv), and a workbook with editable steps and sleep charts. It reuses the starter vault's fictional dates, **September 28 to October 25, 2026**. These are illustrative two-metric samples, not complete exporter fixtures or an XLSX export feature in the app.

Open **Overview** in the workbook to see the charts. **Daily metrics** calculates the daily values from **Raw data**. Sleep is stored in seconds and converted to hours. There are **28 recorded step days** and **27 recorded sleep days**: October 8 deliberately has no sleep reading, and the sleep chart has a gap there.

![Preview of the fictional workbook with daily steps and sleep-duration charts, showing 28 step days and 27 sleep days.](/assets/downloads/spreadsheet-sample/workbook-preview.png)

Rendered workbook preview. All values are fictional.

| Check | Expected result |
| --- | ---: |
| Total steps over 28 recorded days | 249,630 |
| Average sleep over 27 recorded days | 7.49 hours |
| Missing sleep date | October 8, 2026 |

To try recalculation, edit an existing numeric **Value** in **Raw data**. A zero remains a recorded value; an empty value is excluded. The separate **Checked value** column validates inputs, and the sleep chart uses an intentional `#N/A` helper for the missing day. The example has fixed dates and input ranges; appending rows does not extend it automatically. Keep your own records separate and use the walkthrough below to build your own workbook.

[Download the sample workbook](/assets/downloads/spreadsheet-sample/healthmd-health-data-sample.xlsx) to check your own pivot against it.

## 1. Set up CSV in Health.md

1. Install Health.md on the iPhone with your Apple Health data, tap **Connect Apple Health** and authorize the metrics you need. Choose a writable Files folder.
2. Open **Automations**, choose the automation, and set **Formats** to **CSV**. Under **Metrics**, select Steps for this exercise, or Sleep if you want a sleep chart. Keep Data Detail on **Summary** for a compact daily view.
3. Set the date format to **YYYY-MM-DD** in the format settings for the date formula below. Tap **Export now**, choose **Yesterday**, tap **Preview** on a known day, then export.
4. Transfer the CSV to your computer using your chosen file destination or transfer method. For setup details, follow [your first iPhone export](/docs/iphone-first-export/).

A longer range produces **one CSV file per day**, not a combined workbook. Keep daily files separate from weekly or monthly rollups and from older copies of the same exports. Detailed Time-Series adds selected samples and intervals; do not add those readings to daily summary totals.

## 2. Import CSV into Excel without changing the raw values

Try the [synthetic daily CSV sample](/docs/reference/generated/core/summary-day.csv) first. It contains fictional measurements and metadata generated by the exporter. Save the downloaded file to your computer, then:

1. In desktop Excel, start a blank workbook and choose **Data → Get Data → From Text/CSV**. Some Windows versions show **From Text/CSV** directly on Data. In Microsoft 365 for Mac, use **Data → Get Data (Power Query)** and the Text/CSV source.
2. Choose the file. In the preview, set the delimiter to **Comma** and the file origin to **UTF-8**. Turn off automatic data type detection so all columns initially remain text.
3. Choose **Transform Data**. Confirm the first row is used as headers, with these six columns in order: `Date,Category,Metric,Value,Unit,Timestamp`. If an automatic Changed Type step has already been added, remove it before loading.
4. Keep the raw columns as text and load the query to a worksheet named **Raw data**. Save the workbook as **.xlsx** so you retain worksheets and formulas when you save your work.

Microsoft documents the [Text/CSV import settings](https://learn.microsoft.com/en-us/power-query/connectors/text-csv) and [Power Query availability by Excel version](https://support.microsoft.com/en-gb/excel/power-query-data-sources-in-excel-versions?nochrome=true). Labels and available connectors vary by version; this walkthrough uses desktop Excel rather than the browser or iPhone app.

The `Value` column is mixed-type. Metadata, capture status, times, booleans, identifiers, and quoted JSON can appear alongside numbers. Do not convert the whole column to Number. Some summary rows omit the final `Timestamp` field; a CSV reader should leave that cell empty while keeping the other five columns aligned. Preserve quoted commas and newlines; do not split the file manually on commas.

## 3. Make a steps table from the matching rows

1. Filter **Raw data** to `Category = Activity`, `Metric = Steps`, and `Unit = count`.
2. Copy **only the visible matching data rows**, with all six columns and one header row, into a new worksheet called **Steps**. Do not copy hidden rows. Clear the raw sheet's filters when finished.
3. Check that there is at most one daily total per Date. If the same date appears twice, investigate overlapping exports and keep the intended copy before continuing. Summing both would count the day twice.
4. Add column G named **Numeric value**. In G2 enter the following and fill it down through the copied rows:

```excel
=IF(D2="","",NUMBERVALUE(D2,".",","))
```

This preserves an empty source cell instead of turning it into zero. The explicit decimal separator matches the export's numeric text. Conversion errors need inspection; do not replace them with zero. Microsoft explains [NUMBERVALUE and its separator arguments](https://support.microsoft.com/en-us/excel/functions/numbervalue-function). These formulas use English function names and comma argument separators; localized Excel installations may require localized names or semicolons.

Add column H named **Calendar date**. Because the raw Date column was imported as text in the specified YYYY-MM-DD format, use:

```excel
=DATE(LEFT(A2,4),MID(A2,6,2),RIGHT(A2,2))
```

Fill down and format H as Date. Check each result against the original Date column. If your files use another date format, re-export with YYYY-MM-DD or adapt the conversion before continuing. Add column I named **Week starting**:

```excel
=H2-WEEKDAY(H2,2)+1
```

Fill down and format I as Date. Each week label is its Monday. See Microsoft's [date function reference](https://support.microsoft.com/en-us/excel/date-and-time-functions-reference) for DATE and WEEKDAY.

With the synthetic sample, the Steps filter leaves one daily row: **2026-03-15, 12500 steps**. Its Monday is **2026-03-09**. One sample day verifies the setup; use multiple real dates for a meaningful trend.

## 4. Combine days, then build a weekly PivotTable

For a small range on either desktop platform, import each additional daily CSV into a temporary worksheet using the same text settings. Append its data rows to **Raw data**, keeping the six columns in order and only one header. Check for duplicate dates in the selected metric, then rebuild the Steps copy and fill the helper formulas through all dates.

For larger ranges in **Excel for Windows**, use **Data → Get Data → From File → From Folder** on a dedicated folder of daily CSV files. Filter the file list to the intended CSVs, then choose **Combine & Transform Data**. Inspect the generated sample-file transformation: promote the header once per file, preserve text types, and remove automatic type conversion before combining. Check the combined output for repeated headers and duplicate daily totals. Microsoft's [folder import guide](https://support.microsoft.com/en-us/excel/import-data-from-a-folder-with-multiple-files-power-query) covers the connector. Keep the workbook itself and unrelated exports outside the source folder.

Microsoft's Mac connector table lists local-folder refresh but not local-folder import. On a Mac, first use the free [browser CSV combiner](/apple-health-to-csv/#combine-csv-files): it takes up to 31 files, 1 MiB each, 5 MiB total and 50,000 rows, keeps one header and leaves duplicate rows in place, so check overlapping dates afterwards. Beyond those limits, use the individual-file method above rather than assuming the Windows From Folder menu is available.

Once the Steps worksheet contains all intended dates:

1. Select its populated range, including the helper columns and headers, and choose **Insert → Table**. Confirm the table has headers.
2. With that table selected, choose **Insert → PivotTable** and place it on a new worksheet.
3. Put **Week starting** in Rows and **Numeric value** in Values. In the value field settings, choose **Average** for average daily steps over recorded days, or **Sum** for recorded weekly totals. If Excel shows Count, check the numeric conversion and select the intended summary function. See Microsoft's [PivotTable aggregation reference](https://support.microsoft.com/en-us/excel/sum-values-in-a-pivottable).
4. To chart daily steps, select Calendar date and Numeric value from the Steps table and insert a line chart. Sort the rows by Calendar date first and label the value axis **Steps**.

A day absent from the export is missing data, not a zero-step day. A weekly average covers only the available numeric daily values; it does not establish a complete seven-day record.

When new files arrive, refresh the import query (or append the newly imported rows), rebuild the filtered Steps copy, extend its table and helper formulas, then refresh the PivotTable. Refreshing a raw query alone does not update a manually copied analysis sheet.

## If you already have export.zip

Apple documents the steps in its [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios): open the Health app, tap **Summary** (or **Browse**), tap your picture or initials, then **Export All Health Data**. The result is an XML archive. Unzip a copy and keep the original; the records live in `export.xml`.

Health.md does not convert this archive. **Realistic options:**

1. **Convert one record type to CSV.** Run a local converter or script on your own computer and write a CSV of just the type you need, then import it with the steps below. See [Apple Health XML export](/blog/apple-health-xml-export/) for converters and what the archive holds, and [Apple Health to Python](/blog/apple-health-to-python/) for a script.
2. **Excel's own XML import.** Microsoft's [XML connector page](https://learn.microsoft.com/en-us/power-query/connectors/xml) documents choosing **XML** under Get Data, selecting the file, then **Load** or **Transform Data** in Navigator. Microsoft's [connector table](https://support.microsoft.com/en-gb/excel/power-query-data-sources-in-excel-versions?nochrome=true) lists XML import for Microsoft 365 on Windows and Mac, and Microsoft warns that nested XML may need extra shaping. We have not tested this on a real Health archive, so we cannot say how it handles a large `export.xml`.

**Why double-clicking export.xml is a poor fit:** it is one long list of `<Record>` elements whose values sit in attributes (type, unit, source, start and end dates), not a grid of days and metrics, and it is very large for years of history. A worksheet holds at most 1,048,576 rows ([Microsoft's Excel limits](https://support.microsoft.com/en-us/office/excel-specifications-and-limits-1672b34d-7043-467e-8e27-269d656771c3)), and a full-history archive can contain more raw records than that.

## Every entry for one day

To get a spreadsheet of the individual entries from one day, choose **CSV**, then **Detailed Time-Series**, then one completed date in Health.md. Summary rows still appear, and timestamped samples are added where the metric supports them and the day has data. Do not assume every metric has samples; a metric with none produces no sample rows.

The file has the same six columns as the daily CSV: `Date,Category,Metric,Value,Unit,Timestamp`. In the exporter's [generated reference CSV](/docs/reference/generated/core/summary-day.csv), the timestamped rows are `Heart Rate Sample`, `HRV Sample`, `Blood Oxygen Sample`, `Blood Glucose Sample`, `Respiratory Rate Sample`, `Blood Pressure Sample` and `Sleep Stage`, with a UTC ISO 8601 `Timestamp`. Fictional example rows in that format:

```csv
Date,Category,Metric,Value,Unit,Timestamp
2026-03-15,Heart,Heart Rate Sample,61.0,bpm,2026-03-15T00:30:00Z
2026-03-15,Heart,Heart Rate Sample,92.0,bpm,2026-03-15T01:00:00Z
2026-03-15,Vitals,Blood Pressure Sample,121/79,mmHg,2026-03-15T01:23:20Z
```

Import it with the Text/CSV steps above, then filter **Metric** for the sample type you want. Keep these rows out of daily totals.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Export a single day as Detailed CSV with Health.md</a>

## Excel for the web, iPhone or iPad?

The import steps in this guide use desktop Excel. We did not test the browser or mobile versions, so we make no claim about what they can import; once a workbook exists you can open or share it from any Excel you use.

## Use sleep instead of steps

Repeat the filtered-copy workflow with `Category = Sleep`, `Metric = Total Duration`, and `Unit = seconds`. After numeric conversion, add an **Hours** column with `=IF(G2="","",G2/3600)` and chart that column against Calendar date. The synthetic sample's **27900.0 seconds = 7.75 hours**.

Daily sleep summaries use a local noon-to-noon journal window. For Monday night, select Monday even if bedtime is after midnight. See the [sleep-date examples](/docs/sleep-date-attribution/#sleep-date-examples). Stage rows are not extra daily totals. Follow the [Apple Health sleep export guide](/blog/export-apple-health-sleep-data/) for date selection, stages, and missing nights.

## Fix common import problems

- **export.xml opens as one column, or Excel freezes:** it is not a CSV and is too large for a worksheet. Close it, and convert one record type to CSV with a local tool first (see [If you already have export.zip](#section-if-you-already-have-export-zip)).
- **Everything appears in one column:** re-import with Comma as the delimiter.
- **A number becomes an error or text:** inspect the original cell and separators after filtering the metric. Keep errors visible until resolved.
- **Weekly totals look too high:** check duplicate exports, repeated headers, mixed units, and samples combined with summaries.
- **Dates look wrong:** inspect the raw text and conversion, including the selected export date format. Formatting text as Date alone does not parse it.
- **Your metric is absent:** check the selected day, metrics, Apple Health source records, and read authorization. An absent row does not prove a zero or identify a specific permission state. See [export troubleshooting](/docs/troubleshooting/).

## FAQ

### Can I export Apple Health directly to Excel?

No. Apple's built-in export is an XML archive, not a spreadsheet. Convert records to CSV first, or export CSV from Health.md.

### Why won't export.xml open in Excel?

It is a very large list of `<Record>` elements rather than rows and columns, and a long history can exceed the worksheet row limit. Filter the record type you need into CSV first.

### Does Apple Health export CSV?

Not as its main export, which is the XML archive. Health.md writes CSV from your iPhone instead.

### Is there a free way to export Apple Health to Excel?

Yes: Apple's own export plus a converter (see [If you already have export.zip](#section-if-you-already-have-export-zip)). Health.md's first export is free; later exports need a trial, subscription or Lifetime purchase ([plans](/docs/paywall/)).

### Can Excel update automatically with new Apple Health data?

Health.md can write new daily files on a [schedule](/blog/automatically-export-apple-health-data/). The workbook still has to be refreshed, or the new files imported; this is not live sync.

### Can I export one metric only?

Apple's built-in export covers everything. Health.md lets you choose the metrics and dates before exporting.

## Where the files are stored

The core folder workflow needs no Health.md account. Health.md reads authorized data on the device and saves it to the folder you select, with no Health.md server copy by default. A synced folder, a workbook saved to OneDrive, or a file uploaded to Excel for the web follows that provider's storage and privacy rules.

The separate optional single-owner Health.md Cloud pilot retains only API exports intentionally uploaded to it. It has no public signup and no automatic device sync. This folder-to-Excel workflow does not upload files to that pilot. See [retention and destination boundaries](/privacy-policy.html#retention).

For the file contract and other spreadsheet apps, return to [Apple Health to CSV](/apple-health-to-csv/). For Apple's native XML archive and other export methods, see [how to export Apple Health data](/apple-health-export/). Exporting from an OMRON monitor? See the [OMRON connect export guide](/blog/export-omron-connect-data/). Exporting Dexcom CSV from Clarity? See the [Dexcom G7 export guide](/blog/export-dexcom-data/).

To append daily Health.md files before importing, use the free [browser CSV combiner](/apple-health-to-csv/#combine-csv-files). Your files are processed in the browser rather than uploaded. Prefer a different output format? See [the Apple Health export apps compared](/blog/best-apple-health-export-apps/).
