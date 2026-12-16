---
title: "Connect Strava to Apple Health: both directions, what syncs, and fixes"
description: "Turn on Send to Health in Strava, or let Strava upload Apple Watch workouts from Apple Health. What syncs each way, why it stops, and how to fix it."
lead: "Strava and Apple Health connect in two separate directions, each with its own setting and limits. Here is the menu path, what syncs, a fix list, and how to save the workouts as daily files."
date: "2026-12-16"
updated: "2026-12-16"
verified: "2026-12-16"
verified_by: "Claude (agent)"
verified_method: traced
platform: both
category: "Workflow guide"
related:
  - export-strava-data
  - export-apple-health-workouts
  - garmin-to-apple-health
draft: false
tags:
  - strava
  - apple-health
  - health-connect
  - workouts
---

**How do I connect Strava to Apple Health? In the Strava app, tap the settings icon on the You tab, go to Manage Apps and Devices → Health, tap the plus icon, allow the categories on the Health Access page, then turn on Send to Health.** That sends Strava activities *to* Apple Health. Strava reading Apple Watch workouts *from* Apple Health (Automatic Uploads) is a separate setting with its own limits. I checked Strava's [Apple Health and Strava](https://support.strava.com/en-us/articles/15402024-apple-health-and-strava) article on 2026-12-16; if Strava changes its menus, trust Strava over this page.

Using Garmin? See [Connect Garmin to Apple Health](/blog/garmin-to-apple-health/). Logging food in MyFitnessPal? See [Connect MyFitnessPal to Apple Health](/blog/myfitnesspal-to-apple-health/). Strava's own downloads (archive, GPX, TCX, CSV) are covered in [Export Strava data](/blog/export-strava-data/).

## Strava and Apple Health: which direction is which?

| Direction | Setting | What it moves | Key limit (per Strava) |
| --- | --- | --- | --- |
| Strava → Apple Health | **Send to Health** | Route information, activity type, distance, time and calories | Routes from activities recorded with other companies' apps, such as Garmin or Zwift, don't sync to Apple Health |
| Apple Health → Strava | **Automatic Uploads** (or **Import** per activity) | Activities recorded in the native Apple Workout app | Only the past 30 days; activities from other companies' apps that were uploaded to Apple Health won't sync |

Both settings are under **Settings → Manage Apps and Devices → Health** in Strava. Turning on one does not turn on the other.

**Duplicates.** If a watch brand syncs to Strava and also writes to Apple Health, the same workout can show up in more than one place. Strava's article doesn't say that either app removes duplicates, so don't rely on it. To check, open the workout in the Health app and look at its source. Strava's own advice for an activity that shows as imported but is missing is to look for the same date and time in your activity history, delete the existing one and import again.

## What does Strava sync to Apple Health, and what doesn't it?

| Item | What Strava documents |
| --- | --- |
| Activity type, time, distance, calories | Sent to Apple Health with Send to Health |
| Route | Sent for Strava activities; not synced for activities recorded in another company's app (Garmin, Zwift) |
| Heart rate | Not stated in the article. Open the workout's details in Apple Health to see what arrived |
| Earlier history | No backfill is documented, so none is promised here |
| Activity rings | Not stated in the article |

To review or change permissions, open the Health app and go to **Sources → Strava**, or on the iPhone go to **Settings → Apps → Health → Data Access & Devices → Strava**.

## Why isn't Strava syncing with Apple Health? (fix list, in order)

1. **Check Send to Health is on** under Manage Apps and Devices → Health, and that Health shows as connected. Strava's article describes connecting with the plus icon; confirm what your screen shows after connecting.
2. **Check the iPhone permissions.** Settings → Apps → Health → Data Access & Devices → Strava. Write access covers Strava → Health; read access covers the reverse.
3. **Use Strava's documented fix.** For activities not syncing to Apple Health, Strava says to force close the Apple Health app, then open Strava and pull down on your You feed to trigger a refresh.
4. **Did the activity come from Garmin, Zwift or a similar app?** Strava documents that its route won't appear in Apple Health. Whether the rest syncs isn't documented, so check the workout in Health.
5. **Apple Watch workouts not reaching Strava?** Check that Automatic Uploads is on (or tap **Import** next to the activity), that the workout is within the past 30 days, and that it was recorded in Apple's Workout app rather than another company's app. If it doesn't appear for import, tap **Connect with Health** in the Health settings and recheck the Data Access permissions. Strava also has separate articles for the Strava Apple Watch app and Apple Fitness+.
6. **Update Strava and iOS.** General advice, not from Strava's article.
7. **Last step only:** disconnect the Health connection and connect again. Forum advice to delete the app repeatedly is not a documented fix.

## How do I sync Health Connect with Strava on Android?

Per Strava's [Health Connect and Strava](https://support.strava.com/en-us/articles/15401554-health-connect-and-strava) article (checked 2026-12-16): in the Strava Android app open **You**, tap the gear, go to **Manage Apps and Devices → Health Connect** and follow the prompts. Strava sends time, distance and calories from GPS-based activities and receives weight. On Android 13 or older, install the Health Connect app first. If an activity doesn't sync, open Health Connect, select Strava, make sure permissions are set to Allow, then close and reopen Strava or refresh your home feed. For more Android detail, see [Export Strava data](/blog/export-strava-data/).

## How do I save Strava workouts as daily files with Health.md?

Once a workout appears in Apple Health (or Health Connect), Health.md can save it with your other health data as daily CSV, JSON or Markdown files in a folder you choose.

1. Open Health.md and grant read access to Workouts.
2. Pick a destination folder.
3. Export one day you know has a Strava workout.
4. Open the file and compare it with the activity.

See [Export Apple Health workouts](/blog/export-apple-health-workouts/) for how workouts appear in the files, and [Health Connect export](/health-connect-export/) for Android.

Limits: Health.md does not connect to your Strava account, does not import Strava's archive and does not create GPX, FIT or TCX files. It reads only what the health store holds, so a workout that never reached Apple Health or Health Connect can't be exported. For those files, use [Strava's own downloads](/blog/export-strava-data/).

Want your Strava workouts saved as daily CSV, JSON or Markdown files next to the rest of your health data? Get Health.md for [iPhone](https://apps.apple.com/us/app/health-md/id6757763969) or [Android](https://play.google.com/store/apps/details?id=com.healthmd.android).

## Is exporting activity data private?

Activity files can contain exact times and locations, so treat them like any personal record. The local folder export needs no Health.md account and creates no Health.md server copy by default; files go to the folder you choose, and any synced-folder service you use keeps its own handling. The Health.md Cloud pilot is separate, opt-in and single-owner, has no public signup and is not generally available; the folder workflow doesn't use it. See [exporting health data without the cloud](/blog/export-health-data-without-the-cloud/) and [troubleshooting](/docs/troubleshooting/).

## FAQ

**How do I force Strava to sync with Apple Health?** Per Strava: force close the Apple Health app, open Strava and pull down on your You feed.

**Does Apple Health sync to Strava?** Yes, for activities recorded in the Apple Workout app in the past 30 days, with Automatic Uploads on or by tapping Import. Activities other companies' apps uploaded to Apple Health won't sync.

**Why aren't my Strava workouts syncing from my Apple Watch?** Check Automatic Uploads, the 30-day window, the recording app, and the Data Access permissions (fix 5 above).

**Why isn't my Strava activity syncing with Health Connect?** Open Health Connect, select Strava, set permissions to Allow, then reopen Strava or refresh the feed.

**Can I use both Strava and Apple Fitness?** Strava has a separate "Apple Fitness+ and Strava" help article; this page doesn't cover it.
