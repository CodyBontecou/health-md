---
title: "Apple Watch Respiratory Rate: Where to Find It and How to Export It"
description: "Where Apple Watch respiratory rate shows in Vitals and Health, why it can be blank, and how to keep daily history as CSV, JSON or Markdown, or as export.xml."
lead: "Apple Watch can track your breathing rate as you sleep. Here is what Apple says, where to see it, why it may be missing, and how to keep the history as a file."
date: "2026-11-28"
updated: "2026-11-28"
category: "Export guide"
related:
  - export-apple-health-sleep-data
  - apple-watch-vitals-app
  - export-apple-watch-wrist-temperature
draft: false
verified: "2026-11-28"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - vitals
  - export
---

**Apple Watch measures respiratory rate (breaths per minute) while you sleep, if Sleep tracking is on.** You see it in the Vitals app on the watch and in the Health app on iPhone. To keep the history as a file, use Health's **Export All Health Data** (a free `export.zip` containing `export.xml`) or Health.md (daily average, minimum and maximum as CSV, JSON or Markdown). Apple says respiratory rate measurements are not intended for medical use, and this page does not say what a good or normal number is. A clinician is the right person to interpret yours.

## What Apple Watch measures and when

Apple's [Vitals guide](https://support.apple.com/guide/watch/apd15aa7ed96) says the Vitals app lets you "view overnight health metrics—heart rate, respiratory rate, wrist temperature, blood oxygen\*, and sleep duration." Apple's [overnight vitals article](https://support.apple.com/120142) says the app estimates overnight metrics while you sleep and sets a typical range for each, and tells you to "Wear your Apple Watch to sleep for 7 days to establish your typical range."

Apple's [sleep tracking guide](https://support.apple.com/guide/watch/track-your-sleep-apd830528336/26/watchos/26) says your watch can track your breathing rate as you sleep once you have worn it to bed. Apple's [Sleep on iPhone article](https://support.apple.com/en-us/108906) says "To receive sleep data, you must turn on Track Sleep with Apple Watch," that you need to wear the watch for at least one hour per night, and that "Respiratory Rate is not available for users under 13 years old." The overnight vitals article says sleep must be set up first, including Sleep Focus. Both Apple articles ask for the latest watchOS and iPhone software; check Apple's live pages for current model lists.

Apple states: "Vitals app measurements are not intended for medical use," and "Respiratory Rate measurements are not intended for medical use."

For the whole app, see the [Apple Watch Vitals app guide](/blog/apple-watch-vitals-app/). Related Vitals metrics, per Apple's list: heart rate, wrist temperature (see the [wrist temperature guide](/blog/export-apple-watch-wrist-temperature/)), blood oxygen (see the [blood oxygen guide](/blog/export-apple-watch-blood-oxygen/)) and sleep duration. Apple says Series 12 and Ultra 4 show heart rate variability in place of sleep duration. For HRV exports see the [HRV guide](/blog/export-apple-health-hrv/). Apple Watch also records nightly breathing disturbances; see the [breathing disturbances guide](/blog/export-apple-watch-breathing-disturbances/).

## Where to see it

- **Apple Watch:** open the **Vitals** app (Apple: turn the Digital Crown to see details).
- **iPhone, respiratory view:** open **Health**, tap the Search button, then **Respiratory**, then **Respiratory Rate**, then **Show More Respiratory Rate Data**. Apple says the Sleep entry shows the range of your respiratory rate as you slept. Apple's sleep article calls the Search button Browse in older versions.
- **iPhone, Vitals:** open **Health**, tap **Browse**, then **Vitals**. Apple's other pages word the menu slightly differently, and regional Apple pages may differ, so check your own iPhone.
- **Sleep screen:** Apple says the Comparisons category lets you "View your Heart Rate and Respiratory Rate in relation to your time spent asleep."

## Why respiratory rate is blank or not updating

Apple documents these causes:

- **Sleep tracking is off.** Track Sleep with Apple Watch must be on, and Apple says sleep must be set up first.
- **You didn't wear the watch to sleep,** or wore it for under an hour. Apple says at least one hour per night.
- **The fit is too loose.** Apple: "If your watch is too loose, the sensors might not capture accurate readings."
- **Respiratory Rate was turned off.** Apple says you can turn it off in the Respiratory Rate screen or under My Watch → Privacy in the Watch app.
- **Vitals is still building your typical range.** Apple says wear the watch to sleep for 7 days.
- **Your age or software isn't supported.** Apple says it isn't available under 13 and asks for the latest watchOS.

Suggestion, not an Apple statement: if the Respiratory section is empty after a night, check the Health access settings for your devices.

## Export option 1: Apple's Export All Health Data

1. Open **Health**, tap your picture or initials, then choose **Export All Health Data**.
2. Save the resulting `export.zip`. Inside is `export.xml`.
3. Look for records of type `HKQuantityTypeIdentifierRespiratoryRate`. The Health.md app's HealthKit unit table lists this type as `count/min`.

It is free and complete, but it is one large archive. See [how to open export.xml](/blog/apple-health-xml-export/) for parsing.

## Export option 2: Health.md daily files

Health.md for iPhone writes respiratory rate as a daily value to a folder you choose. The generated [metric catalog](/docs/reference/generated/core/metric-catalog/) row `respiratory_rate` gives the source unit breaths/min and HealthKit identifier `HKQuantityTypeIdentifierRespiratoryRate`, and lists these keys:

| Key | Meaning |
| --- | --- |
| `respiratory_rate` | daily average |
| `respiratory_rate_avg` | daily average |
| `respiratory_rate_min` | daily minimum |
| `respiratory_rate_max` | daily maximum |

The Default column for `respiratory_rate` is "yes", so the default daily file writes it. In daily JSON the fields are `vitals.respiratoryRate`, `respiratoryRateAvg`, `respiratoryRateMin`, `respiratoryRateMax` and `respiratoryRateSamples`. CSV rows are in the Vitals category: "Respiratory Rate Avg", "Respiratory Rate Min", "Respiratory Rate Max" and "Respiratory Rate Sample" (all breaths/min). See the [daily JSON fields](/docs/reference/generated/core/daily-json-fields/) and [CSV row contracts](/docs/reference/generated/core/csv-row-contracts/).

A fictional frontmatter sample (not real data):

```yaml
respiratory_rate_avg: 14.5
respiratory_rate_min: 12.0
respiratory_rate_max: 17.0
```

A listed key does not guarantee a value. The catalog says summaries use their own query windows and reducers and require qualifying data, so a missing value means none was available, not zero.

## Which day a night's reading lands on

Sleep summaries use a noon-to-noon journal window, so a night can appear in the earlier day's note. The catalog notes this for Apple sleep summaries; it does not state a separate rule for respiratory rate, so check a known night in your own files. See [why last night's sleep appears in yesterday's note](/blog/why-sleep-is-in-yesterdays-note/) and the [sleep export guide](/blog/export-apple-health-sleep-data/).

## Common questions

### Does Apple Watch measure respiratory rate during the day?

Apple's pages we read describe respiratory rate as an overnight metric, measured as you sleep. Apple describes separate daytime vitals only for Series 12 and Ultra 4, and does not list respiratory rate among them in the text we read.

### Can I export respiratory rate to Excel?

Yes. Export daily CSV files with Health.md, or convert `export.xml`. See [Apple Health to Excel](/blog/apple-health-to-excel/).

### Is this medical advice?

No. Apple says these measurements are not intended for medical use. Ask a clinician about your numbers.

## Get your daily respiratory rate as files

Health.md writes your daily respiratory rate to files in a folder you choose on your iPhone, using the local folder export workflow. See the [Apple Health export overview](/apple-health-export/).

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>
