---
title: "How to export Samsung Health data (download, PDF records, CSV)"
description: "Three Samsung Health exports: Download personal data (My Files → Downloads → Samsung Health), the separate Export health records PDF, and daily CSV through Health Connect. Pick the one that matches your goal."
lead: "\"Export Samsung Health data\" can mean a full personal-data download, a PDF of health records for a doctor, a move to a new phone, or daily spreadsheet files. Here is which Samsung menu or route fits each goal."
date: "2026-10-30"
updated: "2026-12-19"
verified: "2026-12-19"
verified_by: "Claude Code (agent)"
verified_method: traced
platform: android
category: "Workflow guide"
related:
  - export-health-connect-to-obsidian
  - apple-health-vs-health-connect-data-models
  - export-google-health-data
draft: false
tags:
  - samsung-health
  - health-connect
  - android
  - csv
---

> **Short answer:** In Samsung Health, tap **⋮ More options → Settings → Download personal data → Download**, then sign in to your Samsung account. The files appear in **My Files → Downloads → Samsung Health** ([Samsung's steps](https://www.samsung.com/us/support/answer/ANS10001379/)). Samsung's download is free and needs no extra app.
>
> Want one clean CSV per day instead? Use Health Connect + Health.md (see [below](#get-clean-daily-csv-through-health-connect)).

## Which Samsung export do you need?

| Your goal | What to do |
| --- | --- |
| Everything Samsung holds about you | **Settings → Download personal data → Download**, then sign in. Files appear in **My Files → Downloads → Samsung Health** ([Samsung ANS10001379](https://www.samsung.com/us/support/answer/ANS10001379/)). See [Download Samsung's own data](#download-samsungs-own-data). |
| A PDF of medical records for a doctor or family member | **Home → Health records → ⋮ More options → Export health records**, choose period, categories and health system, then **Export → Share** ([Samsung ANS10003847](https://www.samsung.com/us/support/answer/ANS10003847/)). These are provider records added through b.well (per Samsung's US page); the PDF is not your step, sleep or workout history. See [the PDF section](#export-samsung-health-records-as-a-pdf). |
| Keep your history on a new phone | Turn on sync with Samsung Cloud / your Samsung account in Samsung Health settings, sync before switching, then sign in with the same Samsung account on the new phone ([Samsung ANS10001399](https://samsung.com/us/support/answer/ANS10001399)). Menu labels differ by version and region. See [moving to a new phone](#move-samsung-health-data-to-a-new-phone). |
| Open the data on a computer | Copy the Download personal data folder from the phone (USB or your own file sync), then import any CSV files into a spreadsheet; see [how to open them](#whats-in-samsungs-download-and-how-to-open-it). |
| Daily spreadsheet or Obsidian files (steps, sleep, heart rate) | Share supported records with Health Connect, then export with Health.md; see [the daily CSV route](#get-clean-daily-csv-through-health-connect). |
| Samsung data on an iPhone or in Apple Health | There is no route this guide can promise, and Health.md does not transfer data between platforms. |
| One workout as GPX | Samsung does not document this, so do not assume it. Health.md does not export GPX. |

New to Health Connect? See [what it is and whether you need it](/blog/what-is-health-connect/). Health Connect can contain records from several apps. A Health.md Health Connect export can therefore include other sources; review coverage before treating it as Samsung-only. The shared records are also a different representation from Samsung's downloaded files.

<div id="download-samsungs-own-data"></div>

## Download Samsung's own data

Open Samsung Health, then **⋮ More options → Settings → Download personal data → Download**. Follow the permission and Samsung account prompts. Samsung's instructions place the files in **My Files → Downloads → Samsung Health**. Screens differ by device and app version, so use [Samsung's current download instructions](https://www.samsung.com/us/support/answer/ANS10001379/) if a menu looks different. This guide's Health Connect workflow does not import that download or restore Samsung app state.

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Get Health.md on Google Play</a>

That button is for daily CSV, JSON or Markdown files from Health Connect records you have confirmed are shared. You do not need it for Samsung's own download.

<div id="export-samsung-health-records-as-a-pdf"></div>

## Export Samsung Health records as a PDF

This is separate from Download personal data. In Samsung Health, go to **Home → Health records → ⋮ More options → Export health records**, choose the period, categories and health system, tap **Export**, then **Share** ([Samsung ANS10003847](https://www.samsung.com/us/support/answer/ANS10003847/)).

- Health records are provider records added through b.well, according to Samsung's US page. You need them connected first, and Samsung says it can take up to 24 hours for them to appear.
- The PDF holds those records only. It is not your step, sleep or workout history; for that, use Download personal data or the Health Connect route.
- Availability and menu names may differ by country and version; follow Samsung's page if yours differs.

<div id="move-samsung-health-data-to-a-new-phone"></div>

## Move Samsung Health data to a new phone

Samsung ties synced Samsung Health data to your Samsung account ([Samsung ANS10001399](https://samsung.com/us/support/answer/ANS10001399)):

1. On the old phone, turn on sync with Samsung Cloud / your Samsung account in Samsung Health settings, and let it finish syncing before you switch.
2. On the new phone, sign in to Samsung Health with the same Samsung account.
3. **Check that your history appears on the new phone before you wipe or reset the old one.** This guide cannot promise everything transfers.

Menu labels differ by version and region. Do not use **Erase personal data** as a backup step: Samsung says erasing deletes data on the phone and on the Samsung Health server ([ANS10001379](https://www.samsung.com/us/support/answer/ANS10001379/)). Health.md's Health Connect route is a file export, not a phone migration.

<div id="whats-in-samsungs-download-and-how-to-open-it"></div>

## What's in Samsung's download, and how to open it

Samsung's page covers the steps and location only; it does not document the file format or contents. Health.md has not run a test export, so nothing below is confirmed for your version. Treat it as a checklist for inspecting your own download, not a description of it:

- Open the Samsung Health folder and see what is in it. File names and formats vary by version; look for names containing `step`, `sleep` or `heart_rate`.
- **Daily steps vs individual records:** look for a file whose name suggests a daily total or trend (for example, containing `step_daily`) for one row per day. Open a candidate and check whether each row is a day or a shorter record.
- **Metadata line:** if the first line of a file is not column headers, they may sit on line 2. In Excel's text import or Sheets' import, start the import at row 2, or delete line 1 in a copy.
- **Time columns:** if a timestamp column holds a large number, it may be epoch milliseconds; it may also be UTC text. For epoch milliseconds in cell A2, use `=A2/86400000+DATE(1970,1,1)` and format the cell as date and time. The result is UTC; add your offset, for example `+5/24` for UTC+5. Check one known record against the Samsung Health app before trusting a whole column.
- **Columns in one cell:** if everything lands in column A, use Data → Text to Columns (Excel) or Split text to columns (Sheets) with a comma separator, or import the file instead of double-clicking it.

Keep the original download untouched and work on copies.

## Why your export looks empty or incomplete

These are things to check, not confirmed causes for every device:

- **Data still on the watch.** Galaxy Watch data reaches the phone when they synchronize. Open Samsung Health on the phone and confirm the day appears there before downloading. Samsung's [Health Connect setup article](https://developer.samsung.com/health/blog/en/accessing-samsung-health-data-through-health-connect) describes the watch and phone as separate stages.
- **Data held only in Samsung's cloud.** If your history was saved to your Samsung account and is not on this device, the download from the phone may not contain it. Check your Samsung account and backup settings; Samsung's download page does not say what is included, so treat this as something to check.
- **The type you need is in a different file.** Data may be split across several files, so a file for one type may not show another. Search the folder for the type you need.
- **The CSV opened as one column or looks blank.** See the import steps above; a metadata line or missing column split can make a file look empty or unlike the app.
- **Numbers differ from the app.** Compare one known day between the app and the file before trusting either; Samsung does not document how the two relate.

<div id="get-clean-daily-csv-through-health-connect"></div>

## Get clean daily CSV through Health Connect

For how Android's built-in Scheduled export and other apps compare, see the [Health Connect export app comparison](/blog/best-health-connect-export-apps/).

The path is:

```text
Galaxy Watch or another source → Samsung Health on your phone
                              → Health Connect → Health.md → your files
```

Each step needs available data and the appropriate permission. A record visible in Samsung Health is not proof that it reached Health Connect.

1. If the record comes from a Galaxy Watch, let it synchronize with Samsung Health on the phone first. Open Samsung Health and confirm a known day contains the data you want.
2. In **Samsung Health → Settings → Health Connect**, review sharing permissions. Allow Samsung Health to **write** the categories you want to make available. Read and write permissions are separate.
3. Open Health Connect's data view and check the relevant category, date and contributing app. Confirm Samsung Health records are present before expecting another app to read them.

Samsung documents supported sharing such as steps, exercise, heart rate and sleep in its [Health Connect FAQ](https://developer.samsung.com/health/health-connect-faq.html) and [setup guide](https://developer.samsung.com/health/blog/en/accessing-samsung-health-data-through-health-connect). Availability varies by record type and version. Watch-to-phone synchronization and phone-to-Health Connect sharing are separate stages, so a watch reading may arrive later.

Samsung's published mapping ties some fields, including distance and calories, to exercise records rather than daily activity-tracker totals. Check the actual shared records for your version instead of expecting every dashboard figure to match.

The Health Connect path runs on the Android phone. Health.md's documented Samsung path uses that shared store; its direct Samsung provider adapter is unavailable.

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Get Health.md on Google Play</a>

Use it for daily CSV/JSON/Markdown files from Health Connect records you've confirmed are shared.

## Export one known day with Health.md

Once the records are available in Health Connect:

1. Open Health.md's **Health Connect** setup and grant **read** access to the categories you want. Keep Health Connect as the data source.
2. Select a writable local folder using Android's folder picker.
3. Choose **CSV**, a small metric set and one completed day with known records. JSON and Markdown are other available file formats.
4. Preview the output, export, then open the actual saved file. Check the date, metric, unit and destination before trying a larger range.

The [Android setup guide](/docs/android/) covers app access, permissions and folder availability. The [Health Connect export guide](/health-connect-export/) explains formats and distribution channels. A multi-day daily export produces separate files for the selected days.

## Inspect a fictional CSV before using your records

[Download the Android CSV excerpt](/assets/samples/health-connect-summary-excerpt.csv). It contains fictional Health Connect output, not a Samsung user's measurements or a complete Samsung export:

```csv
Date,Category,Metric,Value,Unit,Timestamp
2026-03-15,Activity,Steps,12345,count,
2026-03-15,Activity,Walking Running Distance,9500.5,meters,
```

For a steps spreadsheet, filter **Category = Activity**, **Metric = Steps**, and **Unit = count** before converting Value to numbers. The complete Value column can contain metadata and other text. The empty final Timestamp cells in this excerpt identify daily summary rows; they are not individual timestamped measurements.

Keep the original file and use a CSV-aware spreadsheet importer. Other formats and detail settings have different structures. Android Health Connect data and Apple Health data also have distinct source profiles; the [platform comparison](/blog/apple-health-vs-health-connect-data-models/) explains why their fields should not be treated as identical.

## When values or older dates are missing

- **The record is absent from Health Connect:** check Samsung's write permissions and source synchronization. Health.md cannot read a record that was never shared there.
- **Health Connect has data but Health.md does not:** check Health.md's read access, metric selection and date range, then preview the same small range again.
- **An older day is empty:** history access and source backfill are separate limits. Health Connect normally permits reads from other apps starting up to 30 days before read permission was first granted to Health.md, plus data recorded afterward. Reading further back needs additional history access when supported and granted. See [Google's older-data guidance](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data). Choosing a longer range does not create missing history.
- **Totals differ from Samsung Health:** compare dates, source coverage, record types and the apps contributing to Health Connect. A daily summary is not Samsung's entire underlying record set.
- **The file is not in the expected folder:** review export results and the actual selected destination. A cloud document provider must expose persistent write access; otherwise export locally and use your chosen sync tool afterward.

For overnight sleep, check the [journal-date examples](/docs/sleep-date-attribution/#sleep-date-examples) before comparing files with a calendar-day view. Missing output is not a measured zero or proof that an activity never happened.

## Short FAQ

### Can I see Samsung Health data on my computer?

Copy the Download personal data folder from **My Files → Downloads → Samsung Health** to a computer by USB or your own file sync, then open any CSV files in a spreadsheet. Samsung does not document the file format, so inspect the folder first. For daily CSV files, use the Health Connect route.

### How do I move Samsung Health data to a new phone?

Turn on sync with your Samsung account in Samsung Health settings, sync before switching, sign in with the same account on the new phone, and confirm the data appears before erasing the old one. See [Samsung's sync page](https://samsung.com/us/support/answer/ANS10001399).

### What's the difference between Download personal data and Export health records?

Download personal data is the full download of what Samsung holds about you. Export health records creates a PDF of provider health records (added through b.well on Samsung's US page) to share with a doctor; it is not your activity history.

### Can I export Samsung Health to Excel?

Health.md's daily CSV from Health Connect opens in Excel. Samsung's own download is a separate option: its page does not document the file format, so if your download contains CSV files, import them into Excel (start at row 2 if line 1 is not headers).

### Can I export Samsung Health to CSV?

Samsung's page does not document the file format, so check which file types your own download contains. For one tidy file per day, export CSV from Health Connect with Health.md.

### Can I export a single workout as GPX?

Samsung does not document a GPX export, so this guide does not promise one. Health.md does not export GPX.

### Does Samsung Health export to Apple Health?

There is no direct path that this guide can promise, and Health.md does not transfer data between platforms. Files from either app are separate exports. See the [platform comparison](/blog/apple-health-vs-health-connect-data-models/).

### How often can I download my data?

Samsung's page does not state a limit, so this guide cannot give one. Repeat the same menu steps when you need a fresh copy, and check Samsung's current instructions if a request is refused.

## Keep copies and services separate

The local Health Connect-to-folder workflow requires no Health.md account and creates no Health.md server copy by default. Samsung services, source apps, synced folders and recipients have their own data handling rules. Inspect the contents before sharing an export.

The separate opt-in, single-owner Health.md Cloud pilot retains only API exports intentionally uploaded to it, has no public signup and no automatic device sync, and is not generally available. This folder workflow does not upload to that pilot. See [retention and destination boundaries](/privacy-policy.html#retention).

If your next destination is a vault, continue with [Health Connect to Obsidian](/blog/export-health-connect-to-obsidian/). This is a file-export workflow; it does not migrate Samsung accounts, device settings or purchases. If you also have Fitbit history, the [Fitbit export guide](/blog/export-fitbit-data/) covers Google Takeout, TCX workouts and the same Health Connect route. Galaxy Watch owners comparing ecosystems may also want the [Garmin Connect export guide](/blog/export-garmin-connect-data/) or the [Google Fit export guide](/blog/export-google-fit-data/).
