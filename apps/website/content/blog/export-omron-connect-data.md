---
title: "Export OMRON connect data: Excel, PDF or CSV (both apps)"
description: "OMRON connect US/CAN/EMEA: History → Share for Excel or PDF. OMRON Connect: ･･･ → Export measurement data for CSV. Plus the Apple Health route."
lead: "OMRON ships two apps with different export menus. Check which one you have, then follow its steps. Health.md is only for daily files from Apple Health."
date: "2026-10-30"
updated: "2026-11-28"
verified: "2026-11-28"
verified_by: "Codex (agent)"
verified_method: traced
platform: apple
category: "Workflow guide"
related:
  - export-apple-health-blood-pressure
  - export-dexcom-data
  - export-health-data-without-the-cloud
draft: false
tags:
  - omron
  - blood-pressure
  - apple-health
  - csv
---

**Which app you have decides where the export is. You don't need Health.md for OMRON's own report or CSV.** Per OMRON's documentation, checked November 28, 2026 (labels can vary by version and region):

| App (App Store name / seller) | Where the export is | What you get |
| --- | --- | --- |
| **OMRON connect US/CAN/EMEA** (Omron Healthcare, Inc.) | **History** tab → **Share** icon → Standard Report (if offered) → data type and date range → format → send | Excel or PDF report |
| **OMRON Connect** (OMRON HEALTHCARE Co., Ltd., the app used in Asia-Pacific and other regions) | Graph screen → **･･･** menu → **Export measurement data** | CSV file |

**Which app do you have?** Check the App Store name and seller, and look at the bottom tab bar: a **History** tab points to OMRON connect US/CAN/EMEA. Not every account or plan offers every option; use what your app shows.

Health.md is a separate iPhone workflow: daily Markdown, CSV or JSON from authorized Apple Health records. It doesn't connect to an OMRON account, read a monitor over Bluetooth or import an OMRON report.

## Export from OMRON connect US/CAN/EMEA (Excel or PDF)

Per OMRON's [UK support guide](https://www.omron-healthcare.co.uk/omronconnect-support), last read in full on October 30, 2026:

1. Open **History**, then tap **Share**.
2. Choose **Standard Report** when it is shown (non-Premium), then select the data type and date range.
3. Select **Excel or PDF**.
4. Follow the send prompts and check the recipient before sending.

OMRON's [US app overview](https://omronhealthcare.com/omron-connect-app) distinguishes basic reports from Premium reports, which are a separate plan feature. This route produces Excel or PDF, not CSV. If you need a CSV, open the Excel file and save it as CSV. Never rename a PDF. Keep the original download; its columns aren't Health.md's daily-file contract.

## Export from OMRON Connect (CSV)

OMRON's [renewal page](https://www.omronconnect.com/renewal/en_def/), checked November 28, 2026, says to tap the "･･･" button on the graph screen and tap "Export measurement data" to output a CSV file.

1. Open the graph screen.
2. Tap **･･･**.
3. Tap **Export measurement data**.
4. Open the CSV and check its date coverage before relying on it.

## Can't find Share, History or the "･･･" button?

- You may be on the other app. Use the table above.
- Update the app, then reopen it.
- Sync the monitor first. Readings not yet synced to your account aren't in a cloud export.
- Report options can differ by plan and region.
- Don't delete readings or reset the app because a report looks short.

## Understand the native export's scope

OMRON's [EMEA data-porting notice](https://www.omron-healthcare.com/notice-for-data-act) describes measurement exports and excludes app settings and account information. It also limits the described export to stored account measurements, excluding data not yet synchronized to the cloud.

The notice describes CSV/PDF output, but this does not establish that CSV appears in every standard-report menu. Use the format actually offered by your app rather than renaming an Excel or PDF file to CSV.

That scope statement is not a promise about every local-only record or every regional app. Inspect the actual file and its date coverage. Do not delete a monitor's readings or reset an app merely because an exported report looks incomplete.

## Put OMRON readings in Apple Health

For OMRON connect US/CAN/EMEA, the UK support guide uses **Profile → App settings → Share data with other apps → Apple Health → Link**, then category authorization. Its outgoing list includes blood-pressure readings. For OMRON Connect, its [App Store listing](https://apps.apple.com/au/app/omron-connect/id1003177043) says data can be shared with Apple's Health; this page gives no menu path for it. Let synchronization finish, then check one known day's readings in Apple Health.

The native report, OMRON's dashboard and Apple Health can differ in coverage. A linked app doesn't mean every old reading, note or setting was copied.

Once the readings are in Apple Health, [get Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969) to turn them into daily CSV, JSON or Markdown files in a folder you choose. It doesn't replace OMRON's own report. Want a PDF from Apple Health instead? See [Apple Health to PDF](/blog/export-apple-health-data-pdf/); for spreadsheets, see [Apple Health to Excel](/blog/apple-health-to-excel/).

## Daily CSV or JSON with Health.md (iPhone)

Once the records are in Apple Health, use the [blood-pressure CSV and JSON walkthrough](/blog/export-apple-health-blood-pressure/).

1. Grant Health.md separate read permissions. OMRON's permission to write does not authorize another app to read.
2. Select **Blood Pressure (Systolic)** and **Blood Pressure (Diastolic)** under **Vitals**.
3. Start with one known day, CSV or JSON and a writable Files folder. Preview, export and open the result.
4. Use **Summary** for daily statistics. Enable **Detailed Time-Series** when you also need available timestamped pairs.

Daily systolic and diastolic statistics come from separate quantity queries. Detailed pairs require actual Apple Health blood-pressure correlations. Health.md does not manufacture a pair from unrelated quantities or from two daily averages. **A source can provide statistics without the correlations needed for paired rows.** Keep the native OMRON report when it is the better record of your original readings.

For folder and access checks, use [your first iPhone export](/docs/iphone-first-export/). A longer range creates separate daily files, and records from other apps may contribute; the output is not automatically OMRON-only.

## Android

This guide covers the iPhone Apple Health route. It gives no OMRON-specific Android setup. If your Android phone already has the records in Health Connect, use the [Health Connect export guide](/health-connect-export/).

## Compare the correct representation

The [fictional Apple CSV](/docs/reference/generated/core/summary-day.csv) and [fictional Apple JSON](/docs/reference/generated/core/summary-day.json) show Health.md output. They are not native OMRON files or proof that your monitor supplied every example field.

Follow the blood-pressure guide's exact row and field examples. A paired CSV value such as its fictional `121/79` stays text, rather than a spreadsheet date or fraction. JSON can keep the components as separate numbers. Keep daily averages, minimums and maximums separate from individual readings; do not count summary rows as additional measurements.

Check units, source dates, timestamps, repeated exports and multiple sources before combining files. A missing reading is unavailable data, not zero. This guide explains file handling; it does not interpret blood-pressure values or recommend treatment.

For weight records that actually reached Apple Health, use the [weight export guide](/blog/export-apple-health-weight-data/) and its latest-daily-value distinction. A shared weight measurement does not prove that every body-composition estimate is available.

## Where files go

An emailed report and a synced folder create copies governed by their recipients and providers. Inspect the actual file before sharing it, including detailed times and any source information.

Core Health.md folder exports require no Health.md account and create no Health.md server copy by default. The optional, single-owner Health.md Cloud pilot retains API exports intentionally uploaded to it; it has no public signup or automatic device sync and is not generally available. This folder workflow does not upload to that pilot.

Use the [local destination guide](/blog/export-health-data-without-the-cloud/) and [retention policy](/privacy-policy.html#retention) for storage choices. Keep the original OMRON report until you have checked the dates, records and representation in any derived daily files.
