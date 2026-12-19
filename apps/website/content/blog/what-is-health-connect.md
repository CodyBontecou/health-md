---
title: "What is Health Connect? Android's health data hub, explained"
description: "Health Connect is Android's on-device store and permissions hub for health and fitness apps. Do you need it, where to find it, and how to see or export your data."
lead: "Health Connect is where Android health apps share data on your phone, with permissions you control per app. Here is what it does, whether you need it, and how to get your data out as files."
date: "2026-12-17"
updated: "2026-12-17"
category: "Guide"
platform: android
related:
  - best-health-connect-export-apps
  - export-health-connect-to-obsidian
  - apple-health-vs-health-connect-data-models
draft: false
verified: "2026-12-17"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - health-connect
  - android
---

**Health Connect is Android's on-device store for health and fitness data. Apps you approve can write data to it and read data from it, so your apps can share information in one place. You choose which app may read or write each data type; it is a data and permissions layer, not a fitness tracker.**

*Last checked December 17, 2026, against the Android developer documentation listed in [Sources](#section-sources). Google's Android Help pages did not load from our build environment on that date, so this page does not quote them. Where only Google's help pages could answer, we say so.*

## What does Health Connect do, and not do?

<div class="article-table-scroll" role="region" aria-label="What Health Connect does and does not do" tabindex="0">

| Question | Answer | Source |
|---|---|---|
| Does it store health and fitness data? | Yes. Android's developer overview says Health Connect stores and structures health and fitness data, and its docs describe apps reading and writing "the user's on-device store". | [Overview](https://developer.android.com/health-and-fitness/health-connect), [availability](https://developer.android.com/health-and-fitness/guides/health-connect/plan/availability) |
| Does it manage per-app access? | Yes. Apps read and write only data types you approve, and Android has a screen for app permissions and data. | [Availability](https://developer.android.com/health-and-fitness/guides/health-connect/plan/availability) |
| Is it a tracker? | No. Other apps and devices record the data. (On Android 14 and later with a recent update, Health Connect can also count steps from the phone's own sensor once an app has been granted step-read permission.) | [Reading data](https://developer.android.com/health-and-fitness/health-connect/read-data) |
| Does it sync to the cloud by itself? | Google's developer pages we read describe an on-device store and do not describe cloud sync. Apps that read it may sync data elsewhere under their own policies. | [Overview](https://developer.android.com/health-and-fitness/health-connect) |

</div>

## Do I need Health Connect?

**You need it if you want two apps to share health data on your phone, or if an app asks for it.** For example, a ring or watch app can write sleep and heart rate to Health Connect, and another app can read it once you allow that. Oura's own help describes an [Android Health Connect integration](https://support.ouraring.com/hc/en-us/articles/10786105824531-Health-Connect-by-Android-Integration), and Samsung documents [sharing Samsung Health data through Health Connect](https://developer.samsung.com/health/blog/en/accessing-samsung-health-data-through-health-connect). If your apps work fine on their own, you do not have to set anything up.

See the source-app guides to [export Samsung Health data (download, PDF records or daily CSV)](/blog/export-samsung-health-data/), [Google Fit](/blog/export-google-fit-data/), [Oura](/blog/export-oura-data/) (or [connect Oura to Health Connect](/blog/oura-to-health-connect/)) and [Fitbit](/blog/export-fitbit-data/); for Garmin, see [connect Garmin to Health Connect](/blog/garmin-to-health-connect/).

## Is Health Connect safe, free, and removable?

**Is it safe?** Apps can read or write only what you approve, per data type. Google's developer documentation says apps work "with permission from your users". We did not find encryption or security details on the pages we could read, so this page makes no claim about them; read Google's [Learn about Health Connect](https://support.google.com/android/answer/13770320) page for what Google says.

**Is it free?** On Android 14 and later it is part of the system. On Android 13 and earlier it is an app on Google Play. We could not read the Play listing's price on the check date, so check the [listing](https://play.google.com/store/apps/details?id=com.google.android.apps.healthdata) yourself.

**Can I remove it?** It depends on your Android version. Android's developer documentation says Health Connect is packaged with Android 14 as part of the Android system, so you cannot uninstall it there. On Android 13 and lower it is a Google Play app. You can still revoke any app's access or delete data inside it (see below).

## Where do I find Health Connect on my phone?

**On Android 14 and later it is in Settings; on Android 13 and earlier you install it from Google Play.** Per the Android developers' [availability page](https://developer.android.com/health-and-fitness/guides/health-connect/plan/availability) (checked December 17, 2026), Health Connect needs Android 9 (API 28) or higher with Google Play services, and on Android 14 you can reach it by:

- **Settings > Security & Privacy > Privacy > Health Connect**, or
- **Settings > Security & Privacy > Privacy > Permission manager > Health Connect**, or
- **Settings > Security & Privacy > Privacy > Privacy dashboard > (see other permissions) > Health Connect**.

Menu names vary by phone maker and version. If yours differs, search Settings for "Health Connect" or follow Google's [Get started with Health Connect](https://support.google.com/android/answer/12201227) page.

## How do I see which apps can read and write my data, and revoke access?

**Open Health Connect and use its app permissions and data screens.** There you can see which apps have access, open one app to change what it may read or write, and browse stored data by category. Exact labels depend on your Android version, so use Google's [Get started](https://support.google.com/android/answer/12201227) help for the current wording. To check that a source app actually wrote a day, open the data view for that category and look at the date and the contributing app.

## Why is Health Connect not syncing?

**Usually a permission or the 30-day rule, not Health Connect itself.** Work through this list:

1. **The source app can write.** Check the app that records the data (for example your ring or watch app) has write permission for that data type, and that the app's own Health Connect sync is on.
2. **The reading app can read.** The app that should show the data needs read permission for that type. Read and write permissions are separate.
3. **The source app has synced.** Open it and confirm the day appears there first; a watch must reach the phone before the phone app can write.
4. **The 30-day history rule.** By default, apps can read Health Connect data for up to 30 days before the permission was first granted. Reading older data needs the extra history permission, or it fails. On Android 14 and later an app can read its own earlier data without that limit; on Android 13 and lower the 30-day limit applies to any data. If you delete and reinstall an app and grant access again, the 30-day window restarts from the new date. ([Android developers](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data))
5. **Background reads.** Apps can read in the background only if they request an extra permission and you grant it. ([Android developers](https://developer.android.com/health-and-fitness/health-connect/read-data)) We did not find a Google page that documents battery-setting fixes, so we do not list any.

## How do I back up or export Health Connect data?

**Health Connect's built-in Scheduled export is a ZIP backup for restoring data, not a spreadsheet.** Google's [Back up & restore your Health Connect data](https://support.google.com/android/answer/15323271) page describes it for Android 14 and later: it saves a backup to a cloud storage app you choose on a schedule, and you can import it to restore. Follow Google's steps for setup. For CSV, JSON or Markdown you need an app that reads Health Connect. Health.md is one; Health Data Export is another, and our [fair comparison](/blog/best-health-connect-export-apps/) lists more.

### How do I export one day with Health.md?

Health.md only reads what other apps have already written to Health Connect, and the 30-day history rule applies to it too. Its [Android setup guide](/docs/android/) lists these steps:

1. Install Health.md from Google Play.
2. Open the Health Connect setup and grant only the categories you want exported.
3. Pick a destination folder in Android's folder picker.
4. Choose formats: Markdown, Obsidian Bases, JSON, CSV, or any combination.
5. Select metrics and set the date range to one day.
6. Preview the output, tap export, and check the files in your folder.

The folder export needs no Health.md account, and files go to a folder you choose. A separate, optional, single-owner Health.md Cloud pilot exists; it is opt-in and not generally available, and the folder workflow does not upload to it. The Google Play release includes one free export, then needs a trial, subscription or Lifetime purchase, as the [Android docs](/docs/android/) explain.

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Export Health Connect data to CSV, JSON or Markdown: get Health.md on Google Play</a>

More: [Health Connect export page](/health-connect-export/) and [Health Connect to Obsidian](/blog/export-health-connect-to-obsidian/).

## How does Health Connect compare with Google Fit and Samsung Health?

**Google Fit and Samsung Health are apps that record and show data; Health Connect is the shared store between apps.** Google Fit can share its data to Health Connect; the [Google Fit export guide](/blog/export-google-fit-data/) covers that move. Samsung Health can write to Health Connect when you allow it, and the guide to [export Samsung Health data (download, PDF records or daily CSV)](/blog/export-samsung-health-data/) shows the path. Coming from an iPhone? Health Connect is roughly Android's counterpart to Apple Health, but the data models differ: see [Apple Health vs Health Connect](/blog/apple-health-vs-health-connect-data-models/).

## FAQ

**Is the Health Connect app safe?** Apps can access only the data types you approve, per app. We found no encryption claims on the pages we could read, so we make none.

**Do I need Health Connect?** Only if apps on your phone should share health data, or an app requires it.

**How do I get rid of Health Connect?** On Android 14 and later it is part of the system and cannot be uninstalled; you can revoke app access. On Android 13 and earlier it is a Play Store app.

**Is the Health Connect app free?** On Android 14 and later it is built in. For the Android 13 app, check its Google Play listing.

**How do I see Health Connect data?** Open Health Connect from Settings (Android 14+) and use its data and app-permission screens.

**Can I export it to CSV?** Not with the built-in Scheduled export, which is a ZIP backup. Use an app that reads Health Connect, such as Health.md or Health Data Export.

## Sources

Checked December 17, 2026.

- [Android developers: Health Connect overview](https://developer.android.com/health-and-fitness/health-connect)
- [Android developers: availability and Android versions](https://developer.android.com/health-and-fitness/guides/health-connect/plan/availability)
- [Android developers: reading data and the 30-day rule](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data)
- [Android Help: Get started with Health Connect](https://support.google.com/android/answer/12201227), [Learn about Health Connect](https://support.google.com/android/answer/13770320), [Back up & restore](https://support.google.com/android/answer/15323271) (linked, not quoted)
- [Google Play listing for Health Connect](https://play.google.com/store/apps/details?id=com.google.android.apps.healthdata)

Health.md publishes this page and makes one of the apps mentioned.
