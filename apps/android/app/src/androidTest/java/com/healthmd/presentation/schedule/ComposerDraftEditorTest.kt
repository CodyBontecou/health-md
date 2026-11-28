package com.healthmd.presentation.schedule

import android.app.AlarmManager
import android.content.Intent
import android.graphics.Rect
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.SystemClock
import android.text.format.DateFormat
import android.util.Log
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.await
import androidx.work.workDataOf
import com.healthmd.BuildConfig
import com.healthmd.R
import com.healthmd.data.export.RawSnapshotExportRunner
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileExportWorker
import com.healthmd.data.scheduler.ScheduledProfileOccurrenceMath
import com.healthmd.data.scheduler.ScheduledProfilePendingExport
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreviewIssueKind
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.RawSnapshotSettings
import com.healthmd.presentation.MainActivity
import com.healthmd.presentation.navigation.NavDestination
import com.healthmd.rawexport.ExportMode
import com.healthmd.rawexport.RawExportFormat
import com.healthmd.rawexport.RawExportItem
import com.healthmd.rawexport.RawHealthRepository
import com.healthmd.rawexport.RawInstant
import com.healthmd.rawexport.RawIssue
import com.healthmd.rawexport.RawJson
import com.healthmd.rawexport.RawProviderCapabilities
import com.healthmd.rawexport.RawProviderFidelity
import com.healthmd.rawexport.RawProviderPayload
import com.healthmd.rawexport.RawProviderTypeDefinition
import com.healthmd.rawexport.RawRangeBehavior
import com.healthmd.rawexport.RawRecord
import com.healthmd.rawexport.RawRecordKind
import com.healthmd.rawexport.RawSnapshotExportOrchestrator
import com.healthmd.rawexport.RawSnapshotRequest
import com.healthmd.rawexport.RawSnapshotScope
import com.healthmd.rawexport.RawSnapshotStatus
import com.healthmd.rawexport.RawSourceDescriptor
import com.healthmd.rawexport.RawTypeReport
import com.healthmd.rawexport.RawTypeStatus
import com.healthmd.rawexport.SyntheticRawIntegrityRepository
import com.healthmd.rawexport.isInHalfOpenRange
import com.healthmd.rawexport.withCanonicalIdentityAndHash
import com.healthmd.sharedsetup.SharedSetupInstrumentationEntryPoint
import com.healthmd.testing.TestMode
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import dagger.hilt.android.EntryPointAccessors
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ComposerDraftEditorTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test fun guardedReactSentenceStagesNativeNoteAndSavesItOnce() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.AUTOMATION_SENTENCE_SURFACE)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
            putExtra(MainActivity.EXTRA_START_ROUTE, NavDestination.AUTOMATIONS.route)
        }
        ActivityScenario.launch<MainActivity>(intent).use { scenario ->
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val access = EntryPointAccessors.fromApplication(context, SharedSetupInstrumentationEntryPoint::class.java)
            val repository = access.exportProfileRepository()
            val settings = ExportSettings(
                exportMode = ExportMode.COMPATIBILITY,
                exportFormats = setOf(ExportFormat.MARKDOWN),
                metricSelection = MetricSelectionState(enabledMetrics = setOf("steps")),
                dailyNoteInjection = DailyNoteInjectionSettings(enabled = false, folderPath = "Synthetic"),
            )
            val profile = runBlocking {
                withTimeout(10_000) {
                    access.settingsRepository().setPreventAccidentalChanges(false)
                    repository.add(
                        name = "Synthetic React composer",
                        settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                            AndroidExportSettingsSnapshot.capture(settings, pin = null, zone = ZoneId.of("UTC")),
                        ),
                        target = ExportTarget.DEVICE_FOLDER,
                    )
                }
            }
            fun savedNote(): Boolean = runBlocking {
                withTimeout(10_000) {
                    AndroidExportSettingsSnapshotCodec.decode(
                        requireNotNull(repository.profileById(profile.id)).settingsSnapshotJson,
                    ).dailyNoteInjection.enabled
                }
            }
            fun awaitReactSentence(tag: String, text: String, readOnly: Boolean = false) {
                compose.waitUntil(timeoutMillis = 30_000) {
                    val matches = AtomicBoolean()
                    scenario.onActivity { activity ->
                        val sentence = activity.window.decorView.findViewWithTag<TextView>(tag)
                        val node = sentence?.createAccessibilityNodeInfo()
                        matches.set(sentence != null && sentence.height > 0 && text in sentence.text &&
                            sentence.contentDescription?.toString() == sentence.text.toString() &&
                            (!readOnly || node?.let { !it.isClickable && it.actionList.none { action -> action.label != null } } == true))
                    }
                    matches.get()
                }
            }
            try {
                awaitText(profile.name)
                compose.onNodeWithText(profile.name).performScrollTo().performClick()
                awaitReactSentence(
                    "automation-detail-react-sentence", context.getString(R.string.composer_when_manual), readOnly = true,
                )
                compose.onNodeWithTag(AutomationDetailTags.EDIT_SENTENCE).performScrollTo().performClick()
                awaitReactSentence("automation-composer-react-sentence", context.getString(R.string.composer_note_leave))
                val dispatched = AtomicBoolean()
                scenario.onActivity { activity ->
                    val sentence = activity.window.decorView.findViewWithTag<TextView>("automation-composer-react-sentence")
                    val label = context.getString(R.string.composer_label_note)
                    val action = sentence.createAccessibilityNodeInfo().actionList.singleOrNull {
                        it.label?.toString() == label && it.id != AccessibilityNodeInfo.ACTION_CLICK
                    }
                    dispatched.set(action != null && sentence.performAccessibilityAction(action.id, android.os.Bundle()))
                }
                assertTrue(dispatched.get())
                awaitReactSentence("automation-composer-react-sentence", context.getString(R.string.composer_note_update))
                assertFalse(savedNote())
                compose.onNodeWithText(context.getString(R.string.composer_save)).performClick()
                compose.waitUntil(timeoutMillis = 15_000) { savedNote() }
                compose.onNodeWithTag(AutomationDetailTags.EDIT_SENTENCE).assertExists()
                awaitReactSentence(
                    "automation-detail-react-sentence", context.getString(R.string.composer_note_update), readOnly = true,
                )
            } finally {
                runBlocking { withTimeout(10_000) { repository.delete(profile.id) } }
            }
        }
    }

    @Test fun syntheticDraftsCompareAndPersistOnlyOnSave() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        assertEquals("fdroid", BuildConfig.FLAVOR)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
            putExtra(MainActivity.EXTRA_START_ROUTE, NavDestination.AUTOMATIONS.route)
        }
        ActivityScenario.launch<MainActivity>(intent).use { scenario ->
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val access = EntryPointAccessors.fromApplication(context, SharedSetupInstrumentationEntryPoint::class.java)
            val repository = access.exportProfileRepository()
            val settings = ExportSettings(
                exportMode = ExportMode.COMPATIBILITY,
                exportFormats = setOf(ExportFormat.MARKDOWN),
                filenameFormat = "{year}",
                metricSelection = MetricSelectionState(enabledMetrics = setOf("steps", "weight")),
                dailyNoteInjection = DailyNoteInjectionSettings(enabled = false, folderPath = "Synthetic"),
            )
            val profile = runBlocking {
                withTimeout(10_000) {
                    access.settingsRepository().setPreventAccidentalChanges(false)
                    repository.add(
                        name = "Synthetic composer comparison",
                        settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                            AndroidExportSettingsSnapshot.capture(settings, pin = null, zone = ZoneId.of("UTC")),
                        ),
                        target = ExportTarget.DEVICE_FOLDER,
                    )
                }
            }
            fun savedSettings(): AndroidExportSettingsSnapshot = runBlocking {
                withTimeout(10_000) {
                    AndroidExportSettingsSnapshotCodec.decode(requireNotNull(repository.profileById(profile.id)).settingsSnapshotJson)
                }
            }
            val leave = context.getString(R.string.composer_note_leave)
            val update = context.getString(R.string.composer_note_update)
            val save = context.getString(R.string.composer_save)
            val steps = context.getString(R.string.metric_name_steps)
            val back = context.getString(R.string.back)
            val discard = context.getString(R.string.composer_discard)
            val schedules = access.scheduledProfileEntryStore()
            val rangeDays = 7
            val rolling = context.resources.getQuantityString(R.plurals.composer_range_last_days, rangeDays, rangeDays)
            val manually = context.getString(R.string.composer_when_manual)
            try {
                runBlocking {
                    withTimeout(10_000) {
                        assertTrue(schedules.upsert(ScheduledProfileEntry(
                            profileId = profile.id, anchorEpochDay = 0, lookbackDays = rangeDays,
                            todayRefreshEnabled = true,
                        )))
                    }
                }
                awaitText(profile.name)
                val beforeOpeningSummary = outcomes("summary-range:").size
                val beforeSummaryTiming = outcomes("summary-timing:").size
                compose.onNodeWithText(profile.name).performScrollTo().performClick()
                compose.waitUntil(timeoutMillis = 15_000) {
                    compose.onAllNodes(hasTestTag(AutomationDetailTags.SENTENCE) and
                        hasText(rolling, substring = true) and hasText(manually, substring = true))
                        .fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
                }
                awaitMatchAfter(beforeOpeningSummary, "summary-range:")
                awaitMatchAfter(beforeSummaryTiming, "summary-timing:")
                val beforeOpeningOutput = outcomes("output:").size
                val beforeOpeningRange = outcomes("range:").size
                val beforeComposerTiming = outcomes("timing:").size
                compose.onNodeWithTag(AutomationDetailTags.EDIT_SENTENCE).performScrollTo().performClick()
                awaitText(leave)
                awaitText(rolling)
                awaitText(manually)
                awaitMatchAfter(beforeOpeningOutput, "output:")
                awaitMatchAfter(beforeOpeningRange, "range:")
                awaitMatchAfter(beforeComposerTiming, "timing:")
                assertFalse(savedSettings().dailyNoteInjection.enabled)
                val preceding = outcomes().size
                val beforeNotePreview = outcomes("preview:").size
                val beforeNoteOutput = outcomes("output:").size
                val beforeFirstSave = outcomes("save:").size
                compose.onNodeWithText(leave).performScrollTo().performClick()
                awaitText(update)
                awaitMatchAfter(preceding)
                awaitMatchAfter(beforeNotePreview, "preview:")
                awaitMatchAfter(beforeNoteOutput, "output:")
                assertEquals(beforeFirstSave, outcomes("save:").size)
                assertFalse(savedSettings().dailyNoteInjection.enabled)

                scenario.recreate()
                awaitText(update)
                assertFalse(savedSettings().dailyNoteInjection.enabled)
                compose.onNodeWithText(save).performClick()
                compose.waitUntil(timeoutMillis = 15_000) { savedSettings().dailyNoteInjection.enabled }
                awaitMatchAfter(beforeFirstSave, "save:")
                val saved = savedSettings()
                assertEquals("Synthetic", saved.dailyNoteInjection.folderPath)
                assertEquals("{year}", saved.filenameFormat)
                compose.onNodeWithTag(AutomationDetailTags.EDIT_SENTENCE).performScrollTo().performClick()
                compose.onNodeWithText(update).performScrollTo().assertIsDisplayed()

                val beforeDiscard = outcomes().size
                val beforeDiscardPreview = outcomes("preview:").size
                val beforeDiscardSave = outcomes("save:").size
                compose.onNodeWithText(steps).performScrollTo().assertIsOn().performClick()
                compose.onNodeWithText(steps).assertIsOff()
                awaitMatchAfter(beforeDiscard)
                awaitMatchAfter(beforeDiscardPreview, "preview:")
                assertTrue(savedSettings().metricSelection.isEnabled("steps"))
                compose.onNodeWithContentDescription(back).performClick()
                awaitText(discard)
                compose.onNodeWithText(discard).performClick()
                compose.onNodeWithTag(AutomationDetailTags.EDIT_SENTENCE).performScrollTo().performClick()
                compose.onNodeWithText(steps).performScrollTo().assertIsOn()
                assertEquals(beforeDiscardSave, outcomes("save:").size)

                val beforeMetricToggle = outcomes().size
                val beforeMetricPreview = outcomes("preview:").size
                val beforeMetricOutput = outcomes("output:").size
                compose.onNodeWithText(steps).performClick()
                compose.onNodeWithText(steps).assertIsOff()
                awaitMatchAfter(beforeMetricToggle)
                awaitMatchAfter(beforeMetricPreview, "preview:")
                awaitMatchAfter(beforeMetricOutput, "output:")
                assertTrue(savedSettings().metricSelection.isEnabled("steps"))

                // An independent settings page can save while these choices are still staged.
                val beforeLatestOutput = outcomes("output:").size
                val latest = savedSettings().let {
                    it.copy(filenameFormat = "{month}", exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.CSV),
                        dailyNoteInjection = it.dailyNoteInjection.copy(folderPath = "Latest synthetic"))
                }
                assertTrue(runBlocking {
                    withTimeout(10_000) {
                        repository.updateProfile(
                            profile.id,
                            settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(latest),
                        )
                    }
                })
                assertEquals(latest, savedSettings())
                val refreshedFormats = listOf(R.string.format_display_markdown, R.string.format_display_csv)
                    .joinToString(" + ") { context.getString(it) }
                awaitText(refreshedFormats)
                awaitMatchAfter(beforeLatestOutput, "output:")
                val beforeMetricSave = outcomes("save:").size
                compose.onNodeWithText(save).performClick()
                compose.waitUntil(timeoutMillis = 15_000) { !savedSettings().metricSelection.isEnabled("steps") }
                awaitMatchAfter(beforeMetricSave, "save:")
                val final = savedSettings()
                assertTrue(final.metricSelection.isEnabled("weight"))
                assertTrue(final.dailyNoteInjection.enabled)
                assertEquals("Latest synthetic", final.dailyNoteInjection.folderPath)
                assertEquals("{month}", final.filenameFormat)
                assertEquals(setOf(ExportFormat.MARKDOWN, ExportFormat.CSV), final.exportFormats)
                compose.onNodeWithTag(AutomationDetailTags.EDIT_SENTENCE).performScrollTo().performClick()
                awaitText(update)
                compose.onNodeWithText(steps).assertDoesNotExist()
            } finally {
                runBlocking {
                    withTimeout(10_000) {
                        schedules.delete(profile.id)
                        repository.delete(profile.id)
                    }
                }
            }
        }
    }

    @Test fun guardedScheduleEditsMatchHermesAndPreserveNativeSelectionAndSave() = scheduleEdit(mounted = false)

    @Test fun mountedScheduleEditsMatchHermesAndPreserveNativeSelectionAndSave() = scheduleEdit(mounted = true)

    @Test fun backgroundTodayRefreshWorkerMatchesHermesAndPreservesNativeOutcomes() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            runBlocking {
                val services = EntryPointAccessors.fromApplication(context, SharedSetupInstrumentationEntryPoint::class.java)
                val store = services.scheduledProfileEntryStore()
                val profiles = services.exportProfileRepository()
                val history = services.exportHistoryRepository()
                val scheduler = services.scheduledProfileScheduler()
                val work = WorkManager.getInstance(context)
                val now = Instant.now()
                // Keep the test away from both slot boundaries regardless of the emulator clock.
                val zone = syntheticMiddayZone(now)
                val today = now.atZone(zone).toLocalDate()
                val slot = today.atTime(8, 0).atZone(zone).toInstant().toEpochMilli()
                val profile = withTimeout(10_000) {
                    assertFalse(services.healthRepository().hasBackgroundReadPermission())
                    profiles.add(
                        name = "Synthetic Today Refresh worker ${UUID.randomUUID()}",
                        settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                            AndroidExportSettingsSnapshot.capture(ExportSettings(), pin = null, zone = zone),
                        ),
                        target = ExportTarget.DEVICE_FOLDER,
                    )
                }
                val deduplicated = ScheduledProfileEntry(
                    profileId = profile.id, isEnabled = true, anchorEpochDay = today.toEpochDay(),
                    hour = 8, minute = 0, zoneId = zone.id, todayRefreshEnabled = true,
                    lastSuccessEpochMillis = slot, lastRefreshSuccessEpochMillis = slot,
                ).withTodayRefreshMinutes(720)
                val due = deduplicated.copy(lastRefreshSuccessEpochMillis = null)
                val phase = "refresh-due:"
                suspend fun historyRows() = history.getAllEntries().first().filter { it.profileName == profile.name }
                suspend fun execute(entry: ScheduledProfileEntry) {
                    val prior = outcomes(phase).size
                    val priorArming = outcomes("refresh-next:").size
                    val priorOccurrence = outcomes("scheduled-due:").size
                    val priorCadence = outcomes("scheduled-cadence:").size
                    val request = OneTimeWorkRequestBuilder<ScheduledProfileExportWorker>()
                        .setInputData(workDataOf(
                            ScheduledProfileExportWorker.INPUT_PROFILE_ID to profile.id,
                            ScheduledProfileExportWorker.INPUT_RECOVERY_GENERATION to entry.recoveryGeneration,
                        ))
                        .build()
                    val finished = withTimeout(45_000) {
                        assertTrue(store.upsert(entry))
                        assertEquals(entry, store.entry(profile.id))
                        work.enqueueUniqueWork(
                            ScheduledProfileScheduler.exportWorkName(profile.id), ExistingWorkPolicy.KEEP, request,
                        ).await()
                        work.getWorkInfoByIdFlow(request.id).first { it?.state?.isFinished == true }
                    }
                    val expected = if (entry == deduplicated) WorkInfo.State.SUCCEEDED else WorkInfo.State.FAILED
                    assertEquals(expected, finished?.state)
                    awaitMatchAfter(prior, phase)
                    awaitMatchAfter(priorArming, "refresh-next:")
                    awaitMatchAfter(priorOccurrence, "scheduled-due:")
                    awaitMatchAfter(priorCadence, "scheduled-cadence:")
                    assertEquals(entry, withTimeout(10_000) { store.entry(profile.id) })
                }
                try {
                    assertEquals(null, ScheduledProfileOccurrenceMath.dueOccurrence(deduplicated, now.toEpochMilli()))
                    val occurrence = checkNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(due, now.toEpochMilli()))
                    assertEquals(listOf(today), occurrence.exportDates)
                    assertEquals(slot, occurrence.refreshSlotMillis)
                    assertTrue(historyRows().isEmpty())
                    execute(due)
                    val denied = historyRows().single()
                    assertEquals(ExportSource.SCHEDULED, denied.source)
                    assertEquals(ExportFailureReason.BACKGROUND_PERMISSION_DENIED, denied.failureReason)
                    assertEquals(today, denied.dateRangeStart)
                    assertEquals(today, denied.dateRangeEnd)
                    assertEquals(1, denied.totalCount)
                    assertEquals(0, denied.successCount)
                    assertEquals(0, denied.fileCount)
                    // Schedule saves can advance a success frontier but cannot clear it.
                    execute(deduplicated)
                    assertEquals(listOf(denied), historyRows())
                } finally {
                    withTimeout(10_000) {
                        scheduler.removeEntry(profile.id)
                        historyRows().forEach { history.deleteEntry(it.id) }
                        profiles.delete(profile.id)
                    }
                }
            }
        }
    }

    @Test fun scheduledResidualWorkerMatchesHermesAndKeepsRetryDates() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, true)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive && TestMode.healthAuthorized)
            runBlocking {
                val services = EntryPointAccessors.fromApplication(context, SharedSetupInstrumentationEntryPoint::class.java)
                assertTrue(services.healthRepository().hasBackgroundReadPermission())
                val store = services.scheduledProfileEntryStore()
                val profiles = services.exportProfileRepository()
                val history = services.exportHistoryRepository()
                val scheduler = services.scheduledProfileScheduler()
                val work = WorkManager.getInstance(context)
                val now = Instant.now()
                val zone = syntheticMiddayZone(now)
                val today = now.atZone(zone).toLocalDate()
                // The Drive route with an absent destination returns a native retry without transport.
                val profile = profiles.add(
                    name = "Synthetic residual worker ${UUID.randomUUID()}",
                    settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                        AndroidExportSettingsSnapshot.capture(ExportSettings(), pin = null, zone = zone),
                    ),
                    target = ExportTarget.GOOGLE_DRIVE,
                )
                suspend fun historyRows() = history.getAllEntries().first().filter { it.profileName == profile.name }
                try {
                    val entry = ScheduledProfileEntry(
                        profileId = profile.id, isEnabled = true, anchorEpochDay = today.minusDays(2).toEpochDay(),
                        hour = 8, minute = 0, zoneId = zone.id, lookbackDays = 2, todayRefreshEnabled = true,
                    )
                    val due = checkNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(entry, now.toEpochMilli()))
                    assertEquals(listOf(today.minusDays(2), today.minusDays(1), today), due.exportDates)
                    val refreshSlot = checkNotNull(due.refreshSlotMillis)
                    val phase = "scheduled-residual:"
                    val prior = outcomes(phase).size
                    val groupsPhase = "scheduled-residual-groups:"
                    val priorGroups = outcomes(groupsPhase).size
                    val checkpointPhase = "scheduled-retry-checkpoint:"
                    val priorCheckpoints = outcomes(checkpointPhase).size
                    val settlementPhase = "scheduled-refresh-settlement:"
                    val priorSettlements = outcomes(settlementPhase).size
                    val dispositionPhase = "scheduled-retry-disposition:"
                    val priorDispositions = outcomes(dispositionPhase).size
                    val request = OneTimeWorkRequestBuilder<ScheduledProfileExportWorker>()
                        .setInputData(workDataOf(
                            ScheduledProfileExportWorker.INPUT_PROFILE_ID to profile.id,
                            ScheduledProfileExportWorker.INPUT_RECOVERY_GENERATION to entry.recoveryGeneration,
                        ))
                        .build()
                    val retried = withTimeout(45_000) {
                        assertTrue(store.upsert(entry))
                        work.enqueueUniqueWork(
                            ScheduledProfileScheduler.exportWorkName(profile.id), ExistingWorkPolicy.KEEP, request,
                        ).await()
                        work.getWorkInfoByIdFlow(request.id).first {
                            it != null && (it.state.isFinished ||
                                (it.runAttemptCount > 0 && it.state == WorkInfo.State.ENQUEUED))
                        }
                    }
                    assertEquals(WorkInfo.State.ENQUEUED, retried?.state)
                    awaitMatchAfter(prior, phase)
                    awaitMatchAfter(priorGroups, groupsPhase)
                    awaitMatchAfter(priorCheckpoints, checkpointPhase)
                    awaitMatchAfter(priorSettlements, settlementPhase)
                    awaitMatchAfter(priorDispositions, dispositionPhase)
                    val residual = checkNotNull(store.entry(profile.id))
                    assertEquals(due.fireAtMillis, residual.lastSuccessEpochMillis)
                    assertEquals(null, residual.lastRefreshSuccessEpochMillis)
                    val pending = residual.pendingExports.single()
                    assertEquals(due.exportDates.map { it.toEpochDay() }, pending.ownerEpochDays)
                    assertTrue(!pending.durableOperationId.isNullOrEmpty())
                    assertEquals(refreshSlot, pending.refreshSlotMillis)
                    val failed = historyRows().single()
                    assertEquals(ExportFailureReason.NO_FOLDER_SELECTED, failed.failureReason)
                    assertEquals(0, failed.successCount)
                    assertEquals(3, failed.totalCount)
                } finally {
                    withTimeout(10_000) {
                        scheduler.removeEntry(profile.id)
                        historyRows().forEach { history.deleteEntry(it.id) }
                        profiles.delete(profile.id)
                    }
                }
            }
        }
    }

    @Test fun scheduledRawRecoveryMatchesHermesAndPreservesGaps() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, true)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive && TestMode.healthAuthorized)
            runBlocking {
                val services = EntryPointAccessors.fromApplication(context, SharedSetupInstrumentationEntryPoint::class.java)
                val store = services.scheduledProfileEntryStore()
                val profiles = services.exportProfileRepository()
                val history = services.exportHistoryRepository()
                val scheduler = services.scheduledProfileScheduler()
                val work = WorkManager.getInstance(context)
                val now = Instant.now()
                val zone = syntheticMiddayZone(now)
                val today = now.atZone(zone).toLocalDate()
                val dates = listOf(today.minusDays(5), today.minusDays(4), today.minusDays(1))
                val target = ExportTarget.DEVICE_FOLDER
                val preferences = services.settingsRepository()
                val previousProvider = preferences.getSelectedHealthProviderId()
                val settings = ExportSettings(exportMode = ExportMode.RAW_SNAPSHOT, exportTarget = target, scheduledExportTarget = target)
                val snapshot = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                    AndroidExportSettingsSnapshot.capture(settings, pin = null, zone = zone),
                )
                // An unregistered synthetic provider cannot read or publish either range.
                val profile = profiles.add("Synthetic raw range worker ${UUID.randomUUID()}", snapshot, target)
                suspend fun historyRows() = history.getAllEntries().first().filter { it.profileName == profile.name }
                try {
                    preferences.setSelectedHealthProviderId("synthetic-unregistered-provider")
                    val pending = ScheduledProfilePendingExport(
                        id = UUID.randomUUID().toString(), ownerEpochDays = dates.map(LocalDate::toEpochDay),
                        fireAtMillis = now.minusSeconds(3600).toEpochMilli(), settingsSnapshotJson = snapshot,
                        target = target, profileName = profile.name,
                    )
                    val entry = ScheduledProfileEntry(
                        profileId = profile.id, isEnabled = true, anchorEpochDay = dates.first().toEpochDay(),
                        zoneId = zone.id, pendingExports = listOf(pending),
                    )
                    val phase = "scheduled-raw-ranges:"
                    val prior = outcomes(phase).size
                    val aggregatePhase = "raw-range-aggregate:"
                    val priorAggregates = outcomes(aggregatePhase).size
                    val selectionPhase = "raw-provider-selection:"
                    val priorSelections = outcomes(selectionPhase).size
                    val request = OneTimeWorkRequestBuilder<ScheduledProfileExportWorker>()
                        .setInputData(workDataOf(
                            ScheduledProfileExportWorker.INPUT_PROFILE_ID to profile.id,
                            ScheduledProfileExportWorker.INPUT_RECOVERY_GENERATION to entry.recoveryGeneration,
                        ))
                        .build()
                    val retried = withTimeout(45_000) {
                        assertTrue(store.upsert(entry))
                        work.enqueueUniqueWork(
                            ScheduledProfileScheduler.exportWorkName(profile.id), ExistingWorkPolicy.KEEP, request,
                        ).await()
                        work.getWorkInfoByIdFlow(request.id).first {
                            it != null && (it.state.isFinished ||
                                (it.runAttemptCount > 0 && it.state == WorkInfo.State.ENQUEUED))
                        }
                    }
                    assertEquals(WorkInfo.State.ENQUEUED, retried?.state)
                    awaitMatchAfter(prior, phase)
                    awaitMatchAfter(priorAggregates, aggregatePhase)
                    awaitMatchAfter(priorSelections, selectionPhase, allowRepeated = true)
                    val failed = historyRows().single()
                    assertEquals(ExportFailureReason.RAW_UNSUPPORTED_PROVIDER, failed.failureReason)
                    assertEquals(listOf(dates.first(), dates.last()), failed.failedDateDetails.map { it.date })
                    assertEquals(0, failed.successCount)
                    assertEquals(dates, store.entry(profile.id)?.pendingExports?.single()?.ownerDates)
                } finally {
                    withTimeout(10_000) {
                        scheduler.removeEntry(profile.id)
                        preferences.setSelectedHealthProviderId(previousProvider)
                        historyRows().forEach { history.deleteEntry(it.id) }
                        profiles.delete(profile.id)
                    }
                }
            }
        }
    }

    @Test fun rawPreviewRefusalsMatchHermesBeforeProviderReads() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val raw = EntryPointAccessors.fromApplication(context, SharedSetupInstrumentationEntryPoint::class.java).rawSnapshotService()
            val day = LocalDate.of(2026, 1, 12)
            val settings = ExportSettings(
                exportMode = ExportMode.RAW_SNAPSHOT,
                metricSelection = MetricSelectionState(enabledMetrics = emptySet()),
                rawSnapshot = RawSnapshotSettings(scope = RawSnapshotScope.SELECTED_RECORD_TYPES),
            )
            runBlocking {
                val phase = "raw-preview-summary:"
                val prior = outcomes(phase).size
                val reversed = raw.previewRange(day, day.minusDays(1), settings)
                assertEquals(0, reversed.requestedDateCount)
                assertEquals(ExportPreviewIssueKind.RAW_INVALID_DATE_RANGE, reversed.days.single().issues.single().kind)
                assertEquals(ExportFailureReason.UNKNOWN, reversed.days.single().failureReason)
                awaitMatchAfter(prior, phase)

                val selections = outcomes(phase).size
                val emptySelection = raw.previewRange(day, day.plusDays(2), settings)
                assertEquals(3, emptySelection.requestedDateCount)
                assertEquals(0, emptySelection.previewedDateCount)
                assertEquals(ExportPreviewIssueKind.RAW_SELECTION_REQUIRED, emptySelection.days.single().issues.single().kind)
                assertEquals(ExportFailureReason.NO_HEALTH_DATA, emptySelection.days.single().failureReason)
                assertTrue(emptySelection.days.single().files.isEmpty())
                awaitMatchAfter(selections, phase)
            }
        }
    }

    @Test fun rawPreviewByteWindowsMatchHermesWithoutProviderReads() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val file = File.createTempFile("raw-preview-utf8", ".fixture", context.cacheDir)
            try {
                val phase = "raw-preview-bytes:"
                val beforeWhole = outcomes(phase).size
                file.writeBytes(byteArrayOf(65, 0xe2.toByte(), 0x82.toByte(), 66, 0xf0.toByte(),
                    0x9f.toByte(), 0x99.toByte(), 0x82.toByte(), 0xc0.toByte(), 0xaf.toByte()))
                val whole = RawSnapshotExportRunner.readRawArtifactPreview(file, observationContext = context)
                assertEquals("AB🙂", whole.content)
                assertEquals(0, whole.omittedByteCount)
                awaitMatchAfter(beforeWhole, phase)

                val beforeSplit = outcomes(phase).size
                file.writeBytes(byteArrayOf(97, 0xe2.toByte(), 0x82.toByte(), 0xac.toByte(), 0, 0x80.toByte(), 90))
                val split = RawSnapshotExportRunner.readRawArtifactPreview(
                    file, maximumBytes = 5, headBytes = 3, tailBytes = 2, observationContext = context,
                )
                assertEquals("a", split.content)
                assertEquals("Z", split.tailContent)
                assertEquals(5, split.omittedByteCount)
                awaitMatchAfter(beforeSplit, phase)
            } finally {
                file.delete()
            }
        }
    }

    @Test fun rawManifestCompletenessMatchesHermesWithSyntheticProvider() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val definition = RawProviderTypeDefinition(
                "steps", "steps", rangeBehavior = RawRangeBehavior.INSTANT, metricIds = setOf("steps"),
            )
            val missing = definition.copy(typeKey = "synthetic_missing", wireType = "synthetic_missing", metricIds = emptySet())
            val invalid = missing.copy(typeKey = "synthetic_invalid", wireType = "synthetic_invalid")
            val unaccompanied = missing.copy(typeKey = "synthetic_unaccompanied", wireType = "synthetic_unaccompanied")
            val definitions = listOf(definition, missing, invalid, unaccompanied)
            val repository = object : RawHealthRepository {
                override suspend fun capabilities() = RawProviderCapabilities(available = true)
                override fun typeDefinitions() = definitions
                override fun stream(request: RawSnapshotRequest) = flow {
                    emit(RawExportItem.Status(RawSnapshotStatus.RUNNING))
                    emit(RawExportItem.Issue(RawIssue("permission_not_granted", "synthetic missing permission", recordType = "steps")))
                    val report = RawTypeReport(
                        definition.typeKey, definition.wireType, RawTypeStatus.PERMISSION_NOT_GRANTED,
                        rangeBehavior = definition.rangeBehavior,
                    )
                    emit(RawExportItem.TypeReport(report))
                    if (request.format == RawExportFormat.NDJSON) {
                        emit(RawExportItem.TypeReport(report.copy(status = RawTypeStatus.EXPORTED)))
                        emit(RawExportItem.TypeReport(report.copy(typeKey = "synthetic-unknown")))
                        emit(RawExportItem.TypeReport(report.copy(
                            typeKey = invalid.typeKey, wireType = invalid.wireType, status = RawTypeStatus.NOT_SELECTED,
                        )))
                        emit(RawExportItem.TypeReport(report.copy(
                            typeKey = unaccompanied.typeKey, wireType = unaccompanied.wireType, status = RawTypeStatus.FEATURE_UNAVAILABLE,
                        )))
                        emit(RawExportItem.Status(RawSnapshotStatus.PARTIAL))
                    } else {
                        definitions.drop(1).forEach { additional ->
                            emit(RawExportItem.TypeReport(report.copy(
                                typeKey = additional.typeKey, wireType = additional.wireType, status = RawTypeStatus.EXPORTED,
                            )))
                        }
                        emit(RawExportItem.Status(RawSnapshotStatus.COMPLETE))
                    }
                }
            }
            val orchestrator = RawSnapshotExportOrchestrator(context, repository)
            runBlocking {
                for ((scope, format, expected) in listOf(
                    Triple(RawSnapshotScope.SELECTED_RECORD_TYPES, RawExportFormat.JSON, RawSnapshotStatus.PARTIAL),
                    Triple(RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA, RawExportFormat.JSON, RawSnapshotStatus.COMPLETE),
                    Triple(RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA, RawExportFormat.NDJSON, RawSnapshotStatus.PARTIAL),
                )) {
                    val phase = "raw-manifest-status:"
                    val prior = outcomes(phase).size
                    val normalization = "raw-report-normalization:"
                    val priorNormalization = outcomes(normalization).size
                    val captured = orchestrator.export(RawSnapshotRequest(
                        format, scope, RawInstant(0, 0), RawInstant(100, 0), selectedMetricIds = setOf("steps"),
                    ))
                    try {
                        assertEquals(expected, captured.manifest.status)
                        val reports = captured.manifest.typeReports.associate { it.typeKey to it.status }
                        assertEquals(RawTypeStatus.PERMISSION_NOT_GRANTED, reports[definition.typeKey])
                        if (format == RawExportFormat.NDJSON) {
                            assertEquals(RawTypeStatus.READ_ERROR, reports[missing.typeKey])
                            assertEquals(RawTypeStatus.READ_ERROR, reports[invalid.typeKey])
                            val output = File(captured.finalLocation).readText()
                            for (code in listOf("duplicate_type_report", "unknown_type_report", "type_report_missing",
                                "invalid_type_status", "type_status_issue_missing", "provider_partial_status")) {
                                assertTrue(code, output.contains("\"code\":\"$code\""))
                            }
                        }
                        awaitMatchAfter(prior, phase)
                        awaitMatchAfter(priorNormalization, normalization)
                    } finally {
                        File(captured.finalLocation).delete()
                    }
                }
            }
        }
    }

    @Test fun rawProviderTerminationMatchesHermesBeforePublication() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val definition = RawProviderTypeDefinition(
                "steps", "steps", rangeBehavior = RawRangeBehavior.INSTANT, metricIds = setOf("steps"),
            )
            val request = RawSnapshotRequest(
                RawExportFormat.JSON, RawSnapshotScope.SELECTED_RECORD_TYPES, RawInstant(0, 0), RawInstant(100, 0),
                selectedMetricIds = setOf("steps"),
            )
            runBlocking {
                val phase = "raw-provider-termination:"
                for (scenario in listOf("complete", "missing", "late", "cancelled", "thrown")) {
                    val prior = outcomes(phase).size
                    val repository = object : RawHealthRepository {
                        override suspend fun capabilities() = RawProviderCapabilities(available = true)
                        override fun typeDefinitions() = listOf(definition)
                        override fun stream(request: RawSnapshotRequest) = flow {
                            emit(RawExportItem.Status(RawSnapshotStatus.RUNNING))
                            emit(RawExportItem.TypeReport(RawTypeReport(
                                definition.typeKey, definition.wireType, RawTypeStatus.EXPORTED,
                                rangeBehavior = definition.rangeBehavior,
                            )))
                            when (scenario) {
                                "complete" -> emit(RawExportItem.Status(RawSnapshotStatus.COMPLETE))
                                "late" -> {
                                    emit(RawExportItem.Status(RawSnapshotStatus.COMPLETE))
                                    emit(RawExportItem.Issue(RawIssue("synthetic_late", "Synthetic output after terminal")))
                                }
                                "cancelled" -> emit(RawExportItem.Status(RawSnapshotStatus.CANCELLED))
                                "thrown" -> error("Synthetic provider stream failure")
                            }
                        }
                    }
                    val result = runCatching { RawSnapshotExportOrchestrator(context, repository).export(request) }
                    val artifact = result.getOrNull()
                    try {
                        when (scenario) {
                            "complete" -> assertEquals(RawSnapshotStatus.COMPLETE, artifact?.manifest?.status)
                            "thrown" -> assertEquals(RawSnapshotStatus.FAILED, artifact?.manifest?.status)
                            "missing" -> assertEquals("Provider ended without a terminal raw export status", result.exceptionOrNull()?.message)
                            "late" -> assertEquals("Provider emitted output after its terminal status", result.exceptionOrNull()?.message)
                            "cancelled" -> assertTrue(result.exceptionOrNull() is CancellationException)
                        }
                        awaitMatchAfter(prior, phase)
                    } finally {
                        artifact?.let { File(it.finalLocation).delete() }
                    }
                }
            }
        }
    }

    @Test fun rawRangeAdmissionMatchesHermesAtExactTimeBoundaries() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val seconds = 9_007_199_254_740_993L
            val lower = RawInstant(seconds, 10)
            val upper = RawInstant(seconds + 1, 5)
            val request = RawSnapshotRequest(RawExportFormat.JSON, RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA, lower, upper)
            fun record(start: RawInstant?, end: RawInstant? = null) =
                RawRecord("synthetic", "fixture", startTime = start, endTime = end, fields = JsonObject(emptyMap()), hash = "")
            val cases = listOf(
                Triple(RawRangeBehavior.INSTANT, record(RawInstant(seconds, 9)), false),
                Triple(RawRangeBehavior.INSTANT, record(lower), true),
                Triple(RawRangeBehavior.INSTANT, record(upper), false),
                Triple(RawRangeBehavior.OVERLAP, record(RawInstant(seconds - 1, 0), lower), false),
                Triple(RawRangeBehavior.OVERLAP, record(RawInstant(seconds - 1, 0), RawInstant(seconds, 11)), true),
                Triple(RawRangeBehavior.OVERLAP, record(upper, RawInstant(seconds + 2, 0)), false),
                Triple(RawRangeBehavior.UNBOUNDED_NON_TEMPORAL, record(null), true),
            )
            for ((behavior, row, expected) in cases) {
                val phase = "raw-range-admission:"
                val prior = outcomes(phase).size
                assertEquals(expected, row.isInHalfOpenRange(request, behavior, context))
                awaitMatchAfter(prior, phase)
            }
        }
    }

    @Test fun rawManifestAccountingMatchesHermesForWireAndReportTypes() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val endpoint = "synthetic_endpoint"
            val subtype = "medical_resource/fixture"
            val keys = listOf("steps", "medical_resource", subtype, endpoint)
            val definitions = keys.map { key ->
                RawProviderTypeDefinition(key, key.substringBefore('/'), rangeBehavior = RawRangeBehavior.UNBOUNDED_NON_TEMPORAL,
                    metricIds = emptySet())
            }
            fun medical(label: String) = RawRecord(
                "medical_resource", "synthetic-$label",
                fields = JsonObject(mapOf("medicalResourceType" to JsonObject(mapOf("label" to JsonPrimitive(label))))),
                hash = "",
            ).withCanonicalIdentityAndHash()
            val payload = RawProviderPayload(
                providerId = "health_connect", endpointKey = endpoint, endpointIdentifier = "fixture",
                fetchedAt = RawInstant(0, 0), httpStatus = 200, charset = "UTF-8", pageOrdinal = 0,
                responseBytesBase64 = "e30=", responseSha256 = RawJson.sha256("{}".toByteArray()),
            )
            val rows = listOf(
                RawRecord("steps", "synthetic-step", fields = JsonObject(emptyMap()), hash = "").withCanonicalIdentityAndHash(),
                medical("fixture"), medical("unknown"),
                RawRecord("provider_payload", "synthetic-page", recordKind = RawRecordKind.PROVIDER_PAYLOAD,
                    fields = JsonObject(emptyMap()), providerPayload = payload, hash = "").withCanonicalIdentityAndHash(),
            )
            val repository = object : RawHealthRepository {
                override suspend fun capabilities() = RawProviderCapabilities(available = true)
                override fun typeDefinitions() = definitions
                override fun stream(request: RawSnapshotRequest) = flow {
                    emit(RawExportItem.Status(RawSnapshotStatus.RUNNING))
                    rows.forEach { emit(RawExportItem.Record(it)) }
                    emit(RawExportItem.Record(rows.first()))
                    emit(RawExportItem.Issue(RawIssue("synthetic_global", "Synthetic global issue")))
                    emit(RawExportItem.Issue(RawIssue("synthetic_typed", "Synthetic endpoint issue", recordType = endpoint)))
                    definitions.forEach { definition ->
                        emit(RawExportItem.TypeReport(RawTypeReport(
                            definition.typeKey, definition.wireType, RawTypeStatus.EXPORTED, rangeBehavior = definition.rangeBehavior,
                        )))
                    }
                    emit(RawExportItem.Status(RawSnapshotStatus.COMPLETE))
                }
            }
            runBlocking {
                val phase = "raw-manifest-accounting:"
                for (format in listOf(RawExportFormat.JSON, RawExportFormat.NDJSON)) {
                    val prior = outcomes(phase).size
                    val artifact = RawSnapshotExportOrchestrator(context, repository).export(RawSnapshotRequest(
                        format, RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA, RawInstant(0, 0), RawInstant(100, 0),
                    ))
                    try {
                        assertEquals(4L, artifact.manifest.recordCount)
                        assertEquals(2L, artifact.manifest.issueCount)
                        assertEquals(1L, artifact.manifest.duplicateCount)
                        assertEquals(mapOf("steps" to 1L, "medical_resource" to 2L, "provider_payload" to 1L),
                            artifact.manifest.typeCounts.associate { it.wireType to it.count })
                        assertEquals(keys.associateWith { 1L }, artifact.manifest.typeReports.associate { it.typeKey to it.recordCount })
                        assertEquals(1L, artifact.manifest.typeReports.single { it.typeKey == endpoint }.issueCount)
                        awaitMatchAfter(prior, phase)
                    } finally {
                        File(artifact.finalLocation).delete()
                    }
                }
            }
        }
    }

    @Test fun rawIntegrityMatchesPackagedHermesAfterNativePublication() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val steps = RawProviderTypeDefinition("steps", "steps",
                rangeBehavior = RawRangeBehavior.UNBOUNDED_NON_TEMPORAL, metricIds = emptySet())
            val providerEndpoint = RawProviderTypeDefinition("steps", "provider_payload", providerId = "fitbit",
                rangeBehavior = RawRangeBehavior.UNBOUNDED_NON_TEMPORAL, metricIds = emptySet())
            val fields = RawJson.codec.parseToJsonElement("""{"𐀀":1.0E-6,"":-0.0,"exact":9223372036854775807}""") as JsonObject
            val first = RawRecord("steps", "synthetic-a", fields = fields, hash = "").withCanonicalIdentityAndHash()
            val second = first.copy(nativeIdentity = "synthetic-b").withCanonicalIdentityAndHash()
            val json = "{ \"fixture\" : [1.0E-6] }\n"
            fun page(bytes: ByteArray, text: String?, ordinal: Int): RawRecord {
                val payload = RawProviderPayload(
                    providerId = "fitbit", endpointKey = "steps", endpointIdentifier = "steps:${"a".repeat(24)}",
                    fetchedAt = RawInstant(10, 7), httpStatus = 200, contentType = "application/json", charset = "UTF-8",
                    pageOrdinal = ordinal, responseBytesBase64 = java.util.Base64.getEncoder().encodeToString(bytes),
                    responseText = text, responseSha256 = RawJson.sha256(bytes),
                )
                return RawRecord("provider_payload", "", recordKind = RawRecordKind.PROVIDER_PAYLOAD,
                    source = RawSourceDescriptor("fitbit", RawProviderFidelity.NATIVE_API_PAYLOAD, "steps"),
                    fields = JsonObject(emptyMap()), providerPayload = payload, hash = "",
                ).withCanonicalIdentityAndHash()
            }
            val providerPages = listOf(page(json.toByteArray(), json, 1), page(byteArrayOf(0xc3.toByte(), 0x28), null, 2))
            runBlocking {
                val phase = "raw-integrity:"
                for ((index, rows) in listOf(emptyList(), listOf(second, first, first), providerPages).withIndex()) {
                    val stepsPopulated = index == 1
                    val provider = index == 2
                    val definition = if (provider) providerEndpoint else steps
                    val repository = object : SyntheticRawIntegrityRepository {
                        override suspend fun capabilities() = if (provider) {
                            RawProviderCapabilities(available = true, providerId = "fitbit", fidelityLevel = RawProviderFidelity.NATIVE_API_PAYLOAD)
                        } else {
                            RawProviderCapabilities(available = true)
                        }
                        override fun typeDefinitions() = listOf(definition)
                        override fun stream(request: RawSnapshotRequest) = flow {
                            rows.forEach { emit(RawExportItem.Record(it)) }
                            if (stepsPopulated) {
                                emit(RawExportItem.Issue(RawIssue("synthetic_b", "First issue")))
                                emit(RawExportItem.Issue(RawIssue("synthetic_a", "Second issue", recordType = "steps")))
                            }
                            emit(RawExportItem.TypeReport(RawTypeReport(definition.typeKey, definition.wireType, RawTypeStatus.EXPORTED,
                                rangeBehavior = definition.rangeBehavior)))
                            emit(RawExportItem.Status(RawSnapshotStatus.COMPLETE))
                        }
                    }
                    val logicalDigests = mutableSetOf<String>()
                    val physicalDigests = mutableSetOf<String>()
                    for (format in RawExportFormat.entries) {
                        val prior = outcomes(phase).size
                        val artifact = RawSnapshotExportOrchestrator(context, repository, clock = {
                            Instant.ofEpochSecond(1000L + index, 123)
                        }).export(RawSnapshotRequest(
                            format, RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA, RawInstant(0, 0), RawInstant(100, 0),
                        ))
                        val file = File(artifact.finalLocation)
                        try {
                            assertEquals(if (rows.isEmpty()) 0L else 2L, artifact.manifest.recordCount)
                            assertEquals(if (stepsPopulated) 1L else 0L, artifact.manifest.duplicateCount)
                            assertEquals(if (stepsPopulated) 2L else 0L, artifact.manifest.issueCount)
                            assertEquals(artifact.artifactChecksumSha256, file.inputStream().use(RawJson::sha256))
                            awaitMatchAfter(prior, phase)
                            assertEquals(artifact.artifactChecksumSha256, file.inputStream().use(RawJson::sha256))
                            val original = file.readBytes()
                            val encoding = if (format == RawExportFormat.JSON) "json" else "ndjson"
                            val command = "[\"android-raw-verify-$encoding-v1\",\"${artifact.artifactChecksumSha256}\"]"
                            HealthMdDailyShadowHost.forRawSnapshotIntegrityComparison(context).use { host ->
                                fun verify(bytes: ByteArray) = JSONObject(host.execute(command,
                                    java.util.Base64.getEncoder().encodeToString(bytes)))
                                val result = verify(original)
                                assertTrue(result.getBoolean("ok"))
                                val digests = result.getJSONArray("result")
                                assertEquals(artifact.artifactChecksumSha256, digests.getString(0))
                                assertEquals(artifact.manifest.logicalChecksumSha256, digests.getString(1))
                                assertFalse(verify(original.copyOf(original.size - 1)).getBoolean("ok"))
                                if (rows.isNotEmpty()) {
                                    val text = original.toString(Charsets.UTF_8)
                                    val damaged = text.replaceFirst(Regex("\"hash\":\"[0-9a-f]{64}\""), "\"hash\":\"${"0".repeat(64)}\"")
                                    assertTrue(damaged != text)
                                    assertFalse(verify(damaged.toByteArray()).getBoolean("ok"))
                                }
                            }
                            val marker = if (format == RawExportFormat.JSON) "raw-json-verify:passed" else "raw-ndjson-verify:passed"
                            Log.d("ComposerDraftShadow", marker)
                            logicalDigests += artifact.manifest.logicalChecksumSha256
                            physicalDigests += artifact.artifactChecksumSha256
                        } finally {
                            file.delete()
                        }
                    }
                    assertEquals(1, logicalDigests.size)
                    assertEquals(2, physicalDigests.size)
                }
            }
        }
    }

    @Test fun delayedTodayRefreshTriggerAdmitsWorkerAtNativeBoundary() {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW && BuildConfig.FLAVOR == "fdroid")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val arguments = InstrumentationRegistry.getArguments()
        val requireWorkManagerFallback = arguments.getString("requireWorkManagerFallback") == "true"
        val requireExactAlarm = arguments.getString("requireExactAlarm") == "true"
        assertFalse(requireWorkManagerFallback && requireExactAlarm)
        val exactAlarms = context.getSystemService(AlarmManager::class.java)
        if (requireWorkManagerFallback || requireExactAlarm) {
            assertTrue("Exact alarm access is configurable on API 31+", Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            assertEquals(
                "Set exact alarm access for the delivery route before running the test",
                requireExactAlarm,
                exactAlarms.canScheduleExactAlarms(),
            )
        }
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            runBlocking {
                val services = EntryPointAccessors.fromApplication(context, SharedSetupInstrumentationEntryPoint::class.java)
                val scheduler = services.scheduledProfileScheduler()
                val profiles = services.exportProfileRepository()
                val store = services.scheduledProfileEntryStore()
                val history = services.exportHistoryRepository()
                val work = WorkManager.getInstance(context)
                val zone = syntheticMiddayZone(Instant.now())
                val profile = withTimeout(10_000) {
                    assertFalse(services.healthRepository().hasBackgroundReadPermission())
                    profiles.add(
                        name = "Synthetic delayed Today Refresh ${UUID.randomUUID()}",
                        settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                            AndroidExportSettingsSnapshot.capture(ExportSettings(), pin = null, zone = zone),
                        ),
                        target = ExportTarget.DEVICE_FOLDER,
                    )
                }
                suspend fun historyRows() = history.getAllEntries().first().filter { it.profileName == profile.name }
                try {
                    val now = Instant.now()
                    val fire = now.plusSeconds(20).truncatedTo(ChronoUnit.MINUTES).plusSeconds(60).atZone(zone)
                    val fireMillis = fire.toInstant().toEpochMilli()
                    val day = fire.toLocalDate()
                    val entry = ScheduledProfileEntry(
                        profileId = profile.id, isEnabled = true, anchorEpochDay = day.plusDays(1).toEpochDay(),
                        hour = fire.hour, minute = fire.minute, zoneId = zone.id, todayRefreshEnabled = true,
                    ).withTodayRefreshMinutes(720)
                    assertEquals(fire.toInstant(), ScheduledProfileOccurrenceMath.nextOccurrence(entry, now.toEpochMilli()))
                    val fallback = ScheduledProfileScheduler.fallbackName(profile.id)
                    val exports = ScheduledProfileScheduler.exportWorkName(profile.id)
                    val priorDue = outcomes("refresh-due:").size
                    val armedId = withTimeout(10_000) {
                        assertTrue(store.upsert(entry))
                        scheduler.reconcileEntry(profile.id)
                        val armed = work.getWorkInfosForUniqueWorkFlow(fallback).first().single { !it.state.isFinished }
                        assertEquals(WorkInfo.State.ENQUEUED, armed.state)
                        if (requireExactAlarm) {
                            // Cancel only the paired fallback. The scheduler's alarm remains armed.
                            work.cancelWorkById(armed.id).await()
                            assertEquals(WorkInfo.State.CANCELLED, work.getWorkInfoByIdFlow(armed.id).first()?.state)
                            assertTrue(work.getWorkInfosForUniqueWorkFlow(fallback).first().all { it.state.isFinished })
                        }
                        assertTrue(work.getWorkInfosForUniqueWorkFlow(exports).first().isEmpty())
                        assertTrue(historyRows().isEmpty())
                        assertTrue(System.currentTimeMillis() < fireMillis)
                        armed.id
                    }
                    // No direct worker enqueue, synthetic broadcast, or forcing a JobScheduler job.
                    val terminal = withTimeout(125_000) {
                        work.getWorkInfosForUniqueWorkFlow(exports).first { it.any { row -> row.state.isFinished } }
                    }.single()
                    assertEquals(WorkInfo.State.FAILED, terminal.state)
                    val denied = historyRows().single()
                    assertEquals(ExportSource.SCHEDULED, denied.source)
                    assertEquals(ExportFailureReason.BACKGROUND_PERMISSION_DENIED, denied.failureReason)
                    assertEquals(day, denied.dateRangeStart)
                    assertEquals(day, denied.dateRangeEnd)
                    assertTrue(denied.timestamp >= fireMillis)
                    assertEquals(1, denied.totalCount)
                    assertEquals(0, denied.successCount)
                    assertEquals(0, denied.fileCount)
                    awaitMatchAfter(priorDue, "refresh-due:")
                    assertEquals(entry, store.entry(profile.id))
                    if (requireWorkManagerFallback || requireExactAlarm) {
                        assertEquals(requireExactAlarm, exactAlarms.canScheduleExactAlarms())
                    }
                    if (requireExactAlarm) {
                        val expected = "ScheduledProfileAlarmReceiver fired profileId=${profile.id}"
                        assertEquals(1, processLog("ScheduledProfileAlarmReceiver:I").count { it == expected })
                    }
                    val rearmed = work.getWorkInfosForUniqueWorkFlow(fallback).first().single { !it.state.isFinished }
                    assertTrue(rearmed.id != armedId)
                    assertEquals(WorkInfo.State.ENQUEUED, rearmed.state)
                } finally {
                    withTimeout(10_000) {
                        scheduler.removeEntry(profile.id)
                        historyRows().forEach { history.deleteEntry(it.id) }
                        profiles.delete(profile.id)
                    }
                }
            }
        }
    }

    private fun syntheticMiddayZone(now: Instant): ZoneId {
        val utcHour = now.atOffset(ZoneOffset.UTC).hour
        return ZoneId.of(when {
            utcHour < 12 -> "Etc/GMT-${12 - utcHour}"
            utcHour > 12 -> "Etc/GMT+${utcHour - 12}"
            else -> "UTC"
        })
    }

    private fun scheduleEdit(mounted: Boolean) {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.COMPOSER_DRAFT_SHADOW)
        assumeTrue(BuildConfig.AUTOMATION_SENTENCE_SURFACE == mounted)
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
            putExtra(MainActivity.EXTRA_START_ROUTE, NavDestination.AUTOMATIONS.route)
        }
        ActivityScenario.launch<MainActivity>(intent).use { scenario ->
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val access = EntryPointAccessors.fromApplication(context, SharedSetupInstrumentationEntryPoint::class.java)
            val repository = access.exportProfileRepository()
            val schedules = access.scheduledProfileEntryStore()
            val profile = runBlocking {
                withTimeout(10_000) {
                    access.settingsRepository().setPreventAccidentalChanges(false)
                    repository.add(
                        name = "Synthetic schedule edit",
                        settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                            AndroidExportSettingsSnapshot.capture(ExportSettings(), pin = null, zone = ZoneId.of("UTC")),
                        ),
                        target = ExportTarget.DEVICE_FOLDER,
                    )
                }
            }
            val original = ScheduledProfileEntry(profileId = profile.id, anchorEpochDay = 0, hour = 17, minute = 15)
            val phase = "schedule-edit:"
            val scheduleLabel = context.getString(R.string.automation_detail_schedule)
            val custom = context.getString(R.string.schedule_custom)
            val daily = context.getString(R.string.schedule_daily)
            val every = context.getString(R.string.schedule_every)
            val increase = context.getString(R.string.schedule_increase, every)
            val decrease = context.getString(R.string.schedule_decrease, every)
            val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
            fun react(control: String, enabled: Boolean = true, selected: Boolean? = null): Rect {
                var bounds: Rect? = null
                var diagnostic = "React surface missing"
                try {
                    compose.waitUntil(timeoutMillis = 15_000) {
                        scenario.onActivity { activity ->
                            val tree = activity.window.decorView
                            val root = tree.findViewWithTag<View>("automation-schedule-react-controls")
                            val view = tree.findViewWithTag<View>("automation-schedule-$control")
                            val node = view?.createAccessibilityNodeInfo()
                            val rect = Rect()
                            node?.getBoundsInScreen(rect)
                            val focused = tree.hasWindowFocus()
                            val shown = node?.isVisibleToUser == true && !rect.isEmpty
                            diagnostic = "focused=$focused root=${root != null} rootSize=${root?.width}x${root?.height} " +
                                "control=${view != null} shown=$shown enabled=${node?.isEnabled} " +
                                "selected=${node?.isSelected} checked=${node?.isChecked} screenBounds=$rect"
                            if (focused && shown && node != null && node.isEnabled == enabled &&
                                (selected == null || (node.isSelected || node.isChecked) == selected)) bounds = rect
                        }
                        bounds != null
                    }
                } catch (failure: ComposeTimeoutException) {
                    throw AssertionError("Mounted schedule control $control was unavailable. $diagnostic", failure)
                }
                return checkNotNull(bounds) { diagnostic }
            }
            fun tapReact(control: String) {
                val rect = react(control)
                assertTrue(device.click(rect.centerX(), rect.centerY()))
            }
            fun assertSelected(label: String, control: String) {
                if (mounted) react(control, selected = true)
                else {
                    awaitText(label)
                    compose.onNodeWithText(label).assertIsSelected()
                }
            }
            fun tapStep(control: String, label: String) {
                if (mounted) tapReact(control)
                else compose.onNodeWithContentDescription(label).performScrollTo().performClick()
            }
            fun saved() = runBlocking { withTimeout(10_000) { schedules.entry(profile.id) } }
            var expectedScheduleEdits = 0
            fun edit(action: () -> Unit) {
                val prior = outcomes(phase).size
                action()
                awaitMatchAfter(prior, phase)
                expectedScheduleEdits++
            }

            try {
                runBlocking { withTimeout(10_000) { assertTrue(schedules.upsert(original)) } }
                assertEquals(original, saved())
                awaitText(profile.name)
                compose.onNodeWithText(profile.name).performScrollTo().performClick()
                awaitText(scheduleLabel)
                compose.onNodeWithText(scheduleLabel).performScrollTo().performClick()
                compose.waitUntil(timeoutMillis = 15_000) {
                    compose.onAllNodes(hasTestTag("profile-schedule-controls"))
                        .fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
                }
                assertSelected(daily, "daily")
                assertEquals(original, saved())
                if (mounted) {
                    react("enabled", selected = false)
                    tapReact("enabled")
                    compose.waitUntil(timeoutMillis = 15_000) { saved()?.isEnabled == true }
                    react("enabled", selected = true)
                    tapReact("enabled")
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == original }
                    val lockTitle = context.getString(R.string.configuration_protection_blocked_title)
                    fun awaitProtection(locked: Boolean) {
                        val state = if (locked) SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, lockTitle)
                        else SemanticsMatcher.keyNotDefined(SemanticsProperties.StateDescription)
                        compose.waitUntil(timeoutMillis = 15_000) {
                            compose.onAllNodes(hasTestTag("profile-schedule-controls") and state)
                                .fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
                        }
                    }
                    runBlocking { withTimeout(10_000) { access.settingsRepository().setPreventAccidentalChanges(true) } }
                    awaitProtection(locked = true)
                    tapReact("enabled")
                    awaitText(lockTitle)
                    react("enabled", selected = false)
                    assertEquals(original, saved())
                    runBlocking { withTimeout(10_000) { access.settingsRepository().setPreventAccidentalChanges(false) } }
                    awaitProtection(locked = false)
                }
                val today = LocalDate.now().toEpochDay()
                edit {
                    if (mounted) tapReact("custom")
                    else compose.onNodeWithText(custom).performScrollTo().performClick()
                }
                compose.waitUntil(timeoutMillis = 15_000) { saved()?.cadenceValue == 2 }
                val customEntry = original.copy(anchorEpochDay = today, cadenceValue = 2)
                assertEquals(customEntry, saved())

                edit { tapStep("int-", decrease) }
                compose.waitUntil(timeoutMillis = 15_000) { saved()?.cadenceValue == 1 }
                assertSelected(custom, "custom")
                if (mounted) react("int-", enabled = false) else compose.onNodeWithContentDescription(increase).assertIsDisplayed()

                if (mounted) {
                    edit { tapReact("custom") }
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == customEntry }
                    edit { tapReact("custom") }
                    assertEquals(customEntry, saved())
                    edit { tapStep("int-", decrease) }
                    compose.waitUntil(timeoutMillis = 15_000) { saved()?.cadenceValue == 1 }
                }

                // The visible Custom segment still owns this interval control after the persisted cadence reads as Daily.
                edit { tapStep("int+", increase) }
                compose.waitUntil(timeoutMillis = 15_000) { saved()?.cadenceValue == 2 }
                edit { tapStep("int-", decrease) }
                compose.waitUntil(timeoutMillis = 15_000) { saved()?.cadenceValue == 1 }

                val lookback = context.getString(R.string.schedule_look_back)
                edit { tapStep("back+", context.getString(R.string.schedule_increase, lookback)) }
                compose.waitUntil(timeoutMillis = 15_000) { saved()?.lookbackDays == 2 }
                val afterLookback = customEntry.copy(cadenceValue = 1, lookbackDays = 2)
                assertEquals(afterLookback, saved())
                if (mounted) {
                    tapReact("unit")
                    react("u-day", selected = true)
                    edit { tapReact("u-month") }
                    val monthly = afterLookback.copy(cadenceUnit = ScheduledProfileCadenceUnit.MONTH)
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == monthly }

                    edit {
                        tapReact("start")
                        val done = context.getString(R.string.composer_done)
                        awaitText(done)
                        compose.onNodeWithText(done).performClick()
                    }
                    assertEquals(monthly, saved())

                    val clockPhase = "schedule-clock-edit:"
                    val priorClockEdits = outcomes(clockPhase).size
                    tapReact("time")
                    awaitText(context.getString(R.string.schedule_preferred_time))
                    val cancel = context.getString(R.string.cancel)
                    awaitText(cancel)
                    compose.onNodeWithText(cancel).performClick()
                    assertEquals(monthly, saved())
                    assertEquals(priorClockEdits, outcomes(clockPhase).size)

                    tapReact("time")
                    awaitText(context.getString(R.string.schedule_preferred_time))
                    val clock24 = DateFormat.is24HourFormat(context)
                    val dialLabel = if (clock24) androidx.compose.material3.R.string.m3c_time_picker_hour_24h_suffix
                        else androidx.compose.material3.R.string.m3c_time_picker_hour_suffix
                    val hourLabel = context.getString(dialLabel, if (clock24) 18 else 6)
                    compose.onNodeWithContentDescription(hourLabel).performClick()
                    compose.onNodeWithText(context.getString(R.string.composer_done)).performClick()
                    val withTime = monthly.copy(hour = 18)
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == withTime }
                    awaitMatchAfter(priorClockEdits, clockPhase)

                    edit { tapReact("weekly") }
                    val weekly = withTime.copy(cadenceUnit = ScheduledProfileCadenceUnit.WEEK)
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == weekly }
                    val weekdayPhase = "schedule-weekday-edit:"
                    assertTrue(outcomes(weekdayPhase).isEmpty())
                    tapReact("weekday")
                    react("day1", selected = true)
                    tapReact("day3")
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == weekly.copy(weekdayIso = 3) }
                    awaitMatchAfter(0, weekdayPhase)
                    tapReact("weekday")
                    react("day3", selected = true)
                    tapReact("weekday")

                    fun scrollToBottom() {
                        compose.onNodeWithTag("profile-schedule-controls").performSemanticsAction(SemanticsActions.ScrollBy) {
                            it(0f, 2_000f)
                        }
                        compose.waitForIdle()
                    }
                    val withWeekday = weekly.copy(weekdayIso = 3)
                    val todayPhase = "schedule-today-edit:"
                    fun editToday(action: () -> Unit) {
                        val prior = outcomes(todayPhase).size
                        action()
                        awaitMatchAfter(prior, todayPhase)
                    }
                    scrollToBottom()
                    react("refresh", selected = false)
                    editToday { tapReact("refresh") }
                    val refreshing = withWeekday.copy(todayRefreshEnabled = true)
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == refreshing }
                    react("refresh", selected = true)
                    tapReact("refresh-interval")
                    scrollToBottom()
                    react("r180", selected = true)
                    editToday { tapReact("r30") }
                    val halfHour = refreshing.withTodayRefreshMinutes(30)
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == halfHour }
                    editToday { tapReact("refresh") }
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == halfHour.copy(todayRefreshEnabled = false) }
                    editToday { tapReact("refresh") }
                    compose.waitUntil(timeoutMillis = 15_000) { saved() == halfHour }
                    tapReact("refresh-interval")
                    scrollToBottom()
                    react("r30", selected = true)
                    val refreshPhase = "refresh-next:"
                    val prior = outcomes(refreshPhase).size
                    val scheduler = access.scheduledProfileScheduler()
                    val enabled = halfHour.copy(isEnabled = true)
                    try {
                        runBlocking {
                            withTimeout(10_000) {
                                assertTrue(schedules.upsert(enabled))
                                scheduler.reconcileEntry(profile.id)
                            }
                        }
                        assertEquals(enabled, saved())
                        compose.waitUntil(timeoutMillis = 65_000) { outcomes(refreshPhase).size > prior }
                        assertTrue(outcomes(refreshPhase).drop(prior).all { it == "${refreshPhase}matched" })
                    } finally {
                        runBlocking {
                            withTimeout(10_000) {
                                assertTrue(schedules.upsert(halfHour))
                                scheduler.reconcileEntry(profile.id)
                            }
                        }
                    }
                    assertEquals(halfHour, saved())
                    assertEquals(listOf("${clockPhase}matched"), outcomes(clockPhase))
                    assertEquals(listOf("${weekdayPhase}matched"), outcomes(weekdayPhase))
                }
                assertEquals(List(expectedScheduleEdits) { "${phase}matched" }, outcomes(phase))
            } finally {
                runBlocking {
                    withTimeout(10_000) {
                        schedules.delete(profile.id)
                        repository.delete(profile.id)
                    }
                }
            }
        }
    }

    private fun awaitText(text: String) {
        compose.waitUntil(timeoutMillis = 15_000) {
            compose.onAllNodesWithText(text).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        }
    }

    private fun awaitMatchAfter(preceding: Int, prefix: String = "", allowRepeated: Boolean = false) {
        val deadline = SystemClock.elapsedRealtime() + 65_000
        var following: List<String>
        do {
            following = outcomes(prefix).drop(preceding)
            if (following.isNotEmpty()) break
            SystemClock.sleep(200)
        } while (SystemClock.elapsedRealtime() < deadline)
        if (allowRepeated) {
            assertTrue(following.isNotEmpty() && following.all { it == "${prefix}matched" })
        } else {
            assertEquals(listOf("${prefix}matched"), following)
        }
    }

    private fun outcomes(prefix: String = ""): List<String> = processLog("ComposerDraftShadow:D").filter { line ->
        line.startsWith(prefix) && line.removePrefix(prefix) in setOf("matched", "mismatch", "rejected", "unavailable")
    }

    private fun processLog(tagFilter: String): List<String> {
        val descriptor = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(
            "logcat --pid=${Process.myPid()} -d -v raw -s $tagFilter",
        )
        return ParcelFileDescriptor.AutoCloseInputStream(descriptor).bufferedReader().use { it.readLines() }
    }
}
