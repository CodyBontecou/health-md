---
title: "Connect Fitbit (Google Health) to Health Connect: what syncs, fixes, and export"
description: "The Fitbit app is now Google Health. It works with Health Connect both ways on Android 9+. Setup, what syncs, fixes for stalls and duplicates, and daily CSV export."
lead: "Yes, Fitbit works with Health Connect: the app is now called Google Health, and it connects in both directions on Android 9 or later. Here is the setup, what syncs, why it stalls or doubles, and how to keep the data as daily files."
date: "2026-12-18"
updated: "2026-12-18"
verified: "2026-12-18"
verified_by: "Claude (agent)"
verified_method: traced
platform: android
category: "Workflow guide"
related:
  - fitbit-to-apple-health
  - export-google-health-data
  - what-is-health-connect
draft: false
tags:
  - fitbit
  - google-health
  - health-connect
  - android
---

**Is Fitbit compatible with Health Connect? Yes. The Fitbit app is now called Google Health, and it works with Health Connect in both directions on Android 9 or later, with permissions set per data type.** To connect, open Google Health → Connections → Partner apps → Sync your favorite health apps → Set up. This follows Google's [Health Connect help for the Google Health app](https://support.google.com/googlehealth/answer/14506680?hl=en) (see Sources). On an iPhone? Read [Connect Fitbit to Apple Health](/blog/fitbit-to-apple-health/).

## Is Fitbit compatible with Health Connect?

Yes, with two requirements from Google's help: **Android 9 or later**, and an **adult Google Account** signed in to Google Health. The Fitbit app is now Google Health, as its [Google Play listing](https://play.google.com/store/apps/details?id=com.fitbit.FitbitMobile) and Google's help show. On Android 14 or later, Health Connect is part of your phone's system settings, per Google's [Get started with Health Connect](https://support.google.com/android/answer/12201227).

## How do I connect Google Health to Health Connect?

1. Sync your Fitbit device and note one completed day with data you can check.
2. In Google Health, open **Connections → Partner apps**.
3. Choose **Sync your favorite health apps → Set up**, then accept.
4. Select the data you want to share.
5. Make the medical records choice. It is optional; daily fitness files don't need it.
6. Allow fitness and wellness access in Health Connect.
7. Choose **Allow additional access** if you want historic and background data, then tap **Done**.
8. Open Health Connect and check one completed day: records and the Google Health source.

Google's page is the authority on exact wording, which can change; compare it with what your phone shows.

## What syncs, in each direction?

The directions differ. Google's table has one column for what Google Health **writes** to Health Connect and one for what it **reads**. This page does not reproduce the whole table; use [Google's version](https://support.google.com/googlehealth/answer/14506680?hl=en) for the complete, current list. Examples from it:

| Example | Google Health writes | Google Health reads |
| --- | --- | --- |
| Exercise route, speed, cadence | Yes | Not listed here |
| Oxygen saturation | Not listed | Yes |
| Mental wellbeing session duration | Not listed | Yes (read only) |
| Cycle tracking | Only periods, flow and intermenstrual bleeding | Not listed here |

Readiness/Daily Readiness, Sleep Score, Stress and Active Zone Minutes are **not listed** in Google's table, so don't expect them in Health Connect. "Not listed" is not the same as blocked; check a completed day in Health Connect.

## Does it bring older history?

Historic access is an optional permission. Google doesn't say how far back it reaches, so don't count on a backfill. Android's [read data documentation](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data) says apps normally read data from up to 30 days before they were first granted permission, plus later data.

## Why isn't Fitbit syncing to Health Connect? (fix checklist)

1. **Update** the Google Health app.
2. **Check status.** Under Connections → Partner apps → Manage Health Connect, look for "Synced" or "Syncing", and use the manual sync icon.
3. **Check permissions both ways.** The other app must be allowed to write, and Google Health allowed to read.
4. **"Update Health Connect" or "Review your permissions"** means reconnect.
5. **A "NEW" label** means new data types need your review.
6. **"Something went wrong"** means check your connection.
7. **Disconnecting doesn't remove permissions.** Remove them in Health Connect.

## Why are my steps or sleep doubled?

Garmin, Samsung Health or Oura may also write steps or sleep to Health Connect, so totals can double. Health Connect has a data-source priority setting; see Google's [Manage your Health Connect data](https://support.google.com/android/answer/12990553). Google also says data from other apps can feed Google Health's own metrics. See [Garmin](/blog/garmin-to-health-connect/) and [Oura](/blog/oura-to-health-connect/).

## Did the Fitbit Web API shutdown affect Health Connect?

Google's [connection notice](https://support.google.com/googlehealth/answer/14236613?hl=en) says Fitbit Web APIs stopped being supported from October 30, 2026, and that Health Connect and Apple Health connections are not affected. Details: [Export Fitbit data](/blog/export-fitbit-data/#section-what-changed-in-2026).

## How do I export Fitbit data from Health Connect as daily files?

Health.md for Android reads the records Google Health wrote into Health Connect and saves CSV, JSON, Markdown or Obsidian Bases files to a folder you choose.

1. In Health.md, choose the **Health Connect** source and grant read access to the categories you want.
2. Pick a writable folder and a format.
3. Set the range to one completed day, export, and open the file.
4. Compare it with Health Connect before widening the range.

See the fictional [sample CSV](/assets/samples/health-connect-summary-excerpt.csv), the [Health Connect export page](/health-connect-export/), the [Android guide](/docs/android/), [Health Connect to Obsidian](/blog/export-health-connect-to-obsidian/) and [best Health Connect export apps](/blog/best-health-connect-export-apps/).

Health.md does not call Fitbit or Google APIs and does not read Takeout. For full history use Takeout or TCX: [Export Google Health data](/blog/export-google-health-data/) and [Export Fitbit data](/blog/export-fitbit-data/). The output can include other apps' records, so it isn't Fitbit-only.

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Get Health.md on Google Play</a>

## Where do the files stay?

The local folder export needs no Health.md account; files go only to the folder you choose, and synced folders follow their provider's rules. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available, and this folder workflow doesn't upload to it. See [exporting health data without the cloud](/blog/export-health-data-without-the-cloud/).

## FAQ

**Is Health Connect replacing Google Fit?** See [Export Google Fit data](/blog/export-google-fit-data/) and [What is Health Connect?](/blog/what-is-health-connect/) for what those pages and Google say.

**Do I need Health Connect?** Only if you want Google Health to share with other Android apps through it, including exporting daily files with Health.md. Google doesn't say more than that on this page.

**Can I sync Fitbit to Samsung Health through Health Connect?** Google documents only that both apps need the right read and write permissions.

**Does Health Connect show my Sleep Score?** Sleep Score is not listed in Google's table.

## Sources

Google pages block automated fetches; Google-sourced facts are as recorded in this site's ledgers (last read 2026-11-18):

- [Google Health help: Health Connect](https://support.google.com/googlehealth/answer/14506680?hl=en)
- [Google Health connection notice](https://support.google.com/googlehealth/answer/14236613?hl=en)
- [Android Help: Get started with Health Connect](https://support.google.com/android/answer/12201227)
- [Android Help: Manage your Health Connect data](https://support.google.com/android/answer/12990553)
- [Android Developers: read older data](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data)

Health.md publishes this page and makes one of the apps mentioned.
