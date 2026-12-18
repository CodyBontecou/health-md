---
title: "Apple Watch calories: active vs resting, how accurate they are, and how to export them"
description: "Active Energy, Resting Energy and total calories on Apple Watch, what published research says about accuracy, and how to export daily values to CSV or JSON to check them yourself."
lead: "Active Energy is the calories from movement (the Move ring), Resting Energy is the estimate of what your body burns at rest, and total is the two added together. Research puts Apple Watch energy error far above heart rate or step error, so treat the number as a trend."
date: "2026-12-11"
updated: "2026-12-11"
category: "Workflow guide"
platform: apple
related:
  - export-apple-watch-activity-rings
  - export-apple-health-weight-data
  - export-apple-health-workouts
draft: false
verified: "2026-12-11"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - apple-watch
  - activity
  - calories
  - csv
  - export
---

**What are Apple Watch calories?** **Active Energy** is calories burned by movement above rest, the number behind the Move ring. **Resting Energy** is the estimate of what your body burns at rest. **Total = Active + Resting**. A 2025 meta-analysis of 56 studies reported a mean absolute percentage error of about 4.43% for Apple Watch heart rate and 8.17% for steps, but 27.96% for energy expenditure ([University of Mississippi](https://olemiss.edu/news/2025/06/apple-watch-accuracy-study/index.html)). Use the number as a consistent trend, not an exact count.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## What are Active, Resting and total calories?

| Term | Meaning | Health.md name and unit |
| --- | --- | --- |
| Active Energy | Calories from movement above rest; the Move ring tracks it | Active Energy, `active_calories`, kcal, daily sum |
| Resting Energy | The estimate of what your body burns at rest | Resting Energy, `basal_calories`, kcal, daily sum |
| Total | Active plus Resting, which you add up yourself | Not a separate Health.md metric |

Apple Health stores these as `HKQuantityTypeIdentifierActiveEnergyBurned` and `HKQuantityTypeIdentifierBasalEnergyBurned`, per the [Health.md metric catalog](/docs/reference/generated/core/metric-catalog/). For the other rings, see the [Activity rings guide](/blog/export-apple-watch-activity-rings/).

## How accurate are Apple Watch calories?

Two published sources, each with its own scope:

- **Choe and Kang, 2025.** A systematic review and meta-analysis of 56 studies comparing the Apple Watch with reference tools found mean absolute percentage errors of 4.43% for heart rate, 8.17% for step counts and 27.96% for energy expenditure, as [reported by the University of Mississippi](https://olemiss.edu/news/2025/06/apple-watch-accuracy-study/index.html) and published in *Physiological Measurement*. This page quotes the news release figures, not the paper's full text.
- **Shcherbina et al., 2017.** A Stanford study of seven wrist-worn devices, the Apple Watch among them, in 60 volunteers. The authors report that ["No device achieved an error in EE below 20 percent"](https://pmc.ncbi.nlm.nih.gov/articles/PMC5491979/) (EE is energy expenditure). It tested devices of that time, not current ones.

Neither source gives a single error for your watch and your body. Apple says its watch uses your height, weight, gender and age to calculate the calories you burn, so the estimate depends on those inputs ([Apple Support](https://support.apple.com/en-us/HT204516)).

## How can you make the estimate more accurate?

Apple's own steps, from [Get the most accurate measurements using your Apple Watch](https://support.apple.com/en-us/HT204516):

1. Keep your height, weight, gender and age correct in your Health details.
2. Calibrate: outdoors with good GPS reception, open Workout, choose Outdoor Walk or Outdoor Run, and walk or run at your normal pace for about 20 minutes. Apple says calibration can improve calorie accuracy in the Workout app, and the watch keeps calibrating when you walk or run outside this way.

Apple does not promise a particular error after doing this, and neither does this page.

## Why don't my calorie numbers match across apps?

| Cause | What happens |
| --- | --- |
| Sources | Active Energy is summed across the sources that wrote to Health, so iPhone, Watch and other apps can add up differently from the Move ring |
| Active vs total | One app may show Active, another Active plus Resting |
| Day boundary and time zone | A day that crossed time zones, or an app with a different day cut-off, can split the totals differently |
| Day still in progress | Today's totals can still change |

These are the same caveats as in the [Activity rings guide](/blog/export-apple-watch-activity-rings/). Pick a finished day and compare before trusting a range.

## How do I check calories against my own data?

This is a personal sanity check, not calibration and not medical advice. Export several weeks of daily Active Energy and Resting Energy, plus weight (see the [weight export guide](/blog/export-apple-health-weight-data/)). If you log food, add Dietary Energy (kcal), or use a food-log export such as [MyFitnessPal](/blog/export-myfitnesspal-data/) or [Cronometer](/blog/export-cronometer-data/) or [Lose It!](/blog/export-lose-it-data/). Then in a spreadsheet:

1. Add a Total column: Active + Resting.
2. If you log food, subtract Total from food calories to get the implied daily balance.
3. Compare the weekly sum of that balance with how your weight trend moved over the same weeks.

If they point in different directions, one of the numbers is off. The Watch estimate is one candidate, and food logs and scale readings have their own error. Fictional example, 7 days, kcal:

| Day | Active | Resting | Total | Food logged | Implied balance |
| --- | --- | --- | --- | --- | --- |
| Mon | 520 | 1,650 | 2,170 | 2,100 | -70 |
| Tue | 480 | 1,650 | 2,130 | 2,250 | +120 |
| Wed | 610 | 1,660 | 2,270 | 2,100 | -170 |
| Thu | 450 | 1,650 | 2,100 | 2,300 | +200 |
| Fri | 530 | 1,655 | 2,185 | 2,050 | -135 |
| Sat | 700 | 1,660 | 2,360 | 2,600 | +240 |
| Sun | 390 | 1,650 | 2,040 | 2,000 | -40 |

These numbers are invented for illustration. They are not from a real person or device.

## How do I export Active and Resting Energy?

### Option 1: Apple's native export

In **Health**, tap your picture or initials, then **Export All Health Data**, per Apple's [Share your health data guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios). The `export.zip` holds `export.xml` with records of type `HKQuantityTypeIdentifierActiveEnergyBurned` and `HKQuantityTypeIdentifierBasalEnergyBurned`. This works without Health.md. To open it, see the [Apple Health XML export guide](/blog/apple-health-xml-export/).

### Option 2: daily files with Health.md

1. Open Health.md and authorize the Apple Health categories you want.
2. Go to **Health Metrics → Activity** and enable **Active Energy** and **Resting Energy**. Add **Weight** and **Dietary Energy** from their categories if you want them.
3. Choose **CSV**, **JSON** or **Markdown**, select a writable Files folder, and preview a known, completed day.
4. Export a date range: you get one file per day.

In CSV, the Summary rows are `Activity,Active Calories,…,kcal` and `Activity,Basal Energy,…,kcal`: Health.md labels Resting Energy as "Basal Energy" in CSV rows, and both are daily sums. Health.md does not export ring goals or the Move goal. To combine the daily CSV files, use the [Apple Health to CSV page](/apple-health-to-csv/) and [Apple Health to Excel](/blog/apple-health-to-excel/). Setup is in [your first iPhone export](/docs/iphone-first-export/).

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

Health.md is the way to get daily Active and Resting Energy into CSV files for the spreadsheet check. Apple's native `export.zip` works without it. For access and pricing see [purchase details](/docs/paywall/).

## Where do the files go?

Health.md writes the files to the folder you choose, using the local folder export workflow. A separate Health.md Cloud pilot exists, but it is opt-in, single-owner and not generally available; it is not part of these steps.

## FAQ

**Does the Move ring count resting calories?** No. The Move ring corresponds to Active Energy; Resting Energy is a separate metric.

**Is total calories = active + resting?** Yes, as a sum you calculate. Health.md exports the two as separate metrics.

**Why are Apple Watch calories so high?** This page can't say whether your number is high. The research above found energy expenditure error much larger than heart rate or step error. Check it against your own data using the steps above.

**Can I export calories to Excel?** Yes. Export Active and Resting Energy as CSV, combine the daily files, and open the result in a spreadsheet, as described above.
