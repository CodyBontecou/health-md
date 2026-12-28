---
title: "Apple Watch Breathing Disturbances: Where to See Them and How to Export Them"
description: "Where Breathing Disturbances and Sleep Apnea Notifications appear in the Health app, why the chart can be empty, and how to keep the history as a file with export.zip or Health.md."
lead: "Apple Watch records breathing disturbances while you sleep. Here is where Apple says to find them, why the chart may be empty, and two ways to keep the history as a file."
date: "2026-12-04"
updated: "2026-12-04"
category: "Export guide"
related:
  - export-apple-health-respiratory-rate
  - export-apple-health-sleep-data
  - export-apple-watch-sleep-score
draft: false
verified: "2026-12-04"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - vitals
  - export
---

**Apple Watch uses its accelerometer to record breathing disturbances while you sleep. You see them in Health > Respiratory > Breathing Disturbances. To keep the history as a file, use Health's Export All Health Data (`export.zip` containing `export.xml`), or use Health.md, which captures these records in its Apple-only source archive.** This is not a diagnosis, and this page does not interpret your numbers.

## What Apple Watch measures

Apple's [sleep apnea notifications article](https://support.apple.com/120031) says the watch "uses the accelerometer to look for breathing disturbances while you sleep." Each night is classified as Elevated or Not Elevated, and a notification depends on a 30-day evaluation period showing consistently elevated disturbances.

Apple says the feature is intended for people 18 or older who have not been diagnosed with sleep apnea, and that you need **Track Sleep with Apple Watch** turned on. Apple also says you must wear the watch to sleep for a minimum of 10 nights over a 30-day period. The [Apple Watch User Guide](https://support.apple.com/guide/watch/apd4e7713562/watchos) adds that the feature isn't available in all countries or regions.

Which watch models and software versions are supported changes over time, so check the list on [Apple's page](https://support.apple.com/120031) rather than a third-party list. Apple also publishes a [validation document](https://www.apple.com/health/pdf/sleep-apnea/Sleep_Apnea_Notifications_on_Apple_Watch_September_2024.pdf) for the feature.

Apple states: "The Sleep Apnea Notifications Feature is not intended to diagnose, treat, or aid in the management of sleep apnea."

## How to turn it on

Per Apple's Watch User Guide:

1. Open the **Health** app on your iPhone.
2. Tap your picture or initials in the top right.
3. Tap **Health Checklist**, then tap **Set Up** under **Sleep Apnea Notifications**.
4. Follow the onscreen instructions.

Apple's support article words a second route (Browse > Respiratory > Sleep Apnea Notifications > Set Up). Menus can differ by software version and region, so follow your own iPhone.

## Where to see it

Open **Health**, tap **Browse** (called Search in some versions), tap **Respiratory**, then tap **Breathing Disturbances**. Apple's support article says you can view the past month, 6 months or year. Regional Apple pages may word the menus differently.

## Why it's blank or grey

Reasons Apple states:

- **Sleep tracking is off.** Track Sleep with Apple Watch must be on.
- **The watch wasn't worn to sleep.** Apple says a minimum of 10 nights over 30 days.
- **Setup isn't done.** Sleep Apnea Notifications is set up from the Health Checklist.
- **Age or region.** The feature is for people 18 or older and isn't available in all countries or regions.

Apple doesn't list other causes on the pages we read, so we don't guess at any.

## Export option A: Apple's export.zip

1. Open **Health**, tap your picture or initials, then choose **Export All Health Data**. ([Apple's steps](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios))
2. Save the resulting `export.zip`, which contains `export.xml`.
3. Look in the data for the HealthKit identifiers `HKQuantityTypeIdentifierAppleSleepingBreathingDisturbances` ([Apple Developer](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/applesleepingbreathingdisturbances)) and `HKCategoryTypeIdentifierSleepApneaEvent` ([Apple Developer](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier/sleepapneaevent)).

This page doesn't show the exact XML attribute layout, because we haven't checked it against a real export. The export is a whole-history archive with no per-metric option. See [how to open and convert export.xml](/blog/apple-health-xml-export/).

## Export option B: Health.md

Health.md's generated [metric catalog](/docs/reference/generated/core/metric-catalog/) lists two relevant rows, both in the Respiratory category, both marked **Source archive only**, and both needing the iOS 18 HealthKit types:

| Metric ID | Type | Unit | HealthKit identifier |
| --- | --- | --- | --- |
| `sleeping_breathing_disturbances` | quantity | count | `HKQuantityTypeIdentifierAppleSleepingBreathingDisturbances` |
| `sleep_apnea_event` | category | unitless | `HKCategoryTypeIdentifierSleepApneaEvent` |

"Source archive only" means they are not daily-summary CSV fields and have no frontmatter key. They come in Health.md's **Lossless Health Records** archive, an Apple-only data detail level. The [data detail settings](/docs/format/) explain how it is written, and the [canonical HealthKit records reference](/docs/reference/canonical-healthkit-records/) describes the archive. As with the [cycle tracking guide](/blog/export-apple-health-cycle-tracking/), a listed type doesn't guarantee a record: a night only appears if Apple Health has data for it.

Files are written to a folder you choose, using the local folder export workflow. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it.

For related nightly metrics, see the [respiratory rate guide](/blog/export-apple-health-respiratory-rate/), the [sleep data guide](/blog/export-apple-health-sleep-data/) and the [blood oxygen guide](/blog/export-apple-watch-blood-oxygen/). The [Apple Health export overview](/apple-health-export/) covers the basics.

Another archive-only Apple Watch alert is covered in the [hypertension notifications guide](/blog/export-apple-watch-hypertension-notifications/).

## Sharing with a clinician

Apple says that if you get a notification, you can share a detailed report with your provider: scroll down and tap **Export PDF**. Apple's Watch guide says the notification includes a PDF to bring to your healthcare provider. For other Health data as a PDF, see [exporting Apple Health data as a PDF](/blog/export-apple-health-data-pdf/).

## Common questions

### Can I export just this metric?

Not with Apple's Export All Health Data, which exports everything. With Health.md you choose the data detail level and metrics for the export; these two are archive-only types.

### Does it work on iPhone alone?

Apple's pages describe the measurement as made by Apple Watch worn to sleep, with Track Sleep with Apple Watch on. We found no iPhone-only route on those pages.

### Does it work on older watches?

Check the supported-models list on [Apple's support page](https://support.apple.com/120031).

### What does an elevated night mean?

Apple classes each night as Elevated or Not Elevated and says the feature is not intended to diagnose. For what your nights mean, see Apple's pages and ask a clinician.

For the score Apple builds from the same nights, see the [Sleep Score guide](/blog/export-apple-watch-sleep-score/).

## Keep your breathing-disturbance history as files

Health.md writes your Apple Health data to files in a folder you choose, including these records in the source archive, alongside your sleep and respiratory data.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>
