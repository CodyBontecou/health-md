#if DEBUG
import Foundation

/// Synthetic notes the simulated UI-test export writes in place of its built-in
/// 2026-03-28 note (`-UITEST_EXPORT_NOTE full|viz`), so the exported-file viewer's
/// Obsidian tab can be QA'd with a full Markdown note and with health-viz blocks.
/// Excerpted from docs/reference/generated/core/summary-day.md: sample data only.
enum UITestExportNotes {
    static func note(named name: String?) -> String? {
        switch name {
        case "full": return full
        case "viz": return viz
        default: return nil
        }
    }

    static let full = """
---
schema: healthmd.health_data
schema_version: 8
time_context:
  calendar_timezone: UTC
  timestamp_timezone: UTC
date: 2026-03-15
type: health-data
raw_capture_status: not_requested
active_calories: 520
average_heart_rate: 72
average_mood_percent: 56
blood_oxygen: 97
blood_oxygen_avg: 97
blood_oxygen_max: 99
blood_oxygen_min: 94
daily_mood_count: 1
daily_mood_percent: 82
exercise_minutes: 45
heart_rate_max: 155
heart_rate_min: 52
hrv_ms: 42.0
mindful_minutes: 18
mood_entries: 3
respiratory_rate: 15.2
resting_heart_rate: 58
sleep_awake_hours: 0.25
sleep_bedtime: 06:00
sleep_core_hours: 4.00
sleep_deep_hours: 1.50
sleep_in_bed_hours: 8.00
sleep_rem_hours: 2.25
sleep_total_hours: 7.75
sleep_wake: 13:45
stand_hours: 11
steps: 12500
weight_kg: 75.0
workout_count: 3
---

# Health.md UI test export (full)

## Sleep

- **Total:** 7h 45m
- **Bedtime:** 06:00
- **Wake:** 13:45
- **In Bed:** 8h 0m
- **Deep:** 1h 30m
- **REM:** 2h 15m
- **Core:** 4h 0m
- **Awake:** 15m

<details>
<summary>Sleep Stages Timeline (6 intervals)</summary>

| Time | Stage | Duration |
|------|-------|----------|
| 06:00 | deep | 1h 0m |
| 07:00 | rem | 1h 0m |
| 08:00 | core | 1h 0m |
| 09:00 | awake | 5m |
| 06:00 | inBed | 7h 45m |
| 09:05 | unspecified | 5m |

</details>

## Mindfulness

- **Mindful Minutes:** 18 min
- **Sessions:** 3

- **Average Mood:** 56% (Neutral)
- **Daily Mood Entries:** 1 (82% average)
- **Momentary Emotions:** 1
- **State of Mind Entries:** 3
- **Emotions/Moods:** Calm, Content, Neutral, Worried
- **Associated With:** Family, Work

### Mood Entries

- **08:00** (Daily Mood): 82% — Content, Calm
- **14:00** (Momentary Emotion): 37% — Worried
- **19:00** (Unknown): 50% — Neutral

## Workouts

### 1. Running

- **Time:** 10:00
- **Location:** Outdoor
- **Duration:** 1h 0m
- **Distance:** 10.00 km
- **Avg Pace:** 6:00 /km
- **Calories:** 540 kcal
- **Avg Heart Rate:** 148 bpm
- **Max Heart Rate:** 172 bpm
- **Min Heart Rate:** 92 bpm
- **Avg Cadence:** 176 spm
- **Avg Stride Length:** 1.18 m
- **Avg Ground Contact:** 238 ms
- **Avg Vertical Oscillation:** 8.1 cm
- **Avg Cadence:** 84 rpm
- **Avg Power:** 286 W
- **Max Power:** 430 W
- **Elevation Gain:** 125 m
- **Elevation Loss:** 118 m
- **GPS Route:** 1 points

#### Details

| Field | Value |
|---|---|
| Source | Health.md |
| Activity Type | Running |
| Sport | running |
| Start | 2026-03-15T10:00:00Z |
| End | 2026-03-15T11:05:00Z |
| Duration | 1:00:00 |
| Location | Outdoor |
| Distance | 10.00 km (10.00 km / 6.21 mi) |
| Calories | 540 kcal |

- **Heart Rate Zones:** Threshold 1:00:00

- **Heart Rate Zones:**

|---|---|---|---|

- **Laps:**

|---|---|---|---|---|---|---|---|---|---|---|

- **Splits:**

|---|---|---|---|---|---|---|---|---|---|---|

#### Samples

|---|---:|


#### Metadata

|---|---|


### 2. Swimming

- **Time:** 13:53
- **Location:** Indoor
- **Duration:** 30m
- **Distance:** 1.50 km
- **Avg Pace:** 2:00 /100m
- **Calories:** 280 kcal

#### Details

| Field | Value |
|---|---|
| Source | Health.md |
| Activity Type | Swimming |
| Sport | swimming |
| Start | 2026-03-15T13:53:20Z |
| End | 2026-03-15T14:23:20Z |
| Duration | 30:00 |
| Location | Indoor |
| Distance | 1.50 km (1.50 km / 0.93 mi) |
| Calories | 280 kcal |


### 3. Cycling

- **Time:** 16:40
- **Duration:** 45m
- **Distance:** 20.00 km
- **Avg Speed:** 26.7 km/h
- **Calories:** 410 kcal
- **Avg Heart Rate:** 136 bpm
- **Max Heart Rate:** 158 bpm
- **Min Heart Rate:** 88 bpm
- **Avg Cadence:** 86 rpm
- **Avg Power:** 220 W
- **Max Power:** 415 W

#### Details

| Field | Value |
|---|---|
| Source | Health.md |
| Activity Type | Cycling |
| Sport | cycling |
| Start | 2026-03-15T16:40:00Z |
| End | 2026-03-15T17:25:00Z |
| Duration | 45:00 |
| Distance | 20.00 km (20.00 km / 12.43 mi) |
| Calories | 410 kcal |


"""

    static let viz = """
---
schema: healthmd.health_data
schema_version: 8
time_context:
  calendar_timezone: UTC
  timestamp_timezone: UTC
date: 2026-03-15
type: health-data
raw_capture_status: not_requested
active_calories: 520
average_heart_rate: 72
average_mood_percent: 56
blood_oxygen: 97
blood_oxygen_avg: 97
blood_oxygen_max: 99
blood_oxygen_min: 94
daily_mood_count: 1
daily_mood_percent: 82
exercise_minutes: 45
heart_rate_max: 155
heart_rate_min: 52
hrv_ms: 42.0
mindful_minutes: 18
mood_entries: 3
respiratory_rate: 15.2
resting_heart_rate: 58
sleep_awake_hours: 0.25
sleep_bedtime: 06:00
sleep_core_hours: 4.00
sleep_deep_hours: 1.50
sleep_in_bed_hours: 8.00
sleep_rem_hours: 2.25
sleep_total_hours: 7.75
sleep_wake: 13:45
stand_hours: 11
steps: 12500
weight_kg: 75.0
workout_count: 3
---

# Health.md UI test export (full)

## Sleep

- **Total:** 7h 45m
- **Bedtime:** 06:00
- **Wake:** 13:45
- **In Bed:** 8h 0m
- **Deep:** 1h 30m
- **REM:** 2h 15m
- **Core:** 4h 0m
- **Awake:** 15m

<details>
<summary>Sleep Stages Timeline (6 intervals)</summary>

| Time | Stage | Duration |
|------|-------|----------|
| 06:00 | deep | 1h 0m |
| 07:00 | rem | 1h 0m |
| 08:00 | core | 1h 0m |
| 09:00 | awake | 5m |
| 06:00 | inBed | 7h 45m |
| 09:05 | unspecified | 5m |

</details>

## Mindfulness

- **Mindful Minutes:** 18 min
- **Sessions:** 3

- **Average Mood:** 56% (Neutral)
- **Daily Mood Entries:** 1 (82% average)
- **Momentary Emotions:** 1
- **State of Mind Entries:** 3
- **Emotions/Moods:** Calm, Content, Neutral, Worried
- **Associated With:** Family, Work

### Mood Entries

- **08:00** (Daily Mood): 82% — Content, Calm
- **14:00** (Momentary Emotion): 37% — Worried
- **19:00** (Unknown): 50% — Neutral

## Workouts

### 1. Running

- **Time:** 10:00
- **Location:** Outdoor
- **Duration:** 1h 0m
- **Distance:** 10.00 km
- **Avg Pace:** 6:00 /km
- **Calories:** 540 kcal
- **Avg Heart Rate:** 148 bpm
- **Max Heart Rate:** 172 bpm
- **Min Heart Rate:** 92 bpm
- **Avg Cadence:** 176 spm
- **Avg Stride Length:** 1.18 m
- **Avg Ground Contact:** 238 ms
- **Avg Vertical Oscillation:** 8.1 cm
- **Avg Cadence:** 84 rpm
- **Avg Power:** 286 W
- **Max Power:** 430 W
- **Elevation Gain:** 125 m
- **Elevation Loss:** 118 m
- **GPS Route:** 1 points

#### Details

| Field | Value |
|---|---|
| Source | Health.md |
| Activity Type | Running |
| Sport | running |
| Start | 2026-03-15T10:00:00Z |
| End | 2026-03-15T11:05:00Z |
| Duration | 1:00:00 |
| Location | Outdoor |
| Distance | 10.00 km (10.00 km / 6.21 mi) |
| Calories | 540 kcal |

- **Heart Rate Zones:** Threshold 1:00:00

- **Heart Rate Zones:**

|---|---|---|---|

- **Laps:**

|---|---|---|---|---|---|---|---|---|---|---|

- **Splits:**

|---|---|---|---|---|---|---|---|---|---|---|

#### Samples

|---|---:|


#### Metadata

|---|---|


### 2. Swimming

- **Time:** 13:53
- **Location:** Indoor
- **Duration:** 30m
- **Distance:** 1.50 km
- **Avg Pace:** 2:00 /100m
- **Calories:** 280 kcal

#### Details

| Field | Value |
|---|---|
| Source | Health.md |
| Activity Type | Swimming |
| Sport | swimming |
| Start | 2026-03-15T13:53:20Z |
| End | 2026-03-15T14:23:20Z |
| Duration | 30:00 |
| Location | Indoor |
| Distance | 1.50 km (1.50 km / 0.93 mi) |
| Calories | 280 kcal |


### 3. Cycling

- **Time:** 16:40
- **Duration:** 45m
- **Distance:** 20.00 km
- **Avg Speed:** 26.7 km/h
- **Calories:** 410 kcal
- **Avg Heart Rate:** 136 bpm
- **Max Heart Rate:** 158 bpm
- **Min Heart Rate:** 88 bpm
- **Avg Cadence:** 86 rpm
- **Avg Power:** 220 W
- **Max Power:** 415 W

#### Details

| Field | Value |
|---|---|
| Source | Health.md |
| Activity Type | Cycling |
| Sport | cycling |
| Start | 2026-03-15T16:40:00Z |
| End | 2026-03-15T17:25:00Z |
| Duration | 45:00 |
| Distance | 20.00 km (20.00 km / 12.43 mi) |
| Calories | 410 kcal |



```health-viz
type: mood-day-timeline
```

```health-viz
type: sleep-quality-bars
```

```health-viz
type: vitals-rings
```

```health-viz
type: heart-terrain
```

```health-viz
type: sleep-polar
```

```health-viz
type: workout-heart-rate
```

```health-viz
type: workout-log
```

"""
}
#endif
