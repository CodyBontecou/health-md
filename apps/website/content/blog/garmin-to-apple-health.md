---
title: "Connect Garmin to Apple Health: what syncs, what doesn't, and how to fix it"
description: "Connect Garmin Connect to Apple Health on iPhone, fix data that doesn't show up (foreground, history, source priority, Activity rings), then export it as files."
lead: "Turn on Apple Health sharing inside Garmin Connect, keep the app open while it sends, and check source priority in Apple Health if numbers are missing or different. Then Health.md can save what Apple Health holds as daily files."
date: "2026-12-12"
updated: "2026-12-12"
verified: "2026-12-12"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
category: "Workflow guide"
related:
  - export-garmin-connect-data
  - export-apple-health-steps-data
  - export-apple-health-workouts
draft: false
tags:
  - garmin
  - apple-health
  - iphone
---

**How do I connect Garmin to Apple Health?** On your iPhone, open **Garmin Connect**, go to **More → Settings → Connect Apps → Apple Health** and choose **Connect with Apple Health** (menu labels vary by app version; some versions start from your profile picture), turn on the categories you want, then tap **Allow** in the iOS Health permission sheet. Keep Garmin Connect open in the foreground while data transfers. Garmin documents this in [Sharing Your Garmin Connect Data With Apple Health](https://support.garmin.com/en-US/?faq=lK5FPB9iPF5PXFkIpFlFPA) (checked 2026-12-12). Garmin's site blocked automated reads, so the menu names here come from that page as summarized in search results; confirm the current labels in the app.

Sharing is one way: Garmin Connect sends data to Apple Health. It does not pull data from Apple Health or from an Apple Watch. For Garmin's own downloads (account archive, CSV, FIT files) see [Export Garmin data](/blog/export-garmin-connect-data/); this page covers the sync itself.

Using Fitbit instead? See [Connect Fitbit to Apple Health](/blog/fitbit-to-apple-health/). Wearing WHOOP? See [Connect WHOOP to Apple Health](/blog/whoop-to-apple-health/). Wearing an Oura ring? See [Connect Oura to Apple Health](/blog/oura-to-apple-health/). Using Strava? See [Connect Strava to Apple Health](/blog/strava-to-apple-health/).

## What does Garmin share with Apple Health?

Garmin decides which data types it writes, and that depends on your device and settings. Per Garmin's [Apple Health FAQ](https://support.garmin.com/en-US/?faq=lK5FPB9iPF5PXFkIpFlFPA), checked 2026-12-12:

| Topic | What Garmin's FAQ says |
| --- | --- |
| Data types written | Active Energy, Body Fat Percentage, Body Mass Index, Flights Climbed, Heart Rate, Resting Energy, Sleep Analysis, Steps, Walking + Running Distance, Water, Weight, and Workouts (activities uploaded to Garmin Connect). What is actually sent also depends on your Garmin device and the categories you allow |
| GPS tracks | A workout's GPS track is not written to Apple Health |
| Heart rate, all day | Shared |
| Heart rate, timed activities | Only the high and low values are shared, so an activity's heart-rate graph may show "Chart Unavailable" in Apple's Activity app |
| Earlier history | Only about two weeks before you turned sharing on comes across |
| Direction | One way: Garmin Connect sends data to Apple Health; it does not receive data from Apple Health or an Apple Watch |
| When data is sent | After a successful device sync, while Garmin Connect is open in the foreground |
| Activity rings | Not filled by Garmin data |

Garmin scores such as Body Battery or Training Readiness are Garmin features: don't expect them in Apple Health unless you can see them there under **Garmin Connect** as a source.

To see what you allowed on the iPhone, go to **Settings → Health → Data Access & Devices → Garmin Connect**.

## Why isn't my Garmin data in Apple Health?

Work through this in order:

1. **Garmin Connect must be open in the foreground.** Garmin says it needs to be open to send data to Apple Health. Open it, let your device sync, and leave it open for a bit.
2. **Check permissions.** On iPhone, go to **Settings → Health → Data Access & Devices → Garmin Connect** and confirm the categories are on.
3. **Check the toggles inside Garmin Connect.** A category that is off there is not written.
4. **Expect limited earlier history.** Per Garmin's FAQ, only about two weeks before you turned sharing on comes across. Older days stay in Garmin, and its own downloads cover them.
5. **Update.** Update Garmin Connect and iOS, then repeat the foreground sync.

To force a sync, sync your Garmin device in Garmin Connect, then keep the app open in the foreground.

## Why do steps or calories differ from Garmin?

Apple Health can hold the same data type from several sources, such as the iPhone, an Apple Watch and Garmin Connect, and it shows the top-priority source for a type. If Garmin Connect sits below another source, its numbers can be hidden or different. In the Health app, open the category, then **Data Sources & Access** (or **Show All Data**) and reorder sources as described in [Apple's data source guide](https://support.apple.com/guide/iphone/iph5ede58c3d/ios). Garmin also has a support FAQ titled "Apple Health Shows a Different Step Count Than Garmin" on support.garmin.com.

If your iPhone and a Garmin both record steps, avoid adding their records together by hand: the two can cover the same walking. See [how overlapping step records work](/blog/export-apple-health-steps-data/).

## Will Garmin fill my Activity rings?

Per Garmin's FAQ, Apple's Activity rings update only from data synced from an Apple Watch, so a Garmin device does not fill them. If you are moving from an Apple Watch to Garmin, expect Fitness rings to stop filling. Your Garmin workouts can still appear as records in Health; see [exporting Apple Watch ring data](/blog/export-apple-watch-activity-rings/) and [exporting workouts](/blog/export-apple-health-workouts/).

## How do I check that one day really arrived?

1. Sync your Garmin and note a completed day with a value you can check.
2. In the Health app, open the category (for example Steps), choose that day, then **Show All Data**.
3. Confirm the source shows **Garmin Connect**.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md on the App Store</a>

## How do I use Garmin data once it's in Apple Health?

Health.md exports what Apple Health holds as daily CSV, JSON or Markdown files, for spreadsheets, Obsidian, scripts and AI tools.

1. Open Health.md and grant **read** access to the Health categories you need.
2. Choose a destination folder.
3. Pick one completed day you already checked above, and export it.
4. Open the file and compare it with the Health app.

See [Apple Health export](/apple-health-export/), [Apple Health to CSV](/apple-health-to-csv/), the [first iPhone export guide](/docs/iphone-first-export/) and [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/).

Limits: Health.md does not read Garmin's archive or FIT files, is not a connection to a Garmin API, and does not fix Garmin sync. The file holds every Apple Health source, not Garmin-only data. If a record never reached Apple Health, it cannot be exported. For Garmin's own files, use the [Garmin export guide](/blog/export-garmin-connect-data/).

## On Android?

Garmin shares with Health Connect on Android 14 or later. For setup, what syncs and fixes, see [Connect Garmin to Health Connect](/blog/garmin-to-health-connect/). See the [Garmin export guide](/blog/export-garmin-connect-data/) and the [Health Connect export page](/health-connect-export/).

## Where does the data go?

The local folder export needs no Health.md account and creates no Health.md server copy by default. Garmin, Apple and any synced-folder service keep their own data handling. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available; the folder workflow does not upload to it.

## FAQ

**How do I force Garmin to sync with Apple Health?** Sync your device in Garmin Connect and keep the app open in the foreground; Garmin says it must be open to send data.

**Can I connect my Garmin to Apple Health and track my steps?** Yes, if the steps category is on and Garmin Connect has priority for steps; see the source-priority section.

**Why isn't Garmin Connect syncing to Apple Health?** Check foreground sync, Health permissions, category toggles, history limits and updates above.

**Does Apple Health data go back to Garmin?** No. Per Garmin, sharing is one way and does not pull from Apple Health or an Apple Watch.

**Will Garmin fill my Activity rings?** No; Garmin says the rings use data from an Apple Watch.

**How do I get Garmin data out of Apple Health as a file?** Confirm it in the Health app, then export one day with Health.md as CSV, JSON or Markdown.
