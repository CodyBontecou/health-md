---
title: "Best apps to export Health Connect data (CSV, Sheets, JSON)"
description: "Compare Android's Scheduled export ZIP, Health Data Export, Health Sync, HealthConnectExports and Health.md by output: CSV, Google Sheets, JSON, Markdown and schedules."
lead: "Health Connect's built-in export is a ZIP backup, not a CSV. For CSV, Sheets, JSON or notes you need an app that reads Health Connect; pick by the file you want."
date: "2026-12-08"
updated: "2026-12-08"
category: "App comparison"
platform: android
related:
  - best-apple-health-export-apps
  - export-health-connect-to-obsidian
  - export-samsung-health-data
draft: false
verified: "2026-12-08"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - health-connect
  - android
  - csv
  - comparison
---

**Health Connect's only built-in export is Scheduled export, a ZIP backup (Android 14 and later) meant for restoring data, not a CSV.** To export Health Connect data to CSV or Google Sheets you need an app that reads Health Connect, such as Health Data Export (CSV or Google Sheets) or Health.md (CSV, JSON, Markdown or Obsidian Bases files in a folder you choose). Which one is best depends on the file you want at the end.

New to Health Connect? See [what it is and whether you need it](/blog/what-is-health-connect/).

Pick this if you want:

- **A backup you can restore on a new phone:** Android's built-in Scheduled export.
- **A one-off CSV, or Google Sheets:** Health Data Export lists both on its developer page.
- **Daily Markdown, Obsidian Bases, JSON or CSV files on a schedule:** Health.md.
- **Syncing between fitness apps and platforms:** Health Sync.
- **An open-source app that sends JSON to your own HTTP server:** HealthConnectExports.

## Who published this and how we checked

This comparison is published by Health.md. Health.md is our app. We compared listings and documentation as of **December 8, 2026**; we did not test competitor apps. This page describes what each source states, and where a source does not say something, the table says "not stated" and we do not claim the app lacks it. Prices and features change; check each listing before you install.

## Comparison table

<div class="article-table-scroll" role="region" aria-label="Health Connect export option comparison" tabindex="0">

| Option | Output | Where files go | Automation | Price model | Open source |
|---|---|---|---|---|---|
| Android Scheduled export | One ZIP backup for restore | A cloud storage app you choose | Scheduled (daily, weekly or monthly per Google's help); Android 14+ | Built into Health Connect | Not stated |
| Health Data Export (teqxnology) | CSV, or Google Sheets | CSV to the phone's Downloads folder; Sheets by Sheet ID after Google sign-in | Auto Export, for example every 12 or 24 hours; Android 9+ | Not stated on its developer page | Not stated |
| Health Sync | Syncs data between apps and platforms | Other apps and platforms it connects | Not stated for file export | Trial period; one-time lifetime license on iOS per its page | Not stated |
| HealthConnectExports | JSON | An HTTP server you specify | Not stated | Not stated | Yes (GitHub project) |
| Health.md | Markdown, Obsidian Bases, JSON, CSV | A folder you choose (Android Storage Access Framework) | Export profiles with schedules; Tasker and adb broadcast intents | Google Play: one free export, then trial, subscription or Lifetime; F-Droid build is unlimited | Not stated on the site; F-Droid catalog publication pending |

</div>

## When is Android's built-in Scheduled export enough?

Google's [Health Connect backup and restore help](https://support.google.com/android/answer/15323271) describes Scheduled export on Android 14 and later: Health Connect saves a single ZIP backup to a cloud storage app on a schedule, and you can import it later to restore data. Health records are not included. It suits you if you are moving to a new phone or want a safety copy. It is a backup, so use Google's own steps to set it up and restore it, and do not rely on it for spreadsheets. We do not describe what is inside the ZIP beyond what Google states, and we do not recommend third-party ZIP converters.

## How do I get Health Connect data as CSV or Google Sheets?

The [Health Data Export developer page](https://teqxnology.github.io/health-data-export/) says the app can export your Health Connect data to Google Sheets or CSV. CSV files are saved to the phone's Downloads folder, and Auto Export can run on a schedule such as every 12 or 24 hours. It lists activity, body measurements, cycle tracking, sleep and vitals, and requires Android 9 or later. The page does not state a price, so check its [Google Play listing](https://play.google.com/store/apps/details?id=com.teqxnology.healthdataexport) before you install.

Health.md writes CSV too, one file per day, to a folder you choose. See the [Health Connect export page](/health-connect-export/) and a [fictional CSV sample](/assets/samples/health-connect-summary-excerpt.csv).

## What do Health Sync and HealthConnectExports do?

[Health Sync](https://healthsync.app/) describes itself as a way to sync health and fitness data between popular apps and platforms, with Health Connect among the platforms it lists alongside Garmin, Samsung Health, Strava and Google Health (Fitbit). The home page we checked makes no statement about exporting files, so we do not describe a file export. It mentions a trial period.

[HealthConnectExports](https://github.com/angeloanan/HealthConnectExports) is a small open-source Android app. Its README says it bundles Health Connect data as JSON and sends it to an HTTP server you specify, and the author describes it as a personal project without plans for extra configuration options or other export methods.

## How do I get daily files for Obsidian, scripts or AI tools?

Health.md for Android reads Health Connect on the device and writes Markdown, Obsidian Bases, JSON or CSV to a folder you choose through Android's Storage Access Framework, including folders exposed by Obsidian, Google Drive, OneDrive or Syncthing. [Export profiles](/docs/export-profiles/) bundle destination, formats and metrics, and profiles can have schedules. Tasker and adb can trigger exports through explicit broadcast intents; see the [Android guide](/docs/android/). For a vault, follow [how to export Health Connect data to Obsidian](/blog/export-health-connect-to-obsidian/).

On Google Play, the first export is free; after that, exports need a trial, subscription or Lifetime purchase. The F-Droid build includes unlimited access, but F-Droid catalog publication is pending, so get the current release on Google Play.

[Get Health.md on Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android). Export one completed day first and check the file.

## What limits apply to every Health Connect export app?

- **30-day history rule.** Android's developer documentation says apps can by default read Health Connect data up to 30 days before a permission was first granted; reading older data needs the separate history permission, and without it reads of older records fail. On Android 14 and later an app can read its own data without that limit.
- **Apps only see what other apps wrote.** If Samsung Health, Fitbit, Garmin or Oura data is not shared into Health Connect, no export app can read it. See the guides to [export Samsung Health data (download, PDF records or daily CSV)](/blog/export-samsung-health-data/), [Fitbit](/blog/export-fitbit-data/), [Garmin Connect](/blog/export-garmin-connect-data/) and [Google Fit](/blog/export-google-fit-data/).
- **Duplicate sources.** Several apps can record the same activity, so do not add overlapping exports together.
- **Summaries versus records.** A daily summary file and timestamped raw records are different things. Keep CSV structures from different apps separate before merging, and compare units and totals first.

## Privacy: where does my data go?

Health.md's local folder export workflow requires no Health.md account; files go only to the folder you choose, and a sync provider you pick has its own policy. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it. For other options, read their own privacy statements: Google Sheets export, a cloud storage backup and an HTTP server all send data to a destination you choose.

## FAQ

**Can Health Connect export to CSV by itself?** No. Its built-in Scheduled export creates a ZIP backup for restoring data. Use an app for CSV.

**Is there a free way?** Scheduled export is built in. Health Data Export's page does not state a price. Health.md's Google Play release includes one free export.

**Can I schedule a CSV export?** Health Data Export lists Auto Export, and Health.md supports profile schedules and writes CSV among its formats.

**How far back can an app read?** By default 30 days before the first permission grant; older data needs the history permission.

**Can I move Health Connect data to iPhone or Apple Health?** We found no built-in route in the sources we checked. The two use different data models; see [Apple Health vs Health Connect data models](/blog/apple-health-vs-health-connect-data-models/). For Apple apps, see our [Apple Health export app comparison](/blog/best-apple-health-export-apps/).
