---
title: "Apple Watch Sleep Score: Where to See It and What You Can Export"
description: "Where Apple Watch Sleep Score appears, what it is built from, why it may not show, and why Health.md exports the sleep records behind it as daily CSV, JSON or Markdown instead."
lead: "The Sleep Score is out of 100 and appears after you wake up. Here is where Apple says to find it, what it is made of, and how to keep the sleep records behind it."
date: "2026-12-06"
updated: "2026-12-06"
category: "Export guide"
related:
  - export-apple-health-sleep-data
  - why-sleep-is-in-yesterdays-note
  - export-apple-watch-breathing-disturbances
draft: false
verified: "2026-12-06"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - sleep
  - export
---

**Apple's Sleep Score is a rating from 0 to 100 that appears in the Sleep app on Apple Watch after you wake up, and in the Health app's Sleep section on iPhone.** Apple says it is "calculated based on estimates of sleep duration (50 points), bedtime consistency (30 points), and interruptions (20 points)." Health.md can't export the score itself, and this guide found no Sleep Score record in the export routes it checked. What you can keep are the sleep records behind it, one file per night: Total Sleep, Bedtime, Wake Time, Deep, REM, Core, Awake During Sleep and Time in Bed. Health.md does not calculate or reconstruct the score.

## Where to see your Sleep Score

- **Apple Watch:** open the **Sleep** app. Per Apple's [sleep score guide](https://support.apple.com/guide/watch/apded441a669/watchos), read on 2026-12-06, "Your sleep score appears after you wake up," and you tap the Info button to learn more about it.
- **iPhone:** Apple's [Sleep on iPhone article](https://support.apple.com/108906) says to open the Health app, tap the **Browse** tab, then tap **Sleep**. It says "Every morning after you wake up, you'll receive a Sleep Score rating from 0-100."

Requirements Apple lists on that article:

- You must turn on **Track Sleep with Apple Watch**.
- An iPhone and an Apple Watch with the latest version of iOS and watchOS.
- Charge the watch to at least 30% before bed, with Sleep Tracking on Apple Watch enabled.
- Wear the watch to sleep for at least 1 hour.
- Sleep is not available on watches set up with Apple Watch For Your Kids.

Apple's pages we read don't list supported watch models for Sleep Score, so this guide doesn't either. Check Apple's pages for your watch.

## What the score means

Apple's guide gives these bands: Very Low (0-40), Low (41-60), OK (61-80), High (81-95) and Very High (96+). MacRumors reported on [2025-11-04](https://www.macrumors.com/2025/11/04/watchos-26-2-updates-sleep-score-ranges/) that watchOS 26.2 and iOS 26.2 changed the labels and widened the ranges. That is dated context from news coverage, not a statement of how your own score was calculated. If you saw different band names earlier, that update is the reported reason.

The three components, in Apple's words:

- **Sleep duration (50 points):** estimates of how long you slept.
- **Bedtime consistency (30 points):** "considers when you fell asleep during the last 13 nights."
- **Interruptions (20 points):** "considers how often you wake up and how long you stay awake during your sleep."

This page does not say what your score means for your health or whether it is good for you.

## Sleep Score not showing

Using only what Apple's pages say, check these:

1. **Track Sleep with Apple Watch is off.** Apple says you must turn it on to receive sleep data.
2. **You didn't wear the watch to sleep long enough.** Apple says at least 1 hour.
3. **The watch wasn't charged.** Apple says charge it to at least 30% before bed.
4. **It's too early.** The score appears after you wake up.
5. **Your watch or software isn't current.** Apple says to use the latest iOS and watchOS. It also says Sleep isn't available on watches set up with Apple Watch For Your Kids.

## Can you export the Sleep Score?

Not with Health.md, and we found no route that exports it.

- **Export All Health Data (`export.xml`).** Apple's [Share your data in Health](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) article describes the export. Sleep in that archive is stored as `HKCategoryTypeIdentifierSleepAnalysis` records with a stage value such as Core, Deep, REM, Awake or In Bed, per Apple's [HKCategoryValueSleepAnalysis](https://developer.apple.com/documentation/healthkit/hkcategoryvaluesleepanalysis) documentation; see [the sleep export guide](/blog/export-apple-health-sleep-data/). A record with a stage value is not a score. We did not find a score field in these records.
- **Apps reading HealthKit.** Apple Developer Forums has a thread titled "Sleep Score API access" ([thread 800403](https://developer.apple.com/forums/thread/800403), [thread 799857](https://developer.apple.com/forums/thread/799857)). When we checked on 2026-12-06 those pages did not load for us, so we can't quote Apple's reply and don't. Secondary reports, such as [Terra's documentation](https://docs.tryterra.co/help-center/help-topics/data-api-sdk/provider-coverage-and-per-provider-data-availability/apple-sleep-score-not-exposed-by-healthkit), say HealthKit doesn't expose the score. Health.md's own metric list has no Sleep Score metric.
- **Score history.** Apple's pages we read describe where the current score appears. They don't document a score-history export, so this guide doesn't describe one.

Health.md can't export the score itself.

## Export the records behind the score

The table maps each score component, as Apple describes it, to the sleep data Health.md can export. It shows which records relate to the score. It isn't a formula, and Apple says its score comes from estimates.

| Score component | Health record | Health.md metric (Sleep group) |
| --- | --- | --- |
| Sleep duration | `HKCategoryTypeIdentifierSleepAnalysis` stage intervals | Total Sleep, plus Deep Sleep, REM Sleep and Core Sleep |
| Bedtime consistency | Sleep start and end times | Bedtime and Wake Time |
| Interruptions | Awake intervals during the night | Awake During Sleep |
| Extra context | In-bed interval | Time in Bed |

For one known night in Health.md on iPhone:

1. Open **Health Metrics**, expand **Sleep**, and enable the metrics above.
2. Choose **CSV**, **JSON** or **Markdown** as the format.
3. Pick a folder, then choose one completed day. Sleep uses a noon-to-noon window, so for Monday night choose Monday.
4. Tap **Preview** and check the date and metrics.
5. Tap **Export Data**, then open the file in Files and compare it with the night in the Health app.

The full walkthrough, with screenshots, is in [how to export sleep data from Apple Health](/blog/export-apple-health-sleep-data/). For spreadsheets, see [Apple Health to CSV](/apple-health-to-csv/), and for notes see [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/).

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

That button gets you the sleep records as daily files, not the score.

## Why your numbers won't match the score

- **Apple scores from estimates.** Apple says so, and its exact method isn't in the pages we read. Don't expect to rebuild it from a file.
- **Sleep crosses midnight.** A night belongs to the noon-to-noon day it started in. See [sleep-date examples](/docs/sleep-date-attribution/#sleep-date-examples) and [why sleep appears in yesterday's note](/blog/why-sleep-is-in-yesterdays-note/).
- **Several sources can record a night.** Check which one your file used.
- **A missing value means unknown, not zero.** Health.md leaves out values it doesn't have.

## Related overnight metrics

Apple Watch also records other overnight measurements. See [breathing disturbances](/blog/export-apple-watch-breathing-disturbances/), [respiratory rate](/blog/export-apple-health-respiratory-rate/) and [wrist temperature](/blog/export-apple-watch-wrist-temperature/). For Apple's raw archive, see [how to open export.xml](/blog/apple-health-xml-export/).

## Keep the files under your control

The local folder export writes to a folder you choose on your device. Synced folders follow their provider's rules. The separate opt-in, single-owner Health.md Cloud pilot keeps only API exports intentionally uploaded to it, has no public signup and isn't generally available. See the [Apple Health export overview](/apple-health-export/).

## Common questions

### What is a good Apple Watch sleep score?

Apple's bands are Very Low (0-40), Low (41-60), OK (61-80), High (81-95) and Very High (96+). Apple's guide doesn't say what is right for you.

### Where is the sleep score on my iPhone?

Per Apple, open Health, tap Browse, then Sleep.

### Why is my sleep score not showing?

See the checklist above: Track Sleep, wear time, charge, and waking up first.

### Can I export my Apple Watch sleep score?

Health.md can't export it, and we found no export that includes it. You can export the sleep records behind it.

### Does Health.md calculate a sleep score?

No.
