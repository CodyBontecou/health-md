---
title: "Apple Watch Training Load: Where to Find It and How to Export the Effort Ratings Behind It"
description: "What Apple Watch Training Load is, where to see it, and why you can't export the chart itself. How to export the per-workout effort scores with export.zip or Health.md."
lead: "Training Load compares your last 7 days of workouts with the previous 28. Here is where Apple says to find it, what it is built from, and how to keep the effort ratings behind it as files."
date: "2026-12-09"
updated: "2026-12-09"
category: "Export guide"
related:
  - export-apple-health-workouts
  - export-apple-watch-heart-rate-zones
  - export-apple-watch-resting-heart-rate
draft: false
verified: "2026-12-09"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - workouts
  - export
---

**Apple says Training Load compares the intensity and duration of your workouts over the last 7 days with your workouts from the previous 28 days, and classifies it from well below to well above. You find it in the Activity app on Apple Watch (the Workload button) or in the Fitness app on iPhone. Apple doesn't export the Training Load chart as a value; what you can export is the per-workout effort scores it is built from, using Apple's `export.zip` or Health.md's Apple-only source archive.** Health.md does not export or reconstruct the Training Load classification.

## What does Training Load measure?

Apple's [Track your training load on Apple Watch](https://support.apple.com/guide/watch/apde4c07a6cf) page says training load compares the intensity and duration of your workouts over the last 7 days to your workouts from the previous 28 days, and classifies your current training load on a scale from well below to well above. Apple's page ties the calculation to each workout's effort rating. Apple doesn't publish the algorithm, and this page doesn't interpret your result or give training advice.

## Where do I see Training Load?

Per Apple's guide, on Apple Watch:

1. Open the **Activity** app.
2. Tap the **Workload** button, then turn the **Digital Crown** to view the last 7 days.
3. Tap your training load below the graph, then tap a workout to see its details.

Apple also describes a Filter button for filtering by workout type. On iPhone it appears in the **Fitness** app. Menus vary by watchOS and iOS version, so follow your own screens.

## What is an effort rating, estimated or your own?

Apple's Watch User Guide describes an effort rating for a workout: after a cardio workout Apple Watch shows an estimated rating, and you can change it. Apple's guide says you can turn the Digital Crown after ending a workout and tap Done, tap **Effort** in the workout summary on the watch, or edit it in the Fitness app on iPhone (Sessions, pick a workout, Effort). Apple's training load page points to "Rate your effort" for editing a workout's effort. Which workout types get an estimate is set by Apple; check the guide for your watchOS version.

## Why is Training Load blank or wrong?

Apple's training load page doesn't list reasons for a missing or unexpected result, so we don't guess at any. Check the Apple page for your watchOS version.

## What is stored in Apple Health?

HealthKit has two quantity types for effort, both iOS 18 or later:

- `HKQuantityTypeIdentifierWorkoutEffortScore`: the rating you give ([Apple Developer](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/workouteffortscore)).
- `HKQuantityTypeIdentifierEstimatedWorkoutEffortScore`: Apple's estimate ([Apple Developer](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/estimatedworkouteffortscore)).

They link to workouts through HealthKit's workout effort relationship ([HKWorkoutEffortRelationshipQueryDescriptor](https://developer.apple.com/documentation/healthkit/hkworkouteffortrelationshipquerydescriptor)). The Apple developer pages checked list no Training Load data type, and Health.md's metric catalog has none, so the chart itself can't be exported.

## Export option A: Apple's export.zip

1. Open **Health**, tap your picture or initials, then choose **Export All Health Data**. ([Apple's steps](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios))
2. Save `export.zip`, which contains `export.xml`.
3. Look in the data for the two identifiers above.

This page doesn't show the XML attribute layout, because we haven't checked it against a real export. The export is a whole-history archive. See [how to open and convert export.xml](/blog/apple-health-xml-export/).

## Export option B: Health.md

Health.md's generated [metric catalog](/docs/reference/generated/core/metric-catalog/) lists two rows in the Activity category, both **Source archive only**, needing the iOS 18 HealthKit types:

| Metric ID | Type | Unit | HealthKit identifier |
| --- | --- | --- | --- |
| `workout_effort_score` | quantity | `appleEffortScore` | `HKQuantityTypeIdentifierWorkoutEffortScore` |
| `estimated_workout_effort_score` | quantity | `appleEffortScore` | `HKQuantityTypeIdentifierEstimatedWorkoutEffortScore` |

"Source archive only" means they are not daily-summary CSV fields and have no frontmatter key. They come in Health.md's **Lossless Health Records** archive, an Apple-only data detail level. The [data detail settings](/docs/format/) explain how it is written, and the [canonical HealthKit records reference](/docs/reference/canonical-healthkit-records/) describes the archive. In the source, Health.md's canonical workout capture queries HealthKit's workout effort relationships and links each effort sample to its workout. A listed type doesn't guarantee a record: a workout only has a score if Apple Health holds one.

For the rest of your workout fields, see the [workouts export guide](/blog/export-apple-health-workouts/).

## Is this the same as Physical Effort?

No. The daily `physical_effort` field (kcal/hr/kg, `HKQuantityTypeIdentifierPhysicalEffort`) is a different metric from the per-workout effort score. VO2 max and Cardio Recovery have their own guides: [VO2 max](/blog/export-apple-watch-vo2-max/) and [resting heart rate and Cardio Recovery](/blog/export-apple-watch-resting-heart-rate/).

## Can I rebuild a rough 7-vs-28-day view myself?

Optionally. With effort scores, workout dates and durations in a spreadsheet, you can chart your own rolling 7-day and 28-day totals. This is **not** Apple's Training Load algorithm, which Apple doesn't publish, and the numbers won't match Apple's.

## Common questions

### Can I export Training Load?

No chart value is exported. You can export the effort scores behind it, as above.

### Where is my effort rating stored?

In Apple Health as `HKQuantityTypeIdentifierWorkoutEffortScore` (yours) and `HKQuantityTypeIdentifierEstimatedWorkoutEffortScore` (Apple's estimate), on iOS 18 or later.

### Why does my workout have no effort score?

Apple's pages we read don't explain this, so we don't guess. A source-archive record exists only if Apple Health holds one.

### Does Training Load need an Apple Watch?

Apple's training load page is in the Apple Watch User Guide and describes the Activity app on the watch. We found no statement about other routes.

## Keep your effort ratings as files

For the per-workout heart rate side, see [Apple Watch heart rate zones and time in zone](/blog/export-apple-watch-heart-rate-zones/).

If you want effort ratings as files alongside the rest of your workouts, Health.md writes your Apple Health data to a folder you choose, using the local folder export workflow. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>
