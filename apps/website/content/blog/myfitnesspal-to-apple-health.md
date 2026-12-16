---
title: "Connect MyFitnessPal to Apple Health: what syncs, limits, and fixes"
description: "Turn on HealthKit Sharing in MyFitnessPal, see which data moves in each direction, and work through an ordered checklist when MyFitnessPal stops syncing with Apple Health."
lead: "MyFitnessPal and Apple Health sync in two directions with different rules. Here is the menu path, which data goes which way, the limits MyFitnessPal documents, a fix checklist, and how to save the shared nutrition and weight as daily files."
date: "2026-12-16"
updated: "2026-12-16"
verified: "2026-12-16"
verified_by: "Claude (agent)"
verified_method: traced
platform: both
category: "Workflow guide"
related:
  - export-myfitnesspal-data
  - export-cronometer-data
  - strava-to-apple-health
draft: false
tags:
  - myfitnesspal
  - apple-health
  - nutrition
  - weight
---

**How do I connect MyFitnessPal to Apple Health? In MyFitnessPal, tap More (or the profile icon), go to Settings → Sharing & Privacy → HealthKit Sharing, and authorize the categories you want to share.** Later permission changes are made in the iPhone's Health access settings (Data Access & Devices → MyFitnessPal), not inside MyFitnessPal. Food and weight go to Apple Health, exercise and sleep come in from it; the [table below](#section-myfitnesspal-and-apple-health-which-direction-is-which) shows each direction. I last checked this path against MyFitnessPal's [Apple Health connection and syncing](https://support.myfitnesspal.com/hc/en-us/articles/360032271092-Apple-Health-connection-and-syncing) article, as quoted in our [MyFitnessPal export guide](/blog/export-myfitnesspal-data/), on 2026-12-16; if MyFitnessPal changes its menus, trust MyFitnessPal over this page.

Using Strava? See [Connect Strava to Apple Health](/blog/strava-to-apple-health/).

## MyFitnessPal and Apple Health: which direction is which?

| Direction | What moves | Key limit (per MyFitnessPal) |
| --- | --- | --- |
| MyFitnessPal → Apple Health | Food as meal summaries and supported nutrients; weight | Original food timestamps, caffeine and vitamin A do not sync |
| Apple Health → MyFitnessPal | Exercise and sleep; weight | What MyFitnessPal reads is set by the categories you authorize; seeing data inside MyFitnessPal doesn't mean MyFitnessPal wrote it out |
| Exercise logged in MyFitnessPal | Does not go to Apple Health | MyFitnessPal states exercise flows in, not out |

Weight moves both ways, so check the source and value of a weight record before relying on it.

## How do I turn it on and check permissions?

1. In MyFitnessPal, open **More** (or the profile icon) → **Settings → Sharing & Privacy → HealthKit Sharing**.
2. Authorize the categories you intend to share.
3. To review later, open the iPhone's **Settings → Health → Data Access & Devices → MyFitnessPal** (on newer iOS the Health entry may sit under **Settings → Apps**). MyFitnessPal's app won't show these toggles.

## What doesn't sync, and what surprises people

- **Food timestamps.** Original meal times don't reach Apple Health. A timestamp on a Health record should not be assumed to be the meal time.
- **Caffeine and vitamin A** don't sync.
- **Exercise out of MyFitnessPal** doesn't sync.
- **History from before the connection.** I couldn't confirm a documented backfill, so don't expect old diary entries to appear. MyFitnessPal doesn't say here otherwise; test with a new entry.
- **Several MyFitnessPal accounts on one iPhone.** MyFitnessPal advises against connecting Apple Health in that case, because Health can't separate the accounts.

## MyFitnessPal not syncing with Apple Health: fix list

Work through these in order and stop when records appear. MyFitnessPal's own article was not readable by the tool used for this page, so the list uses only steps that are generic or already sourced; trust MyFitnessPal's article for any step it adds.

1. **Check the categories** in iPhone Settings → Health → Data Access & Devices → MyFitnessPal. A category that is off won't move.
2. **Add a manual test entry**, such as a weight, in MyFitnessPal and see whether it appears in the Health app. Open the record and check its source.
3. **Look for a manual sync option** in MyFitnessPal's HealthKit Sharing screen. This page doesn't claim one exists.
4. **Disconnect and connect again** in HealthKit Sharing, then reauthorize the categories.
5. **Reinstall only after a backup.** Unsynced data in the app can be lost, so confirm your diary is saved to your account first.
6. **Contact MyFitnessPal support** through its support form.

## Steps and exercise calories: what does MyFitnessPal say?

MyFitnessPal's documented direction is that exercise and sleep come in from Apple Health. Where its step count comes from, and exactly how exercise calories adjust your goal with Apple Health data, isn't covered by the sources used here: MyFitnessPal doesn't say on this page. Check the MyFitnessPal article directly.

## What if two nutrition apps write to Apple Health?

If another nutrition app, such as [Cronometer](/blog/export-cronometer-data/) or [Lose It!](/blog/export-lose-it-data/), also writes to Apple Health, totals can double. Open the record in the Health app and check its source. This page doesn't claim either app removes duplicates.

## How do I save the shared data as files with Health.md?

Once MyFitnessPal's records are in Apple Health, Health.md can write one CSV, JSON or Markdown file per day with the nutrition and weight metrics you select.

1. Open Health.md and grant read access to the nutrition and weight categories.
2. Pick a destination folder.
3. Export one day you know has MyFitnessPal data.
4. Open the file and compare it with the Health app.

Limits: Health.md reads Apple Health. It doesn't connect to your MyFitnessPal account, doesn't unlock MyFitnessPal's paid CSV export, and can't recover meal times or individual foods. For MyFitnessPal's own CSV and reports, see [Export MyFitnessPal data](/blog/export-myfitnesspal-data/). For weight files see [Export Apple Health weight data](/blog/export-apple-health-weight-data/), and to open a CSV see [Apple Health to Excel](/blog/apple-health-to-excel/).

The MyFitnessPal connection itself doesn't need Health.md. Once your MyFitnessPal records show in the Health app, get Health.md for [iPhone](https://apps.apple.com/us/app/health-md/id6757763969). More background is on the [Apple Health export](/apple-health-export/) page.

## On Android?

MyFitnessPal uses Health Connect on Android instead. See [Export MyFitnessPal data](/blog/export-myfitnesspal-data/) for its sourced limits and [Health Connect export](/health-connect-export/) for saving the data. Health.md is on [Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android).

## Is exporting nutrition data private?

The local folder export needs no Health.md account and creates no Health.md server copy by default; files go to the folder you choose, and any synced-folder service you use keeps its own handling. The Health.md Cloud pilot is separate, opt-in and single-owner, has no public signup and is not generally available; the folder workflow doesn't upload to it. See [exporting health data without the cloud](/blog/export-health-data-without-the-cloud/).

## FAQ

**Does MyFitnessPal sync with Apple Health?** Yes, once HealthKit Sharing is on: food and weight go out, exercise and sleep come in, and weight moves both ways.

**How do I force MyFitnessPal to sync with Apple Health?** This page can't confirm a documented manual sync. Add a test entry, check permissions, then reconnect (fix list above).

**Why isn't MyFitnessPal updating my steps?** MyFitnessPal doesn't say, in the sources used here, where steps come from. Check the Health categories you authorized and MyFitnessPal's article.

**Does exercise logged in MyFitnessPal go to Apple Health?** No; per MyFitnessPal, exercise comes in, not out.

**Can I import my old MyFitnessPal history into Apple Health?** No documented route; Health.md doesn't do it either, since it reads Apple Health only.
