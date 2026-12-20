---
title: "Connect Cronometer to Apple Health: what syncs, double counting, and fixes"
description: "Connect Cronometer to Apple Health on iPhone: the menu path, what syncs in each direction, why calories burned count twice, sync fixes, Health Connect on Android, and daily files."
lead: "Yes, Cronometer syncs with Apple Health. Here is the setup path, the import and export lists, the double-counted calories fix, and a checklist for a stalled sync."
date: "2026-12-20"
updated: "2026-12-20"
verified: "2026-12-20"
verified_by: "Claude (agent)"
verified_method: traced
platform: both
category: "Workflow guide"
related:
  - export-cronometer-data
  - export-myfitnesspal-data
  - withings-to-apple-health
draft: false
tags:
  - cronometer
  - apple-health
  - nutrition
  - health-connect
---

**Yes, Cronometer syncs with Apple Health. In the Cronometer mobile app (not the website), open More → Connect Apps & Devices → Apple Health → Connect Apple Health, then allow categories in Apple's permission sheet. Data flows both ways, and each direction has its own permissions.**

Want a file of your diary instead of a sync? Cronometer's own CSV is covered in the [Cronometer export guide](/blog/export-cronometer-data/). Logging in another app? See [MyFitnessPal](/blog/export-myfitnesspal-data/) or [Lose It!](/blog/export-lose-it-data/).

## How do I connect Cronometer to Apple Health on iPhone?

The path below comes from Cronometer's [Device Integration: Apple Health](https://cronometer.com/blog/apple-health/) article (March 7, 2024) and its [Apple Health & Apple Watch support page](https://support.cronometer.com/hc/en-us/articles/360020734212-Apple-Health-Apple-Watch). Menu labels can change, so if yours differ, follow the labels in the app.

1. Open the Cronometer **mobile app**. The connection is not set up from the website.
2. Tap **More → Connect Apps & Devices → Apple Health**.
3. Tap **Connect Apple Health**.
4. In Apple's Health permission sheet, allow the categories you want. Allowing categories to be read lets Cronometer import; allowing them to be written lets Cronometer export. They are separate switches.
5. Open the Health app and check **Sharing → Apps → Cronometer** (or the data source on a nutrient's page) to confirm what you allowed.

Cronometer's support page describes a **Backfill** control. It brings Apple Health data **into** Cronometer. It does not send your old Cronometer diary out to Apple Health, and this page promises no history window for either direction.

## What syncs between Cronometer and Apple Health?

Cronometer's March 7, 2024 article lists these types. The list is from 2024 and Cronometer may have changed it since.

| Apple Health → Cronometer (import) | Cronometer → Apple Health (export) |
| --- | --- |
| General activity | General activity |
| Exercise | 13 nutrients (Cronometer doesn't name them) |
| Height | Blood glucose |
| Sleep duration | Body fat |
| Sleep stage | Body temperature |
| Sleep score | Blood pressure |
| Recovery score | Dietary cholesterol |
| Heart rate | Height |
| Body temperature | |
| Body fat | |
| Blood pressure | |
| Blood glucose | |
| Weight | |
| Waist circumference | |

Don't treat the table as proof of what your phone holds. In the Health app, open **Browse → Nutrition**, choose a nutrient, then open **Data Sources & Access** to see whether Cronometer writes it and which apps may. Apple's [Health data sources and access](https://support.apple.com/guide/iphone/iph5ede58c3d/ios) documentation covers this screen.

## Why are my calories burned counted twice?

This is the most common complaint in Cronometer's forums and on Reddit. The cause: Apple's **Active Energy** already includes the calories from workouts. If Cronometer also imports workouts, those calories are counted twice.

Fixes, in this order:

1. **Import calories burned from one source only.** If two apps or devices write energy to Apple Health, pick one for Cronometer. A second wearable, such as an Oura ring, that also writes Active Energy can add a duplicate.
2. **Turn off Cronometer's Workouts read permission** in the Health app so Cronometer reads only Active Energy.
3. **Use the in-app option to import workouts and active energy as a single entry,** if your version shows it.
4. **If general activity is imported,** set Cronometer's activity level so it doesn't count baseline activity again.

Items 2 to 4 come from Cronometer forum threads ([Apple calorie duplication](https://forums.cronometer.com/discussion/3366/apple-calorie-duplication), [Double counting](https://forums.cronometer.com/discussion/3980/double-counting), [a follow-up comment](https://forums.cronometer.com/discussion/comment/16590)), which are user reports, not official Cronometer documentation. Users also report the problem returning after app updates, so recheck your settings after updating.

## Why does my sleep or weight look wrong?

Cronometer's 2024 article says to turn on **Import Sleep** if sleep isn't arriving. If another app writes bad sleep data into Apple Health, set that app's Health permissions to read-only so it can't write. Then check which source supplies the value in the Health app. The same approach applies to weight and other imports: find the source in **Data Sources & Access**, then decide which app should write.

## Why isn't Cronometer syncing with Apple Health?

Work through these in order, based on Cronometer's Apple Health and device troubleshooting pages and Apple's Health permission documentation:

1. **Reconnect.** In **More → Connect Apps & Devices → Apple Health**, turn all categories off, then back on.
2. **Check permissions in both directions** in the Health app: what Cronometer may read and what it may write.
3. **Open Cronometer** so it gets a chance to sync. Don't expect it to run constantly in the background.
4. **Check for an app update** in the App Store.
5. **Check the source order** in the Health app. Apple uses the source ranking to decide which app's value wins when several write the same type.

To force a sync, reconnecting and opening Cronometer are the supported steps. No official "sync now" button is documented here.

## What about Cronometer on Android and Health Connect?

Cronometer's [Health Connect article](https://support.cronometer.com/hc/en-us/articles/22731903751316-Health-Connect) says to open **More → Connect Apps & Devices → Health Connect → Sync with Health Connect**. Its outgoing list includes **Food** and **Water** plus supported biometrics. To reset, stop **Sync with Health Connect** and then reconnect. See the [Health.md Android guide](/docs/android/) and [Health Connect export](/health-connect-export/) for reading those records.

## How do I keep Cronometer nutrition in daily files with Health.md?

Health.md reads records that are already in Apple Health or Health Connect. It does not connect to Cronometer and does not import Cronometer's CSV. If a nutrient reached the Health app, you can export it:

1. Give Health.md read access to the Nutrition metrics you checked above.
2. Export one completed day to a folder you choose.
3. Open the file and compare it with the Health app.

A daily row looks like this. It comes from the [fictional sample CSV](/docs/reference/generated/core/summary-day.csv) and is synthetic, not Cronometer data:

```csv
Date,Category,Metric,Value,Unit,Timestamp
2026-03-15,Nutrition,Protein,120.0,g
```

Daily totals can't rebuild foods, meals or recipes; for those, use Cronometer's native CSV. Setup is in the [iPhone walkthrough](/docs/iphone-first-export/); more reading: [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/) and [Apple Health to Excel](/blog/apple-health-to-excel/).

Want Cronometer's nutrition next to your sleep, workouts and weight in daily Markdown, CSV or JSON files? Get Health.md for [iPhone](https://apps.apple.com/us/app/health-md/id6757763969) or [Android](https://play.google.com/store/apps/details?id=com.healthmd.android).

## Where does the data go?

The local folder export writes files only to the folder you choose, with no Health.md account needed. Cronometer, Apple and any synced-folder service keep their own data handling. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available; the folder workflow doesn't use it. See [exporting health data without the cloud](/blog/export-health-data-without-the-cloud/).

## FAQ

**Can I link Cronometer to Apple Health?** Yes. In the mobile app: More → Connect Apps & Devices → Apple Health → Connect Apple Health.

**Why isn't my Cronometer syncing with Apple Health?** Reconnect, check permissions both ways, open the app, update it and check the source order. See the checklist above.

**Why are my apps not syncing to Apple Health?** Usually a permission is off for that direction, or the app hasn't been opened. Check the app's entry under Sharing in the Health app.

**How do I force Apple Health to sync?** Open the app that writes the data, and reconnect it if needed. Apple documents no manual sync button.

**Does Cronometer send every nutrient to Apple Health?** No. Per the 2024 post, 13 nutrients plus the listed types. Check your own Health app.
