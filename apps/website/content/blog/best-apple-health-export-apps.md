---
title: "Best apps to export Apple Health data in 2026: which to pick for each job"
description: "Best free backup: Apple's export. Obsidian notes and Android: Health.md. MQTT: Health Auto Export. Doctor PDF: HealthSave. Record CSV: HealthExport."
lead: "One named pick per job: Apple's export for a free backup, Health.md for Obsidian notes and Android, Health Auto Export for automations, HealthSave for a doctor PDF, HealthExport for record-level CSV."
date: "2026-12-06"
updated: "2026-12-14"
category: "App comparison"
platform: apple
related:
  - health-md-vs-health-auto-export
  - apple-health-xml-export
  - export-apple-health-data-to-obsidian
draft: false
verified: "2026-12-14"
verified_by: "Codex (agent)"
verified_method: traced
tags:
  - apple-health
  - comparison
  - export
  - csv
---

**There is no single best Apple Health export app; the best one is the one that writes the file you need.** Apple's built-in export is the best free full backup. Health.md is best for daily Markdown/Obsidian notes and CSV/JSON files in your own folder, and it is the only one here that also runs on Android. Health Auto Export is best for cloud-drive, REST, MQTT and Home Assistant automations. HealthSave is best for a doctor PDF with a one-time price. HealthExport is best for record-level CSV and GPX routes. For spreadsheets, see our [Google Sheets guide](/blog/apple-health-to-google-sheets/). For a JSON file for your own script, see [how to export Apple Health data to JSON](/blog/export-apple-health-data-to-json/). To set up a daily export, see [how to automatically export Apple Health data](/blog/automatically-export-apple-health-data/).

## Which app is best for each job?

<div class="article-table-scroll" role="region" aria-label="Best Apple Health export app for each job" tabindex="0">

| Best for | App | Runs on | Price model | Output |
|---|---|---|---|---|
| Free full backup | Apple Health built-in export | iPhone (part of the Health app) | Part of the Health app | XML |
| Daily Markdown/Obsidian notes, folder CSV/JSON, Android | Health.md | iPhone; Android through Health Connect | First export free; weekly or yearly subscription (7-day trial for eligible subscribers) or one-time Lifetime | Markdown, CSV, JSON, Obsidian Bases, PDF Clinician Report |
| Cloud-drive, REST, MQTT, Home Assistant automations | Health Auto Export | iPhone, iPad, Mac, Apple Vision per its listing | Free tier, Basic one-time, Premium subscription or lifetime; 7-day trial | CSV, JSON, Markdown, PDF, FIT, GPX |
| Doctor PDF with a one-time price | HealthSave | iPhone | Free with in-app purchase; Pro is one-time | CSV, JSON, PDF |
| Record-level CSV and GPX routes | HealthExport (Health Export CSV) | iPhone | Paid app with in-app purchases; Remote is a subscription | CSV, GPX |

</div>

Published by Health.md, the maker of one of these apps; see how we checked below. Claude and ChatGPT also have their own Apple Health connections for eligible users; see [Apple Health and Claude](/blog/analyze-apple-health-with-claude/) and [Connect Apple Health to ChatGPT](/blog/apple-health-to-chatgpt/).

## Who published this and how we checked

This comparison is published by Health.md. We checked each app's official App Store listing and website on **December 14, 2026**. It compares documentation, not hands-on performance. We did not install the other apps. Prices and features change; check the App Store listing before you buy. Where a source does not state something, the table says "Not stated" and we do not claim the app lacks it.

## Comparison table

<div class="article-table-scroll" role="region" aria-label="Apple Health export app comparison" tabindex="0">

| App | Output formats | Where files go | Automation | Android | Pricing model |
|---|---|---|---|---|---|
| Apple Health built-in export | XML | Share sheet after you choose Export All Health Data | Not stated | Not stated | Part of the Health app |
| Health.md | Markdown, CSV, JSON, Obsidian Bases properties, PDF Clinician Report | A folder you choose; or an API endpoint you configure | Schedules, Shortcuts, API endpoint, Mac MCP helper | Yes, through Health Connect | First export free; then weekly or yearly subscription (7-day trial for eligible subscribers) or one-time Lifetime |
| Health Auto Export | CSV, JSON, Markdown, PDF, FIT, GPX | iCloud Drive, Google Drive, Dropbox, REST API, Home Assistant, MQTT, Calendar, Email | Automations, Shortcuts, built-in MCP server | Not stated (listing names iPhone, iPad, Mac, Apple Vision) | Free tier, Basic one-time, Premium subscription or lifetime; 7-day trial |
| HealthSave | CSV, JSON, PDF | iOS share sheet; Pro background sync to your own API, server or Home Assistant | Pro background sync | Not stated (listed for iPhone) | Free with in-app purchase; Pro is a one-time purchase |
| HealthExport (Health Export CSV) | CSV, GPX; the App Store listing also names PDF and FIT | Share sheet (AirDrop, mail, iMessage); Remote web dashboard | Shortcuts; Remote background sync | Not stated (listed for iPhone) | Paid app with in-app purchases; Remote is a subscription |

</div>

## Apple Health built-in export: best free full backup

Apple Health's built-in export is the best free full backup of the apps here.

In the Health app, tap Summary, then your profile picture, then **Export All Health Data**, and choose how to share the file. [Apple's guide](https://support.apple.com/guide/iphone/share-your-health-data-iph5ede58c3d/ios) describes the result as your health and fitness data in XML format. It suits a complete one-off archive or a backup before switching tools. Its guide describes a manual export and does not mention daily files, a schedule, or CSV, so you convert the XML yourself. Our [XML export guide](/blog/apple-health-xml-export/) covers opening export.zip and converting it.

## Health.md: best for daily notes, folder files and Android

Health.md is best for daily Markdown/Obsidian notes and CSV/JSON files in a folder you choose, and it is the only app here with an Android app.

Health.md writes selected Apple Health metrics and dates as Markdown, CSV, JSON, or Obsidian Bases notes, one file per day, into a folder you choose. It can also add a section to an existing daily note, send JSON to an [API endpoint](/docs/api-endpoint/), run [scheduled exports](/docs/scheduling/), and generate a PDF Clinician Report. The [Mac app's MCP helper](/docs/mcp/) needs the Mac app open. Android is supported through [Health Connect](/health-connect-export/). It suits people who keep notes or files in their own folders. It does not import an existing XML archive, and scheduled runs depend on iOS background limits. See the [format reference](/docs/format/) and [daily notes](/docs/daily-notes/).

## Health Auto Export: best for cloud and smart-home automations

Health Auto Export is best for cloud-drive, REST API, MQTT and Home Assistant automations, based on its listing.

Health Auto Export's [App Store listing](https://apps.apple.com/us/app/health-auto-export-json-csv/id1115567069) names PDF, CSV, JSON, Markdown, FIT and GPX, plus destinations including iCloud Drive, Google Drive, Dropbox, a REST API, Home Assistant, MQTT, Calendar and Email, and a built-in MCP server. Its [automations help page](https://help.healthyapps.dev/en/health-auto-export/automations/) documents each destination type. It suits you if one of those integrations is your destination; per the listing, automatic exports to integrations are a Premium feature. For a two-app comparison see [Health.md vs Health Auto Export](/blog/health-md-vs-health-auto-export/). Its [product page](https://www.healthyapps.dev/apps/health-auto-export/) lists iPhone, iPad, Mac and Apple Watch.

## HealthSave: best for a doctor PDF with a one-time price

HealthSave is best for a doctor PDF with a one-time price, based on its own site.

[HealthSave](https://healthsave.app) exports CSV, JSON and PDF. Its site says free CSV and JSON exports cover up to seven calendar days, the first Doctor Visit Pack is free, and Pro, described as a one-time purchase with no subscription, adds background sync to your own server or database and further PDF packs. It says there is no HealthSave account and no HealthSave cloud. It suits people who want a doctor-ready PDF and a one-time price. The site does not describe daily Markdown notes. For a two-app comparison see [Health.md vs HealthSave](/blog/health-md-vs-healthsave/). Check its [App Store listing](https://apps.apple.com/app/apple-store/id6759843047) for current terms.

## HealthExport: best for record-level CSV and GPX routes

HealthExport (Health Export CSV) is best for record-level CSV and GPX workout routes, based on its own site.

[HealthExport](https://healthexport.app) exports a CSV that opens in Excel, Numbers or Google Sheets, plus GPX workout routes. Its site says record-based types export all entries from the Health app, while aggregated types can be grouped from minutes to years. Files go out through the share sheet. Its optional Remote service adds a browser dashboard, CSV export and hosted MCP access for AI tools, and the site says it requires a subscription. It suits you if you want record-level CSV or routes. See its [App Store listing](https://apps.apple.com/us/app/health-export-csv/id1477944755) for the PDF and FIT mentions and Shortcuts automation.

## Which should I choose?

- **Analyse with ChatGPT or Claude:** see [every way to give ChatGPT or Claude your Apple Health data](/blog/connect-apple-health-to-chatgpt-or-claude/).
- **Spreadsheets:** see [Apple Health to CSV](/apple-health-to-csv/) or the [Apple Health to Excel guide](/blog/apple-health-to-excel/).
- **A personal dashboard or journal:** use the [Obsidian guide](/blog/export-apple-health-data-to-obsidian/) with Health.md.
- **Your own server:** see [Does Apple Health have an API?](/blog/apple-health-api/)
- **A full backup:** use Apple's XML export; see the [XML guide](/blog/apple-health-xml-export/).

## Privacy: where your data goes

Health.md's folder export writes files only to the folder you choose; Health.md does not upload them. A sync provider or endpoint you pick has its own policy. The separate Health.md Cloud pilot is opt-in, single-owner and not generally available; it has no public signup and no automatic device sync. See the [privacy policy](/privacy-policy.html#retention).

For the others, we rely on their own words. HealthSave says there is no account and no HealthSave cloud, with data leaving the phone when you export or sync to a destination you choose. HealthExport's site says its Remote service uploads health records, stored encrypted, and requires a subscription. Health Auto Export's [privacy policy](https://www.healthyapps.dev/health-auto-export/privacy-policy/) says the app prepares data on your device and sends it directly to your chosen destinations; it describes email automations as passing through its server. Our [no-cloud export guide](/blog/export-health-data-without-the-cloud/) goes deeper.

## Before you switch apps

Export one day you can check in Apple Health. Compare units, timestamps and daily totals between the old and new files before combining history, and keep your original files. Matching format names, such as CSV, do not mean two apps write the same columns. For a PDF route see [exporting Apple Health data as a PDF](/blog/export-apple-health-data-pdf/), and for spreadsheets the [CSV guide](/apple-health-to-csv/).

## FAQ

**What is the best free way to export Apple Health data?** Apple's built-in Export All Health Data. It is free and produces an XML archive of your health and fitness data.

**Which Apple Health export app also works on Android?** Health.md. Of the apps here, it is the one with an Android app, which exports from Health Connect. See the [Health Connect export guide](/health-connect-export/).

**Is there a free way to export Apple Health data?** Yes. Apple's built-in Export All Health Data is free and produces an XML archive.

**Can any app convert my existing export.zip?** Health.md does not import Apple XML archives; it reads authorized data on the iPhone. See the [XML guide](/blog/apple-health-xml-export/) for converting an archive.

**Which works on Android?** Of the apps here, Health.md is the one with an Android app, using [Health Connect](/health-connect-export/). The other listings we checked name Apple devices. For Android, see our [Health Connect export app comparison](/blog/best-health-connect-export-apps/).

**Which writes to Obsidian?** Health.md writes Markdown and Obsidian Bases notes into your vault; see the [Obsidian walkthrough](/blog/export-apple-health-data-to-obsidian/). Health Auto Export lists Markdown, but we have not tested it with a vault.

## Try Health.md

<a class="button" href="/assets/downloads/healthmd-obsidian-starter.zip">Download the free Obsidian starter vault</a> <a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md on the App Store</a>

The starter vault has fictional notes so you can see the output first. Your first Health.md export is free; later exports need a trial, subscription or Lifetime purchase (see [plans](/docs/paywall/)).
