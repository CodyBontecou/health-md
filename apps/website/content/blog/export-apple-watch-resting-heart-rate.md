---
title: "Apple Watch Resting Heart Rate, Walking Average and Cardio Recovery: Where to See and Export Them"
description: "Where to find Resting Heart Rate, Walking Heart Rate Average and Cardio Recovery on Apple Watch and iPhone, why they can be missing, and how to export the history as CSV, JSON or Markdown."
lead: "Apple Watch records three daily heart numbers besides live heart rate. Here is where each one is, why one can be missing, and how to get the history out as files."
date: "2026-12-06"
updated: "2026-12-06"
category: "Workflow guide"
related:
  - export-apple-health-heart-rate
  - export-apple-health-hrv
  - export-apple-watch-vo2-max
draft: false
verified: "2026-12-06"
verified_by: "Claude (agent)"
verified_method: mixed
platform: apple
tags:
  - apple-health
  - apple-watch
  - heart-rate
  - export
---

**On Apple Watch, open the Heart Rate app to see resting, walking and post-workout heart rate. On iPhone, look under Health → Browse → Heart for Resting Heart Rate, Walking Heart Rate Average and Cardio Recovery.** Apple's [heart rate support page](https://support.apple.com/en-us/120277) says you can view your resting, walking, workout and post-workout heart rate in the Heart Rate app. To get the history as files, use Apple's free **Export All Health Data**, or Health.md, which writes one CSV, JSON or Markdown file per day containing the latest value of each of these three numbers recorded that day.

## The three numbers at a glance

| Number in Health | What it is | HealthKit type it is stored as |
|---|---|---|
| Resting Heart Rate | Apple's resting heart rate value | `HKQuantityTypeIdentifierRestingHeartRate` |
| Walking Heart Rate Average | Apple's walking heart rate average | `HKQuantityTypeIdentifierWalkingHeartRateAverage` |
| Cardio Recovery | The one-minute heart rate recovery value (bpm) | `HKQuantityTypeIdentifierHeartRateRecoveryOneMinute` |

Cardio Recovery is stored under a "one minute" identifier, which is why Health.md's own files call it **Heart Rate Recovery**. Apple's developer pages for these types ([resting](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/restingheartrate), [walking average](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/walkingheartrateaverage), [one-minute recovery](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/heartraterecoveryoneminute)) list the identifiers. This guide does not state exactly when the watch records each one, because the Apple pages checked for it do not spell out the schedule or the qualifying workouts, and guessing would mislead you.

## Resting heart rate

Resting heart rate is a daily value in the Health app, and Apple Watch also shows it in the Heart Rate app. Two practical points:

- **Look at your own trend.** A single day moves with sleep, illness, caffeine, stress and training. Your own baseline over weeks says more than one reading.
- **Reference range.** The American Heart Association says [a normal resting heart rate is between 60 and 100 beats per minute](https://www.heart.org/en/health-topics/high-blood-pressure/the-facts-about-high-blood-pressure/all-about-heart-rate-pulse), measured seated or reclined, relaxed and feeling well. This is general information, not medical advice. Ask a clinician about a number that worries you. This page gives no age charts.

Apple's heart rate page also covers how the watch's sensor takes readings and its limits, so read it if a value looks wrong.

## Walking heart rate average

Walking Heart Rate Average is its own value in Health, separate from resting rate. Apple lists it in the Heart Rate app next to resting and post-workout heart rate. Do not compare it to the day's average heart rate: Health.md exports it as `Walking Heart Rate Average` and the day's overall average as `Average Heart Rate`, two different rows.

A day with no walking value simply has no row. In Health.md, a missing value is omitted, not written as zero.

## Cardio Recovery

Cardio Recovery is how much your heart rate falls after exercise, stored by HealthKit as the one-minute recovery type. Apple's pages checked for this guide do not state which workout types produce it or how long after the workout it is measured, so this guide does not either. If yours is missing, these general checks are within your control:

- Make sure the watch is worn snugly and that Heart Rate is allowed in the Watch app's privacy settings, since all three numbers rely on the watch's heart rate sensor.
- Start the workout from the Workout app and end it on the watch, not by removing the watch.
- Check Health → Browse → Heart → Cardio Recovery to see whether the value exists there at all. Health.md can only export what is in Health.
- Do not expect a value after every workout. A day without one is normal and shows as no row.

There is no "good Cardio Recovery" number here: no primary source we could verify gives one, and interpretation belongs with a clinician.

## Get the history out: Apple's route first

1. Open **Health**, tap your picture or initials, then choose **Export All Health Data**, as described in Apple's [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).
2. Save the resulting `export.zip`. Inside is `export.xml`.
3. Look for `Record` rows whose `type` is one of the three identifiers in the table above.

To inspect individual samples without exporting, open the metric in Health and tap **Show All Data**. To turn the archive into rows, see [how to open export.xml](/blog/apple-health-xml-export/).

## Daily files with Health.md

Health.md for iPhone requests read access to all three types. For each day it reads the **most recent** sample of each one. A daily file therefore holds **the latest value recorded that day, not an average and not every sample**. If you need every reading, the native archive has them.

- **CSV:** rows `Resting Heart Rate`, `Walking Heart Rate Average` and `Heart Rate Recovery`, all in bpm.
- **JSON:** `restingHeartRate`, `walkingHeartRateAverage` and `heartRateRecovery`.
- **Markdown:** bullets `Resting HR`, `Walking HR Average` and `Heart Rate Recovery`, as whole numbers in bpm. Frontmatter keys are `resting_heart_rate`, `walking_heart_rate` and `heart_rate_recovery`.

Here is a **fictional** excerpt copied from Health.md's generated sample day (not a real person's data):

```csv
2026-03-15,Heart,Resting Heart Rate,58.0,bpm
2026-03-15,Heart,Walking Heart Rate Average,105.0,bpm
2026-03-15,Heart,Heart Rate Recovery,24,bpm
```

Download the full [fictional sample CSV](/docs/reference/generated/core/summary-day.csv). To chart a trend, filter `Category = Heart` and one `Metric`, then plot Date against Value. Keep the three metrics on separate series. The walkthroughs are [Apple Health to Excel](/blog/apple-health-to-excel/) and [Apple Health to Google Sheets](/blog/apple-health-to-google-sheets/), and the row format is in [Apple Health to CSV](/apple-health-to-csv/).

Want these three numbers as daily files, one per day, with no XML parsing? Health.md for iPhone writes them to a folder you choose.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## Related guides

- [Exporting heart rate](/blog/export-apple-health-heart-rate/) for averages, minimums, maximums and readings.
- [Exporting HRV](/blog/export-apple-health-hrv/), a different measure in milliseconds.
- [Apple Watch VO2 max](/blog/export-apple-watch-vo2-max/), another fitness signal.
- [Workouts](/blog/export-apple-health-workouts/), the sessions around these values.

## Where the files go

Health.md writes files to a folder you choose on your device, using the local folder export workflow. Synced folders and anything you share follow their own providers' rules. The separate Health.md Cloud pilot is opt-in, single-owner and not generally available, and folder exports are not uploaded to it.

## Common questions

### Does Apple Watch measure resting heart rate automatically?

Apple says the Heart Rate app shows your resting heart rate, and Health stores it as a daily value. Apple's pages checked here do not say how the value is calculated, so check [Apple's page](https://support.apple.com/en-us/120277) for details.

### Why is my Cardio Recovery not showing?

Not every workout produces one, and Apple's pages checked here do not list the conditions. Confirm the value is missing in Health → Browse → Heart → Cardio Recovery. If it is not in Health, it cannot be exported.

### What is walking heart rate average?

A separate daily heart value Apple shows next to resting heart rate. Health.md exports it as `Walking Heart Rate Average` in bpm, the latest value recorded that day.

### Can I export resting heart rate to Excel or CSV?

Yes. Export daily CSV files with Health.md and open them in Excel, or convert Apple's `export.xml`. See [Apple Health to Excel](/blog/apple-health-to-excel/).
