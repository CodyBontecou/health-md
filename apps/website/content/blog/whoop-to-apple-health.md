---
title: "Connect WHOOP to Apple Health: what syncs, what doesn't, and how to fix it"
description: "Connect WHOOP to Apple Health on iPhone: what goes each way, why HRV is missing, the steps toggle, Apple Watch overlap, fixes, and exporting as files."
lead: "Yes, WHOOP syncs with Apple Health. Turn it on under Integrations, enable steps separately, and know that HRV isn't exported. Then Health.md can save what Apple Health holds as daily files."
date: "2026-12-13"
updated: "2026-12-13"
verified: "2026-12-13"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
category: "Workflow guide"
related:
  - export-whoop-data
  - fitbit-to-apple-health
  - export-apple-health-hrv
draft: false
tags:
  - whoop
  - apple-health
  - iphone
---

**Does WHOOP sync with Apple Health? Yes.** In the WHOOP app, tap **More → App Settings → Integrations → Apple Health → Connect**, turn on all categories (or pick specific ones), then tap **Allow**. This is from WHOOP's [Apple Health Integration](https://support.whoop.com/s/article/Apple-Health-Integration?language=en_US) article, last read in full on 2026-11-19 and cited here as of 2026-12-13. WHOOP does not export HRV to Apple Health, and steps only sync if you enable them in WHOOP's settings.

For WHOOP's own CSV files and the Developer API, see [Export WHOOP data](/blog/export-whoop-data/); this page covers the Apple Health sync itself.

## What does WHOOP send to Apple Health, and what does it read?

Per WHOOP's Apple Health Integration article:

| Direction | Data |
| --- | --- |
| WHOOP → Apple Health (written) | Workouts (auto-detected), active energy, heart rate, sleep, resting heart rate, respiratory rate, blood oxygen, and steps if enabled in WHOOP settings |
| Apple Health → WHOOP (read) | Workouts and routes, active energy, distance, mindful minutes, weight and height, heart rate |
| Not written | HRV; WHOOP MG ECG; WHOOP MG Blood Pressure Insights |

A type WHOOP reads is not necessarily one it writes. Weight and distance, for example, flow into WHOOP and are not on the list WHOOP sends out.

## Why isn't WHOOP HRV in Apple Health?

WHOOP says it doesn't export HRV to Apple Health because Apple Health stores HRV as SDNN while WHOOP calculates RMSSD. These are different measures, so the numbers aren't interchangeable. Your WHOOP HRV stays in WHOOP and in the Physiological Cycles file of its CSV export: see [Export WHOOP data](/blog/export-whoop-data/). For HRV that Apple Health does hold (for example from an Apple Watch), see [Export HRV data](/blog/export-apple-health-hrv/).

## Do Recovery, Strain, Sleep Performance and WHOOP MG data sync?

Not as such. They aren't on WHOOP's list of what it writes to Apple Health, so don't expect them there. Recovery, Strain and Sleep Performance live in the WHOOP app, its CSV export and the WHOOP Developer API. The underlying records WHOOP does write (heart rate, sleep, resting heart rate, respiratory rate, blood oxygen) can appear, but they are not WHOOP's scores.

On WHOOP MG, ECG and Blood Pressure Insights are not exported to Apple Health.

## Does WHOOP sync steps to Apple Health?

Only when you enable steps in WHOOP's settings. If steps are missing, check that toggle first.

Totals can still differ from the WHOOP app. WHOOP counts steps per physiological cycle, from when you wake up until you next wake up, per the WHOOP Community [step-count announcement](https://www.community.whoop.com/t/step-count-now-available-in-the-whoop-developer-api/16424) for the Developer API. Apple Health counts per calendar day, and it may also hold steps from your iPhone or other apps. Compare the same date and source before treating a gap as an error. See [how overlapping step records work](/blog/export-apple-health-steps-data/).

## Can I use WHOOP and an Apple Watch together?

Yes, but both can write heart rate, sleep and workouts to Apple Health, so the same night or workout can exist twice. Two things matter:

- **Source priority.** For each data type, Apple Health shows the source at the top of its priority list. In the Health app, open a category, go to **Data Sources & Access** and reorder the sources as described in [Apple's data source guide](https://support.apple.com/guide/iphone/iph5ede58c3d/ios). Put the device you want to treat as the record for that metric first; you can choose differently for sleep than for workouts.
- **Duplicate workouts.** WHOOP notes that duplicate workouts can appear in Apple Health when several sources write them. Don't add them up by hand.

Garmin or Fitbit instead? See [Connect Garmin to Apple Health](/blog/garmin-to-apple-health/) and [Connect Fitbit to Apple Health](/blog/fitbit-to-apple-health/). Wearing an Oura ring? See [Connect Oura to Apple Health](/blog/oura-to-apple-health/). Using Strava? See [Connect Strava to Apple Health](/blog/strava-to-apple-health/).

## Why is WHOOP not syncing to Apple Health?

Work through this in order:

1. **Update the WHOOP app** and iOS.
2. **Check permissions** in the Health app: **Sharing → Apps → WHOOP**, and confirm the categories are on.
3. **Reconnect** under **More → App Settings → Integrations → Apple Health**.
4. **Turn on steps** in WHOOP's settings if steps are what's missing.
5. **Sync your strap first.** Open the WHOOP app with Bluetooth on so the strap uploads; data can't reach Apple Health before it reaches WHOOP.
6. **HRV, ECG and Blood Pressure Insights** are expected to be missing.
7. **Older data** isn't guaranteed to appear: WHOOP's article doesn't promise a backfill, so check your own history in the Health app.

## What about Android: WHOOP and Health Connect?

On Android, tap **More**, then **Account & Settings → Integrations → Health Connect → Set Up**, and grant the categories you want ([WHOOP's Health Connect guide](https://support.whoop.com/s/article/Google-Health-Integration-For-Android?language=en_US)). WHOOP lists exercise, calories, steps, sleep, resting heart rate, respiratory rate and blood oxygen as exported. It does not sync Heart Screener, Blood Pressure Insights, WHOOP Age, Pace of Aging or VO2 Max, and some categories depend on your membership. See the [Health Connect export guide](/health-connect-export/), or [get Health.md on Google Play](https://play.google.com/store/apps/details?id=com.healthmd.android).

## How do I check that one day really arrived?

1. Open the **Health** app, then **Browse**, and choose a metric such as Steps or Heart Rate.
2. Tap **Show All Data** and open a completed day.
3. Confirm **WHOOP** appears as a source.

## How do I save WHOOP's Apple Health data as daily files?

Health.md reads Apple Health on the iPhone and writes one CSV, JSON or Markdown file per day to a folder you choose.

1. Open Health.md and grant **read** access to the categories you need.
2. Choose a destination folder.
3. Export the completed day you checked above.
4. Open the file and compare it with the Health app.

See [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/) and [Apple Health to CSV](/apple-health-to-csv/).

Limits: Health.md doesn't read WHOOP's CSV files and doesn't call the WHOOP API. The file includes every Apple Health source, not WHOOP-only data, and a record that never reached Apple Health can't be exported. It can't rebuild Recovery or Strain.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## Where does the data go?

The local folder export needs no Health.md account and creates no Health.md server copy by default. WHOOP, Apple and any synced-folder service keep their own data handling. The Health.md Cloud pilot is separate, opt-in, single-owner and not generally available; the folder workflow doesn't upload to it.

## FAQ

**Does WHOOP sync with Apple Health?** Yes. In WHOOP, go to More → App Settings → Integrations → Apple Health → Connect and allow the categories you want.

**Does WHOOP write HRV to Apple Health?** No. WHOOP says Apple Health stores SDNN and WHOOP calculates RMSSD, so it doesn't export HRV.

**Can WHOOP read Apple Watch workouts?** WHOOP lists workouts and routes among the data it reads from Apple Health, so workouts from other apps can be imported.

**Why are WHOOP and Apple Health step totals different?** WHOOP counts per physiological cycle (wake to wake); Apple Health counts per calendar day and may combine several sources. Steps also only sync if enabled in WHOOP settings.

**Do Recovery and Strain go to Apple Health?** They aren't on WHOOP's list of exported data. Use WHOOP's CSV export or Developer API for them.
