---
title: "How to export Zepp and Amazfit data (GPX, archive, Apple Health)"
description: "Zepp has no single Export button. Get one workout as GPX, request your full Zepp data, or send records to Apple Health and save daily files."
lead: "Pick the route that matches the task: a GPX file for one workout, Zepp's personal-data request for the account, or Apple Health for daily files on iPhone."
date: "2026-10-30"
updated: "2026-11-28"
verified: "2026-11-28"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
category: "Workflow guide"
related:
  - export-strava-data
  - export-apple-health-workouts
  - export-huawei-health-data
draft: false
tags:
  - zepp
  - amazfit
  - apple-health
  - gpx
  - csv
---

**Zepp has no single Export button for everything. Pick the route that matches what you need.** For **one workout as a GPX file**, use your watch's on-watch export (older models) or connect Strava and download the activity there. For **all your account data**, request it from Zepp's privacy page. For **daily files on iPhone**, add Zepp as a data source in Apple Health, check the records arrived, then export a day with Health.md as Markdown, CSV or JSON.

| Task | Route | What you get | Source |
| --- | --- | --- | --- |
| One workout as GPX | Older watches (Stratos 3, Pace): export on the watch. Other watches: connect Strava, then download from Strava | A GPX file for that activity | [Amazfit support](https://support.amazfit.com/it/amazfit_stratos_3/docs/CQCWdRLxEoJhw8x9UcLcsMESnsq), [Strava guide](/blog/export-strava-data/) |
| Full account data | Zepp's personal-data export | A download from Zepp; format and timing are not documented | [Zepp privacy support](https://www.zepp.com/privacy-support) |
| Daily files on iPhone | Zepp to Apple Health, then Health.md | Markdown, CSV or JSON, one file per day | [Amazfit support](https://support.amazfit.com/en/amazfit_gts_2_mini/docs/N6cUdJxDRo6rbfxiLs1cJDBrnRd) |

No primary source documents a Zepp-app button that exports a GPX, TCX or FIT file for every watch. Check your watch's support page for what it offers.

## Export one workout as a GPX file

**Older watches (Amazfit Stratos 3, Pace).** Amazfit's [Stratos 3 support page](https://support.amazfit.com/it/amazfit_stratos_3/docs/CQCWdRLxEoJhw8x9UcLcsMESnsq) (in Italian) describes exporting an activity record as GPX: open the activity record on the watch, tap to enter it, swipe left and tap **Export**. Finish the export with the watch connected to a computer, then find the file in the GPX folder. Amazfit's English FAQ lists the same task for the [Stratos 3](https://support.amazfit.com/en/faq/992) and [Pace](https://support.amazfit.com/en/faq/658), but those pages load client-side, so this guide relies on the Stratos 3 page. Treat the route as belonging to those older models.

**Current watches.** Amazfit documents connecting Strava or Relive in the Zepp app: **Profile → Add accounts**, then choose Strava or Relive. Once an activity has synced to Strava, download it from there; see the [Strava export guide](/blog/export-strava-data/) for GPX and original-file steps. Whether an activity syncs with its route depends on the watch and the activity type.

Renaming a daily summary or CSV to `.gpx`, `.fit` or `.tcx` does not make it a track file.

## Request your full Zepp or Zepp Life data

Zepp's [privacy-support page](https://www.zepp.com/privacy-support), checked **November 28, 2026**, provides an **Export data** option. In the Zepp app it documents **Profile → Setting → Exercising user rights**. Follow the current prompts for your account and keep the original download.

That page distinguishes **Zepp** from **Zepp Life**, which has a separate **Profile → Setting → Account and Security** route. Check which app you use before following a menu path. Labels can vary by version or region.

Zepp does not document the archive's format or how long it takes, and it does not promise that every value visible in the app is included. Inspect the download before planning a conversion. This guide does not supply a parser, and Health.md does not import it.

Zepp's [September 2026 announcement](https://zepp.com/blog/your-data-your-storage-your-choice) describes cloud-sync controls in version 10.8.5 and places expanded export and restoration in future phases. Changing where new data is stored is separate from downloading or restoring historical data. Do not assume announced capabilities are in your installed app.

## Send Zepp data to Apple Health

Amazfit's [Zepp sharing instructions](https://support.amazfit.com/en/amazfit_gts_2_mini/docs/N6cUdJxDRo6rbfxiLs1cJDBrnRd) (GTS 2 mini page) say to add the Zepp app as a data source in Apple Health. They belong to one device's support page and do not establish an identical category list or menu for every Amazfit watch.

1. Sync your watch with the Zepp app and enable its Apple Health connection where your watch offers it.
2. In Apple Health, open your profile, go to **Apps → Zepp** and turn on the categories you want. Apple's guide to [sharing health data](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) covers managing app access; labels vary by iOS version.
3. Open a known day and check that Zepp records are there: steps, sleep, heart rate, weight or a workout.
4. Compare dates and detail before choosing an export range.

Check the representation you need, not just whether a switch is on. A visible workout does not show that its route or continuous heart-rate stream was shared. A sleep entry does not show that a proprietary score such as sleep score or PAI is present. Enabling sharing does not backfill your complete Zepp history.

## Make a daily file with Health.md

Once the records you need are present, [get Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969) and follow [your first iPhone export](/docs/iphone-first-export/):

1. Grant Health.md separate read access to the relevant Apple Health categories.
2. Choose a writable Files folder, one completed day and the metrics you checked.
3. Preview the output, export and open the saved file.
4. Compare dates, units and values against Apple Health before widening the range or adding formats.

Markdown is the first-export default. Add CSV for tables or JSON for structured processing using the [format guide](/docs/format/). Multiple days create separate daily files. Apple Health may contain contributions from other apps, so a daily total is not automatically a Zepp-only total.

The [fictional daily CSV](/docs/reference/generated/core/summary-day.csv) illustrates Health.md output, not a Zepp archive or proof that Amazfit shares every sample field. Filter the intended Category, Metric and Unit before treating Value as numeric; it also contains text and metadata. Missing data is unavailable, not zero.

For a Zepp Life scale, see the [Apple Health weight export guide](/blog/export-apple-health-weight-data/). For session details and date assignment, use the [workout guide](/blog/export-apple-health-workouts/). For sleep and journal dates, use the [sleep guide](/blog/export-apple-health-sleep-data/). Daily summaries do not become GPX, FIT or TCX activity files by changing the extension.

## Android and Health Connect

This guide establishes the iPhone workflow. It does not establish current Zepp-to-Health Connect setup steps, outgoing categories or historical coverage. Older Google Fit instructions and a generic integration logo are insufficient to determine those details.

If you already have relevant records in Health Connect, use the [Health Connect export guide](/health-connect-export/) for that separate workflow. Verify the actual source records first; a Google Fit connection alone does not prove that they reached Health Connect.

## Resolve a missing record at the right step

- **Missing from Apple Health:** check Zepp sync, outgoing categories and write permissions. Health.md cannot export an unshared record.
- **Present in Apple Health but absent from the saved file:** check Health.md read permissions, metric selection, date range and destination.
- **Different totals or repeated records:** check multiple data sources, overlapping dates and re-exports before combining files.
- **Missing proprietary scores or full history:** retain Zepp's original download and inspect its contents. Shared records do not reconstruct Zepp's calculations.

## Where your files go

Health.md's local folder export workflow saves files to a folder you choose. Core folder exports require no Health.md account and create no Health.md server copy by default. A synced destination and any downstream service have their own storage rules. Inspect files for detailed times, identifiers or locations before sharing them.

The separate optional, single-owner Health.md Cloud pilot retains API exports intentionally uploaded to it; it has no public signup or automatic device sync and is not generally available. This folder workflow does not upload to that pilot. See the [retention policy](/privacy-policy.html#retention) and [local destination guide](/blog/export-health-data-without-the-cloud/) for storage and backup choices.
