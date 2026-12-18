---
title: "Connect Garmin to Health Connect: what syncs, fixes, and export"
description: "Garmin Connect shares with Health Connect on Android 14+, one-way, after each device sync. Setup, what syncs, fixes for stalls and duplicates, daily CSV."
lead: "Yes, Garmin Connect works with Health Connect on Android 14 or later, one-way, after each successful watch sync. Here is the setup, what transfers, why it stalls, and how to export it as daily files."
date: "2026-12-18"
updated: "2026-12-18"
verified: "2026-12-18"
verified_by: "Claude (agent)"
verified_method: traced
platform: android
category: "Workflow guide"
related:
  - garmin-to-apple-health
  - export-garmin-connect-data
  - what-is-health-connect
draft: false
tags:
  - garmin
  - health-connect
  - android
---

**Does Garmin Connect work with Health Connect? Yes, on Android 14 or later, and only one way: Garmin Connect writes to Health Connect after each successful device sync, and does not read from it.** You switch it on from Garmin Connect's Health Connect connection, then use Health Connect's permission screen (Health Connect is part of your phone's system settings on Android 14+) to choose which categories Garmin Connect may write. This follows Garmin's [Sharing Your Garmin Connect Data With Health Connect](https://support.garmin.com/en-US/?faq=JToBEy0jfe6pIygark2Ui5) FAQ, as summarized in our [Garmin export guide](/blog/export-garmin-connect-data/) (Garmin's page blocks automated fetches; see Sources). On an iPhone? Read [Connect Garmin to Apple Health](/blog/garmin-to-apple-health/).

## Does Garmin Connect work with Health Connect?

Garmin documents a connection from Garmin Connect into Health Connect for **Android 14 or later**. It is one-way: records go from Garmin Connect to Health Connect, and sharing happens after a successful sync of your Garmin device with Garmin Connect. Available records depend on the device, app version and permissions.

Because Garmin does not read data back, weight from another scale app or workouts recorded in another app will not flow into Garmin Connect through Health Connect. Some third-party guides tell you to enable **Read and Write** for Garmin; Garmin's own description is one-way, so write is the permission that matters.

## How do I connect Garmin Connect to Health Connect?

1. Pair your watch and sync it with Garmin Connect. Confirm one completed day with a metric you can check.
2. Make sure the phone runs Android 14 or later, where Health Connect is part of system settings. Google's [Get started with Health Connect](https://support.google.com/android/answer/12201227) page describes where it lives and how apps connect.
3. In Garmin Connect, turn on the Health Connect connection as Garmin's FAQ describes. Android then shows Health Connect's permission screen.
4. On that screen, choose which categories Garmin Connect may **write**, and allow them.
5. Sync the watch again, then open Health Connect and check that Garmin Connect appears as a source for a completed day.

## What syncs from Garmin to Health Connect, and what doesn't?

| Category | Listed by Garmin | Source |
| --- | --- | --- |
| Steps | Yes, as an example | Garmin Connect, after a device sync |
| Heart rate | Yes, as an example | Garmin Connect, after a device sync |
| Sleep stages | Yes, as an example | Garmin Connect, after a device sync |
| Weight | Yes, as an example | Garmin Connect (weight you log in or sync to Garmin) |
| Body Battery, Training Readiness, HRV Status, stress scores, GPS routes | Not listed by Garmin | Not listed |

Garmin's FAQ gives these as examples; this page does not claim more than Garmin publishes, and "not listed" does not mean a feature is blocked. If a value matters to you, check whether it actually appears in Health Connect for a completed day. For the scores and activity files, see [Export Garmin data](/blog/export-garmin-connect-data/).

## Why isn't Garmin syncing to Health Connect? (fix checklist)

1. **Android version.** Below Android 14, Garmin's documented connection is not available.
2. **Watch sync.** Data is shared after a successful device sync to Garmin Connect. If the watch hasn't synced, nothing new arrives.
3. **Not live.** Expect data after each sync, not in real time.
4. **Write permission.** In Health Connect, open the Garmin Connect app entry and confirm the category (for example Sleep or Heart rate) is allowed.
5. **Older history.** Garmin does not document a backfill of past data, so don't assume earlier days will appear.
6. **Duplicates.** If Google Health/Fitbit, Samsung Health or another app also writes steps or sleep, totals can double. Health Connect lets you order the apps that write a data type; see Google's [Health Connect help](https://support.google.com/android/answer/12201227) and your phone's Health Connect **Data and access** screens for the app priority setting, and turn off writing for the app you don't want.
7. **Still stuck?** Use Garmin's support page, since device and app-version differences are theirs to document.

## Can Health Connect send data back to Garmin?

No. Garmin describes the connection as one-way, so it doesn't read from Health Connect.

## What's the difference between Health Connect and Health Sync?

Health Connect is Android's on-device health data store. Health Sync is a separate third-party app. This page doesn't review it or say what it transfers.

## How do I check that one day really arrived?

1. Open Health Connect in system settings.
2. Open a category such as Steps or Sleep and pick a completed day.
3. Check that Garmin Connect is listed as the source; other apps can write to the same type.

Next: [Export Garmin data from Health Connect as daily files](#export). Compare options in [best Health Connect export apps](/blog/best-health-connect-export-apps/) and learn the basics in [What is Health Connect?](/blog/what-is-health-connect/).

## How do I export Garmin data from Health Connect as daily files? {#export}

Health.md for Android reads what Garmin Connect wrote to Health Connect and saves daily CSV, JSON or Markdown to a folder you choose. It reads with its own permission; Garmin's write access doesn't grant it.

1. Open Health.md, choose the **Health Connect** source and grant read access only to the categories you want.
2. Pick a writable destination folder.
3. Choose CSV, JSON or Markdown, select a few metrics, and set the range to one known day.
4. Preview, export, then open the saved file and compare it with Health Connect.
5. Widen the range only after that matches.

History: Android's [read data documentation](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data) says apps normally read data from up to 30 days before they were first granted permission, plus later data; broader access is conditional.

See the fictional [sample CSV excerpt](/assets/samples/health-connect-summary-excerpt.csv), the [Health Connect export page](/health-connect-export/), the [Android guide](/docs/android/) and [Health Connect to Obsidian](/blog/export-health-connect-to-obsidian/).

Limits: Health.md doesn't connect to your Garmin account or read FIT files or the Garmin archive, and the output can include other apps' records, so it isn't Garmin-only. For Garmin's archive, activity CSV and FIT files, see [Export Garmin data](/blog/export-garmin-connect-data/).

Once you've checked that Garmin records are actually in Health Connect, export one completed day first and open the file.

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Get Health.md on Google Play</a>

## Where do the files stay?

The local folder export needs no Health.md account and creates no Health.md server copy by default; files go only to the folder you choose. Synced folders follow their own provider's rules. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available, and this folder workflow doesn't upload to it. See the [retention policy](/privacy-policy.html#retention) and [exporting health data without the cloud](/blog/export-health-data-without-the-cloud/). Using Oura too? See [Connect Oura to Health Connect](/blog/oura-to-health-connect/).

## FAQ

**Does Garmin read from Health Connect?** No. Garmin documents a one-way connection.

**Is Garmin Health Connect on Android 13?** Garmin's documented requirement is Android 14 or later.

**Why are my steps doubled?** Probably two apps write steps to Health Connect. Set app priority or stop one app writing.

**Can I get Garmin data into Google Sheets or CSV?** For records Garmin wrote to Health Connect, export daily CSV with Health.md and open it in Sheets. For Garmin's own CSV, see [Export Garmin data](/blog/export-garmin-connect-data/).

## Sources

- [Garmin: Sharing Your Garmin Connect Data With Health Connect](https://support.garmin.com/en-US/?faq=JToBEy0jfe6pIygark2Ui5) (via our existing ledger, 2026-10-30)
- [Google Android Help: Get started with Health Connect](https://support.google.com/android/answer/12201227)
- [Android Developers: read older data](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data)

Health.md publishes this page and makes one of the apps mentioned.
