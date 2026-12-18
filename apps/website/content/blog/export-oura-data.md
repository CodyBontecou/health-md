---
title: "Export Oura data: CSV download (no membership needed) or daily files"
description: "Oura exports your data as CSV from the Membership Hub, with or without a membership; it can take up to 10 days. Or get daily CSV, JSON or Markdown files from Oura records in Apple Health or Health Connect."
lead: "Oura's own CSV download is a one-off account dump. Health.md offers a separate, ongoing route: daily files from selected records already shared to Apple Health or Health Connect on your phone."
date: "2026-10-30"
updated: "2026-12-18"
verified: "2026-12-18"
verified_by: "Claude (agent)"
verified_method: traced
platform: both
category: "Workflow guide"
related:
  - oura-to-health-connect
  - oura-to-apple-health
  - export-whoop-data
draft: false
tags:
  - oura
  - apple-health
  - health-connect
  - csv
---

**Oura exports your data as CSV through the Membership Hub, with or without an active membership** ([Oura Membership](https://support.ouraring.com/hc/en-us/articles/4409086524819)). Log in to the Membership Hub, select **Export data**, then **Request your data**; Oura emails you when the export is ready, which can take up to 10 days, and time values are in total seconds ([Export & Share Your Oura Data](https://support.ouraring.com/hc/en-us/articles/360025441594-Export-Share-Your-Oura-Data)). If you want ongoing daily CSV, JSON or Markdown files instead of a one-off dump, Health.md can write them from the Oura records your phone's Apple Health or Health Connect already holds.

Both Oura pages were checked on December 18, 2026. **You do not need Health.md for Oura's own download or reports.**

## What changed in late 2026?

- **Oura on the Web is discontinued.** Oura's Membership page says it was discontinued as of October 5, 2026. Your data stays in the Oura app and can be downloaded through the Membership Hub. Older tutorials that point to cloud.ouraring.com for CSV downloads no longer apply.
- **The Oura API needs a membership on newer rings.** Oura's [API page](https://support.ouraring.com/hc/en-us/articles/4415266939155-The-Oura-API) (updated October 1, 2026) says Gen3 and later users without active Oura Membership can't access their data through the Oura API, while all users can still download their data files through the Membership Hub.
- **Without a membership the app is limited.** Per the Oura Membership page, you only see the three daily scores (Readiness, Activity and Sleep) in the Oura app. The CSV download is still available.

## Choose the output before choosing an app

| Output | Format | Needs active membership? | What's in it | Who makes it |
| --- | --- | --- | --- | --- |
| Membership Hub account download | CSV (per Oura's Membership page) | No | Your Oura account data; durations in seconds, fields per API V2 | Oura |
| Shareable Report | Printable PDF summary | Gen2: no. Gen3 or later: yes | Sleep, Cycle Insights or Menopause Insights; fixed timeframe and data types | Oura app |
| Health.md daily files | CSV, JSON or Markdown, one file per day | Depends on Oura having shared records: Apple Health and Health Connect sharing need Gen2, or Gen3 or later with membership | Only the records shared to Apple Health or Health Connect that you select | Health.md, on your phone |
| Oura API V2 | JSON responses | Gen3 or later: yes | Oura data models such as daily sleep, readiness and activity; needs an OAuth application | Developers' own code |

Health.md reads authorized records from Apple Health on iPhone or Health Connect on Android. It does not import Oura's downloaded archive or connect this workflow directly to your Oura account. A shared-store export is not a backup of everything in Oura, and it does not include Oura's Readiness or Sleep Scores.

## Request the account download from Oura

These steps follow Oura's [export instructions](https://support.ouraring.com/hc/en-us/articles/360025441594-Export-Share-Your-Oura-Data):

1. Log in to the [Membership Hub](https://membership.ouraring.com/) with your Oura account.
2. Select **Export data**.
3. Select **Request your data**.
4. Wait for Oura's email. Preparation can take up to 10 days.
5. Return to the Membership Hub and download the export.

The CSV download is available without active membership. Health.md does not convert these files. Oura says the data is in CSV; this guide does not document the download's internal contents.

### Before you import it

- Confirm the files are CSV and check the header row in a text editor before choosing a spreadsheet import setting.
- Check the units. Oura gives durations in total seconds, not hours and minutes; divide by 3600 for hours.
- To open a CSV in Excel, use **Data → From Text/CSV** ([Excel guide](/blog/apple-health-to-excel/)); in Google Sheets, use **File → Import** ([Sheets guide](/blog/apple-health-to-google-sheets/)).
- Keep the original download untouched and work on a copy.
- Look up field meanings in the [Oura API V2 documentation](https://cloud.ouraring.com/v2/docs), which Oura's help page names as the description of its data models.

## Use a Shareable Report for a printable summary

In the Oura app, open the menu in the upper-left corner, select **Reports**, then **Shareable Reports**. Oura lists Shareable Reports for Gen2, or Gen3 and later with active membership. The Sleep report covers Gen2 and active members; Cycle Insights and Menopause Insights are for active members on Gen3 or later. You cannot change the timeframe or the type of data included. The result is a PDF summary you can print or share, not rows for a spreadsheet.

## Check sharing eligibility and coverage

Oura lists both its [Apple Health integration](https://support.ouraring.com/hc/en-us/articles/360025438734-Apple-Health-Integration) and [Android Health Connect integration](https://support.ouraring.com/hc/en-us/articles/10786105824531-Health-Connect-by-Android-Integration) for **Gen2**, or **Gen3 and later with an active membership**. The account download's membership rule does not make every integration available without membership.

The shared types differ by platform. As of December 18, 2026, Oura's Apple Health page lists active energy, heart rate, height, mindful minutes, respiratory rate, sleep, steps, weight, workouts and workout routes as written to Apple Health. Its Health Connect page lists active calories burned, distance, exercise, steps, height, weight, sleep, heart rate and heart rate variability. Heart rate variability is on the Health Connect list but not the Apple Health list (for HRV Apple Health does hold, see [Export HRV data](/blog/export-apple-health-hrv/)). Oura's integration pages were rechecked on December 18, 2026 and the lists are unchanged. Check the current list for your phone and inspect an actual record. Do not infer that a type Oura reads from another app is also a type it writes out.

Oura's Readiness Score and Sleep Score are not listed as outgoing types on those integration pages. Do not expect them to appear just because sleep or heart-rate records were shared. Sharing selected records does not reproduce Oura's scores or algorithms.

### On iPhone

In Oura, open the menu, then **Settings → Data sharing → Apple Health**, and turn on **Connect to Health**. Review which categories Oura may write in Apple Health's app permissions. Health.md needs its own read authorization; granting Oura access does not grant Health.md access. For the full setup, what syncs and a fix checklist, see [Connect Oura to Apple Health](/blog/oura-to-apple-health/).

Pick a completed day, then inspect the relevant records and their source in Apple Health. Other apps and devices can contribute to the same metric. A daily Health.md total should not be described as Oura-only or expected to equal Oura's dashboard automatically.

### On Android

In Oura, open the menu, then **Settings → Data Sharing → Health Connect**, and use the toggles to choose the relevant sharing categories. Check that Oura may write the desired types and that an actual record for your chosen day exists in Health Connect. Health.md needs separate read access to those types. For the full setup, what syncs and a fix checklist, see [Connect Oura to Health Connect](/blog/oura-to-health-connect/).

Oura's current instructions say its Google Fit integration is no longer available. Follow the Health Connect route rather than an old Google Fit tutorial. The [Fitbit export guide](/blog/export-fitbit-data/) covers the same shift for Fitbit tools that used the retired Fitbit Web API. The shared store can contain records from multiple apps; this workflow does not promise an Oura-only source filter.

## Export a small selection with Health.md

This is the route that gives you a known format: one file per day in CSV, JSON or Markdown, built from records Oura has shared to your phone. Only continue once you have confirmed the records are available on your phone. Choose the download for that phone:

- [Get Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969)
- [Get Health.md on Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android)

1. Authorize the relevant read categories. On Android, use the **Health Connect** source.
2. Choose a writable folder, select **CSV**, and start with one known day and a small metric set.
3. Preview and export, then open the actual saved file. Compare its date, units, values and destination with the source records.
4. Increase the range after that check. Daily exports produce separate files for the selected days.

Use the [iPhone CSV walkthrough](/apple-health-to-csv/) or [Android setup guide](/docs/android/) for the platform's actual controls. JSON and Markdown are alternatives when those formats better fit your script or notes.

## Inspect the right sample and units

Try fictional files before using personal data:

| Export path | Sample and interpretation |
| --- | --- |
| Apple Health on iPhone | [Generated daily CSV](/docs/reference/generated/core/summary-day.csv), with the [daily steps explanation](/blog/export-apple-health-steps-data/) |
| Health Connect on Android | [Android CSV excerpt](/assets/samples/health-connect-summary-excerpt.csv), with the [Health Connect export guide](/health-connect-export/) |

These are Health.md samples, not Oura account downloads. Filter the intended Category, Metric and Unit before converting Value to numbers; that column can also contain text. Keep daily summaries separate from timed records and overlapping exports.

Oura documents duration values in seconds in its download. Check each file's actual units before formatting. Health.md formats have their own units and structure.

## Diagnose missing days before widening the export

If a record is absent from Apple Health or Health Connect, inspect Oura's sharing settings and synchronization first. If it exists there but is absent from the file, check Health.md's selected metrics, dates, read access and saved destination. Missing output is not a measured zero.

Health Connect's normal history window includes up to 30 days before read permission was first granted to Health.md, plus later data; broader access is conditional. That permission limit is separate from how much history Oura shared. See [Android's history documentation](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data). A wider export range cannot recreate records never shared.

For sleep crossing midnight, compare the same timezone and journal date using the [sleep-date examples](/docs/sleep-date-attribution/#sleep-date-examples). The [Apple Health sleep export guide](/blog/export-apple-health-sleep-data/) covers choosing sleep metrics on iPhone. Apple Health and Health Connect have different source and aggregation semantics; use the relevant guide rather than combining their files as interchangeable rows.

## Keep account services and file destinations distinct

Oura's app, account download and integrations have their own data handling rules. The separate local Health.md folder workflow requires no Health.md account and creates no Health.md server copy by default. Synced folders and apps you open files in have their own storage policies.

The optional single-owner Health.md Cloud pilot retains only API exports intentionally uploaded to it. It has no public signup, no automatic device sync and is not generally available. This folder workflow does not upload to the pilot. See the [privacy policy's retention boundaries](/privacy-policy.html#retention).

## Common questions

### What file format does Oura export your data in?

CSV. Oura's [Membership page](https://support.ouraring.com/hc/en-us/articles/4409086524819) says you can export all of your Oura data in CSV format through the Membership Hub, and Oura's [health data privacy post](https://ouraring.com/blog/health-data-privacy/) says the same. Durations are in total seconds. If you want daily files you choose the format of, Health.md writes CSV, JSON or Markdown from Oura records shared to Apple Health or Health Connect.

### Can I export my Oura data without an active membership?

Yes for the Membership Hub CSV download, which can take up to 10 days; Oura emails you when it is ready. No for the Oura API on Gen3 and later rings, which needs an active membership. The Apple Health and Health Connect integrations also need Gen2, or Gen3 and later with active membership.

### Can I still download Oura data from Oura on the Web?

No. Oura says Oura on the Web was discontinued as of October 5, 2026. Use the Membership Hub: Export data, then Request your data.

### Can I get Oura data into Excel or Google Sheets?

Yes, as daily CSV rows from the Oura records shared to Apple Health or Health Connect, exported with Health.md. Then follow the [Google Sheets guide](/blog/apple-health-to-google-sheets/) or the [Excel guide](/blog/apple-health-to-excel/). For Oura's own CSV download, use the Excel or Sheets import steps above and convert durations from seconds.

### Does Oura send Readiness or Sleep Scores to Apple Health?

No. Oura's Apple Health and Health Connect pages do not list Readiness Score or Sleep Score as shared types. Sleep records are shared, but the scores stay in Oura.

Using a WHOOP instead? See [how to export WHOOP data](/blog/export-whoop-data/) for its CSV steps, gaps and daily files.
