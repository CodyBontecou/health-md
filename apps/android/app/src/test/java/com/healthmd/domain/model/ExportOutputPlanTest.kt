package com.healthmd.domain.model

import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import com.healthmd.rawexport.ExportMode
import java.io.File
import org.junit.Test

class ExportOutputPlanTest {
    private val saved = ExportSettings(
        exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON),
        individualTracking = IndividualTrackingSettings(globalEnabled = true),
        metricSelection = MetricSelectionState().copy(nativeDetailMetricIds = setOf("steps")),
        dailyNoteInjection = DailyNoteInjectionSettings(enabled = true),
    )
    private val notesOnly = saved.copy(dailyNoteInjection = saved.dailyNoteInjection.copy(dailyNotesOnly = true))

    @Test
    fun dailyNotesOnlyLeavesOnlyTheDailyNote() {
        val plan = notesOnly.outputPlan
        assertThat(plan).isEqualTo(ExportOutputPlan(dailyNotesOnly = true, aggregateFormats = emptySet(),
            individualEntries = false, nativeDetailMetricIds = emptySet()))
        assertThat(plan.hasOutput).isTrue()
        assertThat(plan.estimatedFilesPerDay).isEqualTo(1)
        assertThat(ExportTarget.entries.filter(plan::supportsDestination)).containsExactly(ExportTarget.DEVICE_FOLDER)
    }

    @Test
    fun savedChoicesAreUntouchedAndApplyAgainWithTheModeOff() {
        assertThat(notesOnly.exportFormats).isEqualTo(saved.exportFormats)
        val restored = notesOnly.copy(dailyNoteInjection = notesOnly.dailyNoteInjection.copy(dailyNotesOnly = false))
        assertThat(restored).isEqualTo(saved)
        assertThat(restored.outputPlan).isEqualTo(ExportOutputPlan(dailyNotesOnly = false,
            aggregateFormats = saved.exportFormats, individualEntries = true, nativeDetailMetricIds = setOf("steps")))
        assertThat(ExportTarget.entries.filter(restored.outputPlan::supportsDestination)).isEqualTo(ExportTarget.entries)
    }

    @Test
    fun noFormatsIsOnlyAnOutputInDailyNotesOnly() {
        assertThat(notesOnly.copy(exportFormats = emptySet()).outputPlan.hasOutput).isTrue()
        assertThat(saved.copy(exportFormats = emptySet()).outputPlan.hasOutput).isFalse()
    }

    @Test
    fun modeNeedsInjectionAndDoesNotApplyToRawSnapshots() {
        val injectionOff = notesOnly.copy(dailyNoteInjection = notesOnly.dailyNoteInjection.copy(enabled = false))
        assertThat(injectionOff.outputPlan.dailyNotesOnly).isFalse()
        assertThat(notesOnly.copy(exportMode = ExportMode.RAW_SNAPSHOT).outputPlan.dailyNotesOnly).isFalse()
    }

    /**
     * Export code must read [outputPlan], not the raw choices, or Daily notes only would be missed on
     * that path. A new file here needs a reason: it copies, encodes or renders the saved choices
     * without deciding what a run writes.
     */
    @Test
    fun exportPathsReadThePlanInsteadOfTheRawChoices() {
        val allowed = setOf(
            "domain/model/ExportOutputPlan.kt", // the policy
            "domain/model/ExportSettings.kt", // the saved choices; file names per format
            "domain/exportengine/AndroidExportSettingsSnapshot.kt", // saves every choice as it is
            "data/export/IndividualEntryExporter.kt", // renders entries its callers already allowed
        )
        val rawRead = Regex("""\.(selectedExportFormats|globalEnabled|effectiveNativeDetailMetricIds|dailyNotesOnly)\b""" +
            """|\bsettings\.exportFormats\b(?!\.toSet\(\)\))""")
        val main = File("src/main/java/com/healthmd").takeIf(File::isDirectory)
            ?: File("app/src/main/java/com/healthmd")
        val sources = listOf("data", "direct", "automation", "domain").flatMap { File(main, it).walkTopDown() }
            .filter { it.extension == "kt" }
        assertThat(sources).isNotEmpty()
        val offenders = sources.associateBy { it.relativeTo(main).invariantSeparatorsPath }
            .filterKeys { it !in allowed }
            .flatMap { (path, file) ->
                file.readLines().withIndex().filter { (_, line) ->
                    rawRead.containsMatchIn(line.substringBefore("//").replace("outputPlan.dailyNotesOnly", ""))
                }.map { "$path:${it.index + 1}: ${it.value.trim()}" }
            }
        assertWithMessage("Read settings.outputPlan instead").that(offenders).isEmpty()
    }
}
