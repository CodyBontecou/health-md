---
title: "How to export Apple Health nutrition data (calories, macros, water, caffeine)"
description: "Apple Health has no nutrition-only export. Compare Export All Health Data, Health.md daily CSV/JSON totals and your food app's own export for calories, macros, water and caffeine."
lead: "There is no nutrition-only export in Apple Health. Here are the three routes, what each file contains, and where meal and food detail actually lives."
date: "2026-12-02"
updated: "2026-12-02"
category: "Workflow guide"
platform: apple
related:
  - export-myfitnesspal-data
  - export-cronometer-data
  - apple-health-to-excel
draft: false
verified: "2026-12-02"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - nutrition
  - csv
  - export
---

**Apple Health has no button that exports nutrition on its own.** You have three routes: **Export All Health Data** (one `export.zip` with every data type, nutrition included), **Health.md** (daily nutrition totals as CSV, JSON or Markdown, one file per day), or **your food app's own export** (MyFitnessPal, Cronometer and similar) when you need meals and individual foods.

Apple Health only contains what an app wrote to it, and usually as nutrient amounts rather than a food diary. Meal names and food items generally stay in the app where you logged them. This page does not interpret any value or suggest targets.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## Check what is in Apple Health first

1. In **Health**, open **Browse** and choose **Nutrition** (or search for it). Open a nutrient such as Protein or Water, then **Show All Data**.
2. Look at the dates and the **data source** on each entry. Your food app appears there only if it has permission to write to Health; your Health **Data Sources & Access** settings show which apps write which types.
3. If a category is empty, nothing has been synced to it. Fix that in the source app's own settings first; no exporter can add data that is not in Health.

Water and caffeine can also be logged directly in the Health app, so they may be present even when you never synced a food app.

## Which route fits

| Route | What you get | Granularity | File format | Best for |
| --- | --- | --- | --- | --- |
| **Export All Health Data** | Every Health type; nutrition as `HKQuantityTypeIdentifierDietary*` records | Individual records with dates and source | `export.zip` containing `export.xml` | A complete archive, or custom processing |
| **Health.md** | Only the nutrition metrics you select, as daily sums | One file per day | CSV, JSON or Markdown | Spreadsheets, sharing daily totals |
| **Source app export** (MyFitnessPal, Cronometer) | Whatever that app's own export contains, which can include meal and food detail | Per the app | Per the app | Meals and foods |

## Route 1: Export All Health Data

On iPhone, open **Health → Summary**, tap your picture or initials, then choose **Export All Health Data**. Apple documents this in its [Health sharing guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios).

The archive contains `export.xml`. Nutrition appears as `Record` elements whose type is an Apple HealthKit dietary identifier, such as `HKQuantityTypeIdentifierDietaryProtein`. Apple lists these in the [HKQuantityTypeIdentifier reference](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier). A record looks like this (fictional values):

```xml
<Record type="HKQuantityTypeIdentifierDietaryProtein" sourceName="Example App" unit="g" startDate="2026-03-15 12:30:00 +0000" endDate="2026-03-15 12:30:00 +0000" value="30"/>
```

The file is XML, not a spreadsheet, and each record is one entry rather than a daily total. To open or convert it, see [Apple Health XML export](/blog/apple-health-xml-export/), [Apple Health to Excel](/blog/apple-health-to-excel/) and [Apple Health to Google Sheets](/blog/apple-health-to-google-sheets/).

## Route 2: Health.md daily nutrition files

Health.md reads the Apple Health data you authorize on your iPhone and writes it to files. It does not read the XML archive.

1. Follow the [first iPhone export guide](/docs/iphone-first-export/) to grant access and pick a writable folder in Files. Grant the nutrition read permissions when asked.
2. In the metric selection, choose the **Nutrition**, **Vitamins** and **Minerals** metrics you need.
3. Choose **CSV** or **JSON** and your folder.
4. Export **one day first**, open the saved file and compare it with Health before extending the range.

The generated [metric catalog](/docs/reference/generated/core/metric-catalog/) defines these fields. All are **daily sums** of the day's records:

| Field | Unit |
| --- | --- |
| `dietary_calories` | kcal |
| `protein_g` | g |
| `carbohydrates_g` | g |
| `fat_g` | g |
| `saturated_fat_g` | g |
| `fiber_g` | g |
| `sugar_g` | g |
| `sodium_mg` | mg |
| `cholesterol_mg` | mg |
| `water_l` | **litres** (L) |
| `caffeine_mg` | mg |

The catalog also lists monounsaturated and polyunsaturated fat, and the vitamins and minerals, each with its unit in the field name. Examples are `vitamin_d_ug` (µg) and `iron_mg` (mg). Note that **water is in litres**, not millilitres or fluid ounces, so check units before combining files with another source.

In the CSV the same values are rows with friendly labels, as in the repository's fictional [sample day](/docs/reference/generated/core/summary-day.csv):

```csv
Date,Category,Metric,Value,Unit,Timestamp
2026-03-15,Nutrition,Dietary Energy,2100.0,kcal
2026-03-15,Nutrition,Protein,120.0,g
2026-03-15,Nutrition,Water,2.5,L
2026-03-15,Nutrition,Caffeine,200.0,mg
```

These are synthetic values, not a real person's data. In JSON they sit under a `nutrition` object (for example `dietaryEnergy`, `protein`, `water`), with units listed under `units`; see the [daily JSON fields reference](/docs/reference/generated/core/daily-json-fields/).

Health.md exports daily totals of the records in Apple Health. It does not recreate meal names, food items or your food app's calorie targets, and it does not promise the same figures as any source app.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Export your daily nutrition totals to CSV or JSON in a folder you choose</a>

## Route 3: when you need meals and foods

If you need what you ate at each meal, or individual food entries, use the app where you logged them. See [exporting MyFitnessPal data](/blog/export-myfitnesspal-data/) and [exporting Cronometer data](/blog/export-cronometer-data/) for their native exports and limits. Keep their meal-level rows and Health.md daily totals separate rather than adding them together.

## Common problems

- **Totals look doubled.** Two apps may write the same nutrient to Health. Check the data sources on the entries and your **Data Sources & Access** settings, and compare the same day's records before summing.
- **A day shows no value.** Nothing was recorded for that day, or Health.md lacks read access. A missing day is not a zero.
- **A day's totals changed.** If you edit or add log entries later, the records in Health change. Re-export that day.

## Privacy

Health.md writes files to a folder you choose on the device, using the local folder export workflow, and the core export needs no Health.md account. A folder synced by iCloud Drive or another provider follows that provider's rules; see [exporting health data without the cloud](/blog/export-health-data-without-the-cloud/). Health.md Cloud is a separate, opt-in, single-owner pilot that is not generally available, and the folder workflow above does not use it.

## FAQ

**Can I export just water intake?** Not with Apple's own export, which is all-or-nothing. In Health.md select only the Water metric; it is written as `water_l` in litres, a daily sum.

**Does Apple Health store individual foods?** Generally no. It stores nutrient amounts that apps write, and food names stay in the food app.

**Can I send this to my dietitian as a spreadsheet?** Export CSV with Health.md and open it in Excel or Google Sheets, keeping the Unit column. If they need meals or foods, send your food app's own export as well.

**Why are some vitamins missing?** Only nutrients your source app wrote to Health appear.
