---
title: "Export Nike Run Club runs: Nike's data request and the Apple Health route"
description: "Nike Run Club has no documented per-run CSV or GPX export. Use Nike's Download Your Data request for the account archive, or export runs already in Apple Health."
lead: "Nike's help pages document no per-run CSV or GPX download in NRC. The full-history route is Nike's data request; the day-to-day iPhone route is Apple Health, then Health.md CSV or JSON."
date: "2026-11-27"
updated: "2026-11-27"
category: "Workflow guide"
platform: apple
related:
  - export-apple-health-workouts
  - export-strava-data
  - apple-health-export-xml-workout-distance
draft: false
verified: "2026-11-27"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - nike-run-club
  - workouts
  - apple-health
  - csv
---

**Can you export Nike Run Club runs?** Nike's help pages document no per-run CSV or GPX download in the NRC app. For your whole account history, Nike's route is a data request on its website (**Account Settings → Privacy → Download Your Data → Request Data**). For runs NRC has written to Apple Health, Health.md can export them on your iPhone as CSV or JSON per workout, or as daily Markdown files. Apple's own `export.zip` is the no-install alternative.

Health.md reads only what is in Apple Health. It does not connect to a Nike account, import Nike's archive, recover runs that never synced, or write GPX, FIT or TCX. Nike's help pages don't document Health Connect for NRC, so this guide offers no Android route.

## What Nike offers

Nike's help pages describe no export button for individual runs inside NRC. That is a statement about what Nike documents today, not a promise it will never change.

For your full history, Nike's help article [What happened to my Nike data?](https://www.nike.com/help/a/nike-data-protection) describes a data request:

1. Sign in to your Nike Member profile in a web browser.
2. Open **Account Settings**, then the **Privacy** tab.
3. Under **Download Your Data**, choose **Request Data**.

Nike says it emails a download link to your profile email address within seven days, and you may need a Member profile code to confirm your identity. Nike also describes an inactivity policy: after two years of inactivity, individual run and workout data is aggregated; after five years, the profile and its data are deleted. Nike doesn't document the archive's file formats, so this guide doesn't describe them.

Nike's [privacy webform](https://www.nike.com/help/privacy) is a separate route: it offers "Export My Personal Data" and "Access My Personal Data" categories, but gives no response time on the page.

## Which route should you use?

| I want… | Use |
| --- | --- |
| Full Nike account history | Nike's data request, above |
| Runs in a spreadsheet | Apple Health, then Health.md CSV; see the [Excel guide](/blog/apple-health-to-excel/) |
| Per-run JSON for scripts | Health.md JSON |
| GPX for Strava or another service | Neither Nike's help pages nor Health.md offer this. Check the destination's own importer; see the [Strava guide](/blog/export-strava-data/). |
| A backup of everything in Health | Apple's `export.zip`; see the [XML export guide](/blog/apple-health-xml-export/) |

## Step 1: Send NRC runs to Apple Health

Nike's help article [How do I connect NRC or NTC to Apple Health?](https://www.nike.com/help/a/connect-nrc-health-app) gives the path on iPhone:

1. Open **Settings → Privacy & Security → Health**.
2. Tap **Nike Run Club**.
3. Choose the data to share with Health.

Nike says data then flows from NRC to Health, naming active energy, heart rate, walking and running distance, and workouts. Nike doesn't mention routes, so don't assume NRC routes reach Health.

Then open the **Health** app and check that a run you know appears as a workout. If it isn't there, Health.md can't read it.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Export the runs already in Apple Health with Health.md</a>

See [purchase details](/docs/paywall/) for access options.

## Step 2: Export one known day first

Follow the steps in the [Apple Health workouts guide](/blog/export-apple-health-workouts/):

1. In Health.md, authorize the categories you need and enable **Workouts** in **Health Metrics**.
2. Choose **CSV** or **JSON** and start with **Summary**.
3. Select the calendar day the run **started**.
4. Choose a writable folder in Files, tap **Preview**, check the date and workouts, then export.
5. Open the saved file and confirm its contents.

CSV has several rows per workout; use JSON to keep sessions separate. A longer range produces daily files, not one combined workbook. For Apple's alternative, see [how to export Apple Health data](/apple-health-export/).

## Limits

- Runs that never synced to Health aren't recoverable through Health.md.
- Nike doesn't say whether routes and pace splits reach Health, so check one export before relying on them.
- Health.md doesn't write GPX, FIT or TCX, and doesn't connect to Nike or read its archive.

## FAQ

**Can I export NRC to CSV?** Nike's help pages don't document a CSV export. Once runs are in Apple Health, Health.md can write them as CSV.

**How long does Nike's data request take?** Nike says it emails a link within seven days.

**Does NRC sync to Apple Health automatically?** Nike's help article describes choosing the data to share under **Settings → Privacy & Security → Health → Nike Run Club**; it doesn't describe further timing.

**Can I get GPX?** Nike's help pages don't document it, and Health.md doesn't write GPX. Apple's `export.zip` stores recorded routes as GPX, but only for routes Health holds.

**Does this work on Android?** Nike's help pages don't document Health Connect for NRC.
