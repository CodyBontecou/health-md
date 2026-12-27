---
title: "Connect Oura to Apple Health: what syncs, what doesn't, and how to fix it"
description: "Connect Oura to Apple Health on iPhone: eligibility, menu path, what goes each way, missing HRV and scores, Apple Watch overlap, fixes, and daily files."
lead: "Yes, Oura syncs with Apple Health on iPhone for Gen2 rings and for Gen3 or later with an active membership. Here is the setup, what transfers, what doesn't, and how to fix a stalled sync."
date: "2026-12-15"
updated: "2026-12-15"
verified: "2026-12-15"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
category: "Workflow guide"
related:
  - export-oura-data
  - whoop-to-apple-health
  - export-apple-health-sleep-data
draft: false
tags:
  - oura
  - apple-health
  - iphone
---

**Does Oura sync with Apple Health? Yes, for Gen2 rings and for Gen3 or later with an active membership, on iPhone.** In the Oura app, tap the menu (upper left) → **Settings** → under **Data sharing** tap **Apple Health**, then turn on **Connect to Health** (and **Save Mindful Minutes to Health** if you want them). This is from Oura's [Apple Health Integration](https://support.ouraring.com/hc/en-us/articles/360025438734-Apple-Health-Integration) article, which Oura shows as last updated December 2, 2026 and which I checked on 2026-12-15. Readiness and sleep scores and HRV are not on Oura's list of data sent to Apple Health.

For Oura's own account download and PDF reports, see [download your Oura data as CSV](/blog/export-oura-data/); this page covers the Apple Health sync itself.

## How do I connect Oura to Apple Health?

1. Check eligibility: a Gen2 ring, or a Gen3 or later ring with an active membership. The integration is iOS only.
2. In the Oura app, tap the menu in the upper-left corner of the home screen, then **Settings**.
3. Under **Data sharing**, tap **Apple Health**.
4. Turn on **Connect to Health**, and **Save Mindful Minutes to Health** if you want mindful minutes saved.
5. To change what Oura may share later, open iPhone **Settings → Health → Data Access & Devices → Oura**. In the Health app you can also tap your profile picture, then **Privacy → Apps → Oura**.

Oura's article doesn't document how far back the first sync goes, so check your own history in the Health app rather than assuming a backfill.

## What does Oura send to Apple Health, and what does it read?

Per Oura's Apple Health Integration article, as of 2026-12-15:

| Direction | Data |
| --- | --- |
| Oura → Apple Health (written) | Active energy (excludes BMR), heart rate (one-minute intervals), height, mindful minutes, respiratory rate (average nighttime), sleep (duration, start and end times, stages), steps, weight, workouts (manually added, recorded through Activity Heart Rate, or added with Automatic Activity Detection) and workout routes |
| Apple Health → Oura (read) | Active energy, blood pressure, body fat percentage, cardio fitness, date of birth, heart rate, height, lean body mass, respiratory rate, resting energy, sex, sleep, weight, workouts and workout routes |
| Not listed by Oura as written | Readiness, Sleep and Activity scores; HRV; temperature trends |

A type Oura reads is not necessarily one it writes. Blood pressure, body fat percentage, cardio fitness and resting energy flow into Oura and are not on the list Oura sends out.

## Why isn't my Oura HRV or readiness score in Apple Health?

They are not listed by Oura as data it writes to Apple Health, as of 2026-12-15, so don't expect them there. Oura's separate [Health Connect by Android Integration](https://support.ouraring.com/hc/en-us/articles/10786105824531-Health-Connect-by-Android-Integration) article does list HRV as exported, so Android and iPhone differ.

For HRV that Apple Health does hold (for example from an Apple Watch), see [Export HRV data](/blog/export-apple-health-hrv/). Scores stay in Oura's own download and API: see [Export Oura data](/blog/export-oura-data/). The records Oura does write (sleep, heart rate, respiratory rate) can appear in Apple Health, but they are not Oura's scores.

## Does Oura count toward Apple's Activity rings?

Per Oura, workouts it exports count toward the Move and Exercise rings: Exercise increases by the workout's duration and Move by active calories. Steps don't fill the Stand ring, which Oura attributes to an Apple limitation. Oura counts only active calories, not basal metabolic rate, so calorie totals can differ from other apps. See [Export Activity rings](/blog/export-apple-watch-activity-rings/).

## Why isn't Oura syncing with Apple Health? (fix checklist)

Work through this in order, from Oura's article:

1. **Sync Oura first.** Apple Health updates appear after you finish an activity or workout and sync your Oura data.
2. **Open both apps at least once a day.** Imports can fail if both apps weren't opened before midnight.
3. **Turn on Background App Refresh** and **turn off Low Power Mode**.
4. **Update iOS.**
5. **Reset the integration:** in Oura, **Menu → Settings → Data Sharing → Apple Health**, turn every switch off, then on again. Restart the phone before importing again.
6. **Check dates:** the activity's "Date Added" should match the activity date. If calories look wrong, edit them in the app that tracked the activity.
7. **Last resort:** **Settings → Account → Back up all data**, wait for the backup to finish, then uninstall and reinstall Oura.

Height, weight, age and sex imported from Apple Health can't be edited in Oura unless you unlink.

## Can I use Oura and an Apple Watch together?

Yes, but both can write sleep, heart rate and workouts to Apple Health, so the same night or workout can appear twice. Apple Health lets you choose which source wins per category: in the Health app, open a category, go to **Data Sources & Access** and edit or reorder the sources, as described in [Apple's data source guide](https://support.apple.com/guide/iphone/iph5ede58c3d/ios). You can choose differently for sleep than for workouts. Don't add duplicate records by hand.

Step totals differ by source too; see [how overlapping step records work](/blog/export-apple-health-steps-data/). For a night that crosses midnight, see [sleep date examples](/docs/sleep-date-attribution/#sleep-date-examples).

Wearing something else? See [Connect WHOOP to Apple Health](/blog/whoop-to-apple-health/), [Connect Withings to Apple Health](/blog/withings-to-apple-health/), [Connect Garmin to Apple Health](/blog/garmin-to-apple-health/) and [Connect Fitbit to Apple Health](/blog/fitbit-to-apple-health/). Using Strava? See [Connect Strava to Apple Health](/blog/strava-to-apple-health/).

## What about Android: Oura and Health Connect?

Oura has a separate Health Connect integration with a different list of types, including HRV and distance as exported data. See our guide to [connecting Oura to Health Connect](/blog/oura-to-health-connect/) and Oura's [Health Connect article](https://support.ouraring.com/hc/en-us/articles/10786105824531-Health-Connect-by-Android-Integration) and [Export Oura data](/blog/export-oura-data/).

## How do I check that one day really arrived?

1. Open the **Health** app, then **Browse**, and choose a metric such as Sleep.
2. Open a completed day and tap **Data Sources**.
3. Confirm **Oura** appears.

## How do I save Oura's Apple Health data as daily files?

Do this only after the check above. Health.md reads Apple Health with its own permission (Oura's access doesn't grant it) and writes one CSV, JSON or Markdown file per day to a folder you choose.

1. Open Health.md and connect Apple Health.
2. Pick a destination folder.
3. Choose a few metrics, such as sleep, heart rate and steps.
4. Export **Yesterday**, preview it, and open the file.
5. Compare with the Health app, then widen the date range.

See the [iPhone first export](/docs/iphone-first-export/), [sleep export](/blog/export-apple-health-sleep-data/), [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/) and a fictional [sample day CSV](/docs/reference/generated/core/summary-day.csv).

Limits: Health.md doesn't import Oura's account download, doesn't call the Oura API and can't recreate Oura scores. The file covers every Apple Health source, not Oura only. Oura's own sync and download need no Health.md.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Save Oura's Apple Health records as daily files</a>

## Where do the files stay?

The local folder export needs no Health.md account, and files go only to the folder you choose. Oura, Apple and any synced-folder service keep their own data handling. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it. See the [retention policy](/privacy-policy.html#retention).

## FAQ

**Does Oura sync with Apple Health without a membership?** Gen2 rings, yes. Gen3 and later need an active membership.

**Does Oura send sleep stages to Apple Health?** Yes. Oura lists sleep duration, start and end times, and stages.

**Does Oura send HRV to Apple Health?** HRV is not listed by Oura as of 2026-12-15. It is listed for Health Connect on Android.

**Does Oura read Apple Watch workouts?** Oura lists workouts and workout routes among the data it reads from Apple Health.

**Why are my steps different?** Oura writes steps, but Apple Health may also hold steps from your iPhone, Apple Watch or other apps, and totals depend on the source. Compare the same date and source.

**Can I export Oura data from Apple Health as CSV?** Yes, with Health.md, for the records Oura wrote to Apple Health. It can't export Oura scores or the account download.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Save Oura's Apple Health records as daily files</a>
