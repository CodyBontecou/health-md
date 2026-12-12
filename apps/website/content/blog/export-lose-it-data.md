---
title: "How to export Lose It! data (and what goes to Apple Health)"
description: "Export Lose It! data at my.loseit.com via loseit.com/export/data. No weight-only export. Or save Apple Health and Health Connect records as daily CSV."
lead: "Lose It! exports everything at once from a web browser. Here are the official steps, what its help center doesn't say, and how shared records become daily files."
date: "2026-12-12"
updated: "2026-12-12"
verified: "2026-12-12"
verified_by: "Claude (agent)"
verified_method: traced
platform: both
category: "Workflow guide"
related:
  - export-myfitnesspal-data
  - export-cronometer-data
  - export-apple-health-weight-data
draft: false
tags:
  - lose-it
  - nutrition
  - csv
  - apple-health
  - health-connect
---

**To export Lose It! data, sign in at my.loseit.com in a web browser, then open loseit.com/export/data; the download starts automatically within a few seconds.** Lose It!'s [How to Download Your Data](https://loseit.zendesk.com/hc/en-us/articles/47497914864916-How-to-Download-Your-Data) article says [you can't export weight history on its own](https://loseit.zendesk.com/hc/en-us/articles/47497914864916-How-to-Download-Your-Data): you download all your Lose It! data, which includes your complete weight log history. [Importing data back into Lose It! isn't possible](https://loseit.zendesk.com/hc/en-us/articles/47497914864916-How-to-Download-Your-Data) either.

You don't need Health.md for that download. Health.md is for a different job: daily CSV, JSON or Markdown files from records Lose It! has already shared to Apple Health or Health Connect.

## How do I download my Lose It! data?

Lose It!'s help article (updated December 4, 2026; checked December 12, 2026) gives these steps:

1. Use a **web browser**, not the mobile app.
2. Sign in at **my.loseit.com** with your email and password, or with Sign in with Apple.
3. Go to **loseit.com/export/data**. The download starts automatically within a few seconds.

## What does the Lose It! download contain?

| Question | What Lose It!'s article says |
| --- | --- |
| Where do I download it? | Web browser only, at loseit.com/export/data |
| Can I download only my weight history? | No. You download all your data, including the complete weight log history |
| Can I import the data back into Lose It!? | No |
| File format | Not stated |
| List of files | Not stated |
| Premium required? | Not stated |
| Anything excluded? | Not stated |

Lose It!'s help article doesn't say what format the download uses, which files it contains, whether a paid plan is needed, or whether anything is left out. Open the download and check the dates, units and column headers before you use or combine the files.

## Which route should I choose?

| What you need | Start with |
| --- | --- |
| Your full account history | The Lose It! download |
| A spreadsheet of selected daily nutrition, weight or steps that keeps updating | Apple Health or Health Connect, then Health.md |
| Moving to another tracker | The Lose It! download; check the new app's own import documentation. Health.md doesn't import Lose It! files |

For comparable guides, see [MyFitnessPal](/blog/export-myfitnesspal-data/) and [Cronometer](/blog/export-cronometer-data/).

## What does Lose It! share with Apple Health on iPhone?

These directions come from Lose It!'s [Using Apple Health With Lose It!](https://loseit.zendesk.com/hc/en-us/articles/47773580085140-Using-Apple-Health-With-Lose-It) article (updated April 1, 2026).

**Lose It! to Apple Health:** weight, food and exercise. Premium users with a matching custom goal can also send nutrient goals, blood pressure, blood glucose, BMI and body fat.

**Apple Health to Lose It!:**

- Weight.
- Dietary Energy from other apps, if you grant read permission. Those foods show a heart icon in the Lose It! log.
- Exercise, only if the Steps (iPhone or Apple Watch) integration is connected.
- Premium extras with matching custom goals: nutrients, blood pressure, blood glucose, BMI, body fat, sleep and water.

The article states: "Syncing historical data from Apple Health to Lose It! is not currently supported." Past weight entries can't be imported or backdated.

## What does Lose It! share with Health Connect on Android?

These directions come from Lose It!'s [Using Health Connect With Lose It!](https://loseit.zendesk.com/hc/en-us/articles/47650100219028-Using-Health-Connect-With-Lose-It) article (updated July 23, 2026).

- **Lose It! writes** nutrition (calories, macronutrients and micronutrients), weight, workouts logged in Lose It!, and manually entered steps.
- **Lose It! reads** steps, workouts and active calories, and weight.

To set it up, update Lose It!, then open **Profile → Automatic Tracking → View All → Health Connect → Manage data and access**. Under Your health apps choose Lose It!, allow all categories or pick some, and return to Lose It!. Health Connect doesn't record steps or workouts itself, and data can take a few minutes to appear after you grant permissions.

Seeing steps or workouts inside Lose It! doesn't mean Lose It! wrote them out: the read and write lists differ. Check Health Connect for the records you need.

## How do I save Lose It! records as daily files with Health.md?

First check one finished day in Apple Health or Health Connect: look for Dietary Energy, protein or weight that you recognize. If the records appear in Apple Health or Health Connect, continue:

- [Get Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969)
- [Get Health.md on Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android)

1. Grant Health.md read access to the relevant categories. On Android, choose the **Health Connect** source.
2. Select the **Nutrition** metrics or other measurements you verified. Start with one completed day and a writable folder.
3. Choose **CSV** for a table, **JSON** for structured processing or **Markdown** for daily notes.
4. Preview, export and open the saved file. Compare its date, values, units and destination with the source before extending the range.

Use the [Apple Health to CSV](/apple-health-to-csv/) page or the [Health Connect export](/health-connect-export/) page for an overview, and the [Android guide](/docs/android/) for setup. Health.md exports daily totals of what's in the health store. It doesn't read your Lose It! account, import Lose It! files, or recreate Lose It!'s food-level log, meal names, recipes or budgets. To keep the files beside daily notes, see the [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/) and [Health Connect to Obsidian](/blog/export-health-connect-to-obsidian/) guides. For weight specifically, read the [weight export guide](/blog/export-apple-health-weight-data/).

## Why can totals differ from the Lose It! app?

- Other apps can also write Dietary Energy or steps, so the health-store total isn't automatically Lose It!-only.
- Timezone and calendar-day boundaries can move a record to a different day.
- Several apps writing weight can create duplicates; check the source of each record.
- A missing value means unknown, not zero.

## What are the history limits?

Health Connect normally lets an app read data from up to 30 days before it was first granted permission, plus everything after. Older reads need extra permission; see [Android's history guidance](https://developer.android.com/health-and-fitness/health-connect/read-data#read-older-data). On iPhone, Lose It! says historical data can't be synced from Apple Health into Lose It!, and records Lose It! never wrote to the health store can't be exported from it later. For your full history, use the Lose It! download.

## Where do the exported files go?

The local Health.md folder workflow requires no Health.md account and creates no Health.md server copy by default. Synced folders, spreadsheets and recipients follow their own storage policies, so review the actual file before sharing it.

The separate, optional, single-owner Health.md Cloud pilot retains only API exports intentionally uploaded to it. There is no public signup, no automatic device sync, and the pilot is not generally available. This folder workflow does not upload to it. Read the [retention policy](/privacy-policy.html#retention) before choosing a destination.

## Common questions

**Can I export just my weight history from Lose It!?** No. Lose It! says you can't export weight history on its own; the download includes all your data.

**Can I export Lose It! data from the app?** Lose It!'s help article says to use a web browser.

**Can I import data into Lose It!?** No, according to Lose It!'s help article.

**Does Lose It! sync food to Apple Health?** Yes. Lose It! sends weight, food and exercise to Apple Health.

**Does Lose It! work with Health Connect?** Yes. It writes nutrition, weight, workouts logged in Lose It! and manually entered steps, and reads steps, workouts, active calories and weight.
