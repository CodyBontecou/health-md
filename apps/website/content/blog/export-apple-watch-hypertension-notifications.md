---
title: "Apple Watch Hypertension Notifications: How They Work and How to Export Them"
description: "What Apple Watch hypertension notifications are, which watches and ages Apple lists, how to turn them on, where the 7-day blood pressure log lives, and how to keep a file record."
lead: "Apple Watch doesn't measure blood pressure. It looks for hypertension patterns over 30 days and tells you to log cuff readings. Here is how to set it up and keep a file record."
date: "2026-12-09"
updated: "2026-12-09"
category: "Export guide"
related:
  - export-apple-health-blood-pressure
  - export-apple-watch-ecg
  - export-apple-watch-breathing-disturbances
draft: false
verified: "2026-12-09"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - blood-pressure
  - export
---

**Apple Watch hypertension notifications do not measure blood pressure. Per Apple, the watch analyzes data from its optical heart sensor over 30-day evaluation periods and notifies you if it sees patterns consistent with hypertension; Apple then prompts you to log cuff readings twice a day for 7 days and to talk to your healthcare provider (Apple pages checked 2026-12-09).** It is not a diagnosis, and Apple says not everyone with hypertension receives a notification. To keep a record, use Health's Export All Health Data (`export.zip`) or Health.md, which writes the alert type to its Apple-only source archive and your blood pressure readings to normal CSV or JSON.

If you already received an alert, the [blood pressure export guide](/blog/export-apple-health-blood-pressure/) covers the follow-up cuff readings.

## Which watches and people does it support?

From [Apple's support page](https://support.apple.com/117296):

| Requirement | What Apple says |
| --- | --- |
| Watch | Apple Watch Series 9 or later, or Apple Watch Ultra 2 or later, on the latest watchOS. Not available with Apple Watch SE. |
| Wrist Detection | Must be turned on. |
| Age | 22 or older. |
| Pregnancy | Not pregnant. An active pregnancy logged in Health prevents enabling it. |
| Diagnosis | No existing hypertension diagnosis. |
| Region | Must be available in your country or region; availability varies. |

Apple's page also lists an iPhone requirement; check the current model and iOS version there, since they change with each release.

## How do I turn hypertension notifications on or off?

Per Apple:

1. Open **Health** on your iPhone and tap your profile picture.
2. Under Features, tap **Health Checklist**.
3. Tap **Hypertension Notifications**, confirm your age and hypertension history, tap **Continue**, and follow the prompts.

To turn it off: **Health Checklist** > **Hypertension Notifications**, then turn it off ([Apple Watch User Guide](https://support.apple.com/guide/watch/apd7c37bb802/watchos)).

Evaluation runs in 30-day periods starting from the day you set it up, so don't expect an alert straight away.

## What should I do after a notification?

Apple says the notification prompts you to get a blood pressure cuff and log your blood pressure twice a day for 7 days, then discuss the results with your healthcare provider. This page offers no further medical advice.

- The log is in **Health** > **Browse** > **Heart** > **Blood Pressure**.
- To add a reading by hand, tap **Add a Measurement** below Blood Pressure Log.
- Cuffs that write to Apple Health can add readings on their own; see your cuff's app.

## How accurate is it?

Apple says the feature is not intended to diagnose, treat or manage hypertension, and that not all people with hypertension get a notification. A 2026 review in the AHA journal *Hypertension*, "The Apple Watch for Hypertension Screening" (Cohen), describes the approach as photoplethysmography-based, probabilistic and not a blood pressure measurement. We quote no accuracy figures here; read the paper for its numbers.

## How do I export the notification history?

**Apple's route.** In Health, tap your profile picture and choose **Export All Health Data** to get `export.zip`. It's the full archive. This page doesn't claim how hypertension events appear inside `export.xml`, so check your own file.

**Health.md route.** Health.md's generated [metric catalog](/docs/reference/generated/core/metric-catalog/) lists `hypertension_event` in the Heart category (HealthKit `HKCategoryTypeIdentifierHypertensionEvent`) as **Source archive only**, needing the HealthKit 26.2 type. It is not a daily-summary line. It is written to the source archive when **Lossless Health Records** is on, the Apple-only Data Detail level (see [Export settings](/docs/export/)). The type is also listed in [Apple's HKCategoryTypeIdentifier documentation](https://developer.apple.com/documentation/healthkit/hkcategorytypeidentifier). Like [breathing disturbances](/blog/export-apple-watch-breathing-disturbances/), it's an archive-only Apple Watch alert, and a listed type doesn't guarantee a record.

A practical recipe:

1. Export the date range around the alert with **Lossless Health Records** on.
2. Export the following 7 days of blood pressure readings as CSV or JSON.
3. Open the saved files and check them before sharing with a clinician.

Files go to a folder you choose through the local folder export workflow. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it.

## How do I export the follow-up blood pressure readings?

Blood pressure exports as normal daily or CSV values, unlike the alert. For paired systolic/diastolic readings, follow the [blood pressure export guide](/blog/export-apple-health-blood-pressure/). For other heart alerts, see the [Apple Watch ECG guide](/blog/export-apple-watch-ecg/) and [resting heart rate guide](/blog/export-apple-watch-resting-heart-rate/).

Want the alert history and your cuff readings as files you can hand to your doctor?

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

## What isn't in the export?

- **No blood pressure number from the watch.** It doesn't measure one.
- **No Apple algorithm or risk score.** Health.md can't recreate it.
- **No event row doesn't mean normal.** It only means no notification was recorded.

See the [Apple Health export overview](/apple-health-export/) for the basics.

## FAQ

### How does Apple Watch warn of hypertension?
It analyzes optical heart sensor data over 30-day periods and sends a notification if it sees hypertension patterns.

### Can Apple Watch measure blood pressure?
No. Apple prompts you to use a cuff for 7 days instead.

### Which watches support it?
Series 9 or later and Ultra 2 or later, not SE; see the table above.

### Why haven't I had a notification?
Possible reasons from Apple: the first 30-day period hasn't finished, setup isn't done, you don't meet the age, pregnancy or diagnosis conditions, or the feature isn't available in your region. Also, not everyone with hypertension receives one.

### Can I export the notification history?
Yes, as part of Apple's full `export.zip`, or in Health.md's source archive with Lossless Health Records on.
