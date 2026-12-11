---
title: "Apple Watch Wrist Temperature: Where to See It and How to Export It"
description: "Where Apple Watch wrist temperature shows, why it says Needs More Data, which watches support it, and how to keep the history as export.xml or daily CSV, JSON or Markdown."
lead: "Apple Watch records your wrist temperature while you sleep. Here is where Apple says to find it, why it may be blank, and how to keep the history as a file."
date: "2026-11-28"
updated: "2026-11-28"
category: "Export guide"
related:
  - export-apple-health-noise-levels
  - export-apple-watch-blood-oxygen
  - export-apple-watch-time-in-daylight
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

**Apple Watch measures wrist temperature overnight only, not on demand, and it needs Sleep tracking plus Sleep Focus.** After about 5 nights it sets your baseline; until then the Health chart says "Needs More Data". You see it in the Health app on iPhone and, per Apple's Vitals guide, in the Vitals app on the watch. To keep the history, use Health's **Export All Health Data** (a free `export.zip` containing `export.xml`) or Health.md (a daily CSV, JSON or Markdown file). Apple says the feature "is not a thermometer" and "is not a medical device and is not intended for use in medical diagnosis". This page does not interpret values or say what is normal.

## Which watches and what setup

Apple's [wrist temperature article](https://support.apple.com/102674), read on 2026-11-28, says it works with "Apple Watch Series 8 or later, any model of Apple Watch Ultra, or Apple Watch SE 3." Check that page for the current list.

Apple says Sleep Focus "must be enabled for at least 4 hours a night for about 5 nights," and that "After about 5 nights, your Apple Watch will determine your baseline wrist temperature." Sleep tracking itself is set up with Track Sleep with Apple Watch; see Apple's [Sleep on iPhone article](https://support.apple.com/en-us/108906).

## Where to see it

- **iPhone:** per Apple's article, open **Health**, search for **Body Measurements**, then select **Wrist Temperature**. Menus differ slightly between iOS versions, so check your own iPhone.
- **Apple Watch:** Apple's [Vitals guide](https://support.apple.com/guide/watch/apd15aa7ed96) lists wrist temperature among the overnight metrics in the Vitals app, and the [overnight vitals article](https://support.apple.com/120142) describes the app; our [Vitals app guide](/blog/apple-watch-vitals-app/) covers what it shows and how to export the metrics behind it.
- **Cycle Tracking:** Apple says wrist temperature can be used to provide "retrospective ovulation estimates and improve period predictions." To export logged period data, see [export Apple Health Cycle Tracking data](/blog/export-apple-health-cycle-tracking/).

## Why it says Needs More Data or nothing shows

Per Apple's article:

- **The baseline is still building.** While it is, "Needs More Data" appears at the top of the chart. Apple says this takes about 5 nights.
- **Sleep Focus didn't run long enough.** It must be on for at least 4 hours a night.
- **Your watch isn't on Apple's list.** See the models above.

Also reasonable, though not quoted from Apple: if you didn't wear the watch to sleep there is nothing to record, and a new watch will need nights of wear before its own readings appear.

## Change from baseline vs the number in a file

Apple says the Health app shows nightly data as "relative changes from your established baseline temperature". That is why the chart shows something like +0.3° rather than 36°.

A Health.md file is different in what it contains: the day's most recent sleeping wrist temperature sample, in °C. This page does not claim whether HealthKit stores an absolute temperature or a deviation, because Apple's developer page for `HKQuantityTypeIdentifierAppleSleepingWristTemperature` could not be read for this check. To understand a value, compare your file with the Health chart for the same night rather than assuming the two use the same scale.

A fictional example row from the [metric examples](/docs/reference/generated/core/metric-examples/) (not real data):

```
wrist_temperature,36.45,°C,latest
```

## Export option 1: Apple's Export All Health Data

1. Open **Health**, tap your picture or initials, then choose **Export All Health Data**.
2. Save `export.zip`; inside is `export.xml`.
3. Look for records of type `HKQuantityTypeIdentifierAppleSleepingWristTemperature`.

It is free and complete but one large archive. See [how to open export.xml](/blog/apple-health-xml-export/), or [Apple Health to Excel](/blog/apple-health-to-excel/).

## Export option 2: daily files with Health.md (iPhone)

In Health.md for iPhone, grant read access to Wrist Temperature, pick a folder, choose a completed day, and choose CSV, JSON or Markdown. The generated [metric catalog](/docs/reference/generated/core/metric-catalog/) lists `wrist_temperature` as Vitals, unit °C, "daily latest; roll-up average", default on.

| Format | Where it appears |
| --- | --- |
| Markdown frontmatter / CSV key | `wrist_temperature` |
| Daily JSON | `vitals.wristTemperature` |
| CSV row | Vitals, "Wrist Temperature", °C |

The app formats the value with two decimals. A listed key doesn't guarantee a value: the catalog says summaries require qualifying data, so a missing value means none was available, not zero.

### Which day a night lands on

The catalog documents the noon-to-noon rule for sleep summaries, not a separate rule for wrist temperature. Check a known night in your own files. See [sleep-date attribution](/docs/sleep-date-attribution/) and [why sleep appears in yesterday's note](/blog/why-sleep-is-in-yesterdays-note/).

## Celsius vs Fahrenheit

The file is in °C whatever unit the Health app shows. To convert: °F = °C × 9/5 + 32. (Convert absolute readings only; a change is converted with × 9/5 and no +32.)

## Keep the files under your control

The local folder export writes to a folder you choose on your device. Synced folders follow their provider's rules. The separate opt-in, single-owner Health.md Cloud pilot keeps only API exports intentionally uploaded to it, has no public signup and isn't generally available. See the [Apple Health export overview](/apple-health-export/) and [Apple Health to CSV](/apple-health-to-csv/). For blood oxygen, see the [blood oxygen guide](/blog/export-apple-watch-blood-oxygen/). For the sibling overnight metric, see [respiratory rate](/blog/export-apple-health-respiratory-rate/) and the [sleep export guide](/blog/export-apple-health-sleep-data/).

For the overnight Sleep Score, see the [Sleep Score guide](/blog/export-apple-watch-sleep-score/). For another Apple Watch sensor metric, see [Time in Daylight](/blog/export-apple-watch-time-in-daylight/).

## Common questions

### Can Apple Watch take my temperature on demand?

No. Apple says it is not a thermometer, and the measurement happens during sleep.

### Why does Health show +0.3° and not 36°?

Apple says the Health app shows relative changes from your baseline.

### Does Apple Watch SE measure wrist temperature?

Per Apple's list on 2026-11-28, Apple Watch SE 3 is included. Apple's list names no other SE.

### How do I export wrist temperature to Excel?

Export daily CSV with Health.md, or convert `export.xml`. See [Apple Health to Excel](/blog/apple-health-to-excel/).

## Get a daily wrist-temperature file

Health.md for iPhone keeps a daily wrist-temperature file in your own folder.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>
