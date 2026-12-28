package com.healthmd.presentation.schedule

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfilePendingExport
import com.healthmd.data.scheduler.newDailyLookbackDays
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthDataFields
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.model.writesFrontmatter
import com.healthmd.domain.model.frontmatterFieldCounts
import com.healthmd.domain.model.outputPlan
import com.healthmd.domain.model.placementFrontmatterKeys
import com.healthmd.data.export.DailyNoteInjector
import com.healthmd.export.ExportFixtures
import com.healthmd.domain.model.UnitPreference
import com.healthmd.presentation.archive.CoverageStatus
import com.healthmd.rawexport.ExportMode
import com.healthmd.testing.syntheticExportEnginePin
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Test

class AutomationFactsTest {
    private val today = LocalDate.of(2026, 11, 7)

    private fun entry(
        value: Int = 1,
        unit: ScheduledProfileCadenceUnit = ScheduledProfileCadenceUnit.DAY,
        enabled: Boolean = true,
    ) = ScheduledProfileEntry(
        profileId = "p1",
        isEnabled = enabled,
        anchorEpochDay = 20_000L,
        cadenceValue = value,
        cadenceUnit = unit,
    )

    @Test
    fun turningInjectionOffEndsDailyNotesOnly() {
        val notesOnly = ExportSettings(
            exportFormats = setOf(ExportFormat.JSON),
            dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = true),
        )
        val off = ComposerDraft(note = false).applyTo(notesOnly)
        assertThat(off.dailyNoteInjection).isEqualTo(DailyNoteInjectionSettings())
        assertThat(off.outputPlan.aggregateFormats).containsExactly(ExportFormat.JSON)
        // Turning injection on again does not bring the mode back.
        assertThat(ComposerDraft(note = true).applyTo(off).outputPlan.dailyNotesOnly).isFalse()
        // Staying on keeps the mode.
        assertThat(ComposerDraft(note = true).applyTo(notesOnly)).isEqualTo(notesOnly)
    }

    @Test
    fun formatsPageIgnoresALeftoverDailyNotesOnlyFlagWhileInjectionIsOff() {
        val leftover = ExportSettings(
            exportFormats = setOf(ExportFormat.JSON),
            dailyNoteInjection = DailyNoteInjectionSettings(enabled = false, dailyNotesOnly = true),
        )
        val draft = FormatsDraft.of(leftover)
        assertThat(draft.dailyNotesOnly).isFalse()
        assertThat(draft.formats).containsExactly(ExportFormat.JSON)
        // An unrelated edit leaves injection off.
        val edited = draft.copy(groupByCategory = !draft.groupByCategory).applyTo(leftover)
        assertThat(edited.dailyNoteInjection).isEqualTo(DailyNoteInjectionSettings())
        assertThat(edited.exportFormats).containsExactly(ExportFormat.JSON)

        // The mode itself survives an edit, also while the export type is Raw API Snapshot.
        val on = leftover.copy(dailyNoteInjection = leftover.dailyNoteInjection.copy(enabled = true))
        assertThat(FormatsDraft.of(on).applyTo(on)).isEqualTo(on)
        assertThat(FormatsDraft.of(on.copy(exportMode = ExportMode.RAW_SNAPSHOT)).dailyNotesOnly).isTrue()
        // Switching it on also turns injection on.
        assertThat(draft.copy(dailyNotesOnly = true).applyTo(leftover).outputPlan.dailyNotesOnly).isTrue()
    }

    @Test
    fun recentDaysCoverTheFourteenCompletedDaysBeforeTodayOldestFirst() {
        val history = listOf(
            ExportHistoryEntry(
                timestamp = 1,
                source = ExportSource.SCHEDULED,
                dateRangeStart = today.minusDays(2),
                dateRangeEnd = today.minusDays(1),
                successCount = 2,
                totalCount = 2,
                profileName = "Daily",
            ),
            // Another automation's run never colours this one's strip.
            ExportHistoryEntry(
                timestamp = 2,
                source = ExportSource.SCHEDULED,
                dateRangeStart = today.minusDays(14),
                dateRangeEnd = today.minusDays(14),
                successCount = 0,
                totalCount = 1,
                profileName = "Weekly",
            ),
        )
        val days = AutomationFacts.recentDays(history, "Daily", today)
        assertThat(days).hasSize(AutomationFacts.RECENT_DAY_COUNT)
        assertThat(days.takeLast(2)).containsExactly(CoverageStatus.COMPLETE, CoverageStatus.COMPLETE)
        assertThat(days.dropLast(2).toSet()).containsExactly(CoverageStatus.NOT_DUE)
        assertThat(AutomationFacts.recentDays(history, "Weekly", today).first()).isEqualTo(CoverageStatus.MISSING)
    }

    @Test
    fun formatsReadAsUntranslatedAbbreviationsInFormatOrder() {
        assertThat(AutomationFacts.formatsShortLabel(setOf(ExportFormat.CSV, ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES)))
            .isEqualTo("MD · Bases · CSV")
        assertThat(AutomationFacts.formatsShortLabel(emptySet())).isEmpty()
    }

    @Test
    fun formatIsStandardUntilFrontmatterOrBodyIsCustomized() {
        assertThat(AutomationFacts.isStandardFormat(FormatCustomization())).isTrue()
        // Units and dates are format choices, not a custom note layout.
        assertThat(AutomationFacts.isStandardFormat(FormatCustomization(unitPreference = UnitPreference.IMPERIAL))).isTrue()
        assertThat(
            AutomationFacts.isStandardFormat(FormatCustomization(frontmatterConfig = FrontmatterConfiguration(customDateKey = "day"))),
        ).isFalse()
    }

    @Test
    fun scheduleKindReadsOffPausedAndTheCadence() {
        assertThat(AutomationFacts.scheduleKind(null)).isEqualTo(AutomationScheduleKind.OFF)
        assertThat(AutomationFacts.scheduleKind(entry(enabled = false))).isEqualTo(AutomationScheduleKind.PAUSED)
        assertThat(AutomationFacts.scheduleKind(entry())).isEqualTo(AutomationScheduleKind.DAILY)
        assertThat(AutomationFacts.scheduleKind(entry(unit = ScheduledProfileCadenceUnit.WEEK))).isEqualTo(AutomationScheduleKind.WEEKLY)
        assertThat(AutomationFacts.scheduleKind(entry(value = 3))).isEqualTo(AutomationScheduleKind.CUSTOM)
        assertThat(AutomationFacts.scheduleKind(entry(unit = ScheduledProfileCadenceUnit.MONTH))).isEqualTo(AutomationScheduleKind.CUSTOM)
    }

    @Test
    fun outputNeedsAFormat() {
        assertThat(AutomationFacts.hasOutput(ExportSettings())).isTrue()
        assertThat(AutomationFacts.hasOutput(ExportSettings(exportFormats = emptySet()))).isFalse()
        // Daily notes only is a valid output with every aggregate format cleared.
        val notesOnly = ExportSettings(
            exportFormats = emptySet(),
            dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = true),
        )
        assertThat(AutomationFacts.hasOutput(notesOnly)).isTrue()
        // The saved flag without injection enabled is inert.
        assertThat(AutomationFacts.hasOutput(notesOnly.copy(
            dailyNoteInjection = notesOnly.dailyNoteInjection.copy(enabled = false)))).isFalse()
    }

    @Test
    fun pendingRecoverySpansItsOwnerDays() {
        assertThat(AutomationFacts.pendingRecoveryDays(entry())).isNull()
        val pending = entry().copy(
            pendingExports = listOf(
                pendingExport("a", listOf(20_010L, 20_008L)),
                pendingExport("b", listOf(20_012L)),
            ),
        )
        assertThat(AutomationFacts.pendingRecoveryDays(pending))
            .isEqualTo(LocalDate.ofEpochDay(20_008L) to LocalDate.ofEpochDay(20_012L))
    }

    private fun pendingExport(id: String, days: List<Long>) = ScheduledProfilePendingExport(
        id = id,
        ownerEpochDays = days,
        fireAtMillis = 0L,
        settingsSnapshotJson = "{}",
        target = ExportTarget.DEVICE_FOLDER,
        profileName = "Daily",
    )

    @Test
    fun frequencyReadsOneDayAsDailyOneWeekAsWeeklyAndTheRestAsCustom() {
        assertThat(ProfileScheduleFrequency.of(entry())).isEqualTo(ProfileScheduleFrequency.DAILY)
        assertThat(ProfileScheduleFrequency.of(entry(unit = ScheduledProfileCadenceUnit.WEEK))).isEqualTo(ProfileScheduleFrequency.WEEKLY)
        assertThat(ProfileScheduleFrequency.of(entry(value = 2))).isEqualTo(ProfileScheduleFrequency.CUSTOM)
        assertThat(ProfileScheduleFrequency.of(entry(unit = ScheduledProfileCadenceUnit.MONTH))).isEqualTo(ProfileScheduleFrequency.CUSTOM)
    }

    @Test
    fun enteringCustomStartsTodayAndLeavesThePlainCount() {
        val custom = ProfileScheduleForm.withFrequency(entry(), ProfileScheduleFrequency.CUSTOM, today)
        assertThat(custom.cadenceValue).isEqualTo(2)
        assertThat(custom.cadenceUnit).isEqualTo(ScheduledProfileCadenceUnit.DAY)
        assertThat(custom.anchorEpochDay).isEqualTo(today.toEpochDay())
        assertThat(ProfileScheduleFrequency.of(custom)).isEqualTo(ProfileScheduleFrequency.CUSTOM)

        // An existing custom cadence is kept, anchor included.
        val existing = entry(value = 5, unit = ScheduledProfileCadenceUnit.WEEK)
        assertThat(ProfileScheduleForm.withFrequency(existing, ProfileScheduleFrequency.CUSTOM, today)).isEqualTo(existing)

        val weekly = ProfileScheduleForm.withFrequency(existing, ProfileScheduleFrequency.WEEKLY, today)
        assertThat(weekly.cadenceValue to weekly.cadenceUnit).isEqualTo(1 to ScheduledProfileCadenceUnit.WEEK)
        val daily = ProfileScheduleForm.withFrequency(existing, ProfileScheduleFrequency.DAILY, today)
        assertThat(daily.cadenceValue to daily.cadenceUnit).isEqualTo(1 to ScheduledProfileCadenceUnit.DAY)
    }

    @Test
    fun steppersClampToTheEntryRules() {
        assertThat(ProfileScheduleForm.withInterval(entry(), 0).cadenceValue).isEqualTo(1)
        assertThat(ProfileScheduleForm.withInterval(entry(), 999).cadenceValue).isEqualTo(ProfileScheduleForm.MAX_CUSTOM_INTERVAL)
        assertThat(ProfileScheduleForm.withLookback(entry(), 0).lookbackDays).isEqualTo(1)
        assertThat(ProfileScheduleForm.withLookback(entry(), 31).lookbackDays).isEqualTo(30)
    }

    @Test
    fun aNewScheduleIsDailyOnAndAtThePreferredTime() {
        val created = ProfileScheduleForm.newEntry(profile(), hour = 25, minute = 70, today = today, zone = ZoneId.of("Europe/Berlin"))
        assertThat(created.isEnabled).isTrue()
        assertThat(created.hour to created.minute).isEqualTo(23 to 59)
        assertThat(ProfileScheduleFrequency.of(created)).isEqualTo(ProfileScheduleFrequency.DAILY)
        assertThat(created.anchorEpochDay).isEqualTo(today.toEpochDay())
        assertThat(created.zoneId).isEqualTo("Europe/Berlin")
        assertThat(created.lookbackDays).isEqualTo(2)
    }

    @Test
    fun aNewScheduleSendsTwoDaysUnlessItAppendsToFiles() {
        assertThat(profile(WriteMode.OVERWRITE).newDailyLookbackDays()).isEqualTo(2)
        assertThat(profile(WriteMode.UPDATE).newDailyLookbackDays()).isEqualTo(2)
        assertThat(profile(WriteMode.APPEND).newDailyLookbackDays()).isEqualTo(1)
        assertThat(profile(WriteMode.APPEND, ExportTarget.GOOGLE_DRIVE).newDailyLookbackDays()).isEqualTo(1)
        // An endpoint receives whole days whatever the file setting says.
        assertThat(profile(WriteMode.APPEND, ExportTarget.API_ENDPOINT).newDailyLookbackDays()).isEqualTo(2)
    }

    private fun profile(
        writeMode: WriteMode = WriteMode.OVERWRITE,
        target: ExportTarget = ExportTarget.DEVICE_FOLDER,
    ) = ExportProfile(
        id = "p9",
        name = "Daily",
        settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(
                ExportSettings(writeMode = writeMode),
                syntheticExportEnginePin(zoneId = "UTC"),
                ZoneId.of("UTC"),
            ),
        ),
        target = target,
        createdAtEpochMillis = 0L,
        updatedAtEpochMillis = 0L,
    )

    @Test
    fun composerDraftStagesChoicesOverTheSavedSettings() {
        val saved = ExportSettings()
        val metric = saved.metricSelection.enabledMetrics.first()
        var draft = ComposerDraft()
        assertThat(draft.isEmpty).isTrue()

        draft = draft.toggleField(metric, saved).toggleNote(saved)
        assertThat(draft.fields).containsExactly(metric, false)
        assertThat(draft.note).isEqualTo(!saved.dailyNoteInjection.enabled)

        val applied = draft.applyTo(saved)
        assertThat(applied.metricSelection.isEnabled(metric)).isFalse()
        assertThat(applied.dailyNoteInjection.enabled).isEqualTo(!saved.dailyNoteInjection.enabled)

        // Staged choices apply on top of whatever was saved meanwhile.
        val savedMeanwhile = saved.copy(filenameFormat = "{year}", dailyNoteInjection = DailyNoteInjectionSettings(folderPath = "Journal"))
        val reapplied = draft.applyTo(savedMeanwhile)
        assertThat(reapplied.filenameFormat).isEqualTo("{year}")
        assertThat(reapplied.dailyNoteInjection.folderPath).isEqualTo("Journal")

        // A second toggle back to the saved value unstages the choice.
        draft = draft.toggleField(metric, saved).toggleNote(saved)
        assertThat(draft.isEmpty).isTrue()
        assertThat(draft.applyTo(saved)).isEqualTo(saved)
    }

    private fun savedWith(selected: Set<String>, disabledKeys: Set<String>) = ExportSettings(
        metricSelection = MetricSelectionState(enabledMetrics = selected),
        formatCustomization = FormatCustomization(frontmatterConfig = FrontmatterConfiguration(
            fields = FrontmatterConfiguration.defaultFields.map { it.copy(isEnabled = it.originalKey !in disabledKeys) },
        )),
    )

    /**
     * #465: the composer's checks are the profile's metric selection, the one switch per metric.
     * Steps is selected with its only field off in Format → Custom (body only): it shows checked, a
     * tap deselects it and leaves Format → Custom alone; checking an unselected metric selects it
     * and turns its fields on.
     */
    @Test
    fun composerFieldChecksAreTheProfileMetricSelection() {
        val saved = savedWith(setOf("steps"), disabledKeys = setOf("steps", "resting_heart_rate"))
        assertThat(saved.writesFrontmatter("steps")).isFalse()

        val draft = ComposerDraft().toggleField("steps", saved).toggleField("resting_hr", saved)
        assertThat(draft.fields).containsExactly("steps", false, "resting_hr", true)
        assertThat(draft.toggleField("steps", saved).fields).doesNotContainKey("steps")

        val applied = draft.applyTo(saved)
        assertThat(applied.metricSelection.isEnabled("steps")).isFalse()
        assertThat(applied.metricSelection.isEnabled("resting_hr")).isTrue()
        assertThat(applied.writesFrontmatter("resting_hr")).isTrue()
        assertThat(applied.formatCustomization.frontmatterConfig.isFieldEnabled("steps")).isFalse()
    }

    /** #465: Format → Custom lists only the fields of the profile's metrics (and unowned fields). */
    @Test
    fun formatCustomListsOnlyTheProfileMetricsFields() {
        val selected = setOf("steps", "workouts")
        assertThat(HealthDataFields.profileExportsFrontmatterField("steps", selected)).isTrue()
        assertThat(HealthDataFields.profileExportsFrontmatterField("workout_calories", selected)).isTrue()
        assertThat(HealthDataFields.profileExportsFrontmatterField("resting_heart_rate", selected)).isFalse()
        val hidden = HealthDataFields.allKeys.filterNot { HealthDataFields.profileExportsFrontmatterField(it, selected) }
        assertThat(hidden).isNotEmpty()
        val exported = selected.flatMap(HealthDataFields::frontmatterKeys).toSet()
        assertThat(hidden.toSet().intersect(exported)).isEmpty()
    }

    /** A hidden field of a metric the profile doesn't export is never written, so it can't conflict. */
    @Test
    fun hiddenFieldsOfUnexportedMetricsDoNotConflict() {
        val selected = setOf("steps")
        // resting_heart_rate is hidden and on, with its default key.
        val renamed = FrontmatterConfiguration().let { config ->
            config.copy(fields = config.fields.map { if (it.originalKey == "steps") it.copy(customKey = "resting_heart_rate") else it })
        }
        assertThat(renamed.conflictingOutputKeys(selected)).isEmpty()
        assertThat(renamed.keyConflicts(selected)).isEmpty()
        assertThat(renamed.conflictingOutputKeys).containsExactly("resting_heart_rate")
        // Once the profile exports the metric, its field is listed and the conflict shows.
        assertThat(renamed.conflictingOutputKeys(setOf("steps", "resting_hr"))).containsExactly("resting_heart_rate")
        // The date and reserved names still conflict.
        val dated = renamed.copy(fields = renamed.fields.map { if (it.originalKey == "steps") it.copy(customKey = "date") else it })
        assertThat(dated.conflictingOutputKeys(selected)).containsExactly("date")
    }

    @Test
    fun composerSelectingAMetricEnablesItsFieldsAndKeepsOtherTrims() {
        val workoutKeys = HealthDataFields.frontmatterKeys("workouts").toSet()
        val trimmed = workoutKeys - "workout_count"
        val saved = savedWith(setOf("workouts"), disabledKeys = trimmed + "steps" + "resting_heart_rate")

        val applied = ComposerDraft().toggleField("steps", saved).applyTo(saved)
        assertThat(applied.metricSelection.isEnabled("steps")).isTrue()
        val enabled = applied.formatCustomization.frontmatterConfig.fields.filter { it.isEnabled }.map { it.originalKey }
        assertThat(enabled).contains("steps")
        assertThat(enabled).containsNoneIn(trimmed + "resting_heart_rate")

        // The note now holds steps, and the trimmed workout fields stay out of it.
        val (_, note) = DailyNoteInjector().inject(null, ExportFixtures.fullDay,
            DailyNoteInjectionSettings(enabled = true, createIfMissing = true), applied.formatCustomization)
        val header = requireNotNull(note).lineSequence().drop(1).takeWhile { it != "---" }.map { it.substringBefore(':') }.toList()
        assertThat(header).contains("steps")
        assertThat(header).contains("workout_count")
        assertThat(header).containsNoneIn(trimmed + "resting_heart_rate")

        // Unchecking a written metric deselects it without touching its fields.
        val unchecked = ComposerDraft().toggleField("workouts", saved).applyTo(saved)
        assertThat(unchecked.metricSelection.isEnabled("workouts")).isFalse()
        assertThat(unchecked.formatCustomization).isEqualTo(saved.formatCustomization)
    }

    /**
     * #471 review: a metric with only some fields on is partial; either composer choice stages a
     * change from it, and Text only switches every field off on Save (iOS parity).
     */
    @Test
    fun composerPlacementHandlesPartialMetricsAndTextOnly() {
        val saved = savedWith(setOf("respiratory_rate"), disabledKeys = setOf("respiratory_rate_min"))
        assertThat(ComposerDraft().placement("respiratory_rate", saved)).isEqualTo(ComposerPlacement.Partial(3, 4))

        val all = ComposerDraft().setPlacement("respiratory_rate", asProperty = true, saved = saved)
        assertThat(all.placement("respiratory_rate", saved)).isEqualTo(ComposerPlacement.Property)
        assertThat(all.applyTo(saved).frontmatterFieldCounts("respiratory_rate").first).isEqualTo(4)
        assertThat(all.frontmatterChanges(saved).first).containsExactly("respiratory_rate_min")

        val none = ComposerDraft().setPlacement("respiratory_rate", asProperty = false, saved = saved)
        assertThat(none.applyTo(saved).frontmatterFieldCounts("respiratory_rate").first).isEqualTo(0)
        assertThat(none.frontmatterChanges(saved).second).hasSize(3)

        // Choosing what is saved unstages it.
        assertThat(ComposerDraft().setPlacement("respiratory_rate", asProperty = false, saved = none.applyTo(saved)).isEmpty).isTrue()
    }

    /**
     * #471 review: switching a field back on can reuse a key another field was renamed to. Save
     * reports that new conflict; a conflict the profile already had does not block it.
     */
    @Test
    fun composerSaveReportsOnlyConflictsItWouldAdd() {
        val rrKeys = HealthDataFields.frontmatterKeys("respiratory_rate").toSet()
        val base = savedWith(setOf("steps", "respiratory_rate"), disabledKeys = rrKeys)
        // Steps is renamed to Respiratory Rate's first key while that metric is text only: no clash yet.
        val config = base.formatCustomization.frontmatterConfig
        val saved = base.copy(formatCustomization = base.formatCustomization.copy(frontmatterConfig = config.copy(
            fields = config.fields.map { if (it.originalKey == "steps") it.copy(customKey = "respiratory_rate") else it },
        )))
        assertThat(ComposerDraft().newKeyConflicts(saved)).isEmpty()

        val draft = ComposerDraft().setPlacement("respiratory_rate", asProperty = true, saved = saved)
        assertThat(draft.newKeyConflicts(saved).map { it.outputKey }).containsExactly("respiratory_rate")

        // The same clash already saved is left to Format → Custom and the export preflight.
        val alreadyClashing = draft.applyTo(saved)
        assertThat(ComposerDraft().toggleNote(alreadyClashing).newKeyConflicts(alreadyClashing)).isEmpty()
    }

    /**
     * #471 review on the Pixel: sleep_bedtime and sleep_wake belong to Total Sleep and In Bed
     * Time. Placement acts on the keys a metric owns alone, so Text only on one leaves the other
     * whole.
     */
    @Test
    fun composerPlacementLeavesSharedKeysToFormat() {
        val saved = savedWith(setOf("sleep_total", "sleep_in_bed"), disabledKeys = emptySet())
        assertThat(placementFrontmatterKeys("sleep_in_bed")).containsExactly("sleep_in_bed_hours")
        val applied = ComposerDraft().setPlacement("sleep_in_bed", asProperty = false, saved = saved).applyTo(saved)
        assertThat(ComposerDraft().placement("sleep_in_bed", applied)).isEqualTo(ComposerPlacement.TextOnly)
        assertThat(ComposerDraft().placement("sleep_total", applied)).isEqualTo(ComposerPlacement.Property)
        assertThat(applied.formatCustomization.frontmatterConfig.isFieldEnabled("sleep_bedtime")).isTrue()
    }

    /**
     * #562: "Choose fields…" opens the metric's fields page, which saves the user's switches on
     * the profile. Save must keep them: a placement staged earlier is dropped, and a metric
     * checked here doesn't get every field switched back on.
     */
    @Test
    fun composerChooseFieldsKeepsTheFieldsPageChoices() {
        val saved = savedWith(setOf("respiratory_rate"), disabledKeys = emptySet())
        val staged = ComposerDraft().setPlacement("respiratory_rate", asProperty = false, saved = saved)
        val chosen = staged.chooseFields("respiratory_rate")
        assertThat(chosen.textOnly).isEmpty()
        // The fields page saved one field off meanwhile.
        val afterPage = savedWith(setOf("respiratory_rate"), disabledKeys = setOf("respiratory_rate_min"))
        assertThat(chosen.placement("respiratory_rate", afterPage)).isEqualTo(ComposerPlacement.Partial(3, 4))
        assertThat(chosen.isEmpty).isTrue()
        assertThat(chosen.applyTo(afterPage)).isEqualTo(afterPage)
        // Property picked afterwards wins again.
        val all = chosen.setPlacement("respiratory_rate", asProperty = true, saved = afterPage)
        assertThat(all.applyTo(afterPage).frontmatterFieldCounts("respiratory_rate").first).isEqualTo(4)

        // A metric checked in the composer, then trimmed on its fields page.
        val unselected = savedWith(setOf("steps"), disabledKeys = setOf("respiratory_rate_min"))
        val checked = ComposerDraft().toggleField("respiratory_rate", unselected).chooseFields("respiratory_rate")
        val applied = checked.applyTo(unselected)
        assertThat(applied.metricSelection.isEnabled("respiratory_rate")).isTrue()
        assertThat(applied.frontmatterFieldCounts("respiratory_rate")).isEqualTo(3 to 4)
        assertThat(checked.placement("respiratory_rate", unselected)).isEqualTo(ComposerPlacement.Partial(3, 4))
    }

    /** #514 review: a metric checked here reads as a property; Text only on it is kept on Save. */
    @Test
    fun composerTextOnlyOnANewlyCheckedMetricIsKept() {
        val saved = savedWith(setOf("steps"), disabledKeys = HealthDataFields.frontmatterKeys("respiratory_rate").toSet())
        val checked = ComposerDraft().toggleField("respiratory_rate", saved)
        assertThat(checked.placement("respiratory_rate", saved)).isEqualTo(ComposerPlacement.Property)
        val textOnly = checked.setPlacement("respiratory_rate", asProperty = false, saved = saved)
        assertThat(textOnly.placement("respiratory_rate", saved)).isEqualTo(ComposerPlacement.TextOnly)
        val applied = textOnly.applyTo(saved)
        assertThat(applied.metricSelection.isEnabled("respiratory_rate")).isTrue()
        assertThat(applied.frontmatterFieldCounts("respiratory_rate").first).isEqualTo(0)
    }

    /** #514 review: Property on In Bed Time leaves the keys it shares with Total Sleep alone. */
    @Test
    fun composerPropertyLeavesSharedKeysToFormat() {
        val saved = savedWith(setOf("sleep_total", "sleep_in_bed"), disabledKeys = setOf("sleep_bedtime", "sleep_in_bed_hours"))
        val applied = ComposerDraft().setPlacement("sleep_in_bed", asProperty = true, saved = saved).applyTo(saved)
        val config = applied.formatCustomization.frontmatterConfig
        assertThat(config.isFieldEnabled("sleep_in_bed_hours")).isTrue()
        assertThat(config.isFieldEnabled("sleep_bedtime")).isFalse()
    }

    /** #514 review: Text only gives a key with no Format → Custom entry an entry that is off. */
    @Test
    fun composerTextOnlyCoversKeysWithoutAnEntry() {
        val base = savedWith(setOf("steps"), disabledKeys = emptySet())
        val config = base.formatCustomization.frontmatterConfig
        val saved = base.copy(formatCustomization = base.formatCustomization.copy(frontmatterConfig = config.copy(
            fields = config.fields.filter { it.originalKey != "steps" },
        )))
        assertThat(ComposerDraft().placement("steps", saved)).isEqualTo(ComposerPlacement.Property)
        val draft = ComposerDraft().setPlacement("steps", asProperty = false, saved = saved)
        assertThat(draft.applyTo(saved).frontmatterFieldCounts("steps").first).isEqualTo(0)
        assertThat(draft.frontmatterChanges(saved).second).containsExactly("steps")
    }

    /** #514 review: a field joining a key that already clashed is a new conflict too. */
    @Test
    fun composerSaveReportsANewSourceOnAnExistingConflict() {
        val rrKeys = HealthDataFields.frontmatterKeys("respiratory_rate").toSet()
        val base = savedWith(setOf("steps", "sleep_total", "respiratory_rate"), disabledKeys = rrKeys)
        val config = base.formatCustomization.frontmatterConfig
        val renamed = setOf("steps", "sleep_total_hours", "respiratory_rate")
        val saved = base.copy(formatCustomization = base.formatCustomization.copy(frontmatterConfig = config.copy(
            fields = config.fields.map { if (it.originalKey in renamed) it.copy(customKey = "dup") else it },
        )))
        val draft = ComposerDraft().setPlacement("respiratory_rate", asProperty = true, saved = saved)
        assertThat(draft.newKeyConflicts(saved).map { it.outputKey }).containsExactly("dup")
    }

    /** #465 owner decision: a body-only metric goes back into frontmatter from the composer. */
    @Test
    fun composerAddToFrontmatterRestoresABodyOnlyMetricOnSave() {
        val stepsKeys = HealthDataFields.frontmatterKeys("steps").toSet()
        val saved = savedWith(setOf("steps", "workouts"), disabledKeys = stepsKeys + "workout_calories")
        assertThat(saved.writesFrontmatter("steps")).isFalse()

        val draft = ComposerDraft().addToFrontmatter("steps", saved)
        assertThat(draft.isEmpty).isFalse()
        val applied = draft.applyTo(saved)
        assertThat(applied.writesFrontmatter("steps")).isTrue()
        assertThat(applied.metricSelection).isEqualTo(saved.metricSelection)
        // Only the restored metric's fields change; other trims stay.
        val calories = applied.formatCustomization.frontmatterConfig.fields.first { it.originalKey == "workout_calories" }
        assertThat(calories.isEnabled).isFalse()

        // Unchecking the metric drops the staged restore, and the toggle back unstages it fully.
        val unchecked = draft.toggleField("steps", saved)
        assertThat(unchecked.frontmatter).isEmpty()
        assertThat(unchecked.applyTo(saved).formatCustomization).isEqualTo(saved.formatCustomization)
        assertThat(unchecked.toggleField("steps", saved).isEmpty).isTrue()

        // A metric the profile does not export cannot be staged.
        assertThat(ComposerDraft().addToFrontmatter("resting_hr", saved).isEmpty).isTrue()
    }
}
