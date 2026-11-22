package com.healthmd.data.storage

import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption
import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assume.assumeTrue

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactPlanItem
import com.healthmd.domain.exportengine.ExportArtifactWriteMode
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.QualifiedScheduledFolderTypeScriptShadow
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.artifactIdHex
import com.healthmd.domain.exportengine.sha256Hex as artifactSha256Hex
import com.healthmd.domain.exportengine.testPin
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepAttributionUnavailableException
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Test

class ScheduledFolderExportDurabilityTest {
    @Test
    fun storeRejectsCorruptionAndCrossDayPathCollisions() = runTest {
        val directory = temporaryDirectory("folder-journal-store")
        val store = ScheduledFolderExportJournalStore(directory)
        val pin = testPin(ExportEngineMode.rust)
        val bytes = "exact".encodeToByteArray()
        val artifact = ScheduledFolderJournalArtifact(
            artifactId = "artifact-1",
            relativePath = "health/2026-03-15.json",
            stagingRelativePath = "health/.2026-03-15.json.healthmd-artifact-1.pending",
            mediaType = "application/json",
            byteCount = bytes.size,
            sha256 = sha256Hex(bytes),
            contentBase64 = Base64.getEncoder().encodeToString(bytes),
        )
        val unsignedJournal = ScheduledFolderExportJournal(
            operationId = "folder-operation",
            folderUri = FOLDER_URI,
            settingsSnapshotSha256 = sha256Hex("settings".encodeToByteArray()),
            enginePinJson = com.healthmd.domain.exportengine.ExportEnginePinCodec.encodeCanonical(pin),
            ownerDates = listOf("2026-03-15"),
            phase = ScheduledFolderJournalPhase.READY,
            days = listOf(ScheduledFolderJournalDay("2026-03-15", listOf(artifact))),
        )
        val journal = unsignedJournal.copy(
            planSha256 = scheduledFolderImmutablePlanSha256(unsignedJournal),
        )

        assertThat(store.saveWithDisposition(journal)).isEqualTo(ScheduledFolderJournalSave.CREATED)
        assertThat(ScheduledFolderExportJournalStore(directory).saveWithDisposition(journal))
            .isEqualTo(ScheduledFolderJournalSave.UPDATED)
        assertThat(store.save(journal)).isTrue()
        assertThat(store.load(journal.operationId)).isEqualTo(ScheduledFolderJournalLoad.Found(journal))

        val unsignedColliding = journal.copy(
            planSha256 = null,
            ownerDates = listOf("2026-03-15", "2026-03-16"),
            days = listOf(
                ScheduledFolderJournalDay("2026-03-15", listOf(artifact)),
                ScheduledFolderJournalDay(
                    "2026-03-16",
                    listOf(artifact.copy(artifactId = "artifact-2")),
                ),
            ),
        )
        val colliding = unsignedColliding.copy(
            planSha256 = scheduledFolderImmutablePlanSha256(unsignedColliding),
        )
        assertThat(store.save(colliding)).isFalse()
        val redirected = journal.copy(
            days = listOf(
                ScheduledFolderJournalDay(
                    "2026-03-15",
                    listOf(artifact.copy(relativePath = "health/redirected.json")),
                ),
            ),
        )
        assertThat(store.save(redirected)).isFalse()

        directory.listFiles()!!.single { it.extension == "json" }.writeText("{not-json")
        assertThat(store.load(journal.operationId)).isEqualTo(ScheduledFolderJournalLoad.Corrupt)
        directory.deleteRecursively()
    }

    @Test
    fun restoredHistoricalDetailPlanResumesOnlyUnacknowledgedBytesWithoutCaptureOrRender() = runTest {
        exerciseHistoricalDetailRecovery(reopenBeforeCapture = false)
    }

    @Test
    fun retainedHistoricalDetailCapturingHeaderReopensBeforeFirstNativeRead() = runTest {
        exerciseHistoricalDetailRecovery(reopenBeforeCapture = true)
    }

    private suspend fun exerciseHistoricalDetailRecovery(reopenBeforeCapture: Boolean) {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue("Explicit source-attested native host library required", !library.isNullOrBlank())
        require(File(checkNotNull(library)).isFile)
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library)
        val root = TypeScriptDailyShadowTestSupport.root()
        val fixture = root.resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-mixed-policy-native-capture-v1.json")
        val raw = Files.readAllBytes(fixture)
        assertThat(raw.size).isEqualTo(176015)
        assertThat(sha256Hex(raw)).isEqualTo("d8adcd2693ce8b3acf6100840665ed69460ec933f02afbbe598dde413d7ab507")
        val sample = Json.parseToJsonElement(raw.decodeToString()).jsonObject.getValue("cases").jsonArray
            .single { it.jsonObject.getValue("id").jsonPrimitive.content == "heart-summary-json-csv" }.jsonObject
        val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        // Execution capture authority is intentionally transient in settings_utf8. Reconstruct
        // ONLY the actual source-owned caller clock, as the existing combined mixed-policy test.
        val semanticConfig = Json.parseToJsonElement(sample.text("semantic_configuration_utf8")).jsonObject
        assertThat(semanticConfig.text("calendar_time_zone")).isEqualTo("Europe/Berlin")
        val context = AndroidCaptureContext(ZoneId.of(semanticConfig.text("calendar_time_zone")),
            SleepDayAttribution.NIGHT_BEGINS, AndroidExportProfile.android_frozen_v4.publicProfileId)
        val settings = Json.decodeFromString(ExportSettings.serializer(), sample.text("settings_utf8"))
            .copy(scheduledExportTarget = ExportTarget.DEVICE_FOLDER,
                executionSleepCaptureContext = context, executionSleepCaptureAuthorityIsFrozen = true)
        assertThat(context.zoneId.id).isEqualTo("Europe/Berlin")
        assertThat(context.sleepDayAttribution).isEqualTo(SleepDayAttribution.NIGHT_BEGINS)
        assertThat(settings.selectedExportFormats).containsExactly(ExportFormat.JSON, ExportFormat.CSV)
        val ids = DailyAggregateExportIds(
            Json.parseToJsonElement(sample.text("render_configuration_utf8")).jsonObject.text("request_id"),
            Json.parseToJsonElement(sample.text("semantic_configuration_utf8")).jsonObject.text("session_id"),
        )
        val expectedPlan = Json.parseToJsonElement(sample.text("artifact_plan_utf8")).jsonObject
        val service = HealthMdCoreService()
        val profile = AndroidExportProfile.android_frozen_v4
        val actualPin = ExportEnginePin.create(ExportEngineMode.shadow, profile, context.zoneId.id,
            service.checkReadiness(), service.getMetricRegistry(profile.coreProfile)).copy(
            registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256,
            renderProfileRevision = 1u,
        )
        // The prior source-attested historical snapshot stored this revision verbatim.
        // Keep the old identity even if the current JNI host carries a different source revision.
        val pin = if (reopenBeforeCapture) actualPin.copy(coreSourceRevision = "development") else actualPin
        // Genuine historic registry pins REQUIRE render revision1; never retag this job to revision2.
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, pin, context.zoneId, context))
        val decoded = AndroidExportSettingsSnapshotCodec.decode(snapshotJson)
        assertThat(AndroidExportSettingsSnapshotCodec.encodeCanonical(decoded)).isEqualTo(snapshotJson)
        if (reopenBeforeCapture) {
            val bytes = snapshotJson.encodeToByteArray()
            assertThat(bytes.size).isEqualTo(7139)
            assertThat(sha256Hex(bytes)).isEqualTo("bc08942aeee7b34ff977a6d241f3180c49327206d414a470359d3a17fd1ad387")
        }
        val storedProfile = ExportProfile(id = "synthetic-historical-detail-recovery",
            name = "Synthetic historical detail", settingsSnapshotJson = snapshotJson,
            target = ExportTarget.DEVICE_FOLDER, createdAtEpochMillis = 0L, updatedAtEpochMillis = 0L)
        fun restore(persisted: String = snapshotJson, current: ExportSettings = ExportSettings(includeGranularData = false)): ExportSettings {
            val snapshots = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), mockk<SettingsRepository>())
            return requireNotNull(snapshots.restoreForRun(
                storedProfile.copy(settingsSnapshotJson = persisted), current = current, lookbackDays = 1)).also {
                assertThat(it.executionEnginePin).isEqualTo(pin)
                assertThat(it.executionSleepCaptureContext).isEqualTo(context)
                assertThat(it.exportDetailSelection()).isEqualTo(settings.exportDetailSelection())
            }
        }
        val restored = restore()
        val output = if (reopenBeforeCapture) {
            val trial = System.getenv("HEALTHMD_HISTORICAL_CAPTURING_TRIAL") ?: "run-${UUID.randomUUID()}"
            require(trial.matches(Regex("[a-z0-9][a-z0-9-]{0,63}")))
            val runs = root.resolve(".pi/rn-migration/M2/android-v4-next-authority/raw-runs")
            Files.createDirectories(runs)
            Files.createDirectory(runs.resolve(trial))
        } else {
            root.resolve(".pi/rn-migration/M2/next-v4-detail/durable-route/capture/run-${UUID.randomUUID()}")
                .also { Files.createDirectories(it) }
        }
        val snapshotPath = output.resolve("settings-snapshot.json")
        Files.write(snapshotPath, snapshotJson.encodeToByteArray(), StandardOpenOption.CREATE_NEW)
        Files.write(output.resolve("source-fixture.json"), raw, StandardOpenOption.CREATE_NEW)
        val directory = output.resolve("native-journals").toFile()
        // Production file journal/locking, existing JVM directory-sync seam (not Android fsync proof).
        val store = ScheduledFolderExportJournalStore(directory)
        val timeline = mutableListOf<String>()
        val expectedItems = expectedPlan.getValue("items").jsonArray.map { it.jsonObject }
        assertThat(expectedItems).hasSize(2)
        val jsonPath = expectedItems[0].text("relative_path")
        val csvPath = expectedItems[1].text("relative_path")
        val destination = InMemoryDurableDestination(failFirstWriteFor = csvPath, events = timeline)
        val settingsRepository = mockk<SettingsRepository>().also {
            coEvery { it.getExportFolderUri() } returns FOLDER_URI
        }
        val acceptedHeader = if (reopenBeforeCapture) {
            val admittingRepository = repository(destination.manager, settingsRepository, store,
                LocalDailyAggregateExportPlanner { _, _ -> error("Admission must not render") })
            val start = admittingRepository.beginDurableScheduledFolderOperation(
                OPERATION_ID, listOf(data.date), restored, snapshotJson, requireExistingJournal = false)
            assertThat(start).isEqualTo(com.healthmd.domain.repository.DurableScheduledFolderOperationStart.New)
            val header = (store.load(OPERATION_ID) as ScheduledFolderJournalLoad.Found).journal
            assertThat(header.phase).isEqualTo(ScheduledFolderJournalPhase.CAPTURING)
            assertThat(header.enginePinJson).isEqualTo(ExportEnginePinCodec.encodeCanonical(pin))
            assertThat(header.settingsSnapshotSha256).isEqualTo(sha256Hex(snapshotJson.encodeToByteArray()))
            assertThat(header.ownerDates).containsExactly(data.date.toString())
            assertThat(header.days).isEmpty()
            assertThat(header.captureFailures).isEmpty()
            assertThat(header.planSha256).isNull()
            assertThat(destination.totalSuccessfulWrites()).isEqualTo(0)
            assertThat(timeline).isEmpty()
            copyHistoricalDetailJournal(directory, output.resolve("before-capture"))
            header
        } else null
        val captureStore = if (reopenBeforeCapture) ScheduledFolderExportJournalStore(directory) else store
        val persisted = if (reopenBeforeCapture) Files.readAllBytes(snapshotPath).decodeToString(throwOnInvalidSequence = true) else snapshotJson
        assertThat(persisted).isEqualTo(snapshotJson)
        val drifted = ExportSettings(exportFormats = setOf(ExportFormat.MARKDOWN), includeGranularData = false,
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS))
        val captureSettings = if (reopenBeforeCapture) restore(persisted, drifted) else restored
        assertThat(captureSettings.selectedExportFormats).containsExactly(ExportFormat.JSON, ExportFormat.CSV)
        var captures = 0
        val health = mockk<HealthRepository>().also { repository ->
            every { repository.isBeforeFirstUnlock() } returns false
            coEvery { repository.resolveCaptureContext(any(), any()) } coAnswers {
                check(!reopenBeforeCapture) { "Reopened historical capture must use the stored clock" }
                context
            }
            coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                assertThat(firstArg<List<LocalDate>>()).containsExactly(data.date)
                if (acceptedHeader != null) {
                    val atRead = (captureStore.load(OPERATION_ID) as ScheduledFolderJournalLoad.Found).journal
                    assertThat(atRead).isEqualTo(acceptedHeader)
                    assertThat(arg<ZoneId>(3)).isEqualTo(context.zoneId)
                    assertThat(arg<ExportDetailSelection>(6)).isEqualTo(captureSettings.captureDetailSelection())
                    assertThat(destination.totalSuccessfulWrites()).isEqualTo(0)
                }
                captures++
                listOf(data)
            }
        }
        var nativeRenders = 0
        var rustRenders = 0
        var registryReads = 0
        var hostCreates = 0
        var scheduledCandidateStarts = 0
        var chosenNative: ExportArtifactPlan? = null
        var observedPlanningFailure: Throwable? = null
        val candidate = NativeTypeScriptDailyShadowPlanner(
            TypeScriptDailyShadowRegistryProvider { registryReads++; error("Historic pin must skip TS registry") },
            TypeScriptDailyShadowHostFactory { hostCreates++; error("Historic pin must skip TS host") },
        )
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val incumbentNative = TypeScriptDailyShadowTestSupport.nativePlanner()
        val incumbentRust = HealthMdRustDailyAggregatePlanner(coreService = service, zoneIdProvider = { error("No ambient clock fallback") })
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { request ->
                nativeRenders++
                try {
                    assertThat(request.data).isEqualTo(data)
                    assertThat(request.suppliedPin).isEqualTo(pin)
                    incumbentNative.plan(request).also {
                        TypeScriptDailyShadowTestSupport.assertPlan(expectedPlan, it, artifactCount = 2)
                        chosenNative = it
                    }
                } catch (failure: Throwable) {
                    observedPlanningFailure = failure
                    throw failure
                }
            },
            rustPlanner = DailyAggregateRustPlanner { request ->
                rustRenders++
                try {
                    incumbentRust.plan(request).also {
                        assertThat(it.pin).isEqualTo(pin)
                        TypeScriptDailyShadowTestSupport.assertPlan(expectedPlan, it.plan, artifactCount = 2)
                    }
                } catch (failure: Throwable) {
                    observedPlanningFailure = failure
                    throw failure
                }
            },
            idSource = DailyAggregateExportIdSource { ids },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
            typeScriptShadowObserver = ComparingTypeScriptDailyShadowObserver(candidate,
                TypeScriptDailyShadowEvidenceSink(evidence::add)),
            scheduledFolderTypeScriptShadowObserver = QualifiedScheduledFolderTypeScriptShadow.observer(
                enabled = true,
                candidate = { scheduledCandidateStarts++; error("Historic job cannot start scheduled comparison") },
            ),
        )
        var readyBeforeBind = false
        destination.onBind = {
            readyBeforeBind = runBlocking {
                val journal = (captureStore.load(OPERATION_ID) as ScheduledFolderJournalLoad.Found).journal
                assertHistoricalDetailJournal(journal, checkNotNull(chosenNative), snapshotJson, pin)
                journal.phase == ScheduledFolderJournalPhase.READY
            }
        }
        val firstRepository = repository(destination.manager, settingsRepository, captureStore, planner)
        val first = ExportOrchestrator(health, firstRepository).exportDatesDurably(
            listOf(data.date), captureSettings, OPERATION_ID, persisted, requireExistingJournal = reopenBeforeCapture)
        if (reopenBeforeCapture) coVerify(exactly = 0) { health.resolveCaptureContext(any(), any()) }
        observedPlanningFailure?.let { throw it }
        assertThat(first.isFailure).isTrue()
        assertThat(first.usesDurableFolderJournal).isTrue()
        assertThat(first.failedDateDetails.single().reason).isEqualTo(ExportFailureReason.FILE_WRITE_ERROR)
        assertThat(first.freshCaptureRetryDates).isEmpty()
        assertThat(first.retryFolderOperationIds).containsExactly(data.date, OPERATION_ID)
        assertThat(readyBeforeBind).isTrue()
        assertThat(captures).isEqualTo(1)
        assertThat(nativeRenders).isEqualTo(1)
        assertThat(rustRenders).isEqualTo(1)
        assertThat(evidence).hasSize(1)
        assertThat(evidence.single()).isInstanceOf(TypeScriptDailyShadowEvidence.Skipped::class.java)
        assertThat(diagnostics).hasSize(1)
        assertThat((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches).isTrue()
        assertThat(registryReads).isEqualTo(0)
        assertThat(hostCreates).isEqualTo(0)
        val partial = (captureStore.load(OPERATION_ID) as ScheduledFolderJournalLoad.Found).journal
        assertHistoricalDetailJournal(partial, checkNotNull(chosenNative), snapshotJson, pin)
        assertThat(partial.days.single().artifacts.map { it.state }).containsExactly(
            ScheduledFolderArtifactState.ACKNOWLEDGED, ScheduledFolderArtifactState.STAGING_BOUND).inOrder()
        copyHistoricalDetailJournal(directory, output.resolve("after-failure"))
        assertThat(destination.successfulWriteCount(jsonPath)).isEqualTo(1)
        assertThat(destination.successfulWriteCount(csvPath)).isEqualTo(0)
        assertThat(destination.content(jsonPath)).isEqualTo(Base64.getDecoder().decode(expectedItems[0].text("content_base64")))

        destination.failFirstWriteFor = null
        val beforeResumeEvents = timeline.size
        val resumedStore = ScheduledFolderExportJournalStore(directory)
        val resumedRepository = repository(destination.manager, settingsRepository, resumedStore,
            LocalDailyAggregateExportPlanner { _, _ -> error("READY replay must not render") })
        val unavailableHealth = mockk<HealthRepository>()
        every { unavailableHealth.isBeforeFirstUnlock() } answers { error("READY replay must not read lock state") }
        coEvery { unavailableHealth.resolveCaptureContext(any(), any()) } answers { error("READY replay must not resolve new capture authority") }
        coEvery { unavailableHealth.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
            error("READY replay must not capture")
        }
        val resumed = ExportOrchestrator(unavailableHealth, resumedRepository).exportDatesDurably(
            listOf(data.date), restore(), OPERATION_ID, snapshotJson)
        assertThat(resumed.isFullSuccess).isTrue()
        assertThat(resumed.usesDurableFolderJournal).isTrue()
        assertThat(resumed.retryFolderOperationIds).isEmpty()
        assertThat(resumed.artifactCount).isEqualTo(2)
        val completed = (resumedStore.load(OPERATION_ID) as ScheduledFolderJournalLoad.Found).journal
        assertHistoricalDetailJournal(completed, checkNotNull(chosenNative), snapshotJson, pin)
        assertThat(completed.days.single().artifacts.all { it.state == ScheduledFolderArtifactState.ACKNOWLEDGED }).isTrue()
        assertThat(timeline.drop(beforeResumeEvents).filter { it.startsWith("write:") }).hasSize(1)
        assertThat(timeline.drop(beforeResumeEvents).none { it.startsWith("write:") && it.contains(".json.healthmd-") }).isTrue()
        assertThat(destination.successfulWriteCount(jsonPath)).isEqualTo(1)
        assertThat(destination.successfulWriteCount(csvPath)).isEqualTo(1)
        expectedItems.forEach { expected ->
            assertThat(destination.content(expected.text("relative_path")))
                .isEqualTo(Base64.getDecoder().decode(expected.text("content_base64")))
        }
        assertThat(captures).isEqualTo(1)
        assertThat(nativeRenders).isEqualTo(1)
        assertThat(rustRenders).isEqualTo(1)
        assertThat(evidence).hasSize(1)
        assertThat(registryReads).isEqualTo(0)
        assertThat(hostCreates).isEqualTo(0)
        assertThat(scheduledCandidateStarts).isEqualTo(0)
        verify(exactly = 0) { unavailableHealth.isBeforeFirstUnlock() }
        coVerify(exactly = 0) { unavailableHealth.resolveCaptureContext(any(), any()) }
        coVerify(exactly = 0) { unavailableHealth.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
        copyHistoricalDetailJournal(directory, output.resolve("after-resume"))
        // All journal files intentionally retained; coordinator owns later task-only cleanup.
    }

    @Test
    fun partialCommitResumesExactBytesWithoutHealthCaptureOrRendering() = runTest {
        val directory = temporaryDirectory("folder-journal-resume")
        val store = ScheduledFolderExportJournalStore(directory)
        val timeline = mutableListOf<String>()
        val destination = InMemoryDurableDestination(
            failFirstWriteFor = "health/2026-03-16.json",
            events = timeline,
        )
        val manager = destination.manager
        val settingsRepository = settingsRepository()
        val pin = testPin(ExportEngineMode.rust)
        val settings = durableSettings(pin)
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(
                settings = settings,
                pin = pin,
                zone = ZoneId.of(pin.ianaTimeZone),
            ),
        )
        val dates = listOf(
            LocalDate.of(2026, 3, 15),
            LocalDate.of(2026, 3, 16),
            LocalDate.of(2026, 3, 17),
        )
        var readyBeforeFirstBind = false
        destination.onBind = {
            readyBeforeFirstBind = kotlinx.coroutines.runBlocking {
                val loaded = store.load(OPERATION_ID)
                loaded is ScheduledFolderJournalLoad.Found &&
                    loaded.journal.phase == ScheduledFolderJournalPhase.READY
            }
        }
        val planner = LocalDailyAggregateExportPlanner { data, _ ->
            timeline += "plan:${data.date}"
            plannedDay(data.date)
        }
        val repository = repository(manager, settingsRepository, store, planner)
        val health = healthRepository(dates)

        val first = ExportOrchestrator(health, repository).exportDatesDurably(
            dates = dates,
            settings = settings,
            durableFolderOperationId = OPERATION_ID,
            durableSettingsSnapshotJson = snapshotJson,
        )

        assertThat(first.successCount).isEqualTo(1)
        assertThat(first.retryFolderOperationIds).containsExactly(
            dates[1], OPERATION_ID,
            dates[2], OPERATION_ID,
        )
        assertThat(timeline.take(3)).containsExactly(
            "plan:2026-03-15",
            "plan:2026-03-16",
            "plan:2026-03-17",
        ).inOrder()
        assertThat(timeline[3]).startsWith("bind:health/.2026-03-15.json.healthmd-")
        assertThat(timeline[4]).startsWith("write:health/.2026-03-15.json.healthmd-")
        assertThat(readyBeforeFirstBind).isTrue()
        assertThat(repository.hasResumableDurableScheduledFolderOperation(
            OPERATION_ID,
            listOf(dates[1]),
            settings,
            snapshotJson,
        )).isFalse()
        assertThat(repository.hasResumableDurableScheduledFolderOperation(
            OPERATION_ID,
            dates.drop(1),
            settings,
            snapshotJson,
        )).isTrue()

        destination.failFirstWriteFor = null
        val restartedPlanner = LocalDailyAggregateExportPlanner { _, _ ->
            error("resume must not render")
        }
        val restartedRepository = repository(manager, settingsRepository, store, restartedPlanner)
        val unavailableHealth = mockk<HealthRepository>()
        every { unavailableHealth.isBeforeFirstUnlock() } answers { error("resume must not read lock state") }
        // Today's unavailable preference cannot veto committing already-captured bytes.
        coEvery { unavailableHealth.resolveCaptureContext(any(), any()) } returns
            AndroidCaptureContext(ZoneId.of("Asia/Kathmandu"), SleepDayAttribution.MORNING_ENDS)
        coEvery { unavailableHealth.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
            error("resume must not capture")
        }

        val resumed = ExportOrchestrator(unavailableHealth, restartedRepository).exportDatesDurably(
            dates = dates.drop(1),
            settings = settings,
            durableFolderOperationId = OPERATION_ID,
            durableSettingsSnapshotJson = snapshotJson,
        )

        assertThat(resumed.isFullSuccess).isTrue()
        assertThat(resumed.totalCount).isEqualTo(2)
        assertThat(resumed.retryFolderOperationIds).isEmpty()
        assertThat(destination.successfulWriteCount("health/2026-03-15.json")).isEqualTo(1)
        assertThat(destination.successfulWriteCount("health/2026-03-16.json")).isEqualTo(1)
        assertThat(destination.successfulWriteCount("health/2026-03-17.json")).isEqualTo(1)
        verify(exactly = 0) { unavailableHealth.isBeforeFirstUnlock() }
        coVerify(exactly = 0) { unavailableHealth.resolveCaptureContext(any(), any()) }
        coVerify(exactly = 0) { unavailableHealth.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
        directory.deleteRecursively()
    }

    @Test
    fun stagingIntentRecoversCreateBeforeCheckpointWithoutRecapture() = runTest {
        val directory = temporaryDirectory("folder-journal-create-crash")
        val store = ScheduledFolderExportJournalStore(directory)
        val destination = InMemoryDurableDestination(
            failAfterCreateFor = "health/2026-03-15.json",
        )
        val pin = testPin(ExportEngineMode.rust)
        val settings = durableSettings(pin)
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, pin, ZoneId.of(pin.ianaTimeZone)),
        )
        val date = LocalDate.of(2026, 3, 15)
        val repository = repository(
            destination.manager,
            settingsRepository(),
            store,
            LocalDailyAggregateExportPlanner { data, _ -> plannedDay(data.date) },
        )
        val first = ExportOrchestrator(healthRepository(listOf(date)), repository)
            .exportDatesDurably(listOf(date), settings, OPERATION_ID, snapshotJson)
        assertThat(first.isFailure).isTrue()
        assertThat(first.retryFolderOperationIds).containsExactly(date, OPERATION_ID)
        assertThat(destination.totalSuccessfulWrites()).isEqualTo(0)

        destination.failAfterCreateFor = null
        val restarted = repository(
            destination.manager,
            settingsRepository(),
            store,
            LocalDailyAggregateExportPlanner { _, _ -> error("must not render") },
        )
        val unavailableHealth = mockk<HealthRepository>()
        every { unavailableHealth.isBeforeFirstUnlock() } answers { error("must not capture") }
        val resumed = ExportOrchestrator(unavailableHealth, restarted).exportDatesDurably(
            dates = listOf(date),
            settings = settings,
            durableFolderOperationId = OPERATION_ID,
            durableSettingsSnapshotJson = snapshotJson,
            requireExistingJournal = true,
        )

        assertThat(resumed.isFullSuccess).isTrue()
        assertThat(destination.successfulWriteCount("health/2026-03-15.json")).isEqualTo(1)
        verify(exactly = 0) { unavailableHealth.isBeforeFirstUnlock() }
        directory.deleteRecursively()
    }

    @Test
    fun missingKnownJournalFailsClosedWithoutCaptureRenderOrWrite() = runTest {
        val directory = temporaryDirectory("folder-journal-missing")
        val store = ScheduledFolderExportJournalStore(directory)
        val destination = InMemoryDurableDestination(
            failFirstWriteFor = "health/2026-03-16.json",
        )
        val pin = testPin(ExportEngineMode.rust)
        val settings = durableSettings(pin)
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, pin, ZoneId.of(pin.ianaTimeZone)),
        )
        val dates = listOf(LocalDate.of(2026, 3, 15), LocalDate.of(2026, 3, 16))
        val firstRepository = repository(
            destination.manager,
            settingsRepository(),
            store,
            LocalDailyAggregateExportPlanner { data, _ -> plannedDay(data.date) },
        )
        val first = ExportOrchestrator(healthRepository(dates), firstRepository)
            .exportDatesDurably(dates, settings, OPERATION_ID, snapshotJson)
        assertThat(first.retryFolderOperationIds).containsKey(dates[1])
        store.discard(OPERATION_ID)
        val writesBeforeResume = destination.totalSuccessfulWrites()

        val restartedRepository = repository(
            destination.manager,
            settingsRepository(),
            store,
            LocalDailyAggregateExportPlanner { _, _ -> error("must not render") },
        )
        val unavailableHealth = mockk<HealthRepository>()
        every { unavailableHealth.isBeforeFirstUnlock() } answers { error("must not query health") }
        coEvery { unavailableHealth.fetchHealthDataRange(any(), any(), any()) } answers {
            error("must not capture")
        }
        val resumed = ExportOrchestrator(unavailableHealth, restartedRepository)
            .exportDatesDurably(
                dates = listOf(dates[1]),
                settings = settings,
                durableFolderOperationId = OPERATION_ID,
                durableSettingsSnapshotJson = snapshotJson,
                requireExistingJournal = true,
            )

        assertThat(resumed.isFailure).isTrue()
        assertThat(resumed.retryFolderOperationIds).containsExactly(dates[1], OPERATION_ID)
        assertThat(destination.totalSuccessfulWrites()).isEqualTo(writesBeforeResume)
        verify(exactly = 0) { unavailableHealth.isBeforeFirstUnlock() }
        coVerify(exactly = 0) { unavailableHealth.fetchHealthDataRange(any(), any(), any()) }
        directory.deleteRecursively()
    }

    @Test
    fun cancellationBeforeCommitWritesNothingAndDetachesJournalIdentity() = runTest {
        val directory = temporaryDirectory("folder-journal-cancel")
        val store = ScheduledFolderExportJournalStore(directory)
        val destination = InMemoryDurableDestination()
        val pin = testPin(ExportEngineMode.rust)
        val settings = durableSettings(pin)
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, pin, ZoneId.of(pin.ianaTimeZone)),
        )
        val date = LocalDate.of(2026, 3, 15)
        val repository = repository(
            destination.manager,
            settingsRepository(),
            store,
            LocalDailyAggregateExportPlanner { _, _ -> error("must not render") },
        )
        val health = mockk<HealthRepository>()
        every { health.isBeforeFirstUnlock() } returns false
        coEvery { health.resolveCaptureContext(any(), any()) } answers {
            AndroidCaptureContext(firstArg(), SleepDayAttribution.NIGHT_BEGINS)
        }
        coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } throws
            kotlinx.coroutines.CancellationException("cancel before plan")

        val result = ExportOrchestrator(health, repository).exportDatesDurably(
            dates = listOf(date),
            settings = settings,
            durableFolderOperationId = OPERATION_ID,
            durableSettingsSnapshotJson = snapshotJson,
        )

        assertThat(result.wasCancelled).isTrue()
        assertThat(result.successCount).isEqualTo(0)
        assertThat(result.retryFolderOperationIds).isEmpty()
        assertThat(result.freshCaptureRetryDates).containsExactly(date)
        assertThat(destination.events).isEmpty()
        assertThat(store.load(OPERATION_ID)).isEqualTo(ScheduledFolderJournalLoad.Missing)
        directory.deleteRecursively()
    }

    @Test
    fun cancellationDuringContextResolutionDetachesNewJournalWithoutCapture() = runTest {
        val directory = temporaryDirectory("folder-journal-context-cancel")
        val store = ScheduledFolderExportJournalStore(directory)
        val destination = InMemoryDurableDestination()
        val pin = testPin(ExportEngineMode.rust)
        val settings = durableSettings(pin)
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, pin, ZoneId.of(pin.ianaTimeZone)),
        )
        val date = LocalDate.of(2026, 3, 15)
        val repository = repository(
            destination.manager,
            settingsRepository(),
            store,
            LocalDailyAggregateExportPlanner { _, _ -> error("must not render") },
        )
        val health = mockk<HealthRepository>()
        coEvery { health.resolveCaptureContext(any(), any()) } throws
            kotlinx.coroutines.CancellationException("cancel before capture")

        val result = ExportOrchestrator(health, repository)
            .exportDatesDurably(listOf(date), settings, OPERATION_ID, snapshotJson)

        assertThat(result.wasCancelled).isTrue()
        assertThat(result.successCount).isEqualTo(0)
        assertThat(result.retryFolderOperationIds).isEmpty()
        assertThat(result.freshCaptureRetryDates).containsExactly(date)
        assertThat(destination.events).isEmpty()
        assertThat(store.load(OPERATION_ID)).isEqualTo(ScheduledFolderJournalLoad.Missing)
        verify(exactly = 0) { health.isBeforeFirstUnlock() }
        coVerify(exactly = 0) { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
        directory.deleteRecursively()
    }

    @Test
    fun captureContextFailuresFinalizeNewJournalWithoutCaptureOrDestinationWrites() = runTest {
        for (failure in listOf(SleepAttributionUnavailableException(), java.io.IOException("preferences unavailable"))) {
            val directory = temporaryDirectory("folder-journal-context-unavailable")
            val store = ScheduledFolderExportJournalStore(directory)
            val destination = InMemoryDurableDestination()
            val pin = testPin(ExportEngineMode.rust)
            val settings = durableSettings(pin)
            val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                AndroidExportSettingsSnapshot.capture(settings, pin, ZoneId.of(pin.ianaTimeZone)),
            )
            val date = LocalDate.of(2026, 3, 15)
            val repository = repository(
                destination.manager,
                settingsRepository(),
                store,
                LocalDailyAggregateExportPlanner { _, _ -> error("must not render") },
            )
            val health = mockk<HealthRepository>()
            coEvery { health.resolveCaptureContext(any(), any()) } throws failure

            val result = ExportOrchestrator(health, repository)
                .exportDatesDurably(listOf(date), settings, OPERATION_ID, snapshotJson)

            assertThat(result.isFailure).isTrue()
            assertThat(result.failedDateDetails.single().reason).isEqualTo(ExportFailureReason.UNKNOWN)
            // Durable capture failures persist only the bounded reason, never exception text.
            assertThat(result.failedDateDetails.single().errorDetails).isNull()
            assertThat(result.retryFolderOperationIds).isEmpty()
            assertThat(result.freshCaptureRetryDates).containsExactly(date)
            assertThat(destination.events).isEmpty()
            val loaded = store.load(OPERATION_ID) as ScheduledFolderJournalLoad.Found
            assertThat(loaded.journal.phase).isEqualTo(ScheduledFolderJournalPhase.READY)
            assertThat(loaded.journal.days).isEmpty()
            verify(exactly = 0) { health.isBeforeFirstUnlock() }
            coVerify(exactly = 0) { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            directory.deleteRecursively()
        }
    }

    @Test
    fun cancellationDuringCommitFinishesExactFrontierForLaterResume() = runTest {
        val directory = temporaryDirectory("folder-journal-commit-cancel")
        val store = ScheduledFolderExportJournalStore(directory)
        val destination = InMemoryDurableDestination()
        val pin = testPin(ExportEngineMode.rust)
        val settings = durableSettings(pin)
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, pin, ZoneId.of(pin.ianaTimeZone)),
        )
        val date = LocalDate.of(2026, 3, 15)
        val repository = repository(
            destination.manager,
            settingsRepository(),
            store,
            LocalDailyAggregateExportPlanner { data, _ -> plannedDay(data.date) },
        )
        lateinit var exportJob: kotlinx.coroutines.Job
        destination.onWrite = { exportJob.cancel() }
        exportJob = launch {
            ExportOrchestrator(healthRepository(listOf(date)), repository).exportDatesDurably(
                dates = listOf(date),
                settings = settings,
                durableFolderOperationId = OPERATION_ID,
                durableSettingsSnapshotJson = snapshotJson,
            )
        }
        exportJob.join()
        assertThat(exportJob.isCancelled).isTrue()
        assertThat(destination.successfulWriteCount("health/2026-03-15.json")).isEqualTo(1)

        val restarted = repository(
            destination.manager,
            settingsRepository(),
            store,
            LocalDailyAggregateExportPlanner { _, _ -> error("must not render") },
        )
        val unavailableHealth = mockk<HealthRepository>()
        every { unavailableHealth.isBeforeFirstUnlock() } answers { error("must not capture") }
        val resumed = ExportOrchestrator(unavailableHealth, restarted).exportDatesDurably(
            dates = listOf(date),
            settings = settings,
            durableFolderOperationId = OPERATION_ID,
            durableSettingsSnapshotJson = snapshotJson,
            requireExistingJournal = true,
        )
        assertThat(resumed.isFullSuccess).isTrue()
        assertThat(destination.successfulWriteCount("health/2026-03-15.json")).isEqualTo(1)
        directory.deleteRecursively()
    }

    @Test
    fun acknowledgedArtifactMismatchOrRenameFailsClosedWithoutRewrite() = runTest {
        for (mutation in listOf("mismatch", "rename", "identity")) {
            val directory = temporaryDirectory("folder-journal-$mutation")
            val store = ScheduledFolderExportJournalStore(directory)
            val destination = InMemoryDurableDestination()
            val pin = testPin(ExportEngineMode.rust)
            val settings = durableSettings(pin)
            val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                AndroidExportSettingsSnapshot.capture(settings, pin, ZoneId.of(pin.ianaTimeZone)),
            )
            val date = LocalDate.of(2026, 3, 15)
            val repository = repository(
                destination.manager,
                settingsRepository(),
                store,
                LocalDailyAggregateExportPlanner { data, _ -> plannedDay(data.date) },
            )
            val first = ExportOrchestrator(healthRepository(listOf(date)), repository)
                .exportDatesDurably(listOf(date), settings, OPERATION_ID, snapshotJson)
            assertThat(first.isFullSuccess).isTrue()
            when (mutation) {
                "mismatch" -> destination.replaceContent("health/2026-03-15.json", "changed".encodeToByteArray())
                "rename" -> destination.rename("health/2026-03-15.json", "health/renamed.json")
                "identity" -> destination.replaceIdentity("health/2026-03-15.json")
            }

            val writesBeforeResume = destination.totalSuccessfulWrites()
            val restarted = repository(
                destination.manager,
                settingsRepository(),
                store,
                LocalDailyAggregateExportPlanner { _, _ -> error("must not render") },
            )
            val result = ExportOrchestrator(mockk(relaxed = true), restarted)
                .exportDatesDurably(listOf(date), settings, OPERATION_ID, snapshotJson)

            assertThat(result.isFailure).isTrue()
            assertThat(result.retryFolderOperationIds).containsExactly(date, OPERATION_ID)
            assertThat(result.artifactCount).isEqualTo(0)
            assertThat(destination.totalSuccessfulWrites()).isEqualTo(writesBeforeResume)
            directory.deleteRecursively()
        }
    }

    @Test
    fun changedFolderBindingFailsClosedBeforeCapture() = runTest {
        val directory = temporaryDirectory("folder-journal-binding")
        val store = ScheduledFolderExportJournalStore(directory)
        val destination = InMemoryDurableDestination()
        val pin = testPin(ExportEngineMode.rust)
        val settings = durableSettings(pin)
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, pin, ZoneId.of(pin.ianaTimeZone)),
        )
        val date = LocalDate.of(2026, 3, 15)
        val firstSettingsRepository = settingsRepository(FOLDER_URI)
        val firstRepository = repository(
            destination.manager,
            firstSettingsRepository,
            store,
            LocalDailyAggregateExportPlanner { data, _ -> plannedDay(data.date) },
        )
        val first = ExportOrchestrator(healthRepository(listOf(date)), firstRepository)
            .exportDatesDurably(listOf(date), settings, OPERATION_ID, snapshotJson)
        assertThat(first.isFullSuccess).isTrue()

        val changedRepository = repository(
            destination.manager,
            settingsRepository("content://different-folder"),
            store,
            LocalDailyAggregateExportPlanner { _, _ -> error("must not render") },
        )
        val unavailableHealth = mockk<HealthRepository>()
        every { unavailableHealth.isBeforeFirstUnlock() } answers {
            error("changed binding must fail before lock state")
        }
        coEvery { unavailableHealth.fetchHealthDataRange(any(), any(), any()) } answers {
            error("changed binding must fail before capture")
        }
        val resumed = ExportOrchestrator(unavailableHealth, changedRepository)
            .exportDatesDurably(listOf(date), settings, OPERATION_ID, snapshotJson)

        assertThat(resumed.isFailure).isTrue()
        assertThat(resumed.retryFolderOperationIds).containsExactly(date, OPERATION_ID)
        verify(exactly = 0) { unavailableHealth.isBeforeFirstUnlock() }
        coVerify(exactly = 0) { unavailableHealth.fetchHealthDataRange(any(), any(), any()) }
        directory.deleteRecursively()
    }

    @Test
    fun capturingMorningJournalReopensWithItsAcceptedSourceAndFrozenSnapshot() = runTest {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        org.junit.Assume.assumeTrue(!library.isNullOrBlank())
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library!!)
        val root = temporaryDirectory("morning-source-capturing")
        try {
            val directory = File(root, "journals")
            val destination = InMemoryDurableDestination()
            val outputSettings = settingsRepository()
            val context = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.MORNING_ENDS)
            val authority = com.healthmd.domain.model.HealthProviderCaptureAuthority(selectedProviderId = "health_connect",
                providerIds = listOf("health_connect"), connectionIds = emptyMap())
            val settings = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
                executionSleepCaptureContext = context, executionSleepCaptureAuthorityIsFrozen = true,
                executionProviderCaptureAuthority = authority, executionProviderCaptureAuthorityIsFrozen = true)
            val pin = requireNotNull(com.healthmd.domain.exportengine.ExportEnginePinPlanner()
                .forScheduledExport(settings, ExportTarget.DEVICE_FOLDER, context.zoneId))
            val accepted = settings.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
            val snapshot = AndroidExportSettingsSnapshot.capture(accepted, pin, context.zoneId)
            val snapshotFile = File(root, "snapshot.json")
            snapshotFile.writeText(AndroidExportSettingsSnapshotCodec.encodeCanonical(snapshot))
            var scheduledCandidateStarts = 0
            val scheduledObserver = QualifiedScheduledFolderTypeScriptShadow.observer(
                enabled = true,
                candidate = { scheduledCandidateStarts++; error("Successor cannot start scheduled comparison") },
            )
            fun output(store: ScheduledFolderExportJournalStore) = ExportRepositoryImpl(destination.manager, MarkdownExporter(),
                JsonExporter(), CsvExporter(), ObsidianBasesExporter(), outputSettings, store,
                scheduledFolderTypeScriptShadowObserver = scheduledObserver)
            val day = LocalDate.of(2026, 3, 15)
            val store = ScheduledFolderExportJournalStore(directory)
            assertThat(output(store).beginDurableScheduledFolderOperation(OPERATION_ID, listOf(day), accepted,
                snapshotFile.readText(), false)).isEqualTo(com.healthmd.domain.repository.DurableScheduledFolderOperationStart.New)
            assertThat((store.load(OPERATION_ID) as ScheduledFolderJournalLoad.Found).journal.phase)
                .isEqualTo(ScheduledFolderJournalPhase.CAPTURING)
            val decoded = AndroidExportSettingsSnapshotCodec.decode(snapshotFile.readText())
            val restored = decoded.restoreOnto(ExportSettings()).copy(executionEnginePin = decoded.enginePin)
            val live = mockk<SettingsRepository>()
            coEvery { live.getSelectedHealthProviderId() } returns "whoop"
            val sdk = mockk<com.healthmd.data.health.HealthConnectManager>()
            every { sdk.isBeforeFirstUnlock() } returns false
            coEvery { sdk.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                firstArg<List<LocalDate>>().map { HealthData(it, activity = ActivityData(steps = 99)) }
            }
            val source = com.healthmd.data.health.HealthRepositoryImpl(com.healthmd.data.health.HealthProviderRegistry(
                com.healthmd.data.health.HealthConnectDataProvider(sdk)), live)
            val result = ExportOrchestrator(source, output(ScheduledFolderExportJournalStore(directory)))
                .exportDatesDurably(listOf(day), restored, OPERATION_ID, snapshotFile.readText(), requireExistingJournal = true)
            assertThat(result.isFullSuccess).isTrue()
            coVerify(exactly = 1) { sdk.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            val file = destination.manager.inspectDurableFile(FOLDER_URI, "health/$day.json") as FileExportManager.DurableFileInspection.Found
            assertThat(String(file.content, Charsets.UTF_8)).contains("morning_ends")
            assertThat(String(file.content, Charsets.UTF_8)).doesNotContain("providerCaptureAuthority")
            assertThat(snapshotFile.readText()).isEqualTo(AndroidExportSettingsSnapshotCodec.encodeCanonical(decoded))
            assertThat(scheduledCandidateStarts).isEqualTo(0)
        } finally { root.deleteRecursively() }
    }

    private fun assertHistoricalDetailJournal(journal: ScheduledFolderExportJournal, plan: ExportArtifactPlan,
        snapshot: String, pin: ExportEnginePin) {
        assertThat(journal.schema).isEqualTo(ScheduledFolderExportJournal.SCHEMA)
        assertThat(journal.version).isEqualTo(ScheduledFolderExportJournal.VERSION)
        assertThat(journal.operationId).isEqualTo(OPERATION_ID)
        assertThat(journal.folderUri).isEqualTo(FOLDER_URI)
        assertThat(journal.phase).isEqualTo(ScheduledFolderJournalPhase.READY)
        assertThat(journal.captureFailures).isEmpty()
        assertThat(journal.enginePinJson).isEqualTo(ExportEnginePinCodec.encodeCanonical(pin))
        assertThat(journal.settingsSnapshotSha256).isEqualTo(sha256Hex(snapshot.encodeToByteArray()))
        assertThat(journal.ownerDates).containsExactly("2026-10-24")
        assertThat(journal.planSha256).isEqualTo(scheduledFolderImmutablePlanSha256(journal))
        val artifacts = journal.days.single().artifacts
        assertThat(artifacts).hasSize(plan.items.size)
        artifacts.zip(plan.items).forEach { (stored, actual) ->
            assertThat(stored.artifactId).isEqualTo(actual.artifactId)
            assertThat(stored.relativePath).isEqualTo(actual.relativePath)
            assertThat(stored.mediaType).isEqualTo(actual.mediaType)
            assertThat(stored.writeMode).isEqualTo(actual.writeMode.name)
            assertThat(stored.byteCount.toULong()).isEqualTo(actual.byteCount)
            assertThat(stored.sha256).isEqualTo(actual.sha256)
            assertThat(Base64.getDecoder().decode(stored.contentBase64)).isEqualTo(actual.content)
        }
    }

    private fun copyHistoricalDetailJournal(directory: File, target: Path) {
        Files.createDirectories(target)
        directory.listFiles()?.filter { it.isFile }?.forEach {
            Files.copy(it.toPath(), target.resolve(it.name))
        }
    }
    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    private fun repository(
        manager: FileExportManager,
        settingsRepository: SettingsRepository,
        store: ScheduledFolderExportJournalStore,
        planner: LocalDailyAggregateExportPlanner,
    ): ExportRepositoryImpl = ExportRepositoryImpl(
        fileExportManager = manager,
        markdownExporter = MarkdownExporter(),
        jsonExporter = JsonExporter(),
        csvExporter = CsvExporter(),
        obsidianBasesExporter = ObsidianBasesExporter(),
        settingsRepository = settingsRepository,
        scheduledFolderJournalStore = store,
        dailyAggregatePlanner = planner,
    )

    private fun settingsRepository(folderUri: String = FOLDER_URI): SettingsRepository =
        mockk<SettingsRepository>().also { repository ->
            coEvery { repository.getExportFolderUri() } returns folderUri
        }

    private fun healthRepository(dates: List<LocalDate>): HealthRepository =
        mockk<HealthRepository>().also { repository ->
            every { repository.isBeforeFirstUnlock() } returns false
            coEvery { repository.resolveCaptureContext(any(), any()) } answers {
                AndroidCaptureContext(firstArg(), SleepDayAttribution.NIGHT_BEGINS)
            }
            coEvery { repository.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                firstArg<List<LocalDate>>().map { date ->
                    HealthData(date = date, activity = ActivityData(steps = 1_234))
                }
            }
        }

    private fun durableSettings(pin: com.healthmd.domain.exportengine.ExportEnginePin): ExportSettings =
        ExportSettings(
            exportFormat = ExportFormat.JSON,
            exportFormats = setOf(ExportFormat.JSON),
            writeMode = WriteMode.OVERWRITE,
            exportTarget = ExportTarget.DEVICE_FOLDER,
            scheduledExportTarget = ExportTarget.DEVICE_FOLDER,
            executionEnginePin = pin,
            executionEngineAuthorityIsFrozen = true,
        )

    private fun plannedDay(date: LocalDate): LocalDailyAggregatePlanningResult.Planned {
        val requestId = "request-${date.toString().replace("-", "")}"
        val sessionId = "session-${date.toString().replace("-", "")}"
        val path = "health/$date.json"
        val content = "{\"date\":\"$date\"}".encodeToByteArray()
        val hash = artifactSha256Hex(content)
        val item = ExportArtifactPlanItem(
            artifactId = artifactIdHex(
                requestId = requestId,
                sessionId = sessionId,
                profile = AndroidExportProfile.android_frozen_v4,
                relativePath = path,
                mediaType = "application/json",
                writeMode = ExportArtifactWriteMode.overwrite,
                contentSha256 = hash,
            ),
            relativePath = path,
            mediaType = "application/json",
            writeMode = ExportArtifactWriteMode.overwrite,
            content = content,
        )
        return LocalDailyAggregatePlanningResult.Planned(
            mode = ExportEngineMode.rust,
            plan = ExportArtifactPlan(
                schema = ExportArtifactPlan.SCHEMA,
                artifactPlanVersion = ExportArtifactPlan.VERSION,
                requestId = requestId,
                sessionId = sessionId,
                profile = AndroidExportProfile.android_frozen_v4,
                items = listOf(item),
            ),
            formats = listOf(ExportFormat.JSON),
        )
    }

    private fun temporaryDirectory(prefix: String): File =
        kotlin.io.path.createTempDirectory(prefix).toFile()

    internal class InMemoryDurableDestination(
        var failFirstWriteFor: String? = null,
        var failAfterCreateFor: String? = null,
        val events: MutableList<String> = mutableListOf(),
        private var loseRenameReplyAfterPublishFor: String? = null,
    ) {
        private data class Document(val id: String, var content: ByteArray)

        private val documents = linkedMapOf<String, Document>()
        private val successfulWrites = mutableMapOf<String, Int>()
        private val failedOnce = mutableSetOf<String>()
        private val failedAfterCreateOnce = mutableSetOf<String>()
        var onBind: (() -> Unit)? = null
        var onWrite: (() -> Unit)? = null
        var onInspect: ((folderUri: String, path: String) -> Unit)? = null
        var afterRename: ((path: String, id: String) -> Unit)? = null
        var lostRenameReplies = 0
            private set
        val manager: FileExportManager = mockk(relaxed = true)

        init {
            every { manager.bindDurableFile(any(), any(), any(), any(), any()) } answers {
                val path = secondArg<String>()
                onBind?.invoke()
                onBind = null
                events += "bind:$path"
                val expectedDocumentId = arg<String?>(3)
                val requireMissing = arg<Boolean>(4)
                val existing = documents[path]
                if (requireMissing && existing != null) return@answers null
                if (expectedDocumentId != null && existing?.id != expectedDocumentId) {
                    return@answers null
                }
                val document = existing ?: Document(
                    "document-${documents.size + 1}",
                    byteArrayOf(),
                ).also { documents[path] = it }
                val createFailure = failAfterCreateFor
                if (existing == null && createFailure != null &&
                    matchesConfiguredPath(path, createFailure) &&
                    failedAfterCreateOnce.add(createFailure)
                ) {
                    return@answers null
                }
                FileExportManager.DurableBoundFile(document.id)
            }
            every { manager.inspectDurableFile(any(), any()) } answers {
                val path = secondArg<String>()
                onInspect?.invoke(firstArg(), path)
                val document = documents[path]
                if (document == null) {
                    FileExportManager.DurableFileInspection.Missing
                } else {
                    FileExportManager.DurableFileInspection.Found(
                        documentId = document.id,
                        content = document.content.copyOf(),
                    )
                }
            }
            every { manager.overwriteDurableBoundFile(any(), any(), any(), any()) } answers {
                val path = secondArg<String>()
                events += "write:$path"
                onWrite?.invoke()
                onWrite = null
                val configuredFailure = failFirstWriteFor
                val matchesFailure = configuredFailure != null &&
                    matchesConfiguredPath(path, configuredFailure)
                if (matchesFailure && failedOnce.add(configuredFailure!!)) {
                    false
                } else {
                    val document = checkNotNull(documents[path])
                    if (document.id != thirdArg<String>()) return@answers false
                    document.content = arg<ByteArray>(3).copyOf()
                    successfulWrites[path] = successfulWrites.getOrDefault(path, 0) + 1
                    true
                }
            }
            every { manager.renameDurableBoundFile(any(), any(), any(), any()) } answers {
                val stagingPath = secondArg<String>()
                val finalPath = thirdArg<String>()
                val expectedId = arg<String>(3)
                events += "rename:$stagingPath->$finalPath"
                val document = documents[stagingPath] ?: return@answers null
                if (document.id != expectedId || documents.containsKey(finalPath)) {
                    return@answers null
                }
                documents.remove(stagingPath)
                documents[finalPath] = document
                successfulWrites.remove(stagingPath)?.let { count ->
                    successfulWrites[finalPath] = successfulWrites.getOrDefault(finalPath, 0) + count
                }
                if (finalPath == loseRenameReplyAfterPublishFor) {
                    loseRenameReplyAfterPublishFor = null
                    lostRenameReplies++
                    return@answers null
                }
                afterRename?.invoke(finalPath, document.id)
                FileExportManager.DurableBoundFile(document.id)
            }
        }

        // Read-only synthetic destination witness for the source-backed historical recovery case.
        fun content(path: String): ByteArray? = documents[path]?.content?.copyOf()

        fun documentId(path: String): String? = documents[path]?.id

        private fun matchesConfiguredPath(actual: String, configured: String): Boolean =
            actual == configured ||
                actual.substringBeforeLast('/', "") == configured.substringBeforeLast('/', "") &&
                actual.substringAfterLast('/').startsWith(
                    ".${configured.substringAfterLast('/')}.healthmd-",
                )

        fun successfulWriteCount(path: String): Int = successfulWrites.getOrDefault(path, 0)

        fun totalSuccessfulWrites(): Int = successfulWrites.values.sum()

        fun replaceContent(path: String, content: ByteArray) {
            checkNotNull(documents[path]).content = content.copyOf()
        }

        fun rename(from: String, to: String) {
            documents[to] = checkNotNull(documents.remove(from))
        }

        fun replaceIdentity(path: String) {
            val existing = checkNotNull(documents[path])
            documents[path] = Document("replacement-document", existing.content.copyOf())
        }
    }

    companion object {
        private const val FOLDER_URI = "content://exports/tree/root"
        private const val OPERATION_ID = "folder-operation-1"
    }
}
