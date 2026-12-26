---
title: "How to export sleep data from Apple Health"
description: "The Health app has no sleep-only export. Export All Health Data gives you export.xml with every record; Health.md exports one CSV, JSON, or Markdown file per night with sleep stages kept apart."
lead: "The Health app cannot export only sleep. Export All Health Data writes your whole history as export.zip, with sleep stored as SleepAnalysis records in export.xml. For one file per night with Deep, REM, and Core kept apart, export from your iPhone with Health.md."
date: "2026-10-25"
updated: "2026-11-28"
category: "Workflow guide"
related:
  - why-sleep-is-in-yesterdays-note
  - export-apple-health-data-to-obsidian
  - export-apple-health-hrv
draft: false
verified: "2026-11-23"
verified_by: "Codex (agent)"
verified_method: mixed
image: "/assets/guides/first-csv-export/sleep-enabled.webp"
imageAlt: "Health.md Sleep metrics expanded with Total Sleep, Bedtime, Wake Time, Deep Sleep, REM Sleep, and Core Sleep enabled"
showCover: false
tags:
  - apple-health
  - sleep
  - csv
  - export
---

The Health app has no sleep-only export. **Export All Health Data** writes your entire history, sleep included, as an `export.zip` containing `export.xml`. If you want one readable file per night with Deep, REM, and Core kept apart, export from your iPhone with Health.md. Both routes are below; start with one known night and verify it before exporting a longer range. Looking for Apple's Sleep Score? It isn't in the export; see the [Sleep Score guide](/blog/export-apple-watch-sleep-score/).

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

<div id="the-short-answer"></div>

## The short answer

<div class="article-table-scroll" role="region" aria-label="Choose a sleep export route" tabindex="0">

| What you want | Where to get it |
| --- | --- |
| All sleep history, any format, free | Health app › your profile picture › **Export All Health Data**. You get `export.zip` containing `export.xml`. [Apple's steps](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) |
| One file per night with selected metrics (Total, Bedtime, Wake, Deep, REM, Core) as CSV, JSON, or Markdown | Health.md on your iPhone; the steps are below |
| A sleep app's own report | Check that app's own export options |

</div>

The native archive is free and complete. Use Health.md when you want one readable file per night, with stages kept separate, in a folder you choose. It offers weekly or yearly subscriptions, with a **7-day free trial** for eligible subscribers, or a one-time Lifetime purchase. For the general spreadsheet workflow, use the [Apple Health to CSV guide](/apple-health-to-csv/).

## Where sleep lives in the native export.xml

In Apple's archive, sleep entries are `Record` elements whose `type` is `HKCategoryTypeIdentifierSleepAnalysis` ([Apple's identifier reference](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier/sleepanalysis)). Each record has `startDate`, `endDate`, `sourceName`, and a `value` naming the category. Apple's [HKCategoryValueSleepAnalysis](https://developer.apple.com/documentation/healthkit/hkcategoryvaluesleepanalysis) lists these cases, and the archive spells them with an `HKCategoryValueSleepAnalysis` prefix:

- `HKCategoryValueSleepAnalysisInBed`
- `HKCategoryValueSleepAnalysisAsleepUnspecified`
- `HKCategoryValueSleepAnalysisAsleepCore`
- `HKCategoryValueSleepAnalysisAsleepDeep`
- `HKCategoryValueSleepAnalysisAsleepREM`
- `HKCategoryValueSleepAnalysisAwake`

This is a **fictional, illustrative** excerpt, not a real person's records:

```xml
<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Example Watch"
        startDate="2026-03-14 23:10:00 -0500" endDate="2026-03-15 06:45:00 -0500"
        value="HKCategoryValueSleepAnalysisInBed"/>
<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Example Watch"
        startDate="2026-03-14 23:25:00 -0500" endDate="2026-03-15 00:40:00 -0500"
        value="HKCategoryValueSleepAnalysisAsleepCore"/>
<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Example Watch"
        startDate="2026-03-15 00:40:00 -0500" endDate="2026-03-15 01:30:00 -0500"
        value="HKCategoryValueSleepAnalysisAsleepDeep"/>
```

**How do I get sleep start and end time?** Keep these points in mind:

- Each record is one interval, so a single night is many rows.
- In-bed intervals can overlap stage intervals, as the snippet shows.
- Several sources can record the same night.
- Do not sum every row; filter to one source and one night first.

Apple Watch sleep tracking also feeds the nightly breathing disturbances record; see the [breathing disturbances guide](/blog/export-apple-watch-breathing-disturbances/). For unzipping and converting, see the [Apple Health XML export guide](/blog/apple-health-xml-export/). The [workout distance tutorial](/blog/apple-health-export-xml-workout-distance/) shows how to parse another element in the same file. Stage names such as Core, Deep, and REM come from [Apple Watch sleep tracking](https://support.apple.com/guide/watch/track-your-sleep-apd830528336/watchos).

## Before you start

- Check that the night you want is present in Apple Health. Health.md can read only the records your watch, sleep app, or another source has written there. For a ring or other wearable, check that its app writes sleep to Apple Health; the [Oura export guide](/blog/export-oura-data/) lists what Oura shares, and [Connect Oura to Apple Health](/blog/oura-to-apple-health/) covers setup and fixes.
- Install Health.md on the iPhone with that data and authorize access to Sleep. Review app read permissions in Health if you previously skipped authorization. [Apple explains how to manage app permissions](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).
- Choose a writable folder in Files, such as an on-device folder, iCloud Drive, or a folder inside your Obsidian vault. A provider-backed folder follows that provider's sync and privacy rules.

You do not need a Mac for this manual iPhone export. If setup is incomplete, follow [your first iPhone export](/docs/iphone-first-export/) before continuing.

## 1. Select the sleep metrics you need

In Health.md, open **Health Metrics** and expand **Sleep**. Enable the measurements you need, such as Total Sleep, Bedtime, Wake Time, Deep Sleep, REM Sleep, and Core Sleep. Available output depends on your source records, permissions, OS, and installed app version; a metric selection cannot create a stage that your source did not record.

<figure class="phone-shot">
<a href="/assets/guides/first-csv-export/sleep-enabled.webp"><img src="/assets/guides/first-csv-export/sleep-enabled.webp" width="1206" height="2622" loading="lazy" decoding="async" alt="Health.md Sleep metrics expanded with Total Sleep, Bedtime, Wake Time, Deep Sleep, REM Sleep, and Core Sleep enabled; Awake During Sleep is off." /></a>
<figcaption>Six sleep metrics are enabled in this fictional-data simulator example. The category is marked Partial because Awake During Sleep and Time in Bed are not selected. Selection does not guarantee that a source recorded those metrics.</figcaption>
</figure>

Use **Summary** for a compact daily view. If you need selected timestamped samples or intervals, review **Detailed Time-Series** in [Data Detail and formatting](/docs/format/). **Lossless Health Records** is a separate Apple-only archive option for supported canonical source records; it is not the same thing as a daily sleep total.

<div id="section-2-choose-the-date-the-night-started"></div>

## 2. Choose the sleep journal day

Daily sleep summaries use a local **noon-to-noon journal window**. For Monday 23:45 to Tuesday 07:30, export **Monday**, usually **Yesterday** on Tuesday morning. Tuesday 01:00 to 07:30 also belongs to Monday’s journal window, while a Tuesday afternoon nap belongs to Tuesday. See the [sleep-date examples](/docs/sleep-date-attribution/#sleep-date-examples); raw source records have separate ownership rules.

| What you want on Tuesday morning | Date to export |
| --- | --- |
| Monday night's sleep | Monday / Yesterday |
| Tuesday's activity so far | Tuesday / Today |
| Both | Monday and Tuesday |

Start with one night you can identify in Apple Health. If the watch or source app synchronizes later, export the same journal day again. Keep the existing [sleep-date explanation](/blog/why-sleep-is-in-yesterdays-note/) and [sleep-date reference](/docs/sleep-date-attribution/) handy; this guide uses the same rule rather than introducing a new date convention.

## 3. Preview and export one day as CSV

1. Enable **CSV** in your export formats. You can choose JSON or Markdown as well if you need those outputs.
2. Select the one-day range and a folder available through Files. For a local folder workflow, use **Local iPhone Folder**.
3. Tap **Preview**. Check the selected date, sleep metrics, units, and output format. Preview checks the health-data path before you test a file write.
4. Tap **Export Data**, review the written, skipped, or failed files, then open the destination in Files.
5. Open one generated CSV and compare its date and sleep values with the source. Daily exports produce separate files for the selected days, not one combined workbook.

The screenshots below use the real app interface and CSV writer with fictional data in a simulator. They show the same October 26 export as the [CSV walkthrough](/apple-health-to-csv/#how-it-works). They demonstrate the file workflow, not Health permission approval or the completeness of a person's records.

<figure class="phone-shot">
<a href="/assets/guides/first-csv-export/csv-written.webp"><img src="/assets/guides/first-csv-export/csv-written.webp" width="1206" height="2622" loading="lazy" decoding="async" alt="Health.md reports two generated files for one data day and names the saved 2026-10-26.csv, with View Exported File and Browse Export Folder actions." /></a>
<figcaption>The completed write reports one data day. Two generated files means the daily CSV plus the optional data dictionary, not two nights of sleep.</figcaption>
</figure>

<figure class="phone-shot">
<a href="/assets/guides/first-csv-export/csv-opened.webp"><img src="/assets/guides/first-csv-export/csv-opened.webp" width="1206" height="2622" loading="lazy" decoding="async" alt="The saved October 26 CSV opened on iPhone, including fictional Total Duration, Bedtime, Wake Time, Deep Sleep, REM Sleep, Core Sleep, and Steps rows." /></a>
<figcaption>In this captured example, Total Duration is 23,400 seconds, or 6.5 hours. The rows share the October 26 journal date. This is a separate fictional dataset from the reference excerpt below.</figcaption>
</figure>

[Download the CSV shown in these screenshots](/assets/guides/first-csv-export/2026-10-26.csv) to inspect its rows. To try a multi-day sleep chart, use the [28-day spreadsheet sample](/apple-health-to-csv/#spreadsheet-sample), then follow the [Excel](/blog/apple-health-to-excel/) or [Google Sheets](/blog/apple-health-to-google-sheets/) guide. Keep summary totals separate from stage intervals and leave missing sleep blank.

If Preview works but saving fails, reselect the folder and check its file provider. The [folder and vault guide](/docs/folder-vault/) explains that destination boundary.

## 4. Read the sleep CSV without mixing totals and stages

This is a **synthetic excerpt** from the production-generated Apple schema v13 CSV fixture. These are fictional values, not a person's sleep history or a complete export. The stage row is only one selected interval; it does not reconstruct the whole night.

```csv
Date,Category,Metric,Value,Unit,Timestamp
2026-03-15,Sleep,Total Duration,27900.0,seconds
2026-03-15,Sleep,Deep Sleep,5400.0,seconds
2026-03-15,Sleep,REM Sleep,8100.0,seconds
2026-03-15,Sleep,Core Sleep,14400.0,seconds
2026-03-15,Sleep,Sleep Stage,deep (3600s),seconds,2026-03-15T06:00:00Z
```

[Download this synthetic sleep CSV excerpt](/assets/samples/apple-health-sleep-excerpt.csv), or inspect the [complete generated CSV fixture](/docs/reference/generated/core/summary-day.csv). Both are safe examples for testing an importer without supplying your own records.

The example's `Sleep,Total Duration` value is **27,900 seconds**, or **7.75 hours**. Filter by `Category = Sleep`, `Metric = Total Duration`, and `Unit = seconds` before converting that numeric value to hours. `Value` is a mixed-type column: the stage row contains a stage label and duration, not a plain number.

| Output | What it represents | What to check |
| --- | --- | --- |
| Daily summary rows | A daily projection such as Total Duration or Deep Sleep | Date, units, selected metrics, and missing values |
| Sleep Stage rows | Selected source intervals represented with a stage label, duration, and start Timestamp | The row's label and timestamp; do not add these durations to summary totals |
| Canonical source records | Supported HealthKit records retained by the Lossless Health Records archive option | Original start/end, source, capture status, and the canonical record contract |

The CSV header has six names. In this compatibility format, some summary rows contain five fields and omit Timestamp; timestamped rows contain all six. Preserve those row shapes with a normal CSV importer. Do not split a full export on commas: other rows can contain quoted values or JSON. See the [CSV row contracts](/docs/reference/export-formats/#csv).

Apple Health distinguishes in-bed time from sleep stages, and in-bed samples can overlap detailed stage samples. Do not add In Bed Time, Awake Time, and every stage row together as if they were separate nights. Some source samples also mark sleep without a known stage. [Apple's sleep category documentation](https://developer.apple.com/documentation/healthkit/hkcategoryvaluesleepanalysis) describes these distinctions.

For import instructions, use [Excel, Sheets, or Numbers](/apple-health-to-csv/#open-in-spreadsheet). Uploading a CSV to a cloud spreadsheet or assistant sends that copy to the provider you choose; an export does not make those services local.

## If sleep data is missing or looks different

Check these in order:

1. **Source records:** confirm that Apple Health contains the night, then allow the watch or sleep app to synchronize.
2. **Date:** inspect the noon-to-noon journal day, especially when looking for last night's sleep in today's file.
3. **Read permissions and metric selection:** review Sleep access for Health.md and the enabled sleep metrics. An empty result alone does not identify whether records are absent, unavailable, or inaccessible.
4. **Detail and units:** a daily summary is different from a list of stage intervals. CSV duration rows may use seconds while another display shows hours.
5. **Destination and result:** distinguish a successful preview from a failed file write. Check the result and folder rather than assuming an idle button means the export succeeded.

Overnight vitals such as respiratory rate export separately; see the [Apple Watch respiratory rate guide](/blog/export-apple-health-respiratory-rate/) and the [wrist temperature guide](/blog/export-apple-watch-wrist-temperature/). A missing stage is not a measured zero. Do not infer sleep quality, a diagnosis, or complete coverage from a partial export. For more help, use [export troubleshooting](/docs/troubleshooting/) and the [format reference](/docs/reference/export-formats/).

## Export more nights or add an Obsidian workflow

Once a manual night looks right, select a longer range. Confirm which dates reached your spreadsheet before combining files. Use the [Obsidian walkthrough](/blog/export-apple-health-data-to-obsidian/) if you want health data beside daily notes instead.

For recurring exports, follow the [scheduling guide](/docs/scheduling/). iOS controls background timing; the chosen time is a target, and source synchronization or protected-data access can delay a run. Verify a manual result before relying on a schedule.

On Android, use the [Health Connect export guide](/health-connect-export/). Health.md shares the noon-to-noon sleep-summary window, but available records, stage identities, and export profiles differ. Apple Core sleep and Android Light sleep are not interchangeable labels to merge without checking their semantics.

## Privacy and where your files go

This folder workflow reads authorized Apple Health data on the iPhone and writes to the destination you select. It requires no Health.md account and creates no Health.md server copy by default. Your selected file or sync provider governs its copy.

The separate, optional single-owner Health.md Cloud pilot retains only API exports intentionally uploaded to it. There is no public signup and no automatic device sync; this folder workflow does not upload to it. See the [privacy policy](/privacy-policy.html#retention) for retention, deletion, and storage limits.

For the native archive route, see [the short answer](#the-short-answer) and the [Apple Health export guide](/apple-health-export/).

## Common questions

### Can I export only sleep from the Health app?

No. The native export covers all your Health data, and you filter sleep out of `export.xml` afterward. Health.md lets you select sleep metrics and export just those.

### How do I get bedtime and wake time from the export?

For one source, take the earliest start and latest end among the night's asleep intervals, using the [journal-day rule](/docs/sleep-date-attribution/) to decide which night each interval belongs to. Exclude in-bed intervals if you want sleep time rather than time in bed.

### Why does my export show more sleep than the Sleep chart?

Be careful when adding rows. In-bed and stage intervals can overlap, and multiple sources can record the same night ([Apple's documentation](https://developer.apple.com/documentation/healthkit/hkcategoryvaluesleepanalysis) describes these values). We can't say how Apple's chart combines them, so don't expect a raw sum to match it.

### Can I export sleep data without an Apple Watch?

Health.md reads sleep records already stored in Apple Health, including records supplied by other authorized sources. A watch is not required just to export existing records, but the export cannot create missing stages or measurements.

### Why does last night's sleep appear in yesterday's export?

Daily sleep summaries use a local noon-to-noon journal window. Monday's window runs from Monday 12:00 to Tuesday 12:00, so sleep from Tuesday 01:00 to 07:30 belongs to Monday's summary even though it began on Tuesday. A Tuesday afternoon nap belongs to Tuesday. Raw source records keep their separate day-ownership rules and original timestamps. See the [sleep-date examples](/docs/sleep-date-attribution/#sleep-date-examples).

### Can I export REM, deep, and core sleep separately?

Choose the supported sleep metrics in Health.md. Stage-specific output depends on the records and detail available from your source; not every night has every stage. Do not fill an unavailable stage with zero.

### Is the exported CSV a diagnosis or sleep-quality assessment?

No. It describes available source data and selected projections. Missingness, overlapping records, and device measurements limit what you can conclude; the export does not diagnose or recommend treatment.

<div class="cta-row">
<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>
<a class="button secondary" href="/apple-health-to-csv/">Open a CSV in your spreadsheet</a>
</div>
