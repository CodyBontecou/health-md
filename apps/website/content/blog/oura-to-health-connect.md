---
title: "Connect Oura to Health Connect: what syncs, what doesn't, and how to fix it"
description: "Oura works with Health Connect on Android for Gen2, or Gen3+ with membership. Menu path, what goes each way, HRV vs scores, fixes, and daily CSV export."
lead: "Yes, Oura works with Health Connect on Android for Gen2 rings and for Gen3 or later with an active membership. Here is the setup, what transfers, what doesn't, and how to fix a stalled sync."
date: "2026-12-17"
updated: "2026-12-17"
verified: "2026-12-17"
verified_by: "Claude (agent)"
verified_method: traced
platform: android
category: "Workflow guide"
related:
  - oura-to-apple-health
  - export-oura-data
  - what-is-health-connect
draft: false
tags:
  - oura
  - health-connect
  - android
---

**Does Oura work with Health Connect? Yes, for Gen2 rings and for Gen3 or later with an active membership, on Android only.** In the Oura app, tap the menu (upper left) → **Settings** → under **Data Sharing** tap **Health Connect**, then use the toggles to choose what to share. If Health Connect isn't installed, Oura prompts you to install it. This is from Oura's [Health Connect by Android Integration](https://support.ouraring.com/hc/en-us/articles/10786105824531-Health-Connect-by-Android-Integration) article, which Oura shows as last updated August 19, 2026 and which I checked on 2026-12-17. To change permissions later, go to **Settings → Data Sharing → Health Connect → Open Health Connect**.

On Android 14 and later Health Connect is part of system settings; Google's [Get started with Health Connect](https://support.google.com/android/answer/12201227) page says where it lives. On an iPhone? See [Connect Oura to Apple Health](/blog/oura-to-apple-health/) instead.

## Does Oura work with Health Connect?

Per Oura, the integration is available for Gen2 devices, and for Gen3 or later devices with an active membership, on Android only. Oura also says its Google Fit integration is no longer available, so use Health Connect rather than an old Google Fit tutorial.

This differs from Oura's account data download, which works with or without a membership (see [download your Oura data as CSV](/blog/export-oura-data/)). A lapsed membership on a Gen3 or later ring means the integration is no longer eligible.

## How do I connect Oura to Health Connect?

1. Check eligibility: a Gen2 ring, or a Gen3 or later ring with an active membership, on an Android phone.
2. In the Oura app, tap the menu in the upper-left corner, then **Settings**.
3. Under **Data Sharing**, tap **Health Connect**. If prompted, install Health Connect.
4. Use the toggles to choose which data to share. Android shows Health Connect's permission screen for the categories; approve the ones you want.
5. Later changes: **Settings → Data Sharing → Health Connect → Open Health Connect**.

## What does Oura send to Health Connect, and what does it read?

Per Oura's article, as of 2026-12-17:

| Category | Oura writes to Health Connect | Oura reads from Health Connect |
| --- | --- | --- |
| Activity | Active calories burned, distance, exercise, steps | Active calories burned, distance, exercise, power, steps, total calories burned, VO2 max |
| Body measurements | Height, weight | Weight |
| Sleep | Sleep | not listed |
| Vitals | Heart rate, heart rate variability | Blood pressure, heart rate |

A type Oura reads is not necessarily one it writes. Power, total calories burned, VO2 max and blood pressure flow into Oura and are not on the list Oura sends out.

How does this compare with iPhone? Oura's [Apple Health Integration](https://support.ouraring.com/hc/en-us/articles/360025438734-Apple-Health-Integration) article (last updated December 2, 2026, checked 2026-12-17) lists active energy, heart rate, height, mindful minutes, respiratory rate, sleep, steps, weight, workouts and workout routes as written. So heart rate variability and distance are on the Health Connect list only; mindful minutes, respiratory rate and workout routes are on the Apple Health list only. Re-check both lists before relying on them.

## Does Oura send HRV to Health Connect, and what about scores?

HRV is listed: heart rate variability is on Oura's Health Connect write list. It is not on the Apple Health list.

Readiness Score and Sleep Score are not listed in either direction. Sleep records are shared, but the scores stay in Oura. For the scores, see [Export Oura data](/blog/export-oura-data/).

## Why isn't Oura syncing with Health Connect? (fix checklist)

From Oura's article, plus Android's own permission rules:

1. **Open both apps at least once a day.** Oura says to open Oura and the integrated app before midnight; imports can fail otherwise.
2. **Check background settings.** Oura names Background App Refresh and Low Power Mode for its integrations. Oura's article does not describe the Android battery-saver equivalents, so look at your phone's battery and background restrictions for both apps yourself.
3. **Reset the integration.** Update the phone's operating system, then in Oura go to **Settings → Data Sharing**, select the integration, turn all its switches off and on, and restart the phone before importing another activity.
4. **Check category permissions** in Health Connect (**Open Health Connect** from the Oura screen). Read and write permission are separate per app and type.
5. **Profile fields are locked.** Height, weight, age and sex imported from a linked app can't be edited in Oura until you unlink that app.
6. **Check "Date Added"** matches the date the activity occurred. If imported calories are wrong, edit them in the app that tracked the activity.
7. **Calories differ by design.** Oura counts active calories only (exercise, not BMR); other apps combine the two.
8. **Last resort:** **Settings → Account → Back up all data**, wait for the backup, then uninstall and reinstall Oura.
9. **Membership:** on Gen3 or later, a lapsed membership makes the integration ineligible.

If this doesn't help, Oura says to contact Oura Member Care.

## How much history comes across?

Oura's article doesn't say whether older data is backfilled, so don't assume it. Separately, Android's [read data documentation](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data) says apps reading Health Connect normally get data from up to 30 days before they were first granted permission, plus later data; broader access is conditional.

## Can I use Oura with Samsung Health, Google Health (Fitbit) or another app?

Only via Health Connect, and only for the types each app reads. Check that app's own documentation; this page doesn't claim any app reads a specific Oura type. See [Export Samsung Health data](/blog/export-samsung-health-data/) and [What is Health Connect?](/blog/what-is-health-connect/). For Google Health (Fitbit), see [Connect Fitbit to Health Connect](/blog/fitbit-to-health-connect/).

## How do I check that one day really arrived?

1. Open Health Connect (**Settings → Data Sharing → Health Connect → Open Health Connect** in Oura).
2. Open a category such as Sleep or Heart rate variability and pick a completed day.
3. Check that Oura is listed as the source. Other apps can write to the same type.

Want your Oura sleep, HRV and steps from Health Connect as daily CSV, JSON or Markdown files? [Get Health.md on Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android).

## How do I save Oura's Health Connect data as daily CSV, JSON or Markdown files?

Do this after the check above. Health.md for Android reads Health Connect with its own permission; Oura's write access doesn't grant it.

1. Open Health.md and choose the **Health Connect** source, then grant read access only to the categories you want.
2. Pick a writable destination folder in Android's folder picker.
3. Choose CSV, JSON or Markdown, select a few metrics, and set the range to one known day.
4. Preview, export, then open the saved file and compare it with Health Connect.
5. Widen the date range only after that matches.

See the fictional [sample CSV excerpt](/assets/samples/health-connect-summary-excerpt.csv), the [Health Connect export page](/health-connect-export/), the [Android guide](/docs/android/) and [Health Connect to Obsidian](/blog/export-health-connect-to-obsidian/). To compare apps, see [best Health Connect export apps](/blog/best-health-connect-export-apps/).

Limits: Health.md doesn't connect to your Oura account, import Oura's archive or produce Readiness or Sleep Scores. The output can include other apps' records, so it isn't an Oura-only file. The Google Play release includes a free first export; see the [Android guide](/docs/android/) for later access.

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Export Oura's Health Connect records: get Health.md on Google Play</a>

## Where do the files stay?

The local folder export needs no Health.md account and creates no Health.md server copy by default; files go to the folder you choose. Synced folders follow their own provider's rules. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available, and this folder workflow doesn't upload to it. See the [retention policy](/privacy-policy.html#retention) and [exporting health data without the cloud](/blog/export-health-data-without-the-cloud/).

## FAQ

**Does Oura send HRV to Health Connect?** Yes. Heart rate variability is on Oura's list of data exported to Health Connect.

**Do I need Health Connect for my Oura ring?** Only to share data between Oura and other Android apps. Oura's own app works without it.

**Does Oura work with Health Connect without a membership?** Gen2, yes. Gen3 or later needs an active membership. Oura's account download works either way.

**Why are my Oura calories different from Samsung Health or Google Health?** Oura counts active calories only, excluding BMR. Other apps combine active and basal calories, so totals can differ.

**Can I export Oura data to CSV on Android?** Yes, for records Oura wrote to Health Connect, with Health.md. It can't export Oura scores or the account download.

## Sources

Checked 2026-12-17.

- [Oura: Health Connect by Android Integration](https://support.ouraring.com/hc/en-us/articles/10786105824531-Health-Connect-by-Android-Integration)
- [Oura: Apple Health Integration](https://support.ouraring.com/hc/en-us/articles/360025438734-Apple-Health-Integration)
- [Oura: Export & Share Your Oura Data](https://support.ouraring.com/hc/en-us/articles/360025441594-Export-Share-Your-Oura-Data)
- [Google Android Help: Get started with Health Connect](https://support.google.com/android/answer/12201227)
- [Android Developers: read older data](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data)

Health.md publishes this page and makes one of the apps mentioned.
