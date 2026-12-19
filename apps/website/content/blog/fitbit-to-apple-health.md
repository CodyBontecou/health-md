---
title: "Connect Fitbit to Apple Health: what syncs, what doesn't, and how to fix it"
description: "Sync Fitbit with Apple Health in the Google Health app on iPhone. What goes both ways, why HRV and skin temperature don't, fixes, and exporting as files."
lead: "Yes, Fitbit now syncs with Apple Health. Turn it on in the Google Health app under Connections, know that HRV and skin temperature are read-only, and then Health.md can save what Apple Health holds as daily files."
date: "2026-12-13"
updated: "2026-12-13"
verified: "2026-12-13"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
category: "Workflow guide"
related:
  - export-fitbit-data
  - garmin-to-apple-health
  - fitbit-to-health-connect
draft: false
tags:
  - fitbit
  - google-health
  - apple-health
  - iphone
---

**Can you connect Fitbit to Apple Health? Yes.** On your iPhone, open the **Google Health app** (formerly the Fitbit app), tap **Connections → Apps and services**, and under **Add connections** tap **Apple Health → Get started → Agree**. Choose **Turn All Categories On** (or pick categories), tap **Allow**, then **Done**. You need iOS 16.4 or later, an internet connection and a Google Account (Fitbit accounts must be moved to one first). This is from Google's [How do I use Apple Health with the Google Health app?](https://support.google.com/googlehealth/answer/17037331), checked 2026-12-13.

## Does Fitbit sync with Apple Health now?

Yes. This changed in August 2026 with an update to the Google Health app, so older answers saying "you can't sync Fitbit to Apple Health" are out of date. [MacRumors reported the update](https://www.macrumors.com/2026/08/03/fitbit-apple-health-syncing/) on August 3, 2026 (cited for the date only); the behavior below comes from Google's help page. For Takeout archives, TCX files and Health Connect on Android, see [Export Fitbit data](/blog/export-fitbit-data/); this page covers the sync itself.

## What syncs between Fitbit and Apple Health, and in which direction?

Per Google's help page (checked 2026-12-13):

| Direction | Data |
| --- | --- |
| Both ways | Steps, VO2 max, floors, active calories, distance, exercise and exercise routes; body temperature; sleep sessions and stages; heart rate, oxygen saturation, respiratory rate, resting heart rate, blood glucose; weight and body fat percentage; energy and macronutrients, water; mindfulness; cycle-tracking categories |
| Read-only (Apple Health → Google Health) | Skin temperature, heart rate variability (HRV) |

**Fitbit HRV and skin temperature will not appear in Apple Health.** Google Health reads them from Apple Health but does not write them there. For Apple Watch HRV, see [Export HRV data](/blog/export-apple-health-hrv/).

Fitbit scores such as Readiness, Sleep Score and Active Zone Minutes are not on Google's list, so don't expect them in Apple Health.

## What are the limits of the Fitbit and Apple Health sync?

- **About three months of history.** Google Health currently reads and displays three months of historical Apple Health data; Google says more is coming. Don't expect your whole Fitbit history in Apple Health.
- **Reinstalling means reconnecting.** After reinstalling the Google Health app, connect Apple Health and grant permissions again.
- **Disconnecting doesn't revoke access.** It stops new syncing, but permissions stay granted in Apple Health until you remove them: **Health → Sharing → Apps → Google Health**.
- **Overlapping records.** With two-way sync, an Apple Watch and Google Health can both hold records for the same day. Apple Health shows the top-priority source for a data type, so totals can differ from the Fitbit display. Reorder sources as described in [Apple's data source guide](https://support.apple.com/guide/iphone/iph5ede58c3d/ios), and see [how overlapping step records work](/blog/export-apple-health-steps-data/).

## Why is my Fitbit data not showing in Apple Health?

Work through this in order:

1. **Update the Google Health app** and iOS.
2. **Check permissions** in the Health app (**Sharing → Apps → Google Health**) and confirm the categories are on.
3. **Look for "New data types available"** in the Google Health app and grant them.
4. **"Couldn't connect with Apple Health"?** Make sure you're online and try again.
5. **HRV and skin temperature** are expected to be missing: they are read-only.
6. **Data older than about three months** is expected to be missing.
7. **Numbers differ from the Fitbit display?** Check source priority in the Health app, as above.

## Need your full Fitbit history?

Apple Health gets only about three months. For a complete copy, use a Google Takeout archive or per-workout TCX files; the steps are in [Export Fitbit data](/blog/export-fitbit-data/).

## How do I check that one day really arrived?

1. Open the **Health** app, then **Browse**, and choose a metric such as Steps.
2. Tap **Show All Data** and open a completed day.
3. Confirm **Google Health** appears as a source.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## How do I export Fitbit data from Apple Health as files?

Health.md reads Apple Health on the iPhone and writes one CSV, JSON or Markdown file per day to a folder you choose.

1. Open Health.md and grant **read** access to the categories you need.
2. Choose a destination folder.
3. Export the completed day you checked above.
4. Open the file and compare it with the Health app.

See [Apple Health to CSV](/apple-health-to-csv/), [steps](/blog/export-apple-health-steps-data/), [sleep](/blog/export-apple-health-sleep-data/) and [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/).

Limits: Health.md doesn't read Takeout files and doesn't call a Fitbit or Google API. The file holds every Apple Health source, not Fitbit-only data, and a record that never reached Apple Health can't be exported. Garmin user? See [Connect Garmin to Apple Health](/blog/garmin-to-apple-health/). Wearing WHOOP? See [Connect WHOOP to Apple Health](/blog/whoop-to-apple-health/). Wearing an Oura ring? See [Connect Oura to Apple Health](/blog/oura-to-apple-health/). Using Strava? See [Connect Strava to Apple Health](/blog/strava-to-apple-health/).

**On Android?** See the Health Connect section of [Export Fitbit data](/blog/export-fitbit-data/), or [connect Fitbit to Health Connect](/blog/fitbit-to-health-connect/).

## Where does the data go?

The local folder export needs no Health.md account and creates no Health.md server copy by default. Google, Apple and any synced-folder service keep their own data handling. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available; the folder workflow doesn't upload to it.

## FAQ

**Can I sync Fitbit to Apple Health?** Yes. Since the August 2026 Google Health update, go to Connections → Apps and services → Apple Health in the Google Health app on iOS 16.4 or later.

**Does Fitbit HRV sync to Apple Health?** No. Google lists heart rate variability and skin temperature as read-only: Google Health reads them from Apple Health but doesn't write them there.

**Why is my Fitbit data not syncing to Apple Health?** Update the app, check Google Health's permissions in Apple Health, grant any "New data types available", retry if you see "Couldn't connect with Apple Health", and remember HRV, skin temperature and data older than about three months aren't expected.

**How much Fitbit history goes to Apple Health?** Google says Google Health currently reads and displays about three months, with more to come. For everything, use a Takeout archive.

**Does Apple Watch data go to Fitbit?** Yes, for the categories listed as two-way, Google Health reads them from Apple Health.

**Do I still need a third-party sync app?** Not for the categories Google lists as syncing. Check the table above for what's covered.
