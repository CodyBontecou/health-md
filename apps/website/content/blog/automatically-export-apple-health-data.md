---
title: "Best way to automatically export Apple Health data every day"
description: "Apple Health can't export on a schedule. Best app by destination: Health.md for daily files or Obsidian, Health Auto Export for Home Assistant or MQTT, Health Exporter & Shortcuts for a one-time price."
lead: "Apple Health can't export on a schedule, so you need an app. For daily Markdown, CSV or JSON files in a folder or Obsidian vault, use Health.md's built-in schedule; for Home Assistant, MQTT or cloud-drive pushes, Health Auto Export; for a one-time-price JSON file from a Shortcut, Health Exporter & Shortcuts."
date: "2026-12-07"
updated: "2026-12-14"
category: "Tutorial"
platform: apple
related:
  - best-apple-health-export-apps
  - health-md-vs-health-auto-export
  - export-apple-health-data-to-obsidian
draft: false
verified: "2026-12-14"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-health
  - automation
  - shortcuts
  - export
---

**Apple Health can't export on a schedule, so you need an app.** For daily Markdown, CSV or JSON files in a folder or Obsidian vault, use Health.md's built-in schedule; for Home Assistant, MQTT or cloud-drive pushes, use Health Auto Export; for a one-time-price JSON file from a Shortcut, use Health Exporter & Shortcuts. Whichever you pick, iOS treats the run time as a target rather than a guarantee, and Health data can't be read while the iPhone is locked, so the trigger matters as much as the app.

**Try one completed day by hand, then turn on a daily schedule.** [Get Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969).

## What's the best app to export Apple Health data automatically?

It depends on where the file should end up. Health.md publishes this page, so treat the Health.md row with that in mind; the other apps were checked from their App Store listings and documentation on 2026-12-14 and were not installed or tested. "Not stated" means the source doesn't say, not that the app lacks the feature.

| App | Best for | Formats | How it runs daily | Price model | Source |
| --- | --- | --- | --- | --- | --- |
| Health.md | Daily per-day files in a folder you choose or an Obsidian vault, or JSON to your own API endpoint. Also on Android via Health Connect. | Markdown, CSV, JSON (per-day files) | Built-in Daily, Weekly or Custom schedule with completed-day lookback and "Only update days that changed"; Shortcuts actions Export Yesterday's Health Data, Get Last Export Status, Turn Scheduled Export On or Off | First export free, then trial, subscription or Lifetime ([plans](/docs/paywall/)) | [Scheduling](/docs/scheduling/), [Shortcuts](/docs/shortcuts/) |
| Health Auto Export | Home Assistant, MQTT, REST API, iCloud Drive, Google Drive and Dropbox automations | PDF, CSV, JSON, Markdown, FIT, GPX | Automations to integrations; the listing puts "Automatically export data to your own or any of the integrated platforms" under Premium | Free to download; Basic one-time purchase; Premium subscription or lifetime; 7-day Premium trial | [App Store listing](https://apps.apple.com/us/app/health-auto-export-json-csv/id1115567069), [automations help](https://help.healthyapps.dev/en/health-auto-export/automations/) |
| Health Exporter & Shortcuts | One-time-price JSON or Markdown files from a Shortcut | JSON, Markdown, optional GPX routes | Shortcuts actions Export Health Data, Export Workouts, Export Medications; custom start and end dates so runs finish unattended | $2.99; "No subscriptions. No in-app purchases." | [App Store listing](https://apps.apple.com/us/app/health-exporter-shortcuts/id6759006922) |
| vitalina | Quick PDF, CSV or JSON exports from a Shortcut | PDF, CSV, JSON | Shortcuts action Export Health Data; free tier handles ranges up to 14 days and each automated run counts toward 5 free exports | Free tier; Pro is a one-time purchase | [vitalina Shortcuts tutorial](https://vitalina.app/tutorial/shortcuts) |
| DIY Shortcuts (Find Health Samples) | Free, one or two metrics | Whatever you build | A Shortcut you assemble yourself | Free | Built into Shortcuts, so no vendor listing to cite; in our experience manual to build and awkward for many metrics or history |

For a wider list see [best Apple Health export apps](/blog/best-apple-health-export-apps/) and [Health.md vs Health Auto Export](/blog/health-md-vs-health-auto-export/). Prices and features change, so check each listing before buying.

## Can the Health app export automatically on its own?

No. Apple's [Share your data in Health on iPhone](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) guide describes a manual export: on the Summary tab, tap your profile picture, then **Export All Health Data**. You get an `export.zip` containing XML with everything at once. It is useful as a one-off archive, but you start it by hand each time. See [how to open an Apple Health XML export](/blog/apple-health-xml-export/).

## How do you set up a daily schedule in Health.md?

Steps follow the [scheduling guide](/docs/scheduling/).

1. Set up a profile (see [export profiles](/docs/export-profiles/)). Run one completed day by hand and open the saved file before you automate anything.
2. On iPhone, open **Automations**, choose the automation, then tap **Schedule**. Enable it, pick Daily, Weekly or Custom, set the time, and start with a one-day completed-day lookback.
3. Choose where files go: a folder you pick (an Obsidian vault or an iCloud Drive folder), or an [API endpoint](/docs/api-endpoint/) you configure. See [private health data webhooks](/blog/private-health-data-webhooks/) for the endpoint side.

### What does the lookback do?

Every run re-exports the whole configured window, including dates exported before. A three-day lookback covers yesterday and the two days before it.

### What does "Only update days that changed" do?

It is on by default for new iPhone schedules. It rewrites only days whose Health data was added, edited or deleted since the last successful run, days whose file is missing, and today and yesterday. Unchanged days are left alone, so iCloud or Obsidian Sync don't re-upload identical notes. For a vault setup see [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/).

### What does it cost?

In the phone release, scheduled and manual exports need an active trial, subscription, Lifetime purchase, or preserved permanent access after one free export. The store sheet shows current offers; see [plans, trials and restore](/docs/paywall/).

## Which Shortcuts trigger actually works with a locked iPhone?

HealthKit data can't be read while the iPhone is locked, so a 3 a.m. **Time of Day** automation often fails: the Shortcut runs, but the Health read is blocked. Pick a trigger that fires when you are likely to be using the phone. Two patterns:

1. **A morning Time of Day automation** set to a time you normally have the phone unlocked, such as after you've picked it up and had breakfast.
2. **A trigger that fires while the phone is in use**, such as a Sleep Focus turning off (**When waking up**) or opening an app you check every morning.

An app-open trigger can fire several times a day, so use it only if repeated runs are acceptable. Both patterns are [personal automations](https://support.apple.com/guide/shortcuts/apd690170742/ios) built from [event triggers](https://support.apple.com/guide/shortcuts/apd932ff833f/ios). Apple's guide says you can enable an automation to run without asking; otherwise you get a notification asking you to run it.

Recipe, using Health.md's [Shortcuts actions](/docs/shortcuts/):

1. Create the automation with one of the triggers above.
2. Add **Export Yesterday's Health Data**.
3. Add **Get Last Export Status**, then a notification.

Allowing a Shortcut to run while locked doesn't unlock Health data; Health.md keeps the request and shows **Health Export Needs Attention**. Ordinary Shortcuts exports write to the iPhone folder and don't switch to an API endpoint. Yesterday includes sleep whose night began yesterday ([sleep dates](/docs/sleep-date-attribution/)). Health.md doesn't promise an exact run time.

## What does iOS guarantee about background exports?

Not much, and this applies to every Apple Health export app.

- The scheduled time is a target. iOS decides when background work runs.
- A locked iPhone blocks HealthKit reads. Allowing a Shortcut to run while locked doesn't unlock Health data.
- A missed run shows as pending in Health.md. Unlock the iPhone, open the app and let it recover.
- Retry from history starts a new run using your current settings and destination, so check them first.

## When is Health Auto Export or a one-time-price app the better choice?

**Health Auto Export** is the better choice when your destination is Home Assistant, MQTT, a REST API or Google Drive or Dropbox, because it documents those as built-in automation types on its [automations help page](https://help.healthyapps.dev/en/health-auto-export/automations/). See also [Apple Health to Home Assistant](/blog/apple-health-home-assistant/). Its listing puts automatic exports under Premium.

**Health Exporter & Shortcuts** is the better choice if you want to pay once ($2.99 per its listing) and build your own Shortcut around JSON or Markdown output, with optional GPX routes.

**vitalina** suits occasional PDF, CSV or JSON exports from a Shortcut; per its tutorial, free runs are limited to 14-day ranges and 5 exports in total.

Choose Health.md when you want per-day files in a folder or [Obsidian vault](/blog/export-apple-health-data-to-obsidian/), or JSON posted to [your own endpoint](/blog/private-health-data-webhooks/). For JSON details see [export Apple Health data to JSON](/blog/export-apple-health-data-to-json/).

## How do you verify your first automatic run?

1. **Check the schedule.** Confirm it is enabled, note the next occurrence and read the last result.
2. **Open the real output.** Open the file in your folder, or check your endpoint's log, for the expected date.
3. **Check the content.** Look at units, dates and missing metrics. A notification or a "next run" label isn't proof that data was written, and a saved file isn't proof of complete source capture.

Once a file looks right, our [Google Sheets guide](/blog/apple-health-to-google-sheets/) shows how to import daily CSVs and append new days. To turn scheduled CSV files into a workbook, see the [Apple Health to Excel guide](/blog/apple-health-to-excel/).

Ready? Try one completed day by hand, then turn on a daily schedule: [Health.md on the App Store](https://apps.apple.com/us/app/health-md/id6757763969).

## What about Android?

Health Connect background exports have different permissions and purchase requirements. See the [Android guide](/docs/android/) and [Health Connect export](/health-connect-export/).

## FAQ

### What's the best app to automatically export Apple Health data?

It depends on the destination: Health.md for daily Markdown, CSV or JSON files in a folder or Obsidian vault, Health Auto Export for Home Assistant, MQTT or cloud-drive pushes, and Health Exporter & Shortcuts for a one-time-price JSON file from a Shortcut. Health.md publishes this page; see the table above, checked 2026-12-14.

### Why does my Shortcuts health export fail at night?

A locked iPhone can't be read by HealthKit, so a 3 a.m. Time of Day automation often fails. Use a morning time you're normally unlocked, or a trigger such as Sleep Focus turning off.

### Does Apple Health export automatically?

No. Apple's Export All Health Data is manual and produces one XML archive.

### Can Shortcuts export Apple Health data every day?

Yes, if the export app provides Shortcuts actions. A Time of Day automation can run an export action daily, subject to the iOS limits above.

### Why didn't my scheduled export run overnight?

iOS treats the time as a target, and a locked iPhone blocks Health reads. Unlock, open Health.md, and check pending work and history.

### Does Health.md upload my data?

Folder exports are written only to the folder you choose. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it. See the [privacy policy](/privacy-policy.html#cloud).

Using a WHOOP? See [how to export WHOOP data and get daily files](/blog/export-whoop-data/): WHOOP has no scheduled export, but what it shares to Apple Health can be scheduled here.
