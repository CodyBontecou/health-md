---
title: "Export Apple Watch Activity rings (Move, Exercise, Stand)"
description: "Get your Apple Watch Activity rings history as a file: Apple's native export.zip, or one CSV or JSON file per day with Move, Exercise and Stand totals using Health.md."
lead: "Rings are not workouts. Apple's Export All Health Data gives you one large export.xml. Health.md writes one file per day with Active Energy, Exercise Time and Stand Hours totals. Goals and ring-closed status are not in those daily files."
date: "2026-11-25"
updated: "2026-11-25"
category: "Workflow guide"
platform: apple
related:
  - export-apple-health-workouts
  - export-apple-health-steps-data
  - apple-watch-calories-active-resting-export
draft: false
verified: "2026-11-25"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - apple-watch
  - activity
  - csv
  - export
---

**Can you export Activity rings history?** Yes, in two ways, and neither is a button in the Fitness app. Apple's own route is **Health → your picture or initials → Export All Health Data**, which produces `export.zip` with everything in one large `export.xml`. The Health.md route writes **one file per day** (CSV, JSON or Markdown) with the daily **totals** behind the rings: Active Energy, Exercise Time and Stand Hours. Rings are daily totals measured against goals; they are not the same as workouts, which are individual sessions. For sessions, see the [workouts guide](/blog/export-apple-health-workouts/).

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

Manual export runs on your iPhone and does not require a Mac. For current access and pricing, see [purchase details](/docs/paywall/).

## Rings versus workouts

A workout is one recorded session with a start and end. The Move, Exercise and Stand rings summarize a whole day, including time outside any workout. If you want per-session records, use the [workouts guide](/blog/export-apple-health-workouts/). The rest of this page is about daily ring totals.

## Option 1: Apple's native export

Apple's [Share your health data guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) describes the export:

1. Open the **Health** app and tap your picture or initials.
2. Tap **Export All Health Data** and save or share `export.zip`.

Inside is `export.xml`, which holds your Health records, workouts included, in one large XML file. It is not a spreadsheet. To open it and convert it, see the [Apple Health XML export guide](/blog/apple-health-xml-export/).

Apple's HealthKit documentation describes an activity summary ([`HKActivitySummary`](https://developer.apple.com/documentation/healthkit/hkactivitysummary)) that carries the Move, Exercise and Stand values together with their goals. If you need your goals, Apple's archive is the route to check. This page does not name the XML attribute spellings, because they were not checked against a real export.

## Option 2: daily ring totals with Health.md

1. Open Health.md and authorize the Apple Health categories you want.
2. Go to **Health Metrics → Activity** and enable **Active Energy**, **Exercise Time** and **Stand Hours**. Add **Stand Time** or **Move Time** if you want them.
3. Choose **CSV** or **JSON** as the format.
4. Select a writable Files folder, pick one known, completed day, and tap **Preview** to check the values.
5. Export, then open the saved file in your folder to confirm it was written.

Setup and folder selection are covered in [your first iPhone export](/docs/iphone-first-export/).

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

Each ring maps to these Health.md metrics, per the [metric catalog](/docs/reference/generated/core/metric-catalog/):

| Ring | Health.md metric | Key | Unit | Daily value |
| --- | --- | --- | --- | --- |
| Move | Active Energy ([what it means and how accurate it is](/blog/apple-watch-calories-active-resting-export/)) | `active_calories` | kcal | Sum |
| Exercise | Exercise Time | `exercise_minutes` | min | Sum |
| Stand | Stand Hours | `stand_hours` | hours | Count of hours with a stand |
| Stand (minutes) | Stand Time | `stand_time_minutes` | min | Sum |
| Move (Move-time mode) | Move Time | `move_minutes` | min | Sum |

CSV files use the header `Date,Category,Metric,Value,Unit,Timestamp`, with these rows under the Activity category. Summary rows have five fields and omit the timestamp. JSON files carry the same values with a units object that lists each unit.

## What's not in the daily files

Ring **goals**, **ring-closed** status and award badges are not daily summary fields. Health.md has an Activity Summary record type, but it is archive-only, and its documented observed fields are just the date and active energy. If you need goals, use Apple's `export.zip`.

## Check one known day against the Fitness app

Pick a finished day and compare the exported totals with that day's rings in the Fitness app. Don't expect an exact match:

- **Sources:** Active Energy is summed across the sources that wrote to Health, which can differ from the Move ring.
- **Time zones:** a day that crossed time zones may line up differently.
- **iPhone-only days:** days without a watch may have different data.

If the numbers are close and the difference is explainable, export the range you want. If today's day is still in progress, its totals can still change.

## Into Excel or Google Sheets

A date-range CSV export is one file per day. Combine them with the local combiner on [Apple Health to CSV](/apple-health-to-csv/), then follow [Apple Health to Excel](/blog/apple-health-to-excel/). For the other formats and the full list of options, see [how to export Apple Health data](/apple-health-export/).

## Where the files go

Health.md writes the files to the folder you choose on your device, using the local folder export workflow. A separate Health.md Cloud pilot exists, but it is opt-in, single-owner and not generally available; it is not part of these steps.

## FAQ

**Can I export rings from the Fitness app?** No Fitness-app export is documented. Apple documents the export in the Health app.

**Does it include ring goals?** Health.md's daily files do not. Apple's native `export.zip` is the route to check.

**Can I export only one month?** With Health.md, yes: select a date range. Apple's native export always covers all your health data.

**Does it work without an Apple Watch?** Health.md reads what is in Apple Health. An iPhone can record some Move data without a watch, but Exercise and Stand may be missing, so preview a known day first.
