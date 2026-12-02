---
title: "Export Apple Watch Running Power and Running Form Metrics"
description: "Where Apple Watch running power, stride length, ground contact time, vertical oscillation and running speed live in Apple Health, why one may be blank, and how to export them as a file."
lead: "Apple Watch records running power and running form metrics during Outdoor Run workouts. Here is where to see them, how they map to export.xml record types, and two ways to get them out as a file."
date: "2026-12-02"
updated: "2026-12-02"
category: "Export guide"
related:
  - export-apple-health-workouts
  - export-apple-watch-vo2-max
  - apple-health-xml-export
draft: false
verified: "2026-12-02"
verified_by: "Claude (agent)"
verified_method: mixed
platform: apple
tags:
  - apple-health
  - apple-watch
  - running
  - export
---

**Apple Watch measures running power, stride length, ground contact time and vertical oscillation during an Outdoor Run workout, and Apple Health stores each as its own quantity type, alongside running speed.** Health has no per-metric export button. You can use Apple's **Export All Health Data**, which gives one `export.xml` for everything, or Health.md, which writes a daily CSV, JSON or Markdown file per day. This page does not coach and does not say what values are good; it only shows where the numbers are and how to get them out.

## Which watches and workouts

Apple's Watch User Guide page [Workout views and running metrics on Apple Watch](https://support.apple.com/guide/watch/apd1f24d4d35/watchos) (read 2026-12-02) says Apple Watch "can help measure and display elements of your running form", and that it "can also help measure your running power during an Outdoor Run workout". It defines:

- **Vertical oscillation:** how much your torso moves vertically with each step, in centimeters (cm).
- **Ground contact time:** how long your foot is in contact with the ground, in milliseconds (ms).
- **Stride length:** the distance covered per running step, in meters (m).
- **Running power:** the output of the work you do when you run, in watts.

That page names no watch models, so this page does not either. Check Apple's page and your watch's specifications for the current list. [Run with Apple Watch](https://support.apple.com/guide/watch/apd73a43493f/watchos) describes starting an **Outdoor Run** in the Workout app.

## Where to see them

- **On the watch:** Apple says the form metrics appear in the Outdoor Run workout views (stride length, cadence, ground contact time and vertical oscillation in the Metrics 2 view), and power has its own view with current power. You can change which metrics each view shows; see Apple's page above.
- **On iPhone:** Apple says completed workouts can be viewed in the Fitness app. The samples are saved to Apple Health, so you can also search the Health app by metric name (for example Running Power). Menu names and categories vary with your iOS version, so check your own screen.

## Why a metric is blank

Apple's page ties running power to an **Outdoor Run** workout, so a different workout type, or a run started without the Workout app, may not have it. Apple does not document further causes on that page, so this page does not guess at them. A metric with no samples is exported as no value, not zero.

## Metric, unit and export.xml type

Health.md's metric definitions (`apps/apple/HealthMd/Shared/Models/HealthMetrics.swift`) use these HealthKit identifiers, which are also the `type` attribute on records in `export.xml`:

| Metric | Unit in Health.md | HealthKit identifier / `export.xml` type |
| --- | --- | --- |
| Running Power | W | `HKQuantityTypeIdentifierRunningPower` |
| Running Stride Length | m | `HKQuantityTypeIdentifierRunningStrideLength` |
| Running Ground Contact Time | ms | `HKQuantityTypeIdentifierRunningGroundContactTime` |
| Running Vertical Oscillation | cm | `HKQuantityTypeIdentifierRunningVerticalOscillation` |
| Running Speed | m/s in CSV | `HKQuantityTypeIdentifierRunningSpeed` |

The units match the ones Apple gives for form metrics and power above. Look the identifiers up in Apple's [HealthKit documentation](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier). The unit attribute inside `export.xml` records is whatever Health wrote; read it from the file instead of assuming.

## Route A: Export All Health Data

1. Open **Health → Summary**, tap your picture or initials, then choose **Export All Health Data**. Apple documents this in its [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).
2. Save or send `export.zip`; inside is `export.xml`.
3. Search it for `HKQuantityTypeIdentifierRunningPower` (or one of the other identifiers above) to filter the records.

It is free and complete, but it is one archive of every record. See [how to open export.xml](/blog/apple-health-xml-export/), [finding workout distance in export.xml](/blog/apple-health-export-xml-workout-distance/) and [Apple Health to Excel](/blog/apple-health-to-excel/).

## Route B: Health.md daily files

Health.md for iPhone writes, per day, the average of each metric over that day's samples (running speed, stride length, ground contact time, vertical oscillation and running power are all average-aggregated and enabled by default). The CSV rows are in the Mobility category:

```csv
Date,Category,Metric,Value,Unit,Timestamp
2026-03-15,Mobility,Running Speed,3.40,m/s
2026-03-15,Mobility,Running Stride Length,1.15,m
2026-03-15,Mobility,Running Ground Contact Time,245,ms
2026-03-15,Mobility,Running Vertical Oscillation,8.4,cm
2026-03-15,Mobility,Running Power,278,W
```

Those rows come from Health.md's fictional sample day, not a real person's data. A day with no samples has no row. JSON uses fields such as `runningPowerW` and `runningStrideLengthM` in the mobility section.

For a running workout, Health.md also writes per-workout averages in the Workouts category: **Running Avg Ground Contact** (ms), **Running Avg Stride Length** (m), **Running Avg Vertical Oscillation** (cm) and **Running Avg Power** (W). Health.md queries these over the workout's own time window for workouts whose activity type is running. See the [CSV row contracts](/docs/reference/generated/core/csv-row-contracts/) and the [fictional sample CSV](/docs/reference/generated/core/summary-day.csv).

Files go to a CSV, JSON or Markdown folder you choose, for example an Obsidian vault.

Get every run's running power and form metrics as daily files in your own folder.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## Comparing with other tools

Values come from Apple Watch and may not match other devices or apps, which can calculate these metrics differently. Don't treat the numbers as interchangeable. For workouts in general, see [exporting Apple Health workouts](/blog/export-apple-health-workouts/); the outdoor runs here also feed [VO2 max](/blog/export-apple-watch-vo2-max/).

## Where the files go

Health.md writes files to a folder you choose on your device, using the local folder export workflow. Synced folders and anything you share follow their own providers' rules. The separate Health.md Cloud pilot is opt-in, single-owner and not generally available, and folder exports are not uploaded to it.

## Common questions

### Can I export one run?

With Health.md, the per-workout running averages appear in the file for the day the workout happened, so you can read one run's averages there. With Apple's export, filter `export.xml` records by their start and end times. Apple's Health app has no per-run export button that this page can document.

### Does iPhone alone record running power?

Apple's guide describes these as Apple Watch measurements, and its page names no iPhone-only source. This page does not claim iPhone alone records running power.

### Can I open it in Excel?

Yes. Export daily CSV files and follow [Apple Health to Excel](/blog/apple-health-to-excel/), filtering the `Metric` column.
