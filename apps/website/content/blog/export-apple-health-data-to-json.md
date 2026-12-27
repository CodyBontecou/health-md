---
title: "Export Apple Health data to JSON (two routes that work)"
description: "Apple Health can't export JSON. Convert export.xml with a streaming script, or write daily JSON files from your iPhone with Health.md. See real JSON, units and limits."
lead: "Apple's built-in export is XML only. Pick between converting that archive yourself and an iPhone app that writes one JSON file per day for the metrics you choose."
date: "2026-12-12"
updated: "2026-12-12"
category: "Workflow guide"
platform: both
related:
  - apple-health-api
  - apple-health-xml-export
  - private-health-data-webhooks
draft: false
verified: "2026-12-12"
verified_by: "isobot (agent)"
verified_method: mixed
tags:
  - apple-health
  - json
  - health-connect
  - developers
---

**Apple Health can't export JSON: its built-in export is a zip archive that contains `export.xml`.** You have two routes. Convert that XML to JSON yourself (full history, raw records), or use an iPhone app such as Health.md that reads Apple Health with your permission and writes JSON files for the days and metrics you pick.

## Can Apple Health export JSON?

No. Apple's instructions for [sharing your health data](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) describe **Export All Health Data**, which produces an `export.zip` archive; the data inside is `export.xml`. There is no JSON option in the Health app. For unzipping the archive and what the XML contains, see the [Apple Health XML export guide](/blog/apple-health-xml-export/).

Apple describes [HealthKit](https://developer.apple.com/documentation/healthkit) as the on-device store apps use to read and share health data with your permission. It has quantity samples (numbers with units, such as steps) and category samples (named states, such as sleep stages). JSON from any app is that data reshaped by the app, so check which fields it keeps.

## Which route should you choose?

| You want | Route | Output |
| --- | --- | --- |
| Your full history, raw records, one time | Apple's **Export All Health Data**, then a streaming conversion ([script below](#section-convert-export-xml-to-json-yourself)) | One NDJSON file you create |
| Selected metrics as daily JSON files | Health.md folder export | One JSON file per day in a folder you choose |
| JSON POSTed to your own server | Health.md [API Endpoint](/docs/api-endpoint/) | One JSON envelope per export |
| Queries from an AI agent | Health.md CLI and [MCP](/docs/mcp/) | Query results, not files |

<div class="cta-row">
<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Export one day of Apple Health as JSON</a>
<a class="button secondary" href="/docs/reference/generated/core/summary-day.json">See the fictional JSON sample</a>
</div>

For a wider look at tools, see [best apps to export Apple Health data](/blog/best-apple-health-export-apps/).

## How do you get daily JSON files with Health.md?

Health.md writes JSON in a folder you choose, one file per day. Follow [your first iPhone export](/docs/iphone-first-export/) for screens; in short:

1. Tap **Connect Apple Health** and allow the categories you want to read.
2. Pick a writable folder in Files (iCloud Drive, On My iPhone or an Obsidian vault).
3. Choose a few metrics, such as Steps and Resting Heart Rate, and add **JSON** under the automation's **Formats**.
4. Tap **Export now**, select **Yesterday** (one completed day), and tap **Preview**.
5. Export, then open the file in your folder. Check the date and the units against the Health app.
6. Only then widen the date range. A range writes one file per day.

Data Detail sets how much each file holds: **Summary** (compact daily values), **Detailed Time-Series** (adds timestamped samples) or **Lossless Health Records** (adds the canonical HealthKit record archive). See [formats](/docs/format/).

To run it every day, follow the [daily auto-export tutorial](/blog/automatically-export-apple-health-data/). Scheduled exports are possible, but iOS treats run times as targets and can't read Health data while the iPhone is locked. See [automatic exports](/blog/automatically-export-apple-health-data/) for the limits and how to verify a run. Your first export is free; later exports need a trial, subscription or Lifetime access ([plans](/docs/paywall/)).

## What does the JSON look like?

These excerpts are copied from Health.md's fictional [summary-day.json](/docs/reference/generated/core/summary-day.json). Every file has `schema` set to `healthmd.health_data` and a `schema_version` (8 in the sample). The file is for 2026-03-15; no real person's data is shown.

```json
  "date" : "2026-03-15",
  "schema" : "healthmd.health_data",
  "schema_version" : 8,
  "time_context" : {
    "calendar_timezone" : "UTC",
    "timestamp_timezone" : "UTC"
  },
  "unit_system" : "metric",
```

```json
    "steps" : 12500,
```

```json
    "restingHeartRate" : 58,
    "heartRateSamples" : [
      {
        "metadata" : {
          "motion" : "stationary"
        },
        "timestamp" : "2026-03-15T00:30:00Z",
        "value" : 61
      },
```

(The first snippet is top-level, the second sits inside `activity` and the third inside `heart`.) Canonical units are listed in the file's `units` object; for example `steps` is `steps` and `resting_heart_rate` is `bpm`.

- **Summary versus record-level.** Summary files hold daily values for dashboards and notes. A lossless file adds `healthkit_record_archive`, with source records, units and provenance, for scripts that need exact measurements.
- **Timestamps.** Machine timestamps are UTC. `time_context.calendar_timezone` is the IANA timezone used to assign the day.
- **Missing means unknown.** A metric with no retained value is omitted, not written as `0`. Keep missing, zero, false and empty list distinct in your database.

From the fictional [lossless-day.json](/docs/reference/generated/core/lossless-day.json), one record in the archive starts like this:

```json
        "object_type_identifier" : "HKQuantityTypeIdentifierHeartRate",
        "original_uuid" : "00000000-0000-0000-0000-000000000001",
```

and ends with:

```json
          "type" : "quantity",
          "unit" : "count\/min",
          "value" : 72.25
        },
        "record_kind" : "quantity",
```

Full path lists are in the [daily JSON fields](/docs/reference/generated/core/daily-json-fields/) and [canonical JSON fields](/docs/reference/generated/core/canonical-json-fields/) references.

<div class="cta-row">
<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Export one day of Apple Health as JSON</a>
<a class="button secondary" href="/docs/reference/generated/core/lossless-day.json">See the fictional lossless sample</a>
</div>

## Convert export.xml to JSON yourself

If you want the full archive, stream it. `export.xml` can be very large, so read it incrementally with Python's [`iterparse`](https://docs.python.org/3/library/xml.etree.elementtree.html#xml.etree.ElementTree.iterparse) rather than loading the whole file. Unzip a copy first ([how](/blog/apple-health-xml-export/)). This sketch writes one JSON object per `<Record>` (NDJSON) to standard output:

```python
import json
import sys
import xml.etree.ElementTree as ET


def convert(xml_path, out):
    root = None
    for event, elem in ET.iterparse(xml_path, events=("start", "end")):
        if event == "start":
            if root is None:
                root = elem  # the <HealthData> element
            continue
        if elem.tag == "Record":
            row = dict(elem.attrib)
            row["metadata"] = {m.get("key"): m.get("value") for m in elem.findall("MetadataEntry")}
            out.write(json.dumps(row, ensure_ascii=False) + "\n")
        if elem.tag in ("Record", "Workout", "Correlation", "ActivitySummary"):
            root.clear()  # drop finished children so memory stays flat


if __name__ == "__main__":
    convert(sys.argv[1], sys.stdout)
```

Run it as `python3 xml_to_ndjson.py export.xml > records.ndjson`. We ran it on a small fictional `export.xml` (steps, heart rate and a sleep category record, plus a workout it skips) and it produced one valid JSON line per record. Values stay strings, as in the XML. Not covered: workouts, activity summaries, ECG and route files.

Before you trust the result:

- **Size.** A years-long archive holds millions of records; expect a large output file.
- **Duplicates.** The same activity can be recorded by several sources, such as an iPhone and a watch. Summing every row can overcount; keep `sourceName` and decide how to combine.
- **Time zones.** XML dates look like `2026-03-15 08:00:00 -0700`, a local time with offset. Parse the offset before grouping by day.
- **Units.** Each record carries its own `unit` attribute; category records such as sleep have none.

## How do you send JSON to your own API instead?

Health.md's API Endpoint POSTs a JSON envelope from your iPhone to a URL you control. See the [API Endpoint docs](/docs/api-endpoint/) for fields and the [private webhook guide](/blog/private-health-data-webhooks/) for a receiver. For how this fits with Apple's lack of an API, read [Does Apple Health have an API?](/blog/apple-health-api/).

## Can Android export Health Connect data to JSON?

Android has no built-in JSON export for Health Connect. Health.md for Android reads Health Connect data you authorize and writes daily JSON, CSV or Markdown files; see [Health Connect export](/health-connect-export/). Android has no Lossless Health Records archive, and its fields differ from Apple's. Health Connect limits older reads: by default, up to 30 days before permission was first granted, per [Android's read-data documentation](https://developer.android.com/health-and-fitness/health-connect/read-data).

<a class="button" href="https://play.google.com/store/apps/details?id=com.healthmd.android">Get Health.md on Google Play</a>

## Where do the JSON files stay?

The folder export writes files to a folder you choose on your own devices and whatever sync service you pick. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it. See the [privacy policy](/privacy-policy.html). For analysis in code, see [Apple Health with Python](/blog/apple-health-to-python/); for spreadsheets, [Apple Health to CSV](/apple-health-to-csv/).

## Common questions

### Does Apple Health export JSON?

No. Export All Health Data produces `export.zip` containing `export.xml`. You convert it or use an app that writes JSON.

### Is export.xml convertible to JSON?

Yes. Stream it with a parser such as the sketch above and write one JSON object per record. Handle duplicate sources and time zone offsets.

### Which JSON should I use for an LLM or script?

Use daily Summary JSON for notes, dashboards and LLM prompts; it is compact. Use Lossless Health Records only when you need exact source records. See [Health data for AI](/health-data-for-ai/).

### Can I get JSON for only one metric or one day?

Yes in Health.md: choose the metrics and a one-day range such as Yesterday. The XML route always starts from the whole archive.

### Does it work on Android?

Yes, through Health Connect and Health.md for Android, with different fields from Apple's. See the Android section above.
