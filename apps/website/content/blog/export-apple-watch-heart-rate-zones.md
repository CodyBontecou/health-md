---
title: "Apple Watch Heart Rate Zones: How They're Set, How to Change Zone 2, and How to Export Time in Zone"
description: "How Apple Watch sets heart rate zones, how to edit zones 2-4, where to see time in zone, and why Apple Health's export has none. Plus Health.md's own per-workout zones in Markdown."
lead: "Apple says zones are a percentage of your maximum heart rate, calculated automatically. Here is how to edit them, where to see time in each zone, and how to get per-workout zone time into files."
date: "2026-12-11"
updated: "2026-12-11"
category: "Workflow guide"
related:
  - export-apple-health-workouts
  - export-apple-watch-resting-heart-rate
  - export-apple-watch-training-load
platform: apple
draft: false
verified: "2026-12-11"
verified_by: "Claude (agent)"
verified_method: traced
tags:
  - apple-watch
  - heart-rate
  - workouts
  - csv
  - json
  - markdown
---

**Apple says Apple Watch heart rate zones are "a percentage of your maximum heart rate" and are automatically calculated and personalized using your health data, but only if your date of birth is in the Health app. Apple publishes no formula. You can edit zones 2, 3 and 4 under Settings → Workout → Heart Rate Zones → Manual, and you see time in each zone after a workout in the Fitness app on iPhone: Sessions → pick the workout → Show More next to Heart Rate.**

## How does Apple Watch calculate heart rate zones?

Apple's [View heart rate zones](https://support.apple.com/guide/watch/view-heart-rate-zones-apd897dccddf/watchos) page says zones are a percentage of your maximum heart rate, automatically calculated and personalized using your health data. It also says they are calculated only if you've entered your date of birth in the Health app on iPhone. There are five zones.

Apple does not publish the formula. This page doesn't claim that Apple uses resting heart rate, heart rate reserve, Karvonen or "220 minus age". Some third-party articles describe those methods as Apple's; treat those as third-party descriptions, not Apple documentation.

## How do I change my heart rate zones, including zone 2?

Per Apple's guide:

1. **On Apple Watch:** open **Settings → Workout → Heart Rate Zones**, tap **Manual**, tap zone 2, 3 or 4, then enter lower and upper limits.
2. **On iPhone:** open the **Watch** app, tap **My Watch**, go to **Workout → Heart Rate Zones**, choose **Manual** and edit the zones.

Only zones 2, 3 and 4 can be edited. Menus vary by watchOS version, so follow your own screens.

## Where do I see my zones and time in zone?

- **During a workout:** start a cardio workout and turn the **Digital Crown** to the Heart Rate Zone view. Apple says it shows your current zone, heart rate, time in that zone and average heart rate.
- **After a workout:** in the **Fitness** app on iPhone tap **Sessions**, select a workout, then tap **Show More** next to Heart Rate. Apple says this shows a graph of the estimated time spent in each zone.

## What does "zone 2" mean on Apple Watch?

It is the second of Apple's five zones, with limits Apple calculates or you set manually. This page gives no training advice about what to do in it.

## Why does Apple Health's export have no heart rate zones?

Apple's developer documentation lists heart rate as a sample type ([HKQuantityTypeIdentifier.heartRate](https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/heartrate)) and describes workouts as [HKWorkout](https://developer.apple.com/documentation/healthkit/hkworkout) objects. The pages checked list no heart-rate-zone data type: HealthKit stores heart rate samples, and time in zone is calculated from them. So the Health app's `export.xml` has heart rate records and workouts but no zone totals (see the [XML export guide](/blog/apple-health-xml-export/)). Apple's documentation also offers no way to export the zone limits you set. For the raw readings, see [exporting heart rate data](/blog/export-apple-health-heart-rate/).

## How do I export time in zone with Health.md?

Health.md calculates its own per-workout zones from the workout's heart rate samples. **These are not Apple's zones.** They use five fixed buckets of a reference maximum: 50–60%, 60–70%, 70–80%, 80–90% and 90–100%. The reference maximum is 174 bpm or the highest heart rate seen in that workout, whichever is higher.

| Zone | Label | Share of reference maximum |
|---|---|---|
| 1 | Recovery | 50–60% |
| 2 | Aerobic | 60–70% |
| 3 | Tempo | 70–80% |
| 4 | Threshold | 80–90% |
| 5 | Max | 90–100% |

Where zones appear:

- **Markdown daily note:** each workout gets a "Heart Rate Zones" summary line and a Zone / Label / Range / Time table.
- **Frontmatter for Obsidian Bases:** a `heart_rate_zones` block with `zone1` to `zone5`, each with label, range, seconds and duration.
- **Per-workout entry notes:** the same table, under a "Heart Rate Zones" heading.
- **JSON:** no zone totals, but each workout carries its raw `timeSeries.heartRate` samples (timestamp and value). CSV has no zone column.

Fictional sample of the Markdown table (not real data; ranges follow the 174 bpm reference):

```markdown
| Zone | Label | Range | Time |
|---|---|---|---|
| Zone 1 | Recovery | 87-103 bpm | 4:10 |
| Zone 2 | Aerobic | 104-121 bpm | 12:30 |
| Zone 3 | Tempo | 122-138 bpm | 18:05 |
| Zone 4 | Threshold | 139-156 bpm | 6:40 |
| Zone 5 | Max | 157-174 bpm | — |
```

**Steps:**

1. Install Health.md, then grant read access to heart rate and workouts.
2. Pick one completed day with a workout and export it as Markdown.
3. Compare the workout's zone times with the Fitness app. Do this before exporting a range.

To use your own limits, export JSON and re-bucket the samples. A fictional sketch:

```python
import json
from datetime import datetime

limits = [(0, 110), (111, 130), (131, 150), (151, 170), (171, 999)]  # your own, fictional
w = json.load(open("day.json"))["workouts"][0]
s = sorted(w["timeSeries"]["heartRate"], key=lambda x: x["timestamp"])
t = lambda x: datetime.fromisoformat(x["timestamp"].replace("Z", "+00:00"))
secs = [0.0] * len(limits)
for a, b in zip(s, s[1:]):
    for i, (lo, hi) in enumerate(limits):
        if lo <= a["value"] <= hi:
            secs[i] += (t(b) - t(a)).total_seconds()
print(secs)
```

<a class="button" href="https://apps.apple.com/us/app/health-md/id6757763969">Get Health.md for iPhone</a>

Health.md's zones use fixed percentages of a reference maximum, not your Apple Watch zone settings.

Related guides: [workout export](/blog/export-apple-health-workouts/), [resting heart rate](/blog/export-apple-watch-resting-heart-rate/), [Training Load](/blog/export-apple-watch-training-load/), [VO2 max](/blog/export-apple-watch-vo2-max/), [Apple Health to Obsidian](/blog/export-apple-health-data-to-obsidian/) and the [Apple Health export overview](/apple-health-export/).

## Why do Health.md's numbers differ from the Fitness app?

- **Different limits:** Health.md uses fixed percentages of 174 bpm or the workout's observed maximum; Apple uses its own calculation or your manual limits.
- **Sample gaps:** time between heart rate samples is assigned to the earlier sample's zone, so sparse sampling shifts minutes.
- **Paused time:** Health.md counts the workout's active duration, so paused periods may be treated differently from Apple's graph.
- **Wrist readings:** optical readings can lag or drop during strength work, which changes both tools' totals.

## Is my data private?

Health.md writes your Apple Health data to a folder you choose, using the local folder export workflow. The separate, opt-in Health.md Cloud beta stores only what the apps you connect to it upload; this workflow doesn't upload to it.

## FAQ

**Does Apple Health store heart rate zones?** The pages checked list no zone data type; Health stores heart rate samples, and zones are calculated from them.

**Can I export my zone history?** Apple's documentation offers no zone export. Health.md can write its own per-workout zone summaries, or raw workout heart rate samples in JSON you can re-bucket.

**Why doesn't Health.md match my Fitness app zones?** It uses fixed percentages of a reference maximum (174 bpm or the workout's highest reading), not your Apple Watch zone settings.

**What is zone 2 on Apple Watch?** The second of Apple's five zones; you can edit its limits manually.
