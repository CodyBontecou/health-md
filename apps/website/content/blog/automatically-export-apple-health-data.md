---
title: "How to automatically export Apple Health data every day"
description: "Apple Health has no scheduled export. Two routes automate daily exports on iPhone: an app schedule or a Shortcuts automation. Learn the iOS limits and how to verify a run."
lead: "Apple's Health app can't export on a schedule. You need an export app with a schedule, or a Shortcuts automation that runs an app's export action."
date: "2026-12-07"
updated: "2026-12-07"
category: "Tutorial"
platform: apple
related:
  - best-apple-health-export-apps
  - health-md-vs-health-auto-export
  - export-apple-health-data-to-obsidian
draft: false
verified: "2026-12-07"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - automation
  - shortcuts
  - export
---

**Apple's Health app has no scheduled export.** Its Export All Health Data is a manual, all-at-once archive. To get a file each morning on iPhone you have two routes: an export app with its own schedule, or a Shortcuts personal automation that runs an app's export action. Either way, iOS treats the run time as a target rather than a guarantee, and Health data can't be read while the iPhone is locked.

## Can the Health app export automatically on its own?

No. Apple's [Share your data in Health on iPhone](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) guide describes a manual export: on the Summary tab, tap your profile picture, then **Export All Health Data**. You get an `export.zip` containing XML with everything at once. It is useful as a one-off archive, but you start it by hand each time. See [how to open an Apple Health XML export](/blog/apple-health-xml-export/).

## Route 1: how do you schedule an export in an export app?

Health.md is used as the example here. Steps follow its [scheduling guide](/docs/scheduling/).

1. Set up a profile (see [export profiles](/docs/export-profiles/)). Run one completed day by hand and open the saved file before you automate anything.
2. On iPhone, open **Automations**, choose the automation, then tap **Schedule**. Enable it, pick Daily, Weekly or Custom, set the time, and start with a one-day completed-day lookback.
3. Choose where files go: a folder you pick (an Obsidian vault or an iCloud Drive folder), or an [API endpoint](/docs/api-endpoint/) you configure. See [private health data webhooks](/blog/private-health-data-webhooks/) for the endpoint side.

**Try one completed day by hand, then turn on a daily schedule.** [Get Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969).

### What does the lookback do?

Every run re-exports the whole configured window, including dates exported before. A three-day lookback covers yesterday and the two days before it.

### What does "Only update days that changed" do?

It is on by default for new iPhone schedules. It rewrites only days whose Health data was added, edited or deleted since the last successful run, days whose file is missing, and today and yesterday. Unchanged days are left alone, so iCloud or Obsidian Sync don't re-upload identical notes. For a vault setup see [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/).

### What does it cost?

In the phone release, scheduled and manual exports need an active trial, subscription, Lifetime purchase, or preserved permanent access after one free export. The store sheet shows current offers; see [plans, trials and restore](/docs/paywall/).

## Route 2: can Shortcuts export Apple Health data every day?

Yes, with an app that exposes export actions. Health.md's [Shortcuts actions](/docs/shortcuts/) cover exporting yesterday, one date, a range or the last N days, getting the last export status, and turning the schedule on or off. The action names are **Export Yesterday's Health Data**, **Get Last Export Status** and **Turn Scheduled Export On or Off**.

Morning automation recipe:

1. Create a **Time of Day** automation ([Apple's event triggers](https://support.apple.com/guide/shortcuts/apd932ff833f/ios)).
2. Add **Export Yesterday's Health Data**.
3. Add **Get Last Export Status**, then a notification.

Apple's [Shortcuts guide](https://support.apple.com/guide/shortcuts/apd690170742/ios) says you can enable an automation to run without asking; otherwise you get a notification asking you to run it. Ordinary Shortcuts exports write to the iPhone folder and don't switch to an API endpoint. Yesterday includes sleep whose night began yesterday ([sleep dates](/docs/sleep-date-attribution/)).

## What does iOS guarantee about background exports?

Not much, and this applies to every Apple Health export app.

- The scheduled time is a target. iOS decides when background work runs.
- A locked iPhone blocks HealthKit reads. Allowing a Shortcut to run while locked doesn't unlock Health data.
- A missed run shows as pending in Health.md. Unlock the iPhone, open the app and let it recover.
- Retry from history starts a new run using your current settings and destination, so check them first.

## Which other apps automate Apple Health exports?

Several. Health Auto Export documents built-in Home Assistant, MQTT and cloud-drive automations on its [automations help page](https://help.healthyapps.dev/en/health-auto-export/automations/), which is worth considering if one of those is your destination. For a wider view see [best Apple Health export apps](/blog/best-apple-health-export-apps/) and [Health.md vs Health Auto Export](/blog/health-md-vs-health-auto-export/).

## How do you verify your first automatic run?

1. **Check the schedule.** Confirm it is enabled, note the next occurrence and read the last result.
2. **Open the real output.** Open the file in your folder, or check your endpoint's log, for the expected date.
3. **Check the content.** Look at units, dates and missing metrics. A notification or a "next run" label isn't proof that data was written, and a saved file isn't proof of complete source capture.

Once a file looks right, our [Google Sheets guide](/blog/apple-health-to-google-sheets/) shows how to import daily CSVs and append new days.

Ready? Try one completed day by hand, then turn on a daily schedule: [Health.md on the App Store](https://apps.apple.com/us/app/health-md/id6757763969).

## What about Android?

Health Connect background exports have different permissions and purchase requirements. See the [Android guide](/docs/android/) and [Health Connect export](/health-connect-export/).

## FAQ

### Does Apple Health export automatically?

No. Apple's Export All Health Data is manual and produces one XML archive.

### Can Shortcuts export Apple Health data every day?

Yes, if the export app provides Shortcuts actions. A Time of Day automation can run an export action daily, subject to the iOS limits above.

### Why didn't my scheduled export run overnight?

iOS treats the time as a target, and a locked iPhone blocks Health reads. Unlock, open Health.md, and check pending work and history.

### Does Health.md upload my data?

Folder exports are written only to the folder you choose. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available; see the retention section of the [privacy policy](/privacy-policy.html#retention).
