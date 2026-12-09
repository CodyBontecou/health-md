---
title: "Apple Watch VO2 Max (Cardio Fitness): Why It Isn't Updating and How to Export It"
description: "Where Apple Watch VO2 max (Cardio Fitness) lives, which workouts Apple counts, why it may not update, and how to export the history as CSV, JSON or Markdown."
lead: "Apple calls VO2 max on Apple Watch Cardio Fitness. Here is where to find it, what Apple says it needs, why days can pass without a new value, and how to keep the history as a file."
date: "2026-11-25"
updated: "2026-11-25"
category: "Export guide"
related:
  - export-apple-health-workouts
  - export-apple-health-heart-rate
  - export-apple-watch-training-load
draft: false
verified: "2026-11-25"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - vo2-max
  - export
---

**Cardio Fitness is Apple Watch's estimate of your VO2 max, and Apple only records it from outdoor workouts.** Per Apple, the estimate comes from **Outdoor Walk, Outdoor Run or Hiking** workouts started in the Workout app, on Apple Watch Series 3 or later. Indoor workouts, including ones that use gym equipment, do not count. To see it, open **Health → Browse → Heart → Cardio Fitness**. To keep the history as a file, use Apple's free **Export All Health Data**, or Health.md, which writes daily CSV, JSON or Markdown files that mark each day's value as measured that day or carried forward from an earlier estimate.

## What Cardio Fitness measures

Apple's support article, [Track your cardio fitness levels](https://support.apple.com/en-us/108790), describes Cardio Fitness as an estimate of your VO2 max, the maximum amount of oxygen your body can use during exercise, made from heart rate and motion sensor data. Apple lists these details:

- Apple Watch supports a VO2 max range of 14 to 65 mL/kg/min.
- Classifications are available to users 20 years or older.
- The estimate also uses your age, sex, weight, height and any medications that may affect your heart rate.
- Certain conditions or medications that limit heart rate might cause an overestimate of your VO2 max.

This page gives no "good VO2 max" table. The Health app compares you with people of your age and sex, and a clinician is the right person to interpret the number.

## Why your VO2 max isn't updating or is blank

These points all come from Apple's article above:

- **Only some workouts count.** Outdoor Walk, Outdoor Run and Hiking in the Workout app. Apple says indoor workouts, including ones that require gym equipment, do not count toward the estimate. A treadmill run is indoors.
- **The watch must be supported.** Apple Watch Series 3 or later.
- **The first estimate takes time.** Apple says you need at least 24 hours of wear, then several qualifying workouts and passive measurements, before you get an initial estimate.
- **Your details feed the estimate.** Apple lists age, sex, weight and height (set in Health Details). Keeping them current is part of Apple's input list, not a guaranteed fix for a stuck value.
- **Earlier estimates can be revised.** Apple says that if Health detects earlier estimates could be more accurate, you can tap **Update** under **Update Your Data** in Cardio Fitness, and a notification then shows how the estimates changed.

It is also normal for days to pass without a new value. Health.md's carried-forward flag (below) shows exactly that: the same estimate repeated until a newer one is recorded. Apple's article does not give a refresh schedule, so this page does not either, and it does not repeat forum fixes such as re-pairing or erasing the watch, which Apple does not document for this.

## See the trend in the Health app

On iPhone, open **Health**, tap **Browse**, then **Heart**, then **Cardio Fitness**. On iPad, open the sidebar first. Apple says you are notified when your cardio fitness is low for your age and sex, and again if it stays low. Check your own screen for the chart ranges your iOS version offers. For the other Apple Watch fitness trend built from your workouts, see [Training Load and its effort ratings](/blog/export-apple-watch-training-load/).

## Export the history: Apple's own route first

1. Open **Health → Summary**, tap your picture or initials, then choose **Export All Health Data**. Apple documents this in its [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).
2. Save or send the resulting `export.zip`. Inside is `export.xml`.
3. Look for records of type `HKQuantityTypeIdentifierVO2Max` (Apple's [HealthKit identifier](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/vo2max), in mL/min·kg).

This route is free and complete, but it is one big archive of every record. See [how to open export.xml](/blog/apple-health-xml-export/) and [Apple Health to Excel](/blog/apple-health-to-excel/) for turning it into rows.

## Daily values with Health.md

Health.md for iPhone writes the latest VO2 max estimate recorded up to the end of each day. The value is Apple's, passed through unchanged. If the estimate began before the start of that day, the day is marked **carried forward**, and its **age** is the time from the sample's start to the start of the exported day (0 for a value measured that day). Each value comes with:

- **CSV rows:** `Cardio Fitness (VO2 Max)` (mL/kg/min), `VO2 Max Source Start`, `VO2 Max Source End`, `VO2 Max Source UUID`, `VO2 Max Carried Forward` (boolean) and `VO2 Max Age` (seconds).
- **JSON fields:** `activity.vo2Max`, `vo2MaxSourceStartDate`, `vo2MaxSourceEndDate`, `vo2MaxSourceUUID`, `vo2MaxCarriedForward` and `vo2MaxAgeSeconds`.
- **Markdown:** a line `Cardio Fitness (VO2 Max): 42.5 mL/kg/min` with a "Source measurement: … (carried forward)" or "(measured in this day)" sub-bullet.

Here is a **fictional** CSV excerpt, copied from Health.md's generated sample day (not a real person's data). It shows a 42.5 estimate taken the day before, so it is carried forward with an age of 86,400 seconds:

```csv
Date,Category,Metric,Value,Unit,Timestamp
2026-03-15,Activity,Cardio Fitness (VO2 Max),42.5,mL/kg/min,2026-03-14T00:00:00.000000000Z
2026-03-15,Activity,VO2 Max Source UUID,00000000-0000-0000-0000-000000000700,uuid,2026-03-14T00:00:00.000000000Z
2026-03-15,Activity,VO2 Max Source Start,2026-03-14T00:00:00.000000000Z,datetime,2026-03-14T00:00:00.000000000Z
2026-03-15,Activity,VO2 Max Source End,2026-03-14T00:01:00.000000000Z,datetime,2026-03-14T00:00:00.000000000Z
2026-03-15,Activity,VO2 Max Carried Forward,true,boolean,2026-03-14T00:00:00.000000000Z
2026-03-15,Activity,VO2 Max Age,86400,seconds,2026-03-14T00:00:00.000000000Z
```

You can download the full [fictional sample CSV](/docs/reference/generated/core/summary-day.csv), and see every field in the [metric catalog](/docs/reference/generated/core/metric-catalog/).

**Charting tip:** to plot real measurements only, filter rows where `VO2 Max Carried Forward` is `false`, or keep one row per `VO2 Max Source UUID`. Otherwise one estimate repeated across many days looks like a flat trend. The metric is enabled by default. A day before your first estimate has no row, which means no value, not zero.

Want to see which days had a real VO2 max reading and which repeated an older one? Health.md for iPhone writes it to CSV, JSON or Markdown in a folder you choose.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## Use the history

- **Spreadsheet:** follow the [Excel walkthrough](/blog/apple-health-to-excel/) and filter `Metric = Cardio Fitness (VO2 Max)`. See [Apple Health to CSV](/apple-health-to-csv/) for the row format.
- **Notes:** write the values into daily notes with [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/).
- **With workouts:** the outdoor sessions behind each estimate export with [Apple Health workouts](/blog/export-apple-health-workouts/).
- **Related heart signals:** Cardio Recovery is another fitness signal; see [resting heart rate, walking average and Cardio Recovery](/blog/export-apple-watch-resting-heart-rate/).
- **With heart rate:** see [exporting heart rate](/blog/export-apple-health-heart-rate/).

## Where the files go

Health.md writes files to a folder you choose on your device, using the local folder export workflow. Synced folders and anything you share follow their own providers' rules. The separate Health.md Cloud pilot is opt-in, single-owner and not generally available, and folder exports are not uploaded to it.

## Common questions

### Where is VO2 max on Apple Watch or iPhone?

In the Health app on iPhone: **Browse → Heart → Cardio Fitness**. Apple calls it Cardio Fitness.

### Why hasn't my VO2 max updated?

Apple only estimates it from Outdoor Walk, Outdoor Run and Hiking workouts on Apple Watch Series 3 or later, and the first estimate needs at least 24 hours of wear plus several qualifying workouts and passive measurements. Apple also describes an **Update** option in Cardio Fitness. Days without a new value are normal, and Health.md marks them as carried forward.

### Which workouts count?

Outdoor Walk, Outdoor Run and Hiking, started in the Workout app.

### Does an indoor run or treadmill count?

No. Apple says indoor workouts, including ones that require gym equipment, do not count toward the estimate.

### Can I export VO2 max to Excel?

Yes. Export daily CSV files with Health.md and open them in Excel, or convert Apple's `export.xml`. See [Apple Health to Excel](/blog/apple-health-to-excel/).
