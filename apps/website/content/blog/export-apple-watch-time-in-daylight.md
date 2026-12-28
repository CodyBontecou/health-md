---
title: "Apple Watch Time in Daylight: Where to See It and How to Export It"
description: "Where Time in Daylight is in the Health app, why it shows no data, how to turn it on or off, and how to export it as export.xml or daily CSV, JSON or Markdown minutes."
lead: "Apple Watch estimates how long you spend outdoors in daylight. Here is where to see it, why it may be empty, and how to keep the history as a file."
date: "2026-12-05"
updated: "2026-12-05"
category: "Export guide"
related:
  - export-apple-watch-wrist-temperature
  - export-apple-health-noise-levels
  - apple-health-xml-export
draft: false
verified: "2026-12-05"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - export
---

**Open the Health app on iPhone, go to Browse → Other Data, and select Time in Daylight.** You don't need Health.md to see it. Per [Apple's guide](https://support.apple.com/guide/watch/see-time-in-daylight-apd3ab22534c/watchos), the ambient light sensor in your Apple Watch "automatically estimates how much time you spend outdoors in daylight each day", and Motion Calibration & Distance must be turned on. To keep the history outside Health, use Apple's Export All Health Data (`export.zip`) or Health.md, which writes one file per day with your daylight minutes.

## What Time in Daylight measures

Apple describes it as an estimate made by the watch's ambient light sensor, shown per day in the Health app. This page doesn't interpret the numbers or say how much daylight you should get.

## Why Time in Daylight shows no data

Using only what Apple's [Time in Daylight page](https://support.apple.com/guide/watch/see-time-in-daylight-apd3ab22534c/watchos) says:

- **Motion Calibration & Distance is off.** Apple says to make sure it is turned on. The page links to Apple's article on calibrating your watch.
- **Time in Daylight is switched off.** It can be turned off on the watch or on the iPhone; see the next section.
- **Your watch may not support it.** Apple's page doesn't list models, so check that page and your watch's own settings rather than trusting a third-party list.

## Turn Time in Daylight on or off

Both paths are from Apple's page:

- **On Apple Watch:** open **Settings**, go to **Privacy & Security → Health**, tap **Time in Daylight**, and switch it on or off.
- **On iPhone:** open the **Apple Watch** app, tap **My Watch**, tap **Privacy**, then switch **Time in Daylight** on or off.

## Choose your export route

| Route | Format | What you get |
| --- | --- | --- |
| Health app chart | View only | The chart on iPhone, no file |
| Apple's export.zip | XML | Every record in your Health data |
| Health.md for iPhone | CSV, JSON or Markdown | One file per day, daily minutes |

If you want one CSV/JSON/Markdown file per day with your daylight minutes, get Health.md for iPhone:

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## Export all history with Apple's export.zip

1. Open **Health**, tap your picture or initials, then choose **Export All Health Data**. Apple's [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) documents this export.
2. Save `export.zip` and unzip it; inside is `export.xml`.
3. Search it for records of type `HKQuantityTypeIdentifierTimeInDaylight`.

A fictional excerpt (not real data; attributes abbreviated):

```xml
<Record type="HKQuantityTypeIdentifierTimeInDaylight" unit="min" value="12" startDate="2026-06-01 09:00:00 +0000" endDate="2026-06-01 09:15:00 +0000"/>
```

The archive is one large file. See [how to open and convert export.xml](/blog/apple-health-xml-export/), or [Apple Health to CSV](/apple-health-to-csv/).

## Export daily Time in Daylight with Health.md

Health.md is for iPhone. In the app:

1. Grant read access to **Time in Daylight** when asked.
2. Pick a folder and choose CSV, JSON or Markdown.
3. Export one completed day first and compare the value with the Health app.
4. Then widen the date range.

The app reads the sum of the day's Time in Daylight records and writes it under **Other** as `time_in_daylight_min` (display name "Time in Daylight", unit minutes), in JSON as `other.time_in_daylight_min` and in Markdown frontmatter or CSV under the same key. It is a daily total in minutes, written as a whole number, not the individual intervals. The generated [metric catalog](/docs/reference/generated/core/metric-catalog/) lists the metric and the [daily JSON field list](/docs/reference/generated/core/daily-json-fields/) lists the key. A fictional example row from the metric examples (not real data): `time_in_daylight_min,92,min`.

## Compare days carefully

- **Calendar day and time zone:** a daily total belongs to a calendar day on the iPhone, so travel across time zones can shift what lands on which day. Check a known day.
- **Total vs chart:** the Health chart can show averages over weeks or months; a Health.md file holds one day's total.
- **No record isn't zero:** if no records were read for a day, the value is missing, not 0 minutes.

## Keep the files under your control

The local folder export writes to a folder you choose on your device; synced folders follow their provider's rules. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it. See the [Apple Health export overview](/apple-health-export/) and [Apple Health to CSV](/apple-health-to-csv/). For other metrics, see [wrist temperature](/blog/export-apple-watch-wrist-temperature/), [noise levels](/blog/export-apple-health-noise-levels/), [Obsidian notes](/blog/export-apple-health-data-to-obsidian/) and [Excel](/blog/apple-health-to-excel/).

## Common questions

### Where is Time in Daylight on iPhone?

Health → Browse → Other Data → Time in Daylight.

### Why is my Time in Daylight 0 or not showing?

Check Motion Calibration & Distance and the Time in Daylight switch on the watch and iPhone, as above. In a Health.md file, a missing key means no records were read.

### Can I export Time in Daylight to Excel or CSV?

Yes: export daily CSV with Health.md, or convert `export.xml`. See [Apple Health to Excel](/blog/apple-health-to-excel/).

### Is Time in Daylight accurate?

Apple calls it an estimate. This page makes no accuracy claims.
