---
title: "Apple Watch Vitals App: What It Shows, Why It's Empty, and How to Keep the History"
description: "What the Apple Watch Vitals app measures, why it can be blank, and how to export the heart rate, respiratory rate, wrist temperature, blood oxygen and sleep data behind it."
lead: "Vitals is a view over overnight measurements, not an export format. Here is what Apple says it does, how to fix an empty screen, and how to keep the underlying data as files."
date: "2026-12-11"
updated: "2026-12-11"
category: "Export guide"
related:
  - export-apple-health-respiratory-rate
  - export-apple-watch-wrist-temperature
  - export-apple-health-hrv
draft: false
verified: "2026-12-11"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - vitals
  - export
---

**The Vitals app on Apple Watch shows your overnight health metrics (heart rate, respiratory rate, blood oxygen, wrist temperature and sleep duration) and flags readings outside your typical range.** Apple says to "Wear your Apple Watch to sleep for 7 days to establish your typical range" and that readings outside it are outliers; if multiple metrics are outside it, you get a notification the next morning (Apple's [overnight and daytime vitals article](https://support.apple.com/120142), checked 2026-12-11). Apple says "Vitals app measurements are not intended for medical use." Vitals itself is a view: the underlying readings live in Apple Health and can be exported with Health's **Export All Health Data** or as daily files with Health.md.

## What does the Vitals app measure?

Apple's article says the app shows these overnight metrics: heart rate, respiratory rate, blood oxygen, wrist temperature and sleep duration. Apple's [Vitals guide](https://support.apple.com/guide/watch/apd15aa7ed96) lists the same set.

Apple also describes daytime vitals: "Daytime vitals are available only with Apple Watch Series 12 or Apple Watch Ultra 4," including resting heart rate and heart rate variability (HRV). On those two models, Apple says HRV replaces sleep duration in the overnight list. Check Apple's live pages for current model lists, since they change.

## What do I need for Vitals to work?

- **Sleep tracking set up**, including Sleep Focus. Apple's [sleep setup article](https://support.apple.com/en-us/108906) says "To receive sleep data, you must turn on Track Sleep with Apple Watch."
- **About 7 nights of wear** to establish your typical range.
- **A snug fit.** Apple says a loose watch may not capture accurate readings.
- **Blood oxygen caveat:** Apple says "Blood Oxygen data is not available in the Vitals app for LW/A or LS/A models" (part-number endings).

## How do I read Vitals?

On the watch, open **Vitals** and turn the Digital Crown for detail. On iPhone, open **Health**, tap the **Browse** tab, then **Vitals**, per Apple. Apple's pages word menus slightly differently by version and region, so follow your own iPhone. A reading outside your typical range is an outlier; Apple says several outliers trigger the next-morning notification with possible causes.

## Why is Vitals blank or missing a metric?

- **Fewer than 7 nights** of wear, so no typical range yet.
- **Sleep tracking or Sleep Focus is off**, or sleep was never set up.
- **The watch was not worn to sleep**, or fit loosely.
- **Blood oxygen is missing** on an LW/A or LS/A model (see above).
- **Old software.** Apple asks for current watchOS and iPhone software.

## Can I export Vitals data?

**You can export the underlying measurements, not the Vitals view.** Apple does not document an export of the typical range, outlier flags or Vitals notifications, and Health.md does not write them. The samples behind each metric are in Apple Health:

| Vitals metric | Health.md metric ID (category) | HealthKit identifier | In Apple's export.xml | Guide |
| --- | --- | --- | --- | --- |
| Heart rate | `heart_rate_avg`, `heart_rate_min`, `heart_rate_max` (Heart) | `HKQuantityTypeIdentifierHeartRate` | Yes, as Record type | [Heart rate](/blog/export-apple-health-heart-rate/) |
| Resting heart rate (daytime vitals) | `resting_heart_rate` (Heart) | `HKQuantityTypeIdentifierRestingHeartRate` | Yes | [Resting heart rate](/blog/export-apple-watch-resting-heart-rate/) |
| Respiratory rate | `respiratory_rate` (Respiratory) | `HKQuantityTypeIdentifierRespiratoryRate` | Yes | [Respiratory rate](/blog/export-apple-health-respiratory-rate/) |
| Blood oxygen | `blood_oxygen` (Respiratory) | `HKQuantityTypeIdentifierOxygenSaturation` | Yes | [Blood oxygen](/blog/export-apple-watch-blood-oxygen/) |
| Wrist temperature | `wrist_temperature` (Vitals) | `HKQuantityTypeIdentifierAppleSleepingWristTemperature` | Yes | [Wrist temperature](/blog/export-apple-watch-wrist-temperature/) |
| HRV | `hrv` (Heart) | `HKQuantityTypeIdentifierHeartRateVariabilitySDNN` | Yes | [HRV](/blog/export-apple-health-hrv/) |
| Sleep duration | `sleep_total` (Sleep) | `HKCategoryTypeIdentifierSleepAnalysis` | Yes, as Record type | [Sleep](/blog/export-apple-health-sleep-data/) |

Metric IDs, categories and identifiers come from Health.md's generated [metric catalog](/docs/reference/generated/core/metric-catalog/); the "In export.xml" column reflects that Health's full export holds the records of each type (see the [export.xml guide](/blog/apple-health-xml-export/)). Related: [breathing disturbances](/blog/export-apple-watch-breathing-disturbances/).

## Option A: Apple's Export All Health Data

1. Open **Health**, tap your picture or initials.
2. Choose **Export All Health Data** and save `export.zip`.
3. Open `export.xml` and search for the identifiers in the table. See [how to open export.xml](/blog/apple-health-xml-export/), or [Apple Health to CSV](/apple-health-to-csv/).

## Option B: Health.md daily files

In Health.md for iPhone, grant access to the metrics above, pick a folder, choose a completed day and choose CSV, JSON or Markdown. The site's fictional sample ([summary-day.csv](/docs/reference/generated/core/summary-day.csv)) has these Vitals rows (not real data):

```csv
Date,Category,Metric,Value,Unit
2026-03-15,Vitals,Respiratory Rate Avg,15.2,breaths/min
2026-03-15,Vitals,Respiratory Rate Min,11.8,breaths/min
2026-03-15,Vitals,Respiratory Rate Max,19.4,breaths/min
2026-03-15,Vitals,Blood Oxygen Avg,97.5,percent
2026-03-15,Vitals,Blood Oxygen Min,94.0,percent
2026-03-15,Vitals,Blood Oxygen Max,99.0,percent
```

See the [CSV row contracts](/docs/reference/generated/core/csv-row-contracts/). Daily values are roll-ups (average, minimum, maximum or latest per the catalog), so they will not exactly match the value Vitals shows for its overnight window. A listed key does not guarantee a value: a missing value means no qualifying data, not zero.

## Which day does an overnight reading land on?

Overnight metrics cross midnight, and Health.md's sleep summaries use a noon-to-noon window, so a night can appear in the earlier day's file. See [sleep date attribution](/docs/sleep-date-attribution/) and check a known night in your own files.

## How do I keep the files under my control?

Health.md writes daily files to a folder you choose on your iPhone, using the local folder export workflow. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

Keep your overnight metrics as daily files you can open anywhere.

## Common questions

### How do I get the Vitals app on my Apple Watch?

Apple's article says the Vitals app shows overnight metrics once Sleep tracking is set up and you wear the watch to sleep. Check Apple's pages for supported models and watchOS versions.

### What does Vitals do?

It shows overnight metrics against your typical range and flags outliers. Apple says it is not for medical use.

### Can Apple Watch check blood pressure?

Apple Watch can send hypertension notifications on supported models; see our [hypertension notifications guide](/blog/export-apple-watch-hypertension-notifications/).

### Can I export Vitals data?

The underlying measurements, yes (table above). Apple does not document an export of the typical range or outlier flags.

### Why don't the numbers match my export?

Vitals uses an overnight window; daily files use roll-ups over the day. Sleep-date attribution can also shift a night by a day.
