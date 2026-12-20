---
title: "Walking Steadiness on iPhone: What Low Means and How to Export It"
description: "What iPhone's Walking Steadiness (OK, Low, Very Low) is, why it updates about weekly or stays blank, why Apple Watch isn't the source, and how to export it."
lead: "Walking Steadiness is an iPhone measure of how steady your gait is, sorted into OK, Low or Very Low. Here is what Apple says it means, why it may be blank, and how to keep the history as a file."
date: "2026-12-10"
updated: "2026-12-10"
category: "Export guide"
related:
  - export-apple-health-walking-asymmetry
  - apple-health-xml-export
  - export-apple-health-steps-data
draft: false
verified: "2026-12-10"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - mobility
  - export
---

**Walking Steadiness is a score from Apple Health that measures the steadiness of your gait, shown as one of three levels: OK, Low or Very Low.** iPhone records it (iPhone 8 or later, carried near your waist), not Apple Watch, and Apple's developer documentation says the system creates a sample about every 7 days, so it is a weekly number, not a daily one. To see it, open **Health → Browse → Mobility → Walking Steadiness**. To keep the history as a file, use the Health app's free **Export All Health Data** (`export.xml`) or Health.md, which writes each day's value to CSV, JSON or Markdown. This page gives no medical advice; a clinician is the right person to interpret a Low or Very Low result.

## What does Walking Steadiness measure?

Apple's [HealthKit documentation](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/applewalkingsteadiness) describes the type as a quantity sample that measures "the steadiness of the user's gait." The same page says the system automatically records samples on iPhone 8 or later, the user must carry the phone near the waist (such as in a pocket) and walk steadily on flat ground, and the user must set their height in the Health app for accuracy.

It sits beside the other iPhone mobility metrics: walking speed, step length, double support time and walking asymmetry. The [walking asymmetry guide](/blog/export-apple-health-walking-asymmetry/) has a table of all of them. Walking Steadiness is a separate classified score, not a copy of any one of those.

## What do OK, Low and Very Low mean?

Apple's [HKAppleWalkingSteadinessClassification](https://developer.apple.com/documentation/healthkit/hkapplewalkingsteadinessclassification) page defines three classifications:

| Level | Apple's description |
| --- | --- |
| OK | The stability of the user's gait is within the normal range. |
| Low | The stability of the user's gait is below normal. |
| Very Low | The stability of the user's gait is considerably below normal. |

Apple's page states no percentage cut-offs for these levels in its descriptions, so this page gives none. The Health app's **Show Information** button under **Show More Walking Steadiness Data** explains the three levels, according to Apple's [iPhone User Guide](https://support.apple.com/guide/iphone/monitor-your-walking-steadiness-iphff1bf03ed/ios). The same guide says Health can show exercises that may help: go to **Browse → Mobility → Exercises That May Improve Walking Steadiness**. If you get a Low or Very Low result, talk to a clinician.

## Why is Walking Steadiness blank or not updating?

Apple documents these conditions:

- **iPhone 8 or later is required.** Older phones do not record it.
- **The phone must be near your waist,** for example in a pocket or holster. A bag or hand is not what Apple describes.
- **You must walk steadily on flat ground.**
- **Your height must be set** in the Health app.
- **Wheelchair status must be off.** Apple says iPhone doesn't record samples if it is on.
- **The interval is about 7 days, and can be longer** if there isn't enough mobility data to calculate an accurate result.

Because of that interval, a chart with few points is normal. Nothing here says a missing week means something is wrong with the phone.

## Does Apple Watch measure walking steadiness?

Apple documents Walking Steadiness as recorded on iPhone 8 or later, with the phone carried near the waist. The sources this page uses do not describe Apple Watch recording it, so a watch worn without the phone at your waist is not a documented source. Searching "walking steadiness apple watch" is common, but the value appears in Health on your iPhone.

## How do I turn on steadiness notifications and share them?

Apple's iPhone User Guide says you can receive a notification if your steadiness becomes low or stays low. To set it up: open **Health → Summary**, tap your picture or initials, tap **Health Checklist**, then tap **Set Up for Walking Steadiness Notifications** and follow the steps. The guide also says you can automatically share these notifications with someone close to you, and points to Apple's "Share your data in Health" instructions for setup.

Sharing through Apple's feature is a live notification to a person you choose. A CSV or Markdown file is different: it is a history you hold and can hand to a clinician or family member yourself.

## How do I export my Walking Steadiness history?

### With Apple's built-in export (free)

1. Open **Health → Summary**, tap your picture or initials, then choose **Export All Health Data**.
2. Save the `export.zip`. Inside is `export.xml`.
3. Look for records of type `HKQuantityTypeIdentifierAppleWalkingSteadiness` (the weekly values). Notification events use `HKCategoryTypeIdentifierAppleWalkingSteadinessEvent`.

It is one large archive of everything. See [how to open export.xml](/blog/apple-health-xml-export/) and [Apple Health to Excel](/blog/apple-health-to-excel/) to turn it into rows.

Want each week's steadiness value in a daily CSV, JSON or Markdown file next to your other mobility metrics? Health.md for iPhone writes them to a folder you choose.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

### With Health.md

The daily file carries one Walking Steadiness field. These facts come from the generated [metric catalog](/docs/reference/generated/core/metric-catalog/):

| Item | Value |
| --- | --- |
| Field | `walking_steadiness_percent` |
| Unit | percent |
| Daily aggregation | latest |
| Roll-up | latest |
| JSON path | `mobility.walkingSteadinessPercent` |
| Apple identifier | `HKQuantityTypeIdentifierAppleWalkingSteadiness` |

Here is a **fictional** row from Health.md's generated sample day, in CSV:

```csv
Date,Category,Metric,Value,Unit
2026-03-15,Mobility,Walking Steadiness,92.0,%
```

And the same fictional day in Markdown:

```markdown
- **Walking Steadiness:** 92.0%
```

In JSON the same fictional day is `"walkingSteadinessPercent" : 92` under `mobility`. The sample CSV is downloadable at [summary-day.csv](/docs/reference/generated/core/summary-day.csv).

**What about the notification events?** The catalog lists `walking_steadiness_event` (`HKCategoryTypeIdentifierAppleWalkingSteadinessEvent`) as "Source archive only". That means it has no daily summary field and never appears as a line in your CSV or Markdown. It is written only to the source archive, which exists when **Lossless Health Records** is on, an Apple-only [Data Detail level](/docs/export/). Without it, use Apple's `export.xml` for those events.

## How do I read the file correctly?

- **Weekly samples, not daily.** Apple writes about one value every 7 days, so most days have no new sample.
- **Empty days are blank, not carried forward.** Health.md looks for the most recent Walking Steadiness sample inside each calendar day. If none was recorded that day, the field is omitted: no row in CSV, no line in Markdown. It does not repeat last week's value.
- **"Latest" means the last sample of that day.** If two samples landed on one day, the later one is used.
- **Missing is not zero.** Do not fill gaps with 0 when you chart it; connect the dots between the days that have values.
- **Percent, not a fraction.** Both CSV and JSON show 92.0, not 0.92.

## Where do exported files go?

Health.md writes files to a folder you choose on your device, using the local folder export workflow. Synced folders and anything you share follow their own providers' rules. The separate Health.md Cloud pilot is opt-in, single-owner and not generally available, and folder exports are not uploaded to it. Related guides: [steps data](/blog/export-apple-health-steps-data/) and [Apple Health to CSV](/apple-health-to-csv/). The full list of options is on the [Apple Health export](/apple-health-export/) page.

## Common questions

### What does low walking steadiness mean?

Apple defines Low as a gait stability below normal and Very Low as considerably below normal. Apple's HealthKit page gives no numeric ranges. Talk to a clinician about a Low or Very Low result.

### How often does Walking Steadiness update?

Apple's documentation says the system creates a sample every 7 days, and the interval can be longer if there isn't enough mobility data.

### Does Apple Watch track walking steadiness?

Apple documents it as an iPhone measure (iPhone 8 or later, carried near the waist). The documentation used here does not describe Apple Watch recording it.

### Can I export walking steadiness to Excel?

Yes. Export daily CSV files with Health.md and open them in Excel, or convert Apple's `export.xml`. See [Apple Health to Excel](/blog/apple-health-to-excel/).

### Why is my walking steadiness empty?

Check that your iPhone is 8 or later, carried near your waist, that you walk steadily on flat ground, that your height is set and that wheelchair status is off. It can also simply be between weekly samples.
