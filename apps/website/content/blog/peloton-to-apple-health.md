---
title: "Connect Peloton to Apple Health: menu path, what syncs, fixes, export"
description: "Connect Peloton to Apple Health from the Peloton app, fix workouts that don't sync or duplicate with Apple Watch, and download your workout history."
lead: "Peloton and Apple Health connect from inside the Peloton app. Here is the menu path, the Apple Watch duplicate check, a fix list, Peloton's CSV download, and how to save the workouts as daily files."
date: "2026-12-17"
updated: "2026-12-17"
verified: "2026-12-17"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
category: "Workflow guide"
related:
  - export-apple-health-workouts
  - strava-to-apple-health
  - garmin-to-apple-health
draft: false
tags:
  - peloton
  - apple-health
  - workouts
  - apple-watch
---

**How do I connect Peloton to Apple Health? In the Peloton app on your iPhone, open the Profile tab, tap Apple Health, then Connect to Apple Health, and allow the categories you want in the Health permission sheet.** Peloton's Apple Watch set-up article uses a different route (More → Apple Watch → Set Up → Connect to Health App), and the menus vary by app version. I checked Peloton's pages on 2026-12-17; if Peloton changes its menus, trust Peloton over this page.

Health.md does not connect to a Peloton account, read the Peloton API or import Peloton's CSV. It exports what Apple Health holds, so it picks up Peloton workouts only after they are in Apple Health.

## Which job do you need?

| Job | Where | Result |
| --- | --- | --- |
| Connect Peloton to Apple Health | Peloton app → Apple Health (or More → Apple Watch → Set Up) | Workouts and related data in Apple Health |
| Download every workout as a CSV | Peloton website → Profile → Workouts → Download Workouts | One spreadsheet file from Peloton |
| Daily files of Peloton workouts next to the rest of your health data | Apple Health → Health.md | One CSV, JSON or Markdown file per day |

Using Strava or Garmin instead? See [Connect Strava to Apple Health](/blog/strava-to-apple-health/) and [Connect Garmin to Apple Health](/blog/garmin-to-apple-health/).

## How do I connect Peloton to Apple Health?

Per Peloton's [Apple Health support article](https://support.onepeloton.com/s/article/360022843811-Apple-Health) (checked 2026-12-17):

1. Update the Peloton app.
2. Open the **Profile** tab, tap **Apple Health**, then **Connect to Apple Health**. Some app versions and regional articles instead show **More → Health App → Connect to Health App**.
3. In the Health sheet, choose **Turn All Categories On**, or pick specific categories, then tap **Allow**.
4. Open the Peloton app again so it can sync.

Peloton's [Apple Watch Integration](https://www.onepeloton.com/blog/apple-watch-integration) page gives the Watch route: in the phone app go to **More → Apple Watch → Set Up → Connect to Health App**, tap **Turn on All** in Health, return to Peloton and press **Done**, then open Peloton on the Watch and allow notifications.

To switch single categories on or off later, open the Health app, tap your profile picture (on iOS 27.3 or later with Apple Intelligence: **Browse → Profile**), tap **Apps** under **Privacy**, choose Peloton and turn categories on or off. Peloton's Apple Health screen also has an option to open the Health app. This is Apple's [Manage Health data](https://support.apple.com/en-us/108779) path, checked 2026-12-17.

## What does Peloton send to Apple Health, and what does it read?

Peloton's article describes two permission directions:

| Direction | Setting in Health | What Peloton says |
| --- | --- | --- |
| Peloton → Apple Health | **Allow Peloton to Write** | Exports your Peloton activities to Apple Health; turn all categories off to stop |
| Apple Health → Peloton | Read access | Workouts from Apple Health are brought into your Peloton history after connecting and opening the app, and count toward streaks and activity goals |

Peloton's Apple Watch page says the Watch tracks heart rate during a class, which Peloton uses for your Strive Score.

Reports, not Peloton documentation: MacRumors (13 Feb 2024) reported Peloton dropping GymKit support, and Pelobuddy reported in February 2025 on extra workout metrics reaching Apple Health. Some users report that cycling distance, cadence or power don't appear. This page can't confirm any of that. To check what arrived, open the Health app → **Browse → Activity → Workouts**, open a workout and look at its source and details.

## Peloton and Apple Watch: why two workouts, or no heart rate?

If both the Peloton Apple Watch app and the Apple Workout app record the same class, you can end up with two workouts. Peloton's pages we checked don't say either app removes duplicates, so check yourself: in Health, open each workout in **Browse → Activity → Workouts** and read its **Source**. Start the class from the Peloton prompt on the Watch rather than starting a separate Workout app session. That is a check, not a documented fix.

Per Peloton, the Watch sends a notification when you start a class on the Guide, Bike, Bike+, Tread or App; tapping it starts tracking, or you can open Peloton on the Watch and connect manually. If heart rate is missing, confirm the Watch set-up above was completed and notifications are allowed.

## Why isn't Peloton syncing to Apple Health? Fix list

1. **Permissions.** Health app → profile picture → Apps → Peloton (see above): make sure the categories are on, including Allow Peloton to Write.
2. **App version.** Update the Peloton app, as Peloton's article does before connecting.
3. **Account.** Check you are signed in to the Peloton account that did the workout.
4. **Reconnect.** Open Peloton → Apple Health and connect again; then reopen the app so it syncs.
5. **Older workouts.** Peloton doesn't say whether past workouts sync to Apple Health after you connect, so don't assume they do.
6. **Background.** Whether the iPhone being locked or Background App Refresh matters isn't documented by Peloton; check Settings → General → Background App Refresh as a test only.

## How do I download my Peloton workout history?

Per Peloton's [workout history download article](https://support.onepeloton.com/s/article/Peloton-Membership-How-to-Download-Your-Workout-History-and-Data), you do this on the website, not on the Bike, Tread, Row or in the app:

1. Log in to your Peloton member profile on the website.
2. Open the **Workouts** tab.
3. Click **Download Workouts** in the top right corner.

The result is a CSV that opens in Excel or another spreadsheet. As far as we could confirm, it includes workout details such as minutes, mileage, total output and calories. This page doesn't list every column; open your own file. Strava has a Peloton sync; see Strava's "Peloton and Strava" help article.

## How do I save Peloton workouts as daily files with Health.md?

Once Peloton workouts are in Apple Health, Health.md writes one CSV, JSON or Markdown file per day to a folder you choose, including workouts, active energy and heart rate next to your other health data.

1. Open Health.md and grant read access to Workouts, Active Energy and Heart Rate.
2. Pick a destination folder.
3. Export one completed day that has a Peloton workout.
4. Open the file and check the workout is there.

See [Export Apple Health workouts](/blog/export-apple-health-workouts/), [Export heart rate data](/blog/export-apple-health-heart-rate/) and [Apple Health export](/apple-health-export/).

Get Health.md on the [App Store](https://apps.apple.com/us/app/health-md/id6757763969). Export one completed day first and check that your Peloton workout is in the file.

## Is exporting Peloton data private?

The local folder export workflow needs no Health.md account; files go only to the folder you choose. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available. Peloton's own handling of your data is under Peloton's policy.

## FAQ

**Does Peloton work with Health Connect on Android?** Peloton's Android support pages we checked don't mention Health Connect. See the [Health Connect export](/health-connect-export/) page for what Health.md does on Android.

**Can I import Peloton's CSV into Apple Health?** Apple Health has no native CSV import, and this page doesn't recommend third-party importers.

**Do Strive Score or output show up in Apple Health?** Peloton's pages we checked don't say so; check a workout's details in Health.

**Can Peloton export to Strava?** Strava has a "Peloton and Strava" help article; follow it.

**How do I get my Peloton bike history?** Use the website Download Workouts steps above.
