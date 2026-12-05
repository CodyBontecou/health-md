---
title: "Export Apple Watch Noise and Headphone Audio Levels from Apple Health"
description: "Where Apple Watch Environmental Sound Levels and iPhone Headphone Audio Levels live in Apple Health, how to get them out via export.zip, and how to export daily dB averages as CSV, JSON or Markdown."
lead: "Apple Health shows your noise and headphone dB history but has no per-metric export. Here is where the data is, what export.zip contains, and how to get daily averages as files."
date: "2026-11-29"
updated: "2026-11-29"
category: "Export guide"
related:
  - export-apple-watch-blood-oxygen
  - apple-health-xml-export
  - export-apple-health-data-pdf
platform: apple
draft: false
verified: "2026-11-29"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - hearing
  - noise
  - apple-watch
  - export
---

**Your noise and headphone levels are in the Health app on iPhone, in the Hearing category** (Browse → Hearing). Apple's own export is all-or-nothing: **Share/Export All Health Data** produces an `export.zip` whose `export.xml` holds `HKQuantityTypeIdentifierEnvironmentalAudioExposure` (Environmental Sound Levels) and `HKQuantityTypeIdentifierHeadphoneAudioExposure` (Headphone Audio Levels) records. There is no per-metric CSV export in Health. To get one file per day with the daily average dB instead, use Health.md, as described in [Option 2](#section-option-2-daily-files-with-health-md).

## Where hearing data lives in Apple Health

Apple's [Noise app support page](https://support.apple.com/en-us/102315) tells you to check **Environmental Sound Levels**, **Headphone Audio Levels** and **Noise Notifications** in the Hearing category of the Health app on your iPhone.

- **Environmental Sound Levels** come from the Noise app on Apple Watch, which, per Apple, "will periodically measure the sound levels throughout the day while you're wearing your watch." Apple says it does not record or save the sounds.
- **Headphone Audio Levels** are shown on iPhone. Apple's [headphone audio levels page](https://support.apple.com/guide/iphone/check-your-headphone-audio-levels-iph0596a9152/ios) says measurements "are most accurate when using Apple or Beats headphones" and that audio through other headphones "can be estimated based on the volume of your iPhone." Levels are in decibels.
- **Notifications:** Apple's Noise page says a noise notification is triggered when the average level over three minutes reaches or exceeds a threshold you choose. Apple says headphone notifications appear on the Summary screen of Health.
- **Hearing tests (audiograms):** Apple's [hearing health features page](https://support.apple.com/guide/iphone/use-hearing-health-features-iph64ac7296f/ios) describes Hearing Test results as audiograms, and says you can export a PDF of an audiogram to share with a hearing healthcare professional.

In HealthKit these are [`environmentalAudioExposure`](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/environmentalaudioexposure), [`headphoneAudioExposure`](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/headphoneaudioexposure), [`environmentalSoundReduction`](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/environmentalsoundreduction), the event types `environmentalAudioExposureEvent` and `headphoneAudioExposureEvent`, and [`HKAudiogramSample`](https://developer.apple.com/documentation/healthkit/hkaudiogramsample).

## Option 1: Apple's full export (export.zip)

1. Open **Health** on your iPhone and tap your profile picture.
2. Choose **Export All Health Data** and wait for the archive to be prepared.
3. Save or share `export.zip` and unzip it. Your data is in `export.xml`.
4. Search for `HKQuantityTypeIdentifierEnvironmentalAudioExposure` and `HKQuantityTypeIdentifierHeadphoneAudioExposure`.

Each `Record` element carries a `value` in dB, `startDate` and `endDate`, and the `sourceName` of the device that produced it. The file contains everything in Health, so filtering to hearing records is up to you. [How to open and convert the XML export](/blog/apple-health-xml-export/) covers the next step.

## Option 2: daily files with Health.md

Health.md is an iPhone app that writes Apple Health data as files into a folder you choose.

1. Install Health.md and grant read access to Apple Health, including the **Hearing** metrics. [Your first iPhone export](/docs/iphone-first-export/) covers setup.
2. Pick the metrics you want and a format: Markdown, CSV or JSON.
3. Choose a destination folder and a date range, then export.

The [generated metric catalog](/docs/reference/generated/core/metric-catalog/) lists two daily fields in the Hearing category:

| Field | Apple Health metric | What it is |
| --- | --- | --- |
| `environmental_sound_db` | Environmental Sound Level | Daily average in dB (roll-up: average) |
| `headphone_audio_db` | Headphone Audio Level | Daily average in dB (roll-up: average) |

These are **daily averages, not every sample.** If you need each individual reading, use the full export.zip above.

## What isn't a daily field (archive-only)

The catalog marks these Hearing metrics as "Source archive only": environmental audio exposure events, headphone audio exposure events, environmental sound reduction and audiograms. They are not summary lines in Markdown or CSV. They are written to the source archive when **Lossless Health Records** is on, an Apple-only [Data Detail level](/docs/export/). The [Apple Watch ECG guide](/blog/export-apple-watch-ecg/) walks through the same pattern in JSON. Exposure events are the records behind notifications, so with the archive on they can be exported; without it they are not.

## Reading the numbers

Values are in decibels. Apple's Noise page states that "Repeated, long-term exposure to sounds above 80 decibels can lead to permanent damage," and the Noise app labels sounds above that level as Loud. For headphones, Apple's page describes automatic notifications when you listen to loud audio long enough to affect your hearing. Use Apple's pages for guidance on what levels mean; an exported number is a record, not a hearing assessment, and this guide gives no diagnosis. A daily average smooths out peaks, so it can look quieter than the loudest moments of the day.

For another Apple Watch sensor metric, see [Time in Daylight](/blog/export-apple-watch-time-in-daylight/).

## Troubleshooting

- **No environmental data:** Apple says measurements stop if you turn off Environmental Sound Measurements in the Watch app on iPhone (My Watch → Noise). It also says measurements are suspended during Water Lock or while the microphone or speaker is in use.
- **Headphone data missing or approximate:** per Apple, other headphones are estimated from iPhone volume, so values are most accurate with Apple or Beats headphones.
- **Export is empty for a day:** if Health shows no data for that day, there is nothing to export. Denied read permission can also look like no data, so check Health.md's access in Settings → Health.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Export your Hearing data to a folder you choose</a>

## FAQ

**Can I export just noise data from Apple Health?** Not natively: Apple's export covers all data. Health.md can write the two daily average fields on their own.

**Are noise notifications exported?** Apple's export.zip is the full archive; this guide does not describe how notifications appear in it. In Health.md, exposure events are archive-only and need Lossless Health Records.

**Does headphone audio include speakers?** Apple's headphone audio levels page describes measurements of headphone audio and does not say speakers are included, so treat the data as headphones only.

**Can I chart it in a spreadsheet?** Yes. Export CSV, then follow [Apple Health to Excel](/blog/apple-health-to-excel/) or [Apple Health to Google Sheets](/blog/apple-health-to-google-sheets/). For another Watch metric, see [blood oxygen](/blog/export-apple-watch-blood-oxygen/).

## Privacy

Health.md's export workflow writes files to a local folder you choose. A separate Health.md Cloud pilot exists; it is opt-in, single-owner and not generally available, and the folder workflow does not use it.
