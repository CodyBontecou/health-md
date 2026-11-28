package com.healthmd.presentation.schedule.composer

import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.RawSnapshotSettings
import com.healthmd.presentation.schedule.ComposerDraftComparison
import com.healthmd.presentation.schedule.ProfileScheduleForm
import com.healthmd.presentation.schedule.ProfileScheduleFrequency
import com.healthmd.presentation.schedule.projectedScheduleRefreshInterval
import com.healthmd.presentation.schedule.projectedScheduleRepeat
import com.healthmd.presentation.schedule.projectedScheduleStartPicker
import com.healthmd.presentation.schedule.projectedScheduleStep
import com.healthmd.presentation.schedule.projectedScheduleTimePicker
import com.healthmd.presentation.schedule.projectedScheduleToggle
import com.healthmd.presentation.schedule.projectedScheduleUnit
import com.healthmd.presentation.schedule.projectedScheduleWeekday
import com.healthmd.rawexport.ExportMode
import com.healthmd.rawexport.RawExportFormat
import java.io.File
import java.time.LocalDate
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Test

class ComposerSentenceTest {
    @Test
    fun mountedStartingDisclosureRequiresTheCurrentNativeCivilDay() {
        for (day in listOf(LocalDate.MIN.toEpochDay(), -1, 0, 1, 20782, LocalDate.MAX.toEpochDay())) {
            assertThat(projectedScheduleStartPicker("a$day", day)).isTrue()
            assertThat(projectedScheduleStartPicker("a$day", day + 1)).isFalse()
        }
        for (invalid in listOf("start", "a", "a+0", "a00", "a-0", "a٠", "a0\n", "A0")) {
            assertThat(projectedScheduleStartPicker(invalid, 0)).isFalse()
        }
        assertThat(projectedScheduleStartPicker("a${Long.MIN_VALUE}", Long.MIN_VALUE)).isFalse()
        assertThat(projectedScheduleStartPicker("a${Long.MAX_VALUE}", Long.MAX_VALUE)).isFalse()
    }

    @Test
    fun mountedTimeDisclosureRequiresTheCurrentNativeClockFields() {
        assertThat(projectedScheduleTimePicker("p0000", 0, 0)).isTrue()
        assertThat(projectedScheduleTimePicker("p1715", 17, 15)).isTrue()
        assertThat(projectedScheduleTimePicker("p2359", 23, 59)).isTrue()
        assertThat(projectedScheduleTimePicker("p1715", 18, 15)).isFalse()
        assertThat(projectedScheduleTimePicker("p1715", 17, 16)).isFalse()
        assertThat(projectedScheduleTimePicker("p2400", 24, 0)).isFalse()
        assertThat(projectedScheduleTimePicker("p1760", 17, 60)).isFalse()
        for (invalid in listOf("time", "p171", "p17150", "p١٧١٥", "P1715")) {
            assertThat(projectedScheduleTimePicker(invalid, 17, 15)).isFalse()
        }
    }

    @Test
    fun mountedTodayChoicesRequireTheCurrentNativeField() {
        assertThat(projectedScheduleToggle("s01", 's', false)).isTrue()
        assertThat(projectedScheduleToggle("s01", 's', true)).isNull()
        assertThat(projectedScheduleToggle("f10", 'f', true)).isFalse()
        assertThat(projectedScheduleToggle("f10", 'f', false)).isNull()
        for (invalid in listOf("off", "s00x", "f0x", "f٠١", "t01")) {
            assertThat(projectedScheduleToggle(invalid, 'f', false)).isNull()
        }

        val options = ScheduledProfileEntry.TODAY_REFRESH_MINUTE_OPTIONS
        for (before in options) {
            for (after in options) {
                val command = "r" + before.toString().padStart(3, '0') + after.toString().padStart(3, '0')
                assertThat(projectedScheduleRefreshInterval(command, before, true)).isEqualTo(after)
                assertThat(projectedScheduleRefreshInterval(command, before, false)).isNull()
                assertThat(projectedScheduleRefreshInterval(command, options.first { it != before }, true)).isNull()
            }
        }
        for (invalid in listOf("r30", "r0300300", "r030240", "r240030", "r030-30", "r030٠٣٠", "f030030")) {
            assertThat(projectedScheduleRefreshInterval(invalid, 30, true)).isNull()
        }
        assertThat(projectedScheduleRefreshInterval("r240030", 240, true)).isNull()
    }

    @Test
    fun mountedScheduleChoicesRequireTheCurrentWeekdayAndUnit() {
        assertThat(projectedScheduleWeekday("w37", current = 3)).isEqualTo(7)
        assertThat(projectedScheduleWeekday("w33", current = 3)).isEqualTo(3)
        assertThat(projectedScheduleWeekday("w37", current = 4)).isNull()
        for (invalid in listOf("day7", "w38", "w07", "w٣٧", "w377", "x37")) {
            assertThat(projectedScheduleWeekday(invalid, current = 3)).isNull()
        }

        val days = ScheduledProfileCadenceUnit.DAY
        val weeks = ScheduledProfileCadenceUnit.WEEK
        val months = ScheduledProfileCadenceUnit.MONTH
        assertThat(projectedScheduleUnit("u-dm", days)).isEqualTo(months)
        assertThat(projectedScheduleUnit("u-mw", months)).isEqualTo(weeks)
        assertThat(projectedScheduleUnit("u-ww", weeks)).isEqualTo(weeks)
        assertThat(projectedScheduleUnit("u-dm", weeks)).isNull()
        for (invalid in listOf("u-month", "u-ddm", "u_dm", "u-dD", "u-dy")) {
            assertThat(projectedScheduleUnit(invalid, days)).isNull()
        }
    }

    @Test
    fun mountedRepeatBindsBothTheVisibleSelectionAndPersistedCadence() {
        val today = LocalDate.of(2026, 11, 28)
        val daily = ScheduledProfileEntry(profileId = "synthetic", anchorEpochDay = 0, hour = 8, minute = 0)
        val custom = daily.copy(cadenceValue = 2, anchorEpochDay = today.toEpochDay())
        val selected = ProfileScheduleFrequency.CUSTOM
        val dailyCadence = ProfileScheduleFrequency.DAILY
        val weeklyCadence = ProfileScheduleFrequency.WEEKLY
        val restart = checkNotNull(projectedScheduleRepeat("qcdt", selected, dailyCadence))
        assertThat(ProfileScheduleForm.withFrequency(daily, restart, today)).isEqualTo(custom)
        val keep = checkNotNull(projectedScheduleRepeat("qccc", selected, selected))
        assertThat(ProfileScheduleForm.withFrequency(custom, keep, today.plusDays(1))).isEqualTo(custom)
        assertThat(projectedScheduleRepeat("qcdw", selected, dailyCadence)).isEqualTo(weeklyCadence)
        assertThat(projectedScheduleRepeat("qcdd", selected, dailyCadence)).isEqualTo(dailyCadence)
        assertThat(projectedScheduleRepeat("qcdw", dailyCadence, dailyCadence)).isNull()
        assertThat(projectedScheduleRepeat("qcdw", selected, weeklyCadence)).isNull()
        assertThat(projectedScheduleRepeat("qcct", selected, selected)).isNull()
        for (invalid in listOf("c2today", "qcdc", "qcd", "qcdww", "qcdｗ", "xcdt")) {
            assertThat(projectedScheduleRepeat(invalid, selected, dailyCadence)).isNull()
        }
    }

    @Test
    fun mountedScheduleStepsRequireAnExactBoundedSingleStepFromTheCurrentDraft() {
        assertThat(projectedScheduleStep("i-365", 366, 1..365)).isEqualTo(365)
        assertThat(projectedScheduleStep("b+30", 29, 1..30)).isEqualTo(30)
        assertThat(projectedScheduleStep("b+31", 30, 1..30)).isNull()
        assertThat(projectedScheduleStep("i+2", 2, 1..365)).isNull()
        assertThat(projectedScheduleStep("i-2", 1, 1..365)).isNull()
        assertThat(projectedScheduleStep("i+02", 1, 1..365)).isNull()
        assertThat(projectedScheduleStep("i++2", 1, 1..365)).isNull()
        assertThat(projectedScheduleStep("x+2", 1, 1..365)).isNull()
        assertThat(projectedScheduleStep("i-1", Int.MIN_VALUE, 1..365)).isNull()
    }

    private val values = mapOf(
        ComposerToken.WHEN to "Every morning at 7:30",
        ComposerToken.RANGE to "yesterday",
        ComposerToken.METRICS to "64 metrics",
        ComposerToken.WHERE to "Vault",
        ComposerToken.FORMATS to "Markdown",
        ComposerToken.NOTE to "update my daily note",
    )

    @Test
    fun templatesSplitIntoTextAndTokensInTemplateOrder() {
        val segments = ComposerSentence.segments("{when}, write {range}’s {metrics} to {where}.", values)
        assertThat(segments).containsExactly(
            ComposerSegment.Token(ComposerToken.WHEN, "Every morning at 7:30"),
            ComposerSegment.Text(", write "),
            ComposerSegment.Token(ComposerToken.RANGE, "yesterday"),
            ComposerSegment.Text("’s "),
            ComposerSegment.Token(ComposerToken.METRICS, "64 metrics"),
            ComposerSegment.Text(" to "),
            ComposerSegment.Token(ComposerToken.WHERE, "Vault"),
            ComposerSegment.Text("."),
        ).inOrder()
    }

    @Test
    fun mountedSummaryFramesCarryBothNativeScheduleDecisions() {
        val range = ComposerDraftComparison.projectRange(
            lookbackDays = 7, todayRefreshEnabled = true, scheduleEnabled = true,
            displayedDays = 1, summary = true, displayedToday = true,
        )
        val timing = ComposerDraftComparison(
            """["timing","summary","android",[7,1,true,60,null,"day",1]]""",
            """["refresh",false,"none","hour",1]""",
        )
        val comparisons = AutomationSentenceComparisons(range, timing, output = null, requiresFormattedOutput = false, summary = true)
        val summary = ComposerValues(values + (ComposerToken.RANGE to "today"), emptyMap(), comparisons)
        val template = "{when}, write {range}."
        val mount = automationSentenceSurfaceFrame(template, summary, emptyMap(), "ltr")!!
        val body = Json.parseToJsonElement(mount).jsonObject
        assertThat(body.getValue("actions").toString()).isEqualTo("{}")
        assertThat(body.getValue("summarySchedule").toString()).isEqualTo(
            """[["summary-range","android",7,true,true],["today",1],["timing","summary","android",[7,1,true,60,null,"day",1]],["refresh",false,"none","hour",1]]""",
        )
        assertThat(automationSentenceSurfaceFrame(template, summary, mapOf(ComposerToken.WHEN to "When"), "ltr")).isNull()
        assertThat(body.containsKey("summaryOutput")).isFalse()
        val partial = summary.copy(comparisons = comparisons.copy(timing = null))
        assertThat(automationSentenceSurfaceFrame(template, partial, emptyMap(), "ltr")).isNull()
        val plain = automationSentenceSurfaceFrame(template, summary.copy(comparisons = null), emptyMap(), "ltr")!!
        assertThat(Json.parseToJsonElement(plain).jsonObject.containsKey("summarySchedule")).isFalse()
    }

    @Test
    fun formattedMountedSummaryRequiresOutputAndPreservesTheNativeOmissions() {
        val range = ComposerDraftComparison.projectRange(null, false, false, 1, summary = true)
        val timing = ComposerDraftComparison("""["timing","summary","android",null]""", """["manual",false,"none",null,null]""")
        val output = ComposerDraftComparison.projectOutput(
            64, 64, listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES),
            mapOf(ExportFormat.MARKDOWN to "Markdown", ExportFormat.OBSIDIAN_BASES to "Bases"), false,
            "64 metrics", "update my daily note", "leave daily notes alone", listOf(null, null, null), summary = true,
        )
        val comparisons = AutomationSentenceComparisons(range, timing, output, requiresFormattedOutput = true, summary = true)
        val native = values.filterKeys { it !in setOf(ComposerToken.METRICS, ComposerToken.FORMATS, ComposerToken.NOTE) }
        val summary = ComposerValues(native, emptyMap(), comparisons)
        val template = "{when}, write {range}[ as {formats}] to {where}."
        val frame = requireNotNull(automationSentenceSurfaceFrame(template, summary, emptyMap(), "ltr"))
        val body = Json.parseToJsonElement(frame).jsonObject
        assertThat(body.getValue("summaryOutput").toString()).isEqualTo(
            """["summary-output",64,64,[["markdown","Markdown"],["obsidian_bases","Bases"]],false,"64 metrics","update my daily note","leave daily notes alone"]""",
        )
        assertThat(body.getValue("values").jsonObject.containsKey("formats")).isFalse()
        val incomplete = summary.copy(comparisons = comparisons.copy(output = null))
        assertThat(automationSentenceSurfaceFrame(template, incomplete, emptyMap(), "ltr")).isNull()
    }

    @Test
    fun formattedMountedComposerBindsItsEditableScheduleAndOutputTogether() {
        val range = ComposerDraftComparison.projectRange(7, true, true, 7)
        val timing = ComposerDraftComparison(
            """["timing","composer","android",[7,1,true,60,null,"day",1]]""",
            """["daily",false,"clock","morning",null]""",
        )
        val output = ComposerDraftComparison.projectOutput(
            64, 64, listOf(ExportFormat.MARKDOWN), mapOf(ExportFormat.MARKDOWN to "Markdown"),
            false, "64 metrics", "update my daily note", "leave daily notes alone",
            listOf("64 metrics", "Markdown", "leave daily notes alone"),
        )
        val comparisons = AutomationSentenceComparisons(range, timing, output, requiresFormattedOutput = true, summary = false)
        val composer = ComposerValues(values + (ComposerToken.NOTE to "leave daily notes alone"), emptyMap(), comparisons)
        val template = "{when}, write {range} as {formats}."
        val actions = mapOf(ComposerToken.FORMATS to "Formats")
        val frame = requireNotNull(automationSentenceSurfaceFrame(template, composer, actions, "ltr"))
        val body = Json.parseToJsonElement(frame).jsonObject
        assertThat(body.getValue("composerSchedule").toString()).contains("""["range","android",7,true,true]""")
        assertThat(body.getValue("composerOutput").toString()).startsWith("""["output",64,64""")
        assertThat(body.getValue("actions").toString()).isEqualTo("""{"formats":"Formats"}""")
        assertThat(automationSentenceSurfaceFrame(template, composer, emptyMap(), "ltr")).isNull()
        assertThat(automationSentenceSurfaceFrame(template, composer.copy(comparisons = comparisons.copy(output = null)), actions, "ltr")).isNull()
    }

    @Test
    fun summaryLeavesOutOptionalPartsWhoseTokensHaveNoValue() {
        val template = "{when}, write {range}[’s {metrics}][ as {formats}] to {where}[ and {note}]."
        val sparse = values - ComposerToken.METRICS - ComposerToken.FORMATS - ComposerToken.NOTE
        assertThat(ComposerSentence.plainText(ComposerSentence.summarySegments(template, sparse)))
            .isEqualTo("Every morning at 7:30, write yesterday to Vault.")
        assertThat(ComposerSentence.plainText(ComposerSentence.summarySegments(template, values)))
            .isEqualTo("Every morning at 7:30, write yesterday’s 64 metrics as Markdown to Vault and update my daily note.")
        val multi = "{when}, write[ {metrics} for] {range}[ as {formats}] to {where}[ and {note}]."
        assertThat(ComposerSentence.plainText(ComposerSentence.summarySegments(multi, sparse + (ComposerToken.RANGE to "the last 7 days"))))
            .isEqualTo("Every morning at 7:30, write the last 7 days to Vault.")
    }

    @Test
    fun emphasisMakesOnlyTheTimeTheChoice() {
        val segments = ComposerSentence.segments("{when}.", values, mapOf(ComposerToken.WHEN to "7:30"))
        assertThat(segments).containsExactly(
            ComposerSegment.Text("Every morning at "),
            ComposerSegment.Token(ComposerToken.WHEN, "7:30"),
            ComposerSegment.Text("."),
        ).inOrder()
    }

    @Test
    fun unknownTokensStayVisibleAsText() {
        val segments = ComposerSentence.segments("{when} {oops} {note}", values)
        assertThat(ComposerSentence.plainText(segments)).isEqualTo("Every morning at 7:30 {oops} update my daily note")
    }

    @Test
    fun scheduleKindsAndRanges() {
        val daily = ScheduledProfileEntry(profileId = "p", isEnabled = true, anchorEpochDay = 0, hour = 7, minute = 30)
        assertThat(ComposerSentence.whenKind(null)).isEqualTo(ComposerWhenKind.MANUAL)
        assertThat(ComposerSentence.whenKind(daily.copy(isEnabled = false))).isEqualTo(ComposerWhenKind.MANUAL)
        assertThat(ComposerSentence.whenKind(daily)).isEqualTo(ComposerWhenKind.DAILY)
        assertThat(ComposerSentence.whenKind(daily.copy(cadenceUnit = ScheduledProfileCadenceUnit.WEEK))).isEqualTo(ComposerWhenKind.WEEKLY)
        assertThat(ComposerSentence.whenKind(daily.copy(cadenceValue = 2))).isEqualTo(ComposerWhenKind.CUSTOM)
        assertThat(ComposerSentence.isMultiDay(daily)).isFalse()
        assertThat(ComposerSentence.isMultiDay(daily.copy(lookbackDays = 7))).isTrue()
        assertThat(ComposerDayPeriod.of(7)).isEqualTo(ComposerDayPeriod.MORNING)
        assertThat(ComposerDayPeriod.of(21)).isEqualTo(ComposerDayPeriod.NIGHT)
        assertThat(ComposerSentence.previewDate(LocalDate.of(2026, 10, 31))).isEqualTo(LocalDate.of(2026, 10, 30))
    }

    @Test
    fun rawSnapshotFormatIgnoresRetainedCompatibilityFlags() {
        RawExportFormat.entries.forEach { format ->
            val settings = ExportSettings(
                exportMode = ExportMode.RAW_SNAPSHOT,
                exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.CSV),
                rawSnapshot = RawSnapshotSettings(format = format),
            )
            assertThat(ComposerSentence.outputFormatNames(settings, "Raw API Snapshot") { error("Inactive format") })
                .containsExactly("Raw API Snapshot (${format.name})")
        }
        val compatibility = ExportSettings(exportFormats = setOf(ExportFormat.CSV, ExportFormat.MARKDOWN))
        assertThat(ComposerSentence.outputFormatNames(compatibility, "Raw API Snapshot") { it.name })
            .containsExactly("MARKDOWN", "CSV").inOrder()
    }

    @Test
    fun everyLocaleTemplateKeepsEveryToken() {
        val root = resourceRoot()
        root.listFiles().orEmpty().filter { File(it, "redesign.xml").isFile }.forEach { folder ->
            val strings = strings(File(folder, "redesign.xml"))
            listOf("composer_template_single", "composer_template_multi").forEach { key ->
                val template = strings.getValue(key)
                assertWithMessage("$key in ${folder.name}").that(ComposerSentence.missingTokens(template)).isEmpty()
            }
        }
    }

    private fun strings(file: File): Map<String, String> {
        val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).getElementsByTagName("string")
        return (0 until nodes.length).associate { i ->
            nodes.item(i).attributes.getNamedItem("name").nodeValue to nodes.item(i).textContent
        }
    }

    private fun resourceRoot(): File {
        var directory: File? = File(requireNotNull(System.getProperty("user.dir"))).absoluteFile
        while (directory != null) {
            val resources = File(directory, "app/src/main/res")
            if (resources.isDirectory) return resources
            directory = directory.parentFile
        }
        error("Could not locate app/src/main/res")
    }
}
