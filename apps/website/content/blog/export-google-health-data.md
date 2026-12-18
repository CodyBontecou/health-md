---
title: "Export Google Health app data: Takeout, TCX workouts and daily CSV"
description: "Export data from the Google Health app (formerly Fitbit): Google Takeout archive, one workout as TCX, the fitbit.com Data Export page, and daily CSV, JSON or Markdown files through Health Connect or Apple Health."
lead: "Use Google Takeout with Google Health selected for a full archive, or export one workout as TCX from the app. For daily CSV, JSON or Markdown files, share Google Health with Health Connect on Android or Apple Health on iPhone."
date: "2026-12-07"
updated: "2026-12-07"
verified: "2026-12-07"
verified_by: "Claude (agent)"
verified_method: traced
platform: both
category: "Workflow guide"
related:
  - export-fitbit-data
  - export-google-fit-data
  - export-health-connect-to-obsidian
draft: false
tags:
  - google-health
  - fitbit
  - takeout
  - health-connect
  - csv
---

To export your Google Health app data, use Google's own routes: [Google Takeout](https://takeout.google.com/) with **Google Health** selected for a full archive, or the app's **More → Export** on a single workout for a TCX file. Neither needs Health.md. To get new days as CSV, JSON or Markdown files, let Google Health share data with Health Connect on Android or Apple Health on iPhone, then export from there with Health.md.

> **Quick answer** (page dated 2026-12-07)
>
> - **Full archive:** Google Takeout with **Google Health** selected, per Google's [How do I export my Google Health data?](https://support.google.com/googlehealth/answer/14236615?hl=en) help (Google Account sign-in).
> - **One GPS workout:** Google Health app → **Fitness** tab → the activity → **More → Export** → a TCX file.
> - **Still signing in with a Fitbit login:** fitbit.com settings → **Data Export** → "Export Your Account Archive" (**Request Data**), or "Export a selection of your Fitbit data" (choose the time period, data types and file format).
> - **Ongoing daily files, Android:** Google Health → Health Connect → Health.md.
> - **Ongoing daily files, iPhone:** Google Health → Apple Health (**Connections → Apps and services → Apple Health**) → Health.md. This covers new days going forward, not your full history.
>
> You do not need Health.md for Google's own download.

Health.md does not read Takeout ZIPs, does not call any Google Health or Fitbit API, and does not migrate history. It exports only what Google Health has shared into Health Connect or Apple Health.

## Is Google Health the renamed Fitbit app?

Yes. Google's [May 7, 2026 announcement](https://blog.google/products-and-platforms/products/google-health/google-health-app/) introduced the **Google Health** app as the successor to the Fitbit app. The same post says Google Fit users will be invited to migrate their data into it later. If you used Google Fit, download a Fit Takeout archive first: see the [Google Fit export guide](/blog/export-google-fit-data/). For Fitbit device detail, see the [Fitbit export guide](/blog/export-fitbit-data/).

## Which export do you need?

| Your goal | Route |
| --- | --- |
| A full copy of your account data | Google Takeout with **Google Health** selected |
| One GPS workout for another app | TCX export from the Google Health app |
| Old Fitbit-login account archive | fitbit.com **Data Export** page |
| A spreadsheet | Any CSV files you find in the unzipped archive, or daily CSV from Health.md ([Apple Health to CSV](/apple-health-to-csv/)) |
| Daily files on iPhone | Google Health → Apple Health → Health.md ([Apple Health export](/apple-health-export/)) |
| Daily files on Android | Google Health → Health Connect → Health.md ([Health Connect export](/health-connect-export/)) |
| Notes or AI context | Daily files from either route, then [Health Connect to Obsidian](/blog/export-health-connect-to-obsidian/) |

For spreadsheets, our [Google Sheets guide](/blog/apple-health-to-google-sheets/) is written for Apple Health files, but its import tips apply to any health CSV.

## How do I download everything with Google Takeout?

1. Open [Google Takeout](https://takeout.google.com/) with the Google Account that holds your Google Health data.
2. Select **Google Health**, review the options and create the export.
3. Choose a delivery method and file type. Google's [Takeout help](https://support.google.com/accounts/answer/3024190) covers delivery by link or cloud storage, ZIP or TGZ, and large archives split into several files.
4. Wait for the archive, then download every part.

Google's [Control your Google Health data](https://support.google.com/googlehealth/answer/14286982?hl=en) help also describes downloading all of your data or a set time period. A Takeout archive is not one tidy spreadsheet. This guide does not list folder or column names because they were not checked against a real archive. Unzip it and open `archive_browser.html`, which Google's Takeout help says explains the file formats.

## How do I export one workout as TCX?

In the Google Health app, open the **Fitness** tab, choose the activity, then tap **More → Export**. Google documents the result as a TCX file. Keep the original, and check the destination service's own importer before assuming it accepts TCX.

## What if I still sign in with a Fitbit login?

Google's export help points those accounts to the Fitbit settings page on fitbit.com, under **Data Export**:

- **Export Your Account Archive:** choose **Request Data** for a full archive.
- **Export a selection of your Fitbit data:** choose the time period, data types and file format.

Google's page is the source of those option names; check it for the file formats offered.

## Did the Fitbit Web API shutdown affect exports?

Google's [connection notice](https://support.google.com/googlehealth/answer/14236613?hl=en) says Fitbit Web APIs are no longer supported starting **October 30, 2026**. Older scripts and add-ons that used that API stopped working unless their developer updated them. Google says Health Connect and Apple Health connections are not affected. More detail is in the [Fitbit guide's shutdown section](/blog/export-fitbit-data/#section-what-changed-in-2026).

## How do I get daily files going forward?

### Android: Google Health → Health Connect → Health.md

For setup, what syncs and fixes, see [Connect Fitbit (Google Health) to Health Connect](/blog/fitbit-to-health-connect/).

1. In Google Health, set up sharing with Health Connect and allow Google Health to **write** the categories you want. Google's steps are in its [Health Connect help](https://support.google.com/googlehealth/answer/14506680?hl=en).
2. Open Health Connect and check the records and source for a completed day.
3. In Health.md, grant **read** access to those categories, pick a local folder, then choose CSV, JSON or Markdown and export that day.

### iPhone: Google Health → Apple Health → Health.md

1. In Google Health, go to **Connections → Apps and services → Apple Health** and follow Google's [Apple Health help](https://support.google.com/googlehealth/answer/17037331).
2. Google documents three months of Apple Health history for now. HRV and skin temperature are read-only: Google Health reads them from Apple Health but does not write them there, so they will not appear in a Health.md export.
3. In the Health app, open **Browse**, choose a metric, tap **Show All Data** and check the source of a completed day.

If Google Health is sharing the records you need, install Health.md for your phone:

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Get Health.md on Google Play</a>
<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md on the App Store</a>

Then export one checked day, open the saved file and verify the date, units and values. An absent field means the data was unavailable, not zero. The [Android setup guide](/docs/android/) and the [iPhone CSV walkthrough](/apple-health-to-csv/) cover the full flow.

## Where does my data go?

Takeout and the app connections run through Google's account services. The Health.md workflow reads Health Connect or Apple Health on your device and writes files to a local folder you choose; it needs no Health.md account. The optional Health.md Cloud pilot is separate, opt-in, single-owner and not generally available. This folder workflow does not upload to it.

## Common questions

### Can I export Google Health data to CSV?

Google's help does not promise CSV from Takeout; open `archive_browser.html` in your archive to see its formats. For daily CSV, share Google Health with Health Connect or Apple Health and export with Health.md.

### Does exporting delete my data?

No. Google's Takeout help says exporting makes a copy and does not delete your data.

### Can I move Google Health data to Apple Health?

Yes, going forward. Connect Apple Health from **Connections → Apps and services**. Google documents sharing by category, with HRV and skin temperature read-only. It is a sync, not a history transfer.

### Did my Fitbit export tool stop working?

If it used the Fitbit Web API, probably: Google ended support on October 30, 2026. Ask the developer whether it supports Google Health, or use a route above.

### How do I delete Google Health data?

From Google's Control your Google Health data help: go to your profile, then **Your data in Google Health**, then **Deletion options**. Download a copy first if you want to keep one.
