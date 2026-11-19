package com.healthmd.data.storage

import android.app.Application
import android.content.Context
import android.os.UserManager
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.aggregate.AggregationResult
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.response.ReadRecordsResponse
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.test.core.app.ApplicationProvider
import androidx.work.ListenableWorker
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.workDataOf
import com.google.common.util.concurrent.Futures
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.data.scheduler.ProfileFolderAdoptionScope
import com.healthmd.data.scheduler.ScheduledExportCancellationCoordinator
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileExportWorker
import com.healthmd.data.scheduler.ScheduledProfileOccurrenceMath
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.DurableScheduledFolderOperationStart
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.FakeBillingRepository
import dagger.Lazy
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.time.Instant
import java.time.ZoneId
import java.util.Base64
import java.util.TimeZone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** WorkManager host, temporary DataStore/journal, SDK and destination seams. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35])
class ScheduledProfileHistoricalFolderWorkerTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun freshFrozenV4WorkerResumesItsOwnReadyJournal(): Unit = runBlocking {
        exercise(ComparisonCase.INCUMBENT)
    }

    @Test
    fun freshFrozenV4WorkerComparesPackagedCandidateBeforeNativeWrite(): Unit = runBlocking {
        exercise(ComparisonCase.FRESH)
    }

    @Test
    fun firstWorkerOverExistingCurrentPinCapturingNeverStartsCandidate(): Unit = runBlocking {
        exercise(ComparisonCase.EXISTING_CAPTURE)
    }

    @Test
    fun freshWorkerWithUnavailableRustOracleNeverStartsCandidate(): Unit = runBlocking {
        exercise(ComparisonCase.RUST_FAILURE)
    }

    private enum class ComparisonCase {
        INCUMBENT, FRESH, EXISTING_CAPTURE, RUST_FAILURE,
    }

    private suspend fun exercise(comparison: ComparisonCase) {
        val trial = System.getenv(if (comparison == ComparisonCase.INCUMBENT) {
            "HEALTHMD_FRESH_SCHEDULED_V4_TRIAL"
        } else {
            "HEALTHMD_SCHEDULED_V4_SHADOW_TRIAL"
        })
        assumeTrue("Explicit synthetic fresh scheduled v4 characterization", trial != null)
        require(requireNotNull(trial).matches(Regex("[a-z0-9][a-z0-9-]{0,63}")))
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        assertEquals("shadow", BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4)

        val libraryKey = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val previousLibrary = System.getProperty(libraryKey)
        val previousZone = TimeZone.getDefault()
        val context = ApplicationProvider.getApplicationContext<Context>()
        val preferencesFile = temporary.root.resolve("fresh-schedule.preferences_pb")
        var dataScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        fun openPreferences() = PreferenceDataStoreFactory.create(scope = dataScope) { preferencesFile }
        ScheduledExportCancellationCoordinator.resetForTests()
        try {
            System.setProperty(libraryKey, library.toString())
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            val root = TypeScriptDailyShadowTestSupport.root()
            val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
            val expected = TypeScriptDailyShadowTestSupport.run {
                sample.plan().getValue("items").jsonArray.map {
                    val item = it.jsonObject
                    item.string("relative_path") to Base64.getDecoder().decode(item.string("content_base64"))
                }
            }
            val date = sample.data().date
            val csvPath = expected.last().first
            assertEquals("health/2026-03-15.csv", csvPath)
            val zone = ZoneId.of("UTC")
            val fire = Instant.parse("2026-03-16T08:00:00Z").toEpochMilli()
            val sourceSettings = sample.settings().copy(
                dataTypes = DataTypeSelection().deselectAll().copy(activity = true),
                executionSleepCaptureContext = null,
                executionSleepCaptureAuthorityIsFrozen = false,
            )
            assertEquals(CompatibilitySchemaProfile.IOS_V4_FROZEN,
                sourceSettings.formatCustomization.compatibilitySchemaProfile)
            var liveSettings = sourceSettings
            var folder = LIVE_FOLDER
            var attribution = SleepDayAttribution.NIGHT_BEGINS
            val settings = mockk<SettingsRepository>()
            coEvery { settings.getExportSettings() } coAnswers { liveSettings }
            coEvery { settings.getExportFolderUri() } coAnswers { folder }
            coEvery { settings.saveExportFolderUri(any()) } coAnswers { folder = firstArg() }
            coEvery { settings.getSleepDayAttribution() } coAnswers { attribution }
            coEvery { settings.getSelectedHealthProviderId() } returns "health_connect"

            val factory = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settings)
            val snapshotJson = factory.captureFromCurrent(sourceSettings, ExportTarget.DEVICE_FOLDER)
            val snapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(snapshotJson)
            assertEquals(snapshotJson, AndroidExportSettingsSnapshotCodec.encodeCanonical(snapshot))
            val pin = requireNotNull(snapshot.enginePin)
            val core = HealthMdCoreService()
            val profile = AndroidExportProfile.android_frozen_v4
            val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
            assertEquals(ExportEnginePin.create(ExportEngineMode.shadow, profile, zone.id,
                core.checkReadiness(), registry), pin)
            assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS),
                snapshot.sleepCaptureContext)

            val preferences = openPreferences()
            val profiles = ExportProfileRepository(preferences, context)
            val saved = profiles.add("Synthetic scheduled steps", snapshotJson, ExportTarget.DEVICE_FOLDER,
                folderUri = PROFILE_FOLDER, folderDisplayName = "Synthetic schedule folder")
            val entries = ScheduledProfileEntryStore(preferences, context)
            // An allowed long custom cadence keeps the fixture boundary due without replacing
            // System.currentTimeMillis, fabricating a pending row, or moving the fixture date.
            val entry = ScheduledProfileEntry(profileId = saved.id, isEnabled = true,
                anchorEpochDay = date.plusDays(1).toEpochDay(), zoneId = zone.id,
                cadenceUnit = ScheduledProfileCadenceUnit.MONTH, cadenceValue = 365)
            val due = requireNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(entry, System.currentTimeMillis()))
            assertEquals(fire, due.fireAtMillis)
            assertEquals(listOf(date), due.exportDates)
            assertNull(due.pendingExport)
            assertTrue(entries.upsert(entry))
            assertEquals(entry, entries.entry(saved.id))
            val operationId = "profile-folder-${saved.id}-$fire"
            val directory = temporary.newFolder("journal")
            val store = ScheduledFolderExportJournalStore(directory)
            assertEquals(ScheduledFolderJournalLoad.Missing, store.load(operationId))
            val destination = ScheduledFolderExportDurabilityTest.InMemoryDurableDestination(failFirstWriteFor = csvPath)

            var capturing: ScheduledFolderExportJournal? = null
            val permissions = mockk<PermissionController>()
            coEvery { permissions.getGrantedPermissions() } returns
                setOf(HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND)
            val features = mockk<HealthConnectFeatures>()
            every { features.getFeatureStatus(any()) } answers {
                if (firstArg<Int>() == HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND) {
                    HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
                } else {
                    HealthConnectFeatures.FEATURE_STATUS_UNAVAILABLE
                }
            }
            val aggregates = mockk<AggregationResult>()
            every { aggregates[StepsRecord.COUNT_TOTAL] } returns 1_234L
            val client = mockk<HealthConnectClient>()
            every { client.permissionController } returns permissions
            every { client.features } returns features
            coEvery { client.aggregate(any()) } coAnswers {
                val request = firstArg<AggregateRequest>()
                assertEquals(setOf(StepsRecord.COUNT_TOTAL), requestField(request, "metrics"))
                val range = requestField(request, "timeRangeFilter") as TimeRangeFilter
                assertEquals(date.atStartOfDay(zone).toInstant(), range.startTime)
                assertEquals(date.plusDays(1).atStartOfDay(zone).toInstant(), range.endTime)
                val header = journal(store, operationId)
                assertEquals(ScheduledFolderJournalPhase.CAPTURING, header.phase)
                assertEquals(ExportEnginePinCodec.encodeCanonical(pin), header.enginePinJson)
                assertEquals(sha256Hex(snapshotJson.encodeToByteArray()), header.settingsSnapshotSha256)
                assertEquals(PROFILE_FOLDER, header.folderUri)
                assertEquals(listOf(date.toString()), header.ownerDates)
                assertTrue(header.days.isEmpty() && header.captureFailures.isEmpty())
                assertNull(header.planSha256)
                assertEquals(0, destination.totalSuccessfulWrites())
                assertNull(capturing)
                capturing = header
                aggregates
            }
            coEvery { client.aggregateGroupByPeriod(any<AggregateGroupByPeriodRequest>()) } returns emptyList()
            coEvery { client.readRecords(any<ReadRecordsRequest<ExerciseSessionRecord>>()) } returns
                ReadRecordsResponse(emptyList(), null)
            val sdkContext = mockk<Context>()
            val userManager = mockk<UserManager>()
            every { sdkContext.getSystemService(Context.USER_SERVICE) } returns userManager
            every { userManager.isUserUnlocked } returns true
            val health = HealthRepositoryImpl(
                HealthProviderRegistry(HealthConnectDataProvider(HealthConnectManager(sdkContext, client))), settings)

            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
                zoneIdProvider = { error("Scheduled export must use the accepted clock") })
            var nativePlan: ExportArtifactPlan? = null
            var rustPlan: ExportArtifactPlan? = null
            var candidatePlan: ExportArtifactPlan? = null
            var candidateCalls = 0
            var registryReads = 0
            val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val attempts = mutableListOf<JsonObject>()
            val scheduledEvidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val scheduledObserver = QualifiedScheduledFolderTypeScriptShadow.observer(
                enabled = comparison != ComparisonCase.INCUMBENT,
                candidate = { acceptedPin ->
                    candidateCalls++
                    assertEquals(ComparisonCase.FRESH, comparison)
                    assertEquals(pin, acceptedPin)
                    NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                        },
                        hostFactory = {
                            val host = TypeScriptDailyShadowProcessHost(root).also(hosts::add)
                            object : TypeScriptDailyShadowHostClient by host {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    attempts += buildJsonObject {
                                        put("control_utf8", controlJSON)
                                        put("chunk_base64", chunkBase64)
                                    }
                                    return host.execute(controlJSON, chunkBase64)
                                }
                            }
                        },
                    ).let { candidate ->
                        DailyAggregateTypeScriptCandidatePlanner { request ->
                            assertNull(request.suppliedPin)
                            assertEquals(profile.publicProfileId, request.captureContext?.exportProfileID)
                            assertEquals(sample.ids(), request.ids)
                            assertEquals(0, destination.totalSuccessfulWrites())
                            assertTrue(destination.events.isEmpty())
                            assertEquals(checkNotNull(capturing), journal(store, operationId))
                            assertNotNull(nativePlan)
                            assertNotNull(rustPlan)
                            candidate.plan(request).also { candidatePlan = it }
                        }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(scheduledEvidence::add),
            )
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertNull(nativePlan)
                    assertEquals(sample.text("capture_utf8"), Json.encodeToString(HealthData.serializer(), request.data))
                    assertEquals(pin, request.suppliedPin)
                    native.plan(request).also { nativePlan = it }
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    assertNull(rustPlan)
                    if (comparison == ComparisonCase.RUST_FAILURE) {
                        error("Synthetic Rust comparison failure")
                    }
                    rust.plan(request).also {
                        assertEquals(pin, it.pin)
                        rustPlan = it.plan
                    }
                },
                idSource = DailyAggregateExportIdSource { sample.ids() },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                typeScriptShadowObserver = ComparingTypeScriptDailyShadowObserver(
                    candidate = DailyAggregateTypeScriptCandidatePlanner { error("Scheduled pin cannot use TypeScript") },
                    evidenceSink = TypeScriptDailyShadowEvidenceSink(evidence::add),
                ),
                scheduledFolderTypeScriptShadowObserver = scheduledObserver,
            )
            val history = mutableListOf<ExportHistoryEntry>()
            val historyRepository = mockk<ExportHistoryRepository>()
            coEvery { historyRepository.insertEntry(capture(history)) } returns Unit
            val scheduler = mockk<ScheduledProfileScheduler>(relaxed = true)
            fun repository(journalStore: ScheduledFolderExportJournalStore, daily: LocalDailyAggregateExportPlanner) =
                ExportRepositoryImpl(destination.manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
                    ObsidianBasesExporter(), settings, journalStore, dailyAggregatePlanner = daily)
            fun worker(
                profileStore: ExportProfileRepository,
                entryStore: ScheduledProfileEntryStore,
                source: HealthRepository,
                output: ExportRepositoryImpl,
                attempt: Int,
            ): ScheduledProfileExportWorker {
                val workerFactory = object : WorkerFactory() {
                    override fun createWorker(
                        appContext: Context,
                        workerClassName: String,
                        workerParameters: WorkerParameters,
                    ) = ScheduledProfileExportWorker(
                        appContext, workerParameters, settings, source, output, historyRepository,
                        apiEndpointExportRunner = mockk(),
                        agentDataGatewayExportRunner = mockk(),
                        rawSnapshotExportRunner = mockk(),
                        profileRepository = profileStore,
                        entryStore = entryStore,
                        snapshotFactory = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settings),
                        folderAdoption = ProfileFolderAdoptionScope(settings, profileStore),
                        profileScheduler = Lazy { scheduler },
                        googleDriveExportOrchestrator = mockk(),
                        entitlementRepository = FakeBillingRepository(initialUnlocked = true),
                        distributionPolicy = DistributionPolicy.play(),
                        receiverCredentials = mockk(),
                    )
                }
                return TestListenableWorkerBuilder<ScheduledProfileExportWorker>(context)
                    .setWorkerFactory(workerFactory)
                    .setForegroundUpdater { _, _, _ -> Futures.immediateFuture(null) }
                    .setRunAttemptCount(attempt)
                    .setInputData(workDataOf(ScheduledProfileExportWorker.INPUT_PROFILE_ID to saved.id))
                    .build()
            }

            if (comparison == ComparisonCase.EXISTING_CAPTURE) {
                val admitted = requireNotNull(factory.restoreForRun(saved, liveSettings, lookbackDays = 1))
                val previousStore = ScheduledFolderExportJournalStore(directory)
                val previousOwner = repository(previousStore,
                    LocalDailyAggregateExportPlanner { _, _ -> error("CAPTURING admission must not render") })
                val started = ProfileFolderAdoptionScope(settings, profiles).withProfileFolder(saved) {
                    previousOwner.beginDurableScheduledFolderOperation(
                        operationId, listOf(date), admitted, snapshotJson, requireExistingJournal = false,
                    )
                }
                assertEquals(DurableScheduledFolderOperationStart.New, started)
                val header = journal(previousStore, operationId)
                assertEquals(ExportEnginePinCodec.encodeCanonical(pin), header.enginePinJson)
                assertEquals(PROFILE_FOLDER, header.folderUri)
                assertEquals(LIVE_FOLDER, folder)
                assertEquals(ScheduledFolderJournalPhase.CAPTURING, header.phase)
            }
            assertEquals(ListenableWorker.Result.retry(),
                worker(profiles, entries, health, repository(store, planner), 0).doWork())
            assertEquals(LIVE_FOLDER, folder)
            assertNotNull(capturing)
            TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), checkNotNull(nativePlan))
            if (comparison == ComparisonCase.RUST_FAILURE) {
                assertNull(rustPlan)
                assertTrue(diagnostics.single() is ShadowRustFailureDiagnostic)
            } else {
                TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), checkNotNull(rustPlan))
                assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertTrue(evidence.single() is TypeScriptDailyShadowEvidence.Skipped)
            val expectedCandidates = if (comparison == ComparisonCase.FRESH) 1 else 0
            assertEquals(expectedCandidates, candidateCalls)
            assertEquals(expectedCandidates, registryReads)
            assertEquals(expectedCandidates, hosts.size)
            if (comparison == ComparisonCase.FRESH) {
                TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), checkNotNull(candidatePlan))
                val compared = scheduledEvidence.single() as TypeScriptDailyShadowEvidence.Compared
                assertTrue(compared.comparison.matches)
                val host = hosts.single()
                assertEquals(1, host.closeCalls)
                assertEquals(0, host.cancelCalls)
                assertFalse(host.isProcessAlive)
                assertExactCandidateFrames(sample, host)
            } else {
                assertTrue(scheduledEvidence.isEmpty() && attempts.isEmpty())
            }

            val partial = journal(store, operationId)
            val pendingEntry = checkNotNull(entries.entry(saved.id))
            val residual = pendingEntry.pendingExports.single()
            assertEquals(fire, pendingEntry.lastSuccessEpochMillis)
            assertEquals(listOf(date), residual.ownerDates)
            assertEquals(operationId, residual.durableOperationId)
            assertEquals(snapshotJson, residual.settingsSnapshotJson)
            assertEquals(PROFILE_FOLDER, residual.folderUri)
            assertEquals(ExportFailureReason.FILE_WRITE_ERROR, history.single().failureReason)
            val acknowledgements = List(3) { ScheduledFolderArtifactState.ACKNOWLEDGED }
            assertJournal(partial, checkNotNull(capturing), checkNotNull(nativePlan),
                acknowledgements + ScheduledFolderArtifactState.STAGING_BOUND)
            expected.dropLast(1).forEach { (path, bytes) ->
                assertArrayEquals(bytes, destination.content(path))
                assertEquals(1, destination.successfulWriteCount(path))
            }
            assertNull(destination.content(csvPath))

            // Persist a different profile version and then reopen the same private DataStore.
            liveSettings = sourceSettings.copy(exportFormats = setOf(ExportFormat.MARKDOWN), includeMetadata = false)
            val editedSnapshot = factory.captureFromCurrent(liveSettings, ExportTarget.DEVICE_FOLDER)
            assertNotEquals(snapshotJson, editedSnapshot)
            assertTrue(profiles.updateProfile(saved.id, settingsSnapshotJson = editedSnapshot))
            attribution = SleepDayAttribution.MORNING_ENDS
            TimeZone.setDefault(TimeZone.getTimeZone("Pacific/Chatham"))
            dataScope.coroutineContext.job.cancelAndJoin()
            dataScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val reopened = openPreferences()
            val reopenedProfiles = ExportProfileRepository(reopened, context)
            val reopenedEntries = ScheduledProfileEntryStore(reopened, context)
            assertEquals(editedSnapshot, reopenedProfiles.profileById(saved.id)?.settingsSnapshotJson)
            assertEquals(pendingEntry, reopenedEntries.entry(saved.id))

            val reopenedStore = ScheduledFolderExportJournalStore(directory)
            val noRender = LocalDailyAggregateExportPlanner { _, _ -> error("READY retry attempted rendering") }
            val noHealth = mockk<HealthRepository>()
            assertEquals(ListenableWorker.Result.success(),
                worker(reopenedProfiles, reopenedEntries, noHealth, repository(reopenedStore, noRender), 1).doWork())
            assertEquals(LIVE_FOLDER, folder)
            val completed = journal(reopenedStore, operationId)
            assertJournal(completed, checkNotNull(capturing), checkNotNull(nativePlan),
                acknowledgements + ScheduledFolderArtifactState.ACKNOWLEDGED)
            assertEquals(partial.planSha256, completed.planSha256)
            expected.forEach { (path, bytes) ->
                assertArrayEquals(bytes, destination.content(path))
                assertEquals(1, destination.successfulWriteCount(path))
            }
            assertEquals(entry.copy(lastSuccessEpochMillis = fire), reopenedEntries.entry(saved.id))
            assertEquals(listOf(operationId, operationId).map { "profile-$it" }, history.map { it.reconciliationKey })
            assertEquals(listOf(0, 1), history.map { it.successCount })
            assertEquals(listOf(date, date), history.map { it.dateRangeStart })
            assertEquals(listOf("Synthetic schedule folder", "Synthetic schedule folder"), history.map { it.targetLabel })
            assertEquals(4, history.last().fileCount)
            assertNull(history.last().failureReason)
            coVerify(exactly = 1) { client.aggregate(any()) }
            coVerify(exactly = 1) { permissions.getGrantedPermissions() }
            coVerify(exactly = 0) { noHealth.hasBackgroundReadPermission() }
            coVerify(exactly = 2) { scheduler.reconcile() }
            assertEquals(expectedCandidates, candidateCalls)
            assertEquals(expectedCandidates, registryReads)
            assertEquals(expectedCandidates, hosts.size)
            assertEquals(expectedCandidates, scheduledEvidence.size)

            val lane = if (comparison == ComparisonCase.INCUMBENT) {
                "android-v4-scheduled-fresh-next"
            } else {
                "android-v4-scheduled-fresh-shadow-next"
            }
            val base = root.resolve(".pi/rn-migration/M2/$lane/raw-runs")
            Files.createDirectories(base)
            val output = Files.createDirectory(base.resolve(trial))
            Files.write(output.resolve("settings-snapshot.json"), snapshotJson.encodeToByteArray())
            Files.write(output.resolve("edited-settings-snapshot.json"), editedSnapshot.encodeToByteArray())
            val json = Json { encodeDefaults = true; explicitNulls = true }
            val stages = listOf("capturing" to checkNotNull(capturing), "partial" to partial, "completed" to completed)
            stages.forEach { (name, value) ->
                Files.write(output.resolve("$name.json"),
                    json.encodeToString(ScheduledFolderExportJournal.serializer(), value).encodeToByteArray())
            }
            val diskJournal = requireNotNull(directory.listFiles { file -> file.extension == "json" }).single()
            diskJournal.copyTo(output.resolve("committed-on-disk.json").toFile())
            if (comparison != ComparisonCase.INCUMBENT) {
                Files.write(output.resolve("candidate-transport.json"),
                    JsonArray(attempts).toString().encodeToByteArray())
                val result = buildJsonObject {
                    put("case", comparison.name)
                    put("candidate_calls", candidateCalls)
                    put("registry_reads", registryReads)
                    put("hosts", hosts.size)
                    put("closed_hosts", hosts.count { it.closeCalls == 1 && !it.isProcessAlive })
                    put("exact_matches", scheduledEvidence.count {
                        it is TypeScriptDailyShadowEvidence.Compared && it.comparison.matches
                    })
                }
                Files.write(output.resolve("candidate-evidence.json"), result.toString().encodeToByteArray())
            }
        } finally {
            dataScope.coroutineContext.job.cancelAndJoin()
            TimeZone.setDefault(previousZone)
            if (previousLibrary == null) System.clearProperty(libraryKey) else System.setProperty(libraryKey, previousLibrary)
            ScheduledExportCancellationCoordinator.resetForTests()
        }
    }

    private fun assertExactCandidateFrames(sample: TypeScriptDailyShadowCapturedCase, host: TypeScriptDailyShadowProcessHost) {
        val inputs = listOf("semantic_configuration" to sample.text("semantic_configuration_utf8")) +
            sample.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
            listOf("render_configuration" to sample.text("render_configuration_utf8")) +
            sample.texts("render_batches_utf8").map { "render_batch" to it }
        assertEquals(inputs.size, host.uploads.size)
        inputs.zip(host.uploads).forEach { (expected, actual) ->
            assertEquals(expected.first, actual.first)
            assertArrayEquals(expected.second.encodeToByteArray(), actual.second)
        }
        val result = ByteArrayOutputStream()
        host.semanticReads.forEach { (offset, bytes) ->
            assertEquals(result.size(), offset)
            result.write(bytes)
        }
        assertArrayEquals(sample.text("semantic_result_utf8").encodeToByteArray(), result.toByteArray())
    }

    private fun requestField(request: AggregateRequest, name: String): Any =
        AggregateRequest::class.java.getDeclaredField(name).let {
            it.isAccessible = true
            requireNotNull(it.get(request))
        }

    private suspend fun journal(store: ScheduledFolderExportJournalStore, id: String) =
        (store.load(id) as ScheduledFolderJournalLoad.Found).journal

    private fun assertJournal(
        journal: ScheduledFolderExportJournal,
        capturing: ScheduledFolderExportJournal,
        plan: ExportArtifactPlan,
        states: List<ScheduledFolderArtifactState>,
    ) {
        assertEquals(ScheduledFolderJournalPhase.READY, journal.phase)
        assertEquals(capturing, journal.copy(phase = ScheduledFolderJournalPhase.CAPTURING,
            days = emptyList(), planSha256 = null))
        assertEquals(scheduledFolderImmutablePlanSha256(journal), journal.planSha256)
        val artifacts = journal.days.single().artifacts
        assertEquals(states, artifacts.map { it.state })
        assertEquals(plan.items.size, artifacts.size)
        plan.items.zip(artifacts).forEach { (expected, saved) ->
            assertEquals(expected.artifactId, saved.artifactId)
            assertEquals(expected.relativePath, saved.relativePath)
            assertEquals(expected.mediaType, saved.mediaType)
            assertEquals(expected.writeMode.name, saved.writeMode)
            assertEquals(expected.byteCount, saved.byteCount.toULong())
            assertEquals(expected.sha256, saved.sha256)
            assertArrayEquals(expected.content, Base64.getDecoder().decode(saved.contentBase64))
        }
    }

    private companion object {
        const val PROFILE_FOLDER = "content://synthetic/fresh-schedule"
        const val LIVE_FOLDER = "content://synthetic/live-folder"
    }
}
