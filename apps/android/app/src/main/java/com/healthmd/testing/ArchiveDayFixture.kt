package com.healthmd.testing

import com.healthmd.domain.model.ExportFormat

/**
 * Synthetic exported day files for UI tests (`UITEST_ARCHIVE_DAY_FIXTURE=markdown|health-viz|bases`),
 * the Android counterpart of Apple's `UITestExportNotes`. With the seeded synthetic export folder,
 * the Archive shows yesterday as exported and the day page reads this note instead of a SAF file,
 * so the Obsidian tab can be QA'd without the system folder picker. Sample data only.
 */
object ArchiveDayFixture {
    const val MARKDOWN = "markdown"
    const val HEALTH_VIZ = "health-viz"
    const val BASES = "bases"

    fun isKnown(name: String?): Boolean = name == MARKDOWN || name == HEALTH_VIZ || name == BASES

    /** The format whose file the Archive row points at. */
    fun format(name: String): ExportFormat =
        if (name == BASES) ExportFormat.OBSIDIAN_BASES else ExportFormat.MARKDOWN

    /** The synthetic note for [name] on [date] (`yyyy-MM-dd`), or null for an unknown fixture. */
    fun note(name: String?, date: String): String? = when (name) {
        MARKDOWN -> frontmatter(date) + body
        HEALTH_VIZ -> frontmatter(date) + body + vizBlocks
        BASES -> basesNote(date)
        else -> null
    }

    private fun frontmatter(date: String) = """
---
schema: healthmd.health_data
schema_version: 8
time_context:
  calendar_timezone: UTC
  timestamp_timezone: UTC
date: $date
type: health-data
active_calories: 520
average_heart_rate: 72
blood_oxygen: 97
exercise_minutes: 45
heart_rate_max: 155
heart_rate_min: 52
hrv_ms: 42.0
resting_heart_rate: 58
sleep_awake_hours: 0.25
sleep_bedtime: 06:00
sleep_core_hours: 4.00
sleep_deep_hours: 1.50
sleep_in_bed_hours: 8.00
sleep_rem_hours: 2.25
sleep_total_hours: 7.75
sleep_wake: 13:45
steps: 12500
workout_count: 1
---

""".trimStart()

    private val body = """
# Health.md UI test export

## Sleep

- **Total:** 7h 45m
- **Bedtime:** 06:00
- **Wake:** 13:45
- **Deep:** 1h 30m
- **REM:** 2h 15m
- **Core:** 4h 0m
- **Awake:** 15m

## Activity

- **Steps:** 12,500
- **Active Calories:** 520 kcal
- **Exercise Minutes:** 45

## Heart

- **Resting Heart Rate:** 58 bpm
- **Average Heart Rate:** 72 bpm
- **HRV:** 42 ms

## Workouts

### 1. Running

- **Time:** 10:00
- **Duration:** 1h 0m
- **Distance:** 10.00 km
- **Avg Heart Rate:** 148 bpm
- **Calories:** 540 kcal

""".trimStart()

    private val vizBlocks = listOf("sleep-quality-bars", "vitals-rings", "heart-terrain", "workout-log")
        .joinToString("\n") { "```health-viz\ntype: $it\n```\n" }

    private fun basesNote(date: String) = """
---
date: $date
type: health-data
steps: 12500
sleep_total_hours: 7.75
resting_heart_rate: 58
active_calories: 520
---

```base
filters:
  and:
    - file.hasProperty("steps")
views:
  - type: table
    name: Health
    order:
      - date
      - steps
      - sleep_total_hours
      - resting_heart_rate
```
""".trimStart()
}
