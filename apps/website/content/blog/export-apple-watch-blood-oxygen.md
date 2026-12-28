---
title: "Apple Watch Blood Oxygen: Where Readings Are and How to Export Them"
description: "Where Apple Watch blood oxygen readings are saved, why US LW/A models show them only on iPhone, and how to export the history as export.xml, CSV, JSON or Markdown."
lead: "If blood oxygen no longer shows on your watch, the readings are probably in the Health app on your iPhone. Here is where, why, and how to keep the history as a file."
date: "2026-11-29"
updated: "2026-11-29"
category: "Export guide"
related:
  - export-apple-health-respiratory-rate
  - export-apple-watch-wrist-temperature
  - export-apple-watch-breathing-disturbances
draft: false
verified: "2026-11-29"
verified_by: "Claude (agent)"
verified_method: traced
platform: apple
tags:
  - apple-health
  - apple-watch
  - vitals
  - export
---

**Readings from the Blood Oxygen app, on demand and in the background, are saved in the Health app on your iPhone under Respiratory > Blood Oxygen.** Apple says that on US models bought on or after January 18, 2024 with part numbers ending in LW/A, the analysis is performed on iPhone, so you see the results on the phone rather than on the watch. To keep the history as a file there are two routes: Health's **Export All Health Data** (a free `export.zip` containing `export.xml`, with records of type `HKQuantityTypeIdentifierOxygenSaturation`) or Health.md (daily average, minimum and maximum as CSV, JSON or Markdown). Apple says blood oxygen measurements "are not intended for medical use and are only designed for general fitness and wellness purposes." This page does not say what a good or normal number is.

## What Apple Watch measures and when

Apple's [Blood Oxygen support article](https://support.apple.com/120358) says all measurements, "whether on-demand or in the background, are saved in the Health app on your iPhone." On demand, you open the Blood Oxygen app, tap Start and keep your arm steady for 15 seconds. Background readings happen occasionally, usually when you are not moving. Apple says you can limit them by turning off the Sleep Focus and Theater Mode options in the watch's Blood Oxygen settings, and that sleep readings occur only if Track Sleep with Apple Watch is on. Apple's [Vitals guide](https://support.apple.com/guide/watch/apd15aa7ed96) also lists blood oxygen among the overnight metrics (marked with an asterisk there); see the [Apple Watch Vitals app guide](/blog/apple-watch-vitals-app/) for how Vitals relates to exports.

Apple's limits: the app works on "Apple Watch Series 6 or later, and all models of Ultra," it is "not supported on Apple Watch SE or Apple Watch For Your Kids," it is "only available by default in certain countries and regions," and it is "not available for use by people under 18 years old." Check Apple's live page for the current model list and regions. Setup details are in Apple's [Watch User Guide](https://support.apple.com/guide/watch/apdaf17aa5ef).

## Why you don't see it on your watch (US)

Apple's August 14, 2025 Newsroom post, [An update on Blood Oxygen for Apple Watch in the US](https://www.apple.com/newsroom/2025/08/an-update-on-blood-oxygen-for-apple-watch-in-the-us/), says "sensor data from the Blood Oxygen app on Apple Watch will be measured and calculated on the paired iPhone" and that "results can be viewed in the Respiratory section of the Health app." It names Apple Watch Series 9, Series 10 and Ultra 2. Apple says "There will be no impact to Apple Watch units previously purchased that include the original Blood Oxygen feature," nor to units purchased outside the US. Apple's support article gives the part-number rule: US models bought on or after January 18, 2024 with part numbers ending in LW/A or LS/A. For how to find your part number, follow the identification article Apple links from that support page. The change followed a patent dispute, which is outside the scope of this guide.

## Other reasons readings are missing or fail

Apple's support article lists these:

- **Skin perfusion:** "how much blood flows through your skin" can affect measurements.
- **Tattoos:** ink, pattern and saturation of some tattoos can block light from the sensor.
- **Movement,** arms hanging at your side, or fingers in a fist, can give unsuccessful measurements.
- **A loose band** can affect results.
- **A resting heart rate above 150 bpm** prevents a reading.
- **Features turned off,** such as background measurements or Track Sleep with Apple Watch.

## Where to see it on iPhone

Open **Health**, search or browse, tap **Respiratory**, then tap **Blood Oxygen** (Apple's wording on its support page). Menu labels can differ by iOS version, so check your own iPhone.

## Export option A: Apple's Export All Health Data

1. Open **Health**, tap your picture or initials, then choose **Export All Health Data**.
2. Save the resulting `export.zip`. Inside is `export.xml`.
3. Look for `Record` elements of type `HKQuantityTypeIdentifierOxygenSaturation`. HealthKit stores oxygen saturation as a fraction: 0.97 means 97%. See [Apple's HealthKit documentation](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/oxygensaturation).

It is free and complete, but it is one large archive. See [how to open export.xml](/blog/apple-health-xml-export/) and [analyzing Apple Health with Python](/blog/apple-health-to-python/).

## Export option B: Health.md daily files

Health.md for iPhone writes daily files to a folder you choose, using the local folder export workflow. The generated [metric catalog](/docs/reference/generated/core/metric-catalog/) row `blood_oxygen` (HealthKit identifier `HKQuantityTypeIdentifierOxygenSaturation`) lists these keys, all in percent:

| Key | Meaning |
| --- | --- |
| `blood_oxygen` | daily average |
| `blood_oxygen_avg` | daily average |
| `blood_oxygen_min` | daily minimum |
| `blood_oxygen_max` | daily maximum |

CSV rows are in the Vitals category: "Blood Oxygen Avg", "Blood Oxygen Min" and "Blood Oxygen Max" with unit `percent`, plus timestamped "Blood Oxygen Sample" rows. See the [CSV row contracts](/docs/reference/generated/core/csv-row-contracts/) and [daily JSON fields](/docs/reference/generated/core/daily-json-fields/).

A fictional Markdown frontmatter block (not real data):

```yaml
blood_oxygen_avg: 96
blood_oxygen_min: 93
blood_oxygen_max: 98
```

Fictional CSV rows (not real data):

```csv
2026-01-15,Vitals,Blood Oxygen Avg,96.0,percent
2026-01-15,Vitals,Blood Oxygen Min,93.0,percent
2026-01-15,Vitals,Blood Oxygen Max,98.0,percent
```

A listed key does not guarantee a value; a missing value means no qualifying data, not zero. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it.

## Sharing with a clinician

To hand a document to a clinician, see [exporting Apple Health data as a PDF](/blog/export-apple-health-data-pdf/), which lists oxygen saturation among the report's measurement areas. Related vitals: [respiratory rate](/blog/export-apple-health-respiratory-rate/), [wrist temperature](/blog/export-apple-watch-wrist-temperature/) and [heart rate](/blog/export-apple-health-heart-rate/). For spreadsheets see [Apple Health to Excel](/blog/apple-health-to-excel/).

## Common questions

### Does a third-party SpO2 app or device write to the same Health type?

Health.md reads the HealthKit type `HKQuantityTypeIdentifierOxygenSaturation`, so any source that writes that type to Health would be included in an export. We did not verify specific third-party apps or devices.

### Is the data available on Android?

No. This is Apple Watch data stored in Apple Health. See [Apple Health vs Health Connect data models](/blog/apple-health-vs-health-connect-data-models/).

### Is this medical advice?

No. Apple says blood oxygen measurements are not intended for medical use. Ask a clinician about your numbers.

Related Watch metric: [noise and headphone audio levels](/blog/export-apple-health-noise-levels/).

## Keep your blood oxygen history as files you own

Health.md writes your daily blood oxygen to files in a folder you choose. See the [Apple Health export overview](/apple-health-export/) for the iPhone and Mac export flow.

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>
