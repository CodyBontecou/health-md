---
title: "Apple Watch AFib History: What It Shows and How to Export It"
description: "What Apple Watch AFib History is, who can turn it on, why it shows 2% or less, how it differs from irregular rhythm notifications, and how to keep the data as files."
lead: "AFib History gives people already diagnosed with atrial fibrillation a weekly estimate on Apple Watch. Here is what it means, how to set it up, and how to keep a long-term file record."
date: "2026-12-10"
updated: "2026-12-10"
category: "Export guide"
related:
  - export-apple-watch-ecg
  - export-apple-watch-hypertension-notifications
  - export-apple-health-heart-rate
draft: false
verified: "2026-12-10"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - heart
  - export
---

**AFib History is for people who already have a physician diagnosis of atrial fibrillation (Apple says it is not intended for people under 22). It checks your heart rhythm periodically and gives a weekly percentage estimate of how much of the time your heart showed signs of AFib; the lowest value it shows is "2% or less", never 0%. You need to wear your Apple Watch at least 12 hours a day for 5 days a week, and it does not alert you while you are in AFib (Apple pages checked 2026-12-10).** For export, Health's Export All Health Data (`export.zip`) holds everything. Health.md can write the AFib burden value to daily CSV, JSON or Markdown files, and irregular rhythm notification events to its Apple-only source archive with Lossless Health Records on.

## What is AFib History, and what isn't it?

Per [Apple's support page](https://support.apple.com/en-us/108375):

- It gives a **weekly estimate**, shown as a percentage. After enough readings you get a weekly alert on your Watch every Monday with the previous week's estimate.
- The Watch checks **periodically**, so it may miss some irregular rhythms.
- It **does not notify you** while you are experiencing AFib.
- Apple says not to change medication without talking to your doctor. Talk to your clinician about what your numbers mean; this page gives no medical advice.

## How does it differ from irregular rhythm notifications and ECG?

| | AFib History | Irregular rhythm notifications | ECG app |
| --- | --- | --- | --- |
| Who it's for | People with a physician diagnosis of AFib | Not stated on the Apple page checked | Not covered here; see the [ECG guide](/blog/export-apple-watch-ecg/) |
| What you see | Weekly percentage estimate, "2% or less" at the lowest | A notification (region-dependent; watchOS 5.1.2 or later) | A saved recording you can view in Health |
| Where | Health > Browse > Heart > AFib History | Heart rate notification settings | Health, as ECG recordings |
| Alerts during an episode | No | That is their purpose, to occasionally check for an irregular rhythm | No (a recording you take) |

Apple's AFib History page says irregular rhythm notifications are **turned off automatically** when you set up AFib History. Sources: [AFib History](https://support.apple.com/en-us/108375) and [Monitor your heart rate with Apple Watch](https://support.apple.com/en-us/120277). Neither is a diagnosis tool in Health.md's files: exports are copies of what Apple saved.

## What do I need, and how do I turn it on?

Apple lists:

- A physician diagnosis of AFib, and age 22 or older.
- An iPhone and Apple Watch paired, on the latest iOS and watchOS (Apple gives no version numbers on that page; check it).
- **Heart Rate** and **Wrist Detection** turned on on the Watch.
- Availability in your country or region: see [Apple's feature availability page](https://www.apple.com/watchos/feature-availability/).

Setup, on iPhone: open **Health**, tap **Browse** > **Heart** > **AFib History** > **Set Up** > **Get Started**, enter your date of birth, answer Yes to the diagnosis question, review the information, and tap **Done**.

Apple's page also describes optional Life Factors (Exercise Minutes, Sleep, Weight, Alcohol Consumption and Mindful Minutes) you can log to see alongside your history.

## Where do I see it?

In **Health** > **Browse** > **Heart** > **AFib History**; add it to Favorites to see it on the Summary tab. Apple says Highlights, showing when your heart most often shows signs of AFib, appear after six weeks of wear. In AFib History, **Options** > **Export PDF** lets you share a PDF, save it to Files or AirDrop it.

## Why is my AFib History blank or not updating?

Apple lists these causes:

- Not enough readings yet; you need consistent wear (12 hours a day, 5 days a week).
- Low Power Mode, which turns off background heart measurements.
- A secondary iPhone not paired to your Watch, which delays estimates.
- The setup or Heart Rate / Wrist Detection requirements above not being met.

## How do I export AFib History?

**Apple's route.** In Health, tap your profile picture and choose **Export All Health Data** to get `export.zip`. This page doesn't claim how AFib History records appear inside `export.xml`, so check your own file. For one share-ready document, use the PDF above.

**Health.md, daily value.** The generated [metric catalog](/docs/reference/generated/core/metric-catalog/) lists `afib_burden` ("AFib Burden", HealthKit `HKQuantityTypeIdentifierAtrialFibrillationBurden`) in the Heart category, unit `%`. It is on in the daily summary: frontmatter key `afib_burden_percent`, the daily value is the **most recent** sample of the day, and roll-ups average. In CSV it is a row like `Heart,AFib Burden,…,%`. Because AFib History is a weekly estimate, a value only appears in the daily file for the day the sample is dated, so **most days have no value**. A missing value means no record, not 0%. Health.md doesn't recreate Apple's weekly chart.

**Health.md, notification events.** `irregular_heart_rhythm_event` (HKCategoryTypeIdentifierIrregularHeartRhythmEvent) is **source archive only**: it's written when **Lossless Health Records** is on, the Apple-only Data Detail level (see [Export settings](/docs/export/)). A listed type doesn't guarantee a record. Types are named in Apple's developer docs for [atrialFibrillationBurden](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier) and [irregularHeartRhythmEvent](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier).

Steps:

1. Grant Health.md read access to your Health data.
2. Pick an export folder.
3. Choose CSV, JSON or Markdown (and Lossless Health Records for events).
4. Export one completed week first, and check the dates and values before a wide range.

## How do I keep a long-term log in a spreadsheet or Obsidian?

Export the date range, then filter **Category = Heart** and **Metric = AFib Burden** and chart the weekly values. We haven't verified how the stored number relates to Apple's "2% or less" display text, so compare a few of your own values against the Health app before relying on a chart. For notes, see [exporting to Obsidian](/blog/export-apple-health-data-to-obsidian/), [CSV export](/apple-health-to-csv/), and related guides on [heart rate](/blog/export-apple-health-heart-rate/), [resting heart rate](/blog/export-apple-watch-resting-heart-rate/), [hypertension notifications](/blog/export-apple-watch-hypertension-notifications/) and [ECG](/blog/export-apple-watch-ecg/).

Want AFib History as a file you control?

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Keep AFib History as a file</a>

## Is it private?

Files go to a folder you choose, using the local folder export workflow; see [export without the cloud](/blog/export-health-data-without-the-cloud/). The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it.

## FAQ

### Is "2% or less" good?
Apple says AFib History never shows 0% and displays "2% or less" as the lowest value. What it means for you is a question for your clinician.

### Does AFib History notify me?
It sends a weekly estimate on Mondays after enough readings, but does not notify you when you are experiencing AFib.

### Can I turn it on without a diagnosis?
Apple requires a physician diagnosis of AFib and asks you to confirm it during setup.

### Can I export AFib History to CSV?
Health.md writes the AFib burden value to daily CSV, JSON or Markdown; Apple's own export is `export.zip` plus a PDF from AFib History.

### Does it work on Android?
No. It's an Apple Watch feature, and Health.md doesn't read it from Android.
