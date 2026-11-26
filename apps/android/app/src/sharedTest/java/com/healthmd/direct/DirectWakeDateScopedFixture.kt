package com.healthmd.direct

import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExactSourceTimestamp
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepSessionEntry
import com.healthmd.domain.model.SleepStageEntry
import com.healthmd.domain.model.WriteMode
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.time.Duration.Companion.seconds

/** Synthetic Morning ends data crossing the March 2026 DST boundary. */
internal object DirectWakeDateScopedFixture {
    val context = AndroidCaptureContext(ZoneId.of("America/New_York"), SleepDayAttribution.MORNING_ENDS)
    val date: LocalDate = LocalDate.of(2026, 3, 8)
    const val notePath = "Daily/2026-03-08.md"
    const val aggregatePath = "health/2026-03-08.json"

    fun settings() = ExportSettings(
        groupByCategory = false,
        filenameFormat = "{date}",
        includeGranularData = true,
        subfolder = "health",
        writeMode = WriteMode.OVERWRITE,
        exportFormat = ExportFormat.JSON,
        exportFormats = setOf(ExportFormat.JSON),
        exportTarget = ExportTarget.DEVICE_FOLDER,
        dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, createIfMissing = true, injectMarkdownSections = true),
        metricSelection = MetricSelectionState(enabledMetrics = setOf("steps", "sleep_total", "sleep_light")),
    )

    fun data(): HealthData {
        val start = Instant.parse("2026-03-07T15:00:00Z")
        val end = Instant.parse("2026-03-08T17:00:00.500Z")
        val localStart = start.atZone(context.zoneId).toLocalDateTime()
        val localEnd = end.atZone(context.zoneId).toLocalDateTime()
        val exactStart = ExactSourceTimestamp.from(start, context.zoneId.rules.getOffset(start))
        val exactEnd = ExactSourceTimestamp.from(end, context.zoneId.rules.getOffset(end))
        return HealthData(
            date,
            sleep = SleepData(
                totalDuration = 93600.5.seconds,
                lightSleep = 93600.5.seconds,
                stages = listOf(SleepStageEntry(localStart, localEnd, "light", exactStart, exactEnd)),
                sessions = listOf(SleepSessionEntry(localStart, localEnd, notes = "Synthetic complete session",
                    exactStartTime = exactStart, exactEndTime = exactEnd)),
                sessionStart = localStart,
                sessionEnd = localEnd,
            ),
            activity = ActivityData(steps = 42),
        )
    }
}
