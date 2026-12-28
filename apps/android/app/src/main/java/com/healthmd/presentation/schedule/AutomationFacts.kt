package com.healthmd.presentation.schedule

import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.newDailyLookbackDays
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterKeyConflict
import com.healthmd.domain.model.MetricFieldChoice
import com.healthmd.domain.model.outputPlan
import com.healthmd.domain.model.writtenMetricFrontmatterKeys
import com.healthmd.domain.model.frontmatterFieldCounts
import com.healthmd.domain.model.withPlacementFieldsDisabled
import com.healthmd.domain.model.withPlacementFieldsEnabled
import com.healthmd.domain.model.withMetricSelection
import com.healthmd.domain.model.withFieldSwitches
import com.healthmd.presentation.archive.ArchiveCoverage
import com.healthmd.presentation.archive.ArchiveProfile
import com.healthmd.presentation.archive.CoverageStatus
import java.time.LocalDate
import java.time.ZoneId

/**
 * Pure derivations shared by the Automations list, an automation's detail and its pages,
 * mirroring the iOS `AutomationFacts`. Kept free of Compose so they are unit tested.
 */
object AutomationFacts {
    /** Days the list card's strip shows: the completed days before today. */
    const val RECENT_DAY_COUNT = 14

    /** Coverage of the [RECENT_DAY_COUNT] completed days before [today], oldest first. */
    fun recentDays(
        entries: List<ExportHistoryEntry>,
        profileName: String,
        today: LocalDate,
    ): List<CoverageStatus> = (RECENT_DAY_COUNT downTo 1).map { offset ->
        ArchiveCoverage.status(entries, ArchiveProfile(profileName), today.minusDays(offset.toLong()), today)
    }

    /** "MD · Bases": file-type abbreviations in format order, so they are not translated. */
    fun formatsShortLabel(formats: Set<ExportFormat>): String =
        ExportFormat.entries.filter { it in formats }.joinToString(" · ") { format ->
            when (format) {
                ExportFormat.MARKDOWN -> "MD"
                ExportFormat.OBSIDIAN_BASES -> "Bases"
                ExportFormat.JSON -> "JSON"
                ExportFormat.CSV -> "CSV"
            }
        }

    /** "Standard" until the frontmatter fields or the Markdown body are customized (iOS parity). */
    fun isStandardFormat(customization: FormatCustomization): Boolean {
        val standard = FormatCustomization()
        return customization.frontmatterConfig == standard.frontmatterConfig &&
            customization.markdownTemplate == standard.markdownTemplate
    }

    /** What the Schedule row and card read: no schedule, paused, or the cadence. */
    fun scheduleKind(entry: ScheduledProfileEntry?): AutomationScheduleKind = when {
        entry == null -> AutomationScheduleKind.OFF
        !entry.isEnabled -> AutomationScheduleKind.PAUSED
        else -> when (ProfileScheduleFrequency.of(entry)) {
            ProfileScheduleFrequency.DAILY -> AutomationScheduleKind.DAILY
            ProfileScheduleFrequency.WEEKLY -> AutomationScheduleKind.WEEKLY
            ProfileScheduleFrequency.CUSTOM -> AutomationScheduleKind.CUSTOM
        }
    }

    /** First and last day a pending recovery still holds, or null without dates. */
    fun pendingRecoveryDays(entry: ScheduledProfileEntry): Pair<LocalDate, LocalDate>? {
        val days = entry.pendingExports.flatMap { it.ownerEpochDays }
        val first = days.minOrNull() ?: return null
        return LocalDate.ofEpochDay(first) to LocalDate.ofEpochDay(days.max())
    }

    /** A profile can be saved only with an output format (as the profile editor requires). */
    fun hasOutput(settings: ExportSettings): Boolean = settings.outputPlan.hasOutput
}

enum class AutomationScheduleKind { OFF, PAUSED, DAILY, WEEKLY, CUSTOM }

/**
 * The Schedule page's Repeat choice (iOS `ScheduleFrequency`). Android stores a count and a
 * unit; one day is Daily, one week is Weekly, and every other cadence is Custom.
 */
enum class ProfileScheduleFrequency {
    DAILY, WEEKLY, CUSTOM;

    companion object {
        fun of(entry: ScheduledProfileEntry): ProfileScheduleFrequency = when {
            entry.cadenceValue == 1 && entry.cadenceUnit == ScheduledProfileCadenceUnit.DAY -> DAILY
            entry.cadenceValue == 1 && entry.cadenceUnit == ScheduledProfileCadenceUnit.WEEK -> WEEKLY
            else -> CUSTOM
        }
    }
}

/** Edits the Schedule page makes to a draft entry. The clamps match the entry's own rules. */
object ProfileScheduleForm {
    const val MAX_CUSTOM_INTERVAL = 365
    const val MIN_LOOKBACK_DAYS = 1
    const val MAX_LOOKBACK_DAYS = 30

    /** A first schedule for a profile without one: daily, on, at the app's preferred time. */
    fun newEntry(profile: ExportProfile, hour: Int, minute: Int, today: LocalDate, zone: ZoneId): ScheduledProfileEntry =
        ScheduledProfileEntry(
            profileId = profile.id,
            isEnabled = true,
            anchorEpochDay = today.toEpochDay(),
            hour = hour.coerceIn(0, 23),
            minute = minute.coerceIn(0, 59),
            cadenceUnit = ScheduledProfileCadenceUnit.DAY,
            lookbackDays = profile.newDailyLookbackDays(),
            zoneId = zone.id,
        )

    /**
     * Daily and Weekly are one day or week. Entering Custom starts its cadence today, as on
     * iOS, and moves off the plain daily/weekly count so the choice is not read back as one.
     */
    fun withFrequency(
        entry: ScheduledProfileEntry,
        frequency: ProfileScheduleFrequency,
        today: LocalDate,
    ): ScheduledProfileEntry = when (frequency) {
        ProfileScheduleFrequency.DAILY -> entry.copy(cadenceUnit = ScheduledProfileCadenceUnit.DAY, cadenceValue = 1)
        ProfileScheduleFrequency.WEEKLY -> entry.copy(cadenceUnit = ScheduledProfileCadenceUnit.WEEK, cadenceValue = 1)
        ProfileScheduleFrequency.CUSTOM -> if (ProfileScheduleFrequency.of(entry) == ProfileScheduleFrequency.CUSTOM) {
            entry
        } else {
            entry.copy(cadenceValue = 2, anchorEpochDay = today.toEpochDay())
        }
    }

    fun withInterval(entry: ScheduledProfileEntry, value: Int): ScheduledProfileEntry =
        entry.copy(cadenceValue = value.coerceIn(1, MAX_CUSTOM_INTERVAL))

    fun withLookback(entry: ScheduledProfileEntry, days: Int): ScheduledProfileEntry =
        entry.copy(lookbackDays = days.coerceIn(MIN_LOOKBACK_DAYS, MAX_LOOKBACK_DAYS))
}

/**
 * The composer's staged choices (iOS `ComposerDraft`): field checks and the daily-note switch,
 * applied on top of the SAVED settings so a page saved meanwhile is never undone. Choices made
 * on their own pages save there.
 */
data class ComposerDraft(
    /** Field checks keyed by metric ID. */
    val fields: Map<String, Boolean> = emptyMap(),
    /**
     * Selected metrics placed in the body only whose Format → Custom fields go back into
     * frontmatter on Save ("Add to frontmatter", the #353 recovery path kept by #465).
     */
    val frontmatter: Set<String> = emptySet(),
    /** Selected metrics written as properties whose fields go to text only on Save. */
    val textOnly: Set<String> = emptySet(),
    val note: Boolean? = null,
    /**
     * Metrics whose fields the user chose one by one on their fields page ("Choose fields…").
     * That page saves the switches itself, so Save keeps them as saved: no staged placement and
     * no "newly selected metric gets every field" on top of them (#562). On its own it changes
     * nothing, so it doesn't count toward [isEmpty].
     */
    val chosenFields: Set<String> = emptySet(),
) {
    val isEmpty: Boolean get() = fields.isEmpty() && frontmatter.isEmpty() && textOnly.isEmpty() && note == null

    fun applyTo(saved: ExportSettings): ExportSettings {
        var selection = saved.metricSelection
        fields.forEach { (id, enabled) ->
            if (selection.isEnabled(id) != enabled) selection = selection.toggle(id)
        }
        // The checks are the profile's metric selection, the one switch per metric (#465). A
        // newly selected metric also gets its Format → Custom fields switched on.
        val withFields = saved.withMetricSelection(selection)
            .withPlacementFieldsEnabled(frontmatter.filter(selection::isEnabled))
            .withPlacementFieldsDisabled(textOnly.filter(selection::isEnabled))
            .withSavedFieldSwitches(chosenFields.filter(selection::isEnabled), saved)
        return withFields.copy(
            dailyNoteInjection = note?.let { saved.dailyNoteInjection.withEnabled(it) } ?: saved.dailyNoteInjection,
        )
    }

    /** A second toggle back to the saved value unstages the choice. */
    fun toggleField(metricId: String, saved: ExportSettings): ComposerDraft {
        val wasOn = saved.metricSelection.isEnabled(metricId)
        val next = !(fields[metricId] ?: wasOn)
        return copy(
            fields = if (next == wasOn) fields - metricId else fields + (metricId to next),
            // An unchecked metric has no fields to restore.
            frontmatter = if (next) frontmatter else frontmatter - metricId,
            textOnly = if (next) textOnly else textOnly - metricId,
        )
    }

    /** Stages switching a selected, body-only metric's fields back on in Format → Custom. */
    fun addToFrontmatter(metricId: String, saved: ExportSettings): ComposerDraft =
        setPlacement(metricId, asProperty = true, saved = saved)

    /**
     * Stages where a selected metric goes: every field a property, or note text only. Choosing
     * what is already saved unstages it; a metric saved with only some fields on counts as
     * neither, so either choice stages a change (iOS `ComposerDraft.setPlacement`).
     */
    fun setPlacement(metricId: String, asProperty: Boolean, saved: ExportSettings): ComposerDraft {
        if (!(fields[metricId] ?: saved.metricSelection.isEnabled(metricId))) return this
        val savedPlacement = basePlacement(metricId, saved)
        return copy(
            // A placement picked after choosing fields replaces them.
            chosenFields = chosenFields - metricId,
            frontmatter = if (asProperty && savedPlacement != ComposerPlacement.Property) frontmatter + metricId else frontmatter - metricId,
            textOnly = if (!asProperty && savedPlacement != ComposerPlacement.TextOnly) textOnly + metricId else textOnly - metricId,
        )
    }

    /**
     * "Choose fields…" opened [metricId]'s fields page, which saves its switches on the profile.
     * Its staged Property / Text only is dropped so Save doesn't apply it on top of them (#562).
     */
    fun chooseFields(metricId: String): ComposerDraft = copy(
        frontmatter = frontmatter - metricId,
        textOnly = textOnly - metricId,
        chosenFields = chosenFields + metricId,
    )

    /** Where the metric goes once saved: the staged choice, else the saved fields. */
    fun placement(metricId: String, saved: ExportSettings): ComposerPlacement = when (metricId) {
        in frontmatter -> ComposerPlacement.Property
        in textOnly -> ComposerPlacement.TextOnly
        else -> basePlacement(metricId, saved)
    }

    /**
     * Where the metric goes on Save without a placement choice: the staged checks applied, so a
     * metric checked here (whose fields Save switches on) reads as a property.
     */
    private fun basePlacement(metricId: String, saved: ExportSettings): ComposerPlacement =
        ComposerPlacement.of(copy(frontmatter = emptySet(), textOnly = emptySet()).applyTo(saved).frontmatterFieldCounts(metricId))

    /**
     * Key conflicts that saving the staged choices would add: present with them, absent from the
     * saved settings. Conflicts the profile already had stay with Format → Custom and the export
     * preflight, so Save never blocks on something it didn't cause.
     */
    fun newKeyConflicts(saved: ExportSettings): List<FrontmatterKeyConflict> {
        fun conflicts(settings: ExportSettings) =
            settings.formatCustomization.frontmatterConfig.keyConflicts(settings.metricSelection.enabledMetrics)
        // A conflict is new when its key is new or a source joins a key that already clashed.
        val existing = conflicts(saved).associate { it.outputKey to it.sources.toSet() }
        return conflicts(applyTo(saved)).filter { conflict ->
            val before = existing[conflict.outputKey] ?: return@filter true
            conflict.sources.any { it !in before }
        }
    }

    /** Frontmatter keys (as written) that Save adds to or removes from the note. */
    fun frontmatterChanges(saved: ExportSettings): Pair<List<String>, List<String>> {
        if (isEmpty) return emptyList<String>() to emptyList()
        val before = saved.writtenMetricFrontmatterKeys
        val after = applyTo(saved).writtenMetricFrontmatterKeys
        return (after - before).sorted() to (before - after).sorted()
    }

    fun toggleNote(saved: ExportSettings): ComposerDraft {
        val wasOn = saved.dailyNoteInjection.enabled
        val next = !(note ?: wasOn)
        return copy(note = if (next == wasOn) null else next)
    }
}

/** [metricIds]' field switches as [saved] has them (see [ComposerDraft.chosenFields]). */
private fun ExportSettings.withSavedFieldSwitches(metricIds: List<String>, saved: ExportSettings): ExportSettings {
    if (metricIds.isEmpty()) return this
    val savedConfig = saved.formatCustomization.frontmatterConfig
    val switches = metricIds.fold(emptyMap<String, Boolean>()) { acc, id -> acc + MetricFieldChoice.switches(savedConfig, id) }
    val config = formatCustomization.frontmatterConfig.withFieldSwitches(switches)
    return copy(formatCustomization = formatCustomization.copy(frontmatterConfig = config))
}

/** Where a selected metric's values go in the note (iOS `ComposerPlacement`). */
sealed interface ComposerPlacement {
    /** Every field is a frontmatter property. */
    data object Property : ComposerPlacement
    /** No field is on: the values are in the note body only. */
    data object TextOnly : ComposerPlacement
    /** Some of the metric's fields are on. */
    data class Partial(val on: Int, val total: Int) : ComposerPlacement

    companion object {
        fun of(counts: Pair<Int, Int>): ComposerPlacement = when (counts.first) {
            counts.second -> Property
            0 -> TextOnly
            else -> Partial(counts.first, counts.second)
        }
    }
}
