---
title: "Health.md vs HealthSave: which Apple Health export app fits?"
description: "Compare Health.md and HealthSave for Apple Health CSV, JSON, doctor PDFs, Obsidian notes, automation, Android and pricing. Pick by the task you need."
lead: "Choose HealthSave for a doctor-ready PDF, a one-time price or a self-hosted dashboard. Choose Health.md for daily files in a folder you pick, notes, schedules, an API endpoint or Android."
date: "2026-12-13"
updated: "2026-12-13"
category: "App comparison"
platform: both
related:
  - best-apple-health-export-apps
  - health-md-vs-health-auto-export
  - export-apple-health-data-pdf
draft: false
verified: "2026-12-13"
verified_by: "Claude (agent)"
verified_method: mixed
tags:
  - apple-health
  - comparison
  - export
  - healthsave
---

**HealthSave fits if you want a doctor-ready PDF and a one-time price, or a self-hosted dashboard (HealthSave Observatory). Health.md fits if you want daily files in a folder you choose (Markdown, CSV, JSON, Obsidian Bases), health sections added to existing daily notes, scheduled exports, an API endpoint, a Mac MCP helper, or Android through Health Connect.**

Health.md publishes this page. We checked our documentation and HealthSave's own pages on **December 13, 2026**. It is a documentation comparison, not a hands-on test, and we did not install HealthSave. Where HealthSave's pages say nothing, the table says "Not stated"; that does not mean the app lacks the feature. Comparing more than two apps? See [the best apps to export Apple Health data](/blog/best-apple-health-export-apps/), or the similar [Health.md vs Health Auto Export](/blog/health-md-vs-health-auto-export/) comparison.

## Which app fits which task?

<div class="article-table-scroll" role="region" aria-label="Health.md and HealthSave comparison by task" tabindex="0">

| Your task | Health.md | HealthSave |
|---|---|---|
| Spreadsheet (CSV) | Daily CSV files with selectable metrics and dates | CSV through the iOS share sheet; free for up to 7 calendar days |
| Structured data (JSON) | Daily JSON files | JSON through the share sheet; free for up to 7 calendar days |
| Doctor PDF | PDF Clinician Report | Doctor Visit Pack; the first one is free, further PDF reports need Pro |
| Notes and Obsidian | Markdown, Obsidian Bases properties, Daily Note Injection | Not stated |
| Scheduled or background export | Profile schedules and Shortcuts, within iOS background limits | Pro adds background sync |
| Your own server or API | API Endpoint sends a versioned JSON envelope to your receiver | Pro background sync to your own server or database; HealthSave Observatory is a free, self-hosted database, web dashboard and private API |
| AI / MCP access | Bundled Mac MCP helper | Not stated |
| Platforms | iPhone, Mac companion, Android through Health Connect | iPhone app; its privacy policy also describes a separate Android app; Mac not stated |
| Account and cloud | No account needed for folder exports; separate, opt-in Health.md Cloud beta (see Privacy) | "No HealthSave cloud. No account." |
| Pricing | First export free, then weekly or yearly subscription (7-day free trial for eligible subscribers) or one-time Lifetime | Free tier; Pro is a one-time purchase (site lists $24.99 US, varies by region, Family Sharing included) |

</div>

Sources: [HealthSave](https://healthsave.app), its [App Store listing](https://apps.apple.com/app/apple-store/id6759843047), and for Health.md the [format reference](/docs/format/), [scheduling](/docs/scheduling/), [API Endpoint](/docs/api-endpoint/), [MCP](/docs/mcp/) and [plans](/docs/paywall/) docs.

**Want daily Apple Health files in your own folder? [Get Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969)** · [Android on Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android)

## How do I get Apple Health data into Excel or Google Sheets?

With HealthSave, export CSV through the iOS share sheet. [HealthSave's site](https://healthsave.app) says CSV and JSON exports are free for any range up to 7 calendar days; longer ranges need Pro. With Health.md, you choose metrics and dates and it writes one CSV per day into a folder you pick, so a scheduled run can keep adding files. The two apps write different columns, so do not append their files into one sheet. Guides: [Apple Health to CSV](/apple-health-to-csv/), [to Excel](/blog/apple-health-to-excel/) and [to Google Sheets](/blog/apple-health-to-google-sheets/).

## Which app makes a PDF for my doctor?

This is HealthSave's headline feature. Its site describes a Doctor Visit Pack, with the first one free and further PDF reports in Pro. Health.md has a PDF Clinician Report: you choose the period and measurements, review the PDF on your iPhone, then save or share it. Both are descriptive summaries of your data; neither page here makes clinical claims. See [exporting Apple Health data as a PDF](/blog/export-apple-health-data-pdf/).

## Which app works with notes and Obsidian?

This is where Health.md stands out. It writes Markdown or Obsidian Bases files, and [Daily Note Injection](/docs/daily-notes/) adds a managed health section to a note you already keep. HealthSave's site does not mention Markdown or Obsidian: Not stated. Walkthrough: [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/).

**Want daily Apple Health files in your own folder? [Get Health.md for iPhone](https://apps.apple.com/us/app/health-md/id6757763969)** · [Android on Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android)

## Which app suits automation or my own server?

HealthSave says Pro adds background sync "to your own server or database", and HealthSave Observatory is a free, self-hosted companion with a database, web dashboard and private API. If you want a ready dashboard on your own hardware, that is a real advantage. Health.md has [scheduled exports](/docs/scheduling/) and an [API Endpoint](/docs/api-endpoint/) that sends JSON to a receiver you run; it does not include a dashboard. iOS background limits apply to any iPhone app, so check the output after each run. See [automatic daily exports](/blog/automatically-export-apple-health-data/) and [private health data webhooks](/blog/private-health-data-webhooks/).

## Can either app connect to AI tools?

Health.md has a [Mac MCP helper](/docs/mcp/) that needs the Mac app open. HealthSave's site mentions no MCP: Not stated. For servers compared by data source, see [Apple Health MCP servers compared](/blog/apple-health-mcp-servers/).

## Where does my data go?

Health.md's folder export writes files to the local folder you choose; a sync provider or endpoint you pick has its own policy. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it. See the [privacy policy](/privacy-policy.html#cloud). HealthSave's site says "No HealthSave cloud. No account," and that data leaves the phone when you export, sync to a destination you choose, or turn on Apple's cloud model for the optional Weekly Brief.

## What should I do before I switch?

Export one day you can check in Apple Health from each app. Compare units, timestamps and totals, and keep the original files before moving your history.

## FAQ

**Is HealthSave free?** Partly. Its site says CSV and JSON exports are free up to 7 calendar days and the first Doctor Visit Pack is free; Pro is a one-time purchase (listed at $24.99 US, varies by region). Check the [App Store listing](https://apps.apple.com/app/apple-store/id6759843047).

**Does HealthSave work on Android?** The healthsave.app home page presents an iPhone app, but its privacy policy describes a separate Android app that reads Health Connect. Check the policy and Google Play for current availability. Health.md for Android is on [Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android); see the [Health Connect guide](/health-connect-export/).

**Can HealthSave export to Obsidian?** Not stated on its pages. Health.md writes Obsidian-ready notes.

**Is there a HealthSave alternative with daily files?** Health.md writes one file per day in Markdown, CSV, JSON or Obsidian Bases, with a first export free; see [plans](/docs/paywall/).
