---
title: "How to export Apple Health Cycle Tracking (period) data"
description: "Export period and cycle history from Apple Health three ways: Apple's Cycle History PDF, the export.xml archive, or Markdown, CSV and JSON files with Health.md."
lead: "Apple gives you a PDF and a raw XML archive. Here is what each covers, which record names to search for in export.xml, and how to get cycle logs as files in a folder you choose."
date: "2026-11-30"
updated: "2026-11-30"
category: "Workflow guide"
platform: apple
related:
  - export-apple-watch-wrist-temperature
  - export-clue-data
  - apple-health-xml-export
draft: false
verified: "2026-11-30"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - cycle-tracking
  - period
  - export
---

**Short answer:** Apple's own options are the **Cycle History PDF** (Health > Browse > Cycle Tracking > Cycle History > Export PDF, covering your last 12 months per Apple) and **Export All Health Data**, which produces an `export.zip` with a raw `export.xml`. For daily Markdown, CSV or JSON files, enable the Reproductive Health metrics in Health.md on your iPhone and export to a folder you choose. Cycle logs you make on Apple Watch sync to the Cycle log on iPhone, so they are exported from the iPhone too.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## Where Cycle Tracking data lives

On iPhone, open the Health app, tap **Browse**, then **Cycle Tracking**. Apple's overview is [Track your period with Cycle Tracking](https://support.apple.com/en-us/120356).

On Apple Watch, open the Cycle Tracking app. Per Apple's [Use Cycle Tracking on Apple Watch](https://support.apple.com/guide/watch/apd26429adf0), you tap **Log**, then **Period** and a flow level, or choose another category for symptoms and spotting. Apple states that "the observations you provide appear in the Cycle log on iPhone." There is no separate export on the watch; everything below starts from the iPhone.

## The three options side by side

| | Cycle History PDF | Export All Health Data | Health.md |
| --- | --- | --- | --- |
| Format | PDF | `export.zip` with `export.xml` | Markdown, CSV, JSON |
| Range | Last 12 months, or a single cycle (per Apple) | Everything in Health | Dates you select |
| Good for | Reading or showing someone | A complete raw copy | Spreadsheets, notes, scripts |
| Effort | A few taps | Unzip, then parse XML | Choose metrics, format, folder |

## Option 1: Apple's Cycle History PDF

Per Apple's support page, on iPhone:

1. Open **Health**, tap **Browse**, then **Cycle Tracking**.
2. Scroll to **Your Cycles** and tap **Cycle History**.
3. Tap **Export PDF**. Apple says this creates a PDF of your last 12 months of cycle history. You can also open a single cycle and export just that one.

Limits: it is a PDF, so it is for reading, not analysis; and Apple's page gives the 12-month window, so older history needs another route. Apple's page does not say whether symptoms are included in the PDF, so this guide does not claim either way; open the PDF and check.

## Option 2: Export All Health Data (`export.xml`)

1. In Health, tap your profile picture, then **Export All Health Data**. Apple's steps: [Share your health data](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).
2. Unzip a copy and open `export.xml`. The [export.zip guide](/blog/apple-health-xml-export/) covers opening a file that can be very large.
3. Search for these record types, which are HealthKit identifiers described in Apple's developer documentation:

| Search for | Apple developer reference |
| --- | --- |
| `HKCategoryTypeIdentifierMenstrualFlow` | [menstrualFlow](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier/menstrualflow) |
| `HKCategoryTypeIdentifierIntermenstrualBleeding` | [intermenstrualBleeding](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier/intermenstrualbleeding) |
| `HKCategoryTypeIdentifierOvulationTestResult` | [ovulationTestResult](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier/ovulationtestresult) |
| `HKCategoryTypeIdentifierCervicalMucusQuality` | [cervicalMucusQuality](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier/cervicalmucusquality) |
| `HKCategoryTypeIdentifierSexualActivity` | [sexualActivity](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier/sexualactivity) |
| `HKQuantityTypeIdentifierBasalBodyTemperature` | [basalBodyTemperature](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/basalbodytemperature) |

Each match is one logged record with a start and end date and the app that wrote it. Category records store the value you chose as a code, not as text, so you will need Apple's documentation to decode it. I did not run Apple's export on a device with cycle data for this guide, so check what your own file contains.

## Option 3: Export with Health.md

1. **Grant permissions.** When Health.md asks for Health access, allow the Reproductive Health data. Basal body temperature belongs to Vitals.
2. **Select the metrics.** Go to **Export > Health Metrics > Reproductive Health**. In the app's metric catalog the daily-summary metrics are **Menstrual Flow**, **Spotting**, **Ovulation Test Result**, **Cervical Mucus Quality** and **Sexual Activity**; add **Basal Body Temperature** under Vitals.
3. **Pick a format and a folder**, preview a day, then export. Setup is in [your first iPhone export](/docs/iphone-first-export/).

### Daily summary keys

| Key | What it holds |
| --- | --- |
| `menstrual_flow` | The latest flow category of the day |
| `intermenstrual_bleeding` | Count of spotting entries that day |
| `ovulation_test` | The latest ovulation test result of the day |
| `cervical_mucus` | The latest cervical mucus quality of the day |
| `sexual_activity` | Count of entries that day |
| `basal_body_temperature` | Latest reading of the day, in °C |

The samples below come from Health.md's synthetic reference fixture (March 15, 2026), not from a personal log.

**Markdown frontmatter:**

```yaml
basal_body_temperature: 36.5
cervical_mucus: egg_white
intermenstrual_bleeding: 1
menstrual_flow: medium
ovulation_test: positive
sexual_activity: 1
```

**CSV rows:**

```csv
2026-03-15,Vitals,Basal Body Temperature,36.5,°C
2026-03-15,Reproductive Health,Menstrual Flow,medium,
2026-03-15,Reproductive Health,Sexual Activity,1,
2026-03-15,Reproductive Health,Ovulation Test Result,positive,
2026-03-15,Reproductive Health,Cervical Mucus Quality,egg_white,
2026-03-15,Reproductive Health,Spotting,1,
```

**JSON:** the day has a `reproductiveHealth` object holding `menstrual_flow`, `intermenstrual_bleeding`, `ovulation_test`, `cervical_mucus` and `sexual_activity`, with `basalBodyTemperature` among the vitals.

### Daily summaries versus the source archive

The metric catalog lists several more cycle-related types as **source archive only**: contraceptive, pregnancy, pregnancy test result, progesterone test result, lactation, bleeding during and after pregnancy, and Apple's cycle notifications (irregular, infrequent and prolonged periods, persistent spotting). They have no daily summary key, so they will not appear as a line in your daily file. See [data detail settings](/docs/format/) for how source records are written.

A daily file is a summary of the day, not a list of every log. Menstrual flow keeps only the day's latest category, so a day where you changed the flow level shows one value.

## Moving to or from Clue and other apps

Apps that write to Apple Health put their records in the same store these exports read. Clue's [support article on Apple Health](https://support.helloclue.com/hc/en-us/articles/20199556038813) describes what it shares; the details, including Clue's own download, are in [export Clue data](/blog/export-clue-data/). Records from other apps carry their own source, so a file is not automatically from Apple's Cycle Tracking alone.

## What is not in the files

This guide found nothing in Health.md's export code or catalog for cycle predictions, fertile-window estimates or Apple's retrospective ovulation estimates, so it does not say they are exported. Treat the files as your logged data. Apple's wrist temperature feeds those estimates; see [Apple Watch wrist temperature](/blog/export-apple-watch-wrist-temperature/) for that metric.

## Where the files go

Health.md writes exports to the folder you choose on your device, using the local folder export workflow; this workflow does not create a Health.md server copy. A separate, opt-in, single-owner Health.md Cloud pilot exists for intentionally uploaded API exports. It has no public signup, is not generally available, and is not part of the folder export. If you sync that folder with iCloud or another provider, that provider holds those copies. To use the files in notes, see [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/). For a printable report instead, see [export Apple Health data as a PDF](/blog/export-apple-health-data-pdf/).

## FAQ

### Does the Cycle History PDF include symptoms?

Apple's page doesn't say. It says the PDF covers your last 12 months of cycle history, or a single cycle. Open yours to see.

### Can I export from Apple Watch alone?

Apple describes logging on the watch, and says those entries appear in the Cycle log on iPhone. Export from the iPhone, where the data is in Health.

### Does the export include predictions?

Health.md's catalog has no key for predictions, fertile windows or Apple's ovulation estimates, so none are exported as such. Apple's PDF and XML contents for these were not checked.

### Is basal body temperature included?

Yes, as `basal_body_temperature` in °C (latest of the day), under Vitals, if you have readings in Health. In `export.xml` it is `HKQuantityTypeIdentifierBasalBodyTemperature`.

## Export your cycle logs

[Download Health.md on the App Store](https://apps.apple.com/us/app/health-md/id6757763969) to export your Cycle Tracking logs to Markdown, CSV or JSON in a folder you choose, without parsing XML by hand.
