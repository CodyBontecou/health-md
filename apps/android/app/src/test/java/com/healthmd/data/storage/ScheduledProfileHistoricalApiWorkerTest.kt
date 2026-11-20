package com.healthmd.data.storage

import android.app.Application
import android.content.Context
import android.os.UserManager
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.work.ListenableWorker
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.workDataOf
import com.google.common.util.concurrent.Futures
import com.healthmd.data.history.ExportHistoryDatabase
import com.healthmd.data.history.ExportHistoryRepositoryImpl
import com.healthmd.data.scheduler.*
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.di.AppModule
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.export.FakeBillingRepository
import dagger.Lazy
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
import com.healthmd.core.HealthMdCoreSemanticSession
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.*
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coVerify
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.spyk
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Actual SDK adapter and native/JNI planners over mocked SDK callbacks and an in-memory uploader. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35])
class ScheduledProfileHistoricalApiWorkerTest {
    @Test fun scheduledApiWorkerPersistsResidualAndReconcilesRoomHistoryAfterColdRetry(): Unit = runBlocking {
        exercise(ShadowCase.INCUMBENT)
    }

    @Test fun freshCreatedScheduledApiComparesBeforePostAndNeverOnColdReopen(): Unit = runBlocking {
        exercise(ShadowCase.CREATED)
    }

    @Test fun nonFirstWorkerRetainsBothNativeBodiesWithoutScheduledCandidate(): Unit = runBlocking {
        exercise(ShadowCase.NON_FIRST)
    }

    @Test fun equivalentJournalInstalledDuringPreparationNeverStartsScheduledCandidate(): Unit = runBlocking {
        exercise(ShadowCase.ALREADY_PRESENT)
    }

    @Test fun rustPlannerFailureAfterActualRenderKeepsNativeBodiesWithoutScheduledCandidate(): Unit = runBlocking {
        exercise(ShadowCase.RUST_FAILURE)
    }

    @Test fun openedScheduledHostFailurePreservesCreatedJournalAndNativeRetry(): Unit = runBlocking {
        exercise(ShadowCase.HOST_FAILURE)
    }

    @Test fun cooperativeCancelAfterCreatedKeepsSameDurableIdAndColdReplaysBothBodies(): Unit = runBlocking {
        exercise(ShadowCase.COOPERATIVE_CANCEL)
    }

    @Test fun retainedRegistryScheduledApiReplaysNativeBytesWithoutTypeScript(): Unit = runBlocking {
        exercise(ShadowCase.RETAINED_REGISTRY)
    }

    private enum class ShadowCase { INCUMBENT, CREATED, NON_FIRST, ALREADY_PRESENT, RUST_FAILURE, HOST_FAILURE, COOPERATIVE_CANCEL, RETAINED_REGISTRY }
    private class InjectedOpenedHostFailure : IllegalStateException("fixed opened scheduled host failure")
    private class InjectedCompletedRustFailure : IllegalStateException("fixed failure after completed native Rust render")

    private suspend fun exercise(shadowCase: ShadowCase) {
        val observing = shadowCase != ShadowCase.INCUMBENT
        val cooperativeCancel = shadowCase == ShadowCase.COOPERATIVE_CANCEL
        val enteredOpenedHost = CompletableDeferred<Unit>()
        var openedResponseSeen = false
        var injectedOpenedFailure = false
        var cooperativeWorkerReturned = false
        assumeTrue("Explicit synthetic scheduled API qualification only",
            System.getenv(if (observing) "HEALTHMD_CHARACTERIZE_SCHEDULED_API_CREATED_SHADOW"
                else "HEALTHMD_CHARACTERIZE_SCHEDULED_API_FILE_WORKER") == "1")
        val parent = Path.of(requireNotNull(System.getenv(if (observing) "HEALTHMD_SCHEDULED_API_CREATED_SHADOW_OUTPUT"
            else "HEALTHMD_SCHEDULED_API_FILE_WORKER_OUTPUT")))
        val output = if (observing) Files.createDirectory(parent.resolve(shadowCase.name.lowercase())) else parent
        require(Files.isDirectory(output) && Files.list(output).use { !it.findAny().isPresent })
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        val property = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val oldLibrary = System.getProperty(property)
        val oldZone = TimeZone.getDefault()
        val zone = ZoneId.of("UTC")
        val first = LocalDate.of(2026, 7, 27)
        val dates = (0L until 8L).map(first::plusDays)
        val steps = dates.mapIndexed { index, day -> day to (index + 1) * 11L }.toMap()
        val exportedAt = Instant.parse("2026-08-04T12:00:00Z")
        val ids = APIExportIds("migration-api-eight-day-request", "migration-api-eight-day-session")
        val endpoint = "https://synthetic.invalid/manual-eight-day"
        val settings = ExportSettings(exportTarget = ExportTarget.API_ENDPOINT, apiEndpointUrl = endpoint,
            dataTypes = DataTypeSelection().deselectAll().copy(activity = true), includeMetadata = true,
            groupByCategory = true, includeGranularData = false)
        val sdkDates = mutableListOf<LocalDate>()
        val exerciseDates = mutableListOf<LocalDate>()
        val requests = mutableListOf<FrozenAPIExportRequest>()
        val payloads = mutableListOf<ByteArray>()
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val boundaryFailures = mutableListOf<Throwable>()
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        var nativePlan: ExportArtifactPlan? = null
        var filteredRustPlan: ExportArtifactPlan? = null
        var fullRustPlan: ExportArtifactPlan? = null
        var configurationReads = 0
        var providerReads = 0
        var attributionReads = 0
        var clockReads = 0
        var zoneReads = 0
        var idReads = 0
        var candidateCreations = 0
        var scheduledCandidates = 0
        var scheduledRegistryReads = 0
        var scheduledHosts = 0
        var scheduledPlan: ExportArtifactPlan? = null
        var scheduledHost: TypeScriptDailyShadowProcessHost? = null
        val scheduledEvidence = mutableListOf<TypeScriptApiShadowEvidence>()
        val frames = mutableListOf<JsonObject>()
        var frameOrdinal = 0
        var duplicateInstalled = false
        var resumeCaptureCalls = 0
        var resumeNativeCalls = 0
        var resumeRustCalls = 0
        var resumeClockCalls = 0
        var resumeIdCalls = 0
        var resumePolicyCalls = 0
        var resumeObserverCalls = 0
        val resumedPayloads = mutableListOf<ByteArray>()
        var operationId = ""
        val context = ApplicationProvider.getApplicationContext<Context>()
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        val preferencesFile = output.resolve("schedule.preferences_pb").toFile()
        var dataScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        fun openPreferences() = PreferenceDataStoreFactory.create(scope = dataScope) { preferencesFile }
        val historyPath = output.resolve("history.sqlite").toString()
        fun openHistory() = Room.databaseBuilder(context, ExportHistoryDatabase::class.java, historyPath)
            .allowMainThreadQueries().build()
        var room: ExportHistoryDatabase? = null
        var liveSettings = settings
        var liveAttribution = SleepDayAttribution.NIGHT_BEGINS
        ScheduledExportCancellationCoordinator.resetForTests()
        val privateRoot = output.resolve("private-no-backup").toFile()
        val journalContext = mockk<Context> { every { noBackupFilesDir } returns privateRoot }
        val store = FileAPIExportOperationStore(journalContext)
        fun journalJson(value: DurableAPIExportOperation): JsonObject = buildJsonObject {
            put("operation_id", value.operationId); put("destination_fingerprint", value.destinationFingerprint)
            put("mode", value.mode.name); put("engine_pin_json", value.enginePinJson)
            put("settings_snapshot_json", value.settingsSnapshotJson); put("acknowledged_batch_count", value.acknowledgedBatchCount)
            put("requested_dates", dateArray(value.requestedDates)); put("record_dates", dateArray(value.recordDates.sorted()))
            put("capture_failures", JsonArray(value.captureFailures.map { JsonPrimitive(it.reason.name) }))
            put("batches", JsonArray(value.batches.map { batch -> buildJsonObject {
                put("index", batch.index); put("relative_path", batch.relativePath); put("owner_dates", dateArray(batch.ownerDates))
                put("byte_count", batch.byteCount); put("sha256", batch.sha256)
                put("content_base64", Base64.getEncoder().encodeToString(batch.bytes))
            } }))
        }
        val fixtureBytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-manual-api-eight-day-native-capture-v1.json"))
        assertEquals(46371, fixtureBytes.size)
        assertEquals("f0f2dea27360dce566ecdd2fe90e0f67579deafec922a39eaf6eb6d6f080f6c2", sha256Hex(fixtureBytes))
        val fixture = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixtureBytes)).jsonObject.getValue("case").jsonObject
        var semanticBatches = 0
        fun bytes(name: String, content: ByteArray) { Files.write(output.resolve(name), content, CREATE_NEW) }
        fun json(name: String, content: JsonElement) = bytes(name, content.toString().encodeToByteArray())
        fun observe() = json("observation.json", buildJsonObject {
            put("sdk_dates", dateArray(sdkDates)); put("exercise_dates", dateArray(exerciseDates))
            put("configuration_reads", configurationReads); put("provider_reads", providerReads)
            put("attribution_reads", attributionReads); put("clock_reads", clockReads); put("zone_reads", zoneReads)
            put("id_reads", idReads); put("candidate_creations", candidateCreations); put("candidate_evidence", evidence.size)
            put("request_count", requests.size); put("upload_count", payloads.size); put("semantic_batch_count", semanticBatches)
            put("resume_capture_calls", resumeCaptureCalls); put("resume_native_calls", resumeNativeCalls)
            put("resume_rust_calls", resumeRustCalls); put("resume_clock_calls", resumeClockCalls)
            put("resume_id_calls", resumeIdCalls); put("resume_policy_calls", resumePolicyCalls)
            put("resume_observer_calls", resumeObserverCalls); put("resume_uploads", resumedPayloads.size)
        })
        json("source-inputs.json", buildJsonObject {
            put("sdk_dates", dateArray(dates)); put("step_counts", JsonArray(steps.values.map(::JsonPrimitive)))
            put("clock_zone", zone.id); put("exported_at", exportedAt.toString())
            put("request_id", ids.requestId); put("session_id", ids.sessionId)
            put("max_days_per_batch", FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS)
            put("max_encoded_bytes_decimal", FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES.toString())
            put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings.copy(apiEndpointUrl = "")))
        })
        try {
            System.setProperty(property, library.toString())
            TimeZone.setDefault(TimeZone.getTimeZone(zone))
            val policy = ProfileScopedAPIExportEnginePolicyResolver()
            assertEquals(ExportEngineMode.shadow, policy.resolve().mode)
            val settingsStore = mockk<SettingsRepository>()
            coEvery { settingsStore.getSelectedHealthProviderId() } coAnswers { providerReads++; "health_connect" }
            coEvery { settingsStore.getSleepDayAttribution() } coAnswers { attributionReads++; liveAttribution }
            coEvery { settingsStore.getExportSettings() } coAnswers { liveSettings }
            val snapshotFactory = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settingsStore)
            val currentSnapshotJson = snapshotFactory.captureFromCurrent(settings, ExportTarget.API_ENDPOINT)
            val snapshotJson = if (shadowCase == ShadowCase.RETAINED_REGISTRY) {
                // Newly persisted retained authority, NOT a fabricated old-install snapshot.
                val current = AndroidExportSettingsSnapshotCodec.decodeScheduled(currentSnapshotJson)
                val originalPin = checkNotNull(current.enginePin)
                val retainedPin = originalPin.copy(
                    registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256,
                    renderProfileRevision = 1u,
                )
                bytes("current-accepted-engine-pin.json", ExportEnginePinCodec.encodeCanonical(originalPin).encodeToByteArray())
                AndroidExportSettingsSnapshotCodec.encodeCanonical(current.copy(enginePin = retainedPin))
            } else currentSnapshotJson
            val decodedSnapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(snapshotJson)
            assertEquals(snapshotJson, AndroidExportSettingsSnapshotCodec.encodeCanonical(decodedSnapshot))
            val pin = checkNotNull(decodedSnapshot.enginePin)
            assertEquals(ExportEngineMode.shadow, pin.engine)
            assertEquals(AndroidExportProfile.android_frozen_v4, pin.profile)
            assertEquals("UTC", pin.ianaTimeZone)
            assertTrue(ExportEnginePinCodec.isStructurallyValid(pin))
            val pinJson = ExportEnginePinCodec.encodeCanonical(pin)
            val preferences = openPreferences()
            val profiles = ExportProfileRepository(preferences, context)
            val profile = profiles.add("Synthetic scheduled API", snapshotJson, ExportTarget.API_ENDPOINT, apiEndpointUrl = endpoint)
            assertNull(ReceiverCoverageRuntime.configuration(context, profile.id))
            val entries = ScheduledProfileEntryStore(preferences, context)
            val anchor = LocalDate.of(2026, 8, 4)
            val entry = ScheduledProfileEntry(profileId = profile.id, isEnabled = true,
                anchorEpochDay = anchor.toEpochDay(), zoneId = zone.id, hour = 8, minute = 0,
                cadenceUnit = ScheduledProfileCadenceUnit.MONTH, cadenceValue = 365, lookbackDays = 8)
            val due = checkNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(entry, System.currentTimeMillis()))
            val fire = anchor.atTime(8, 0).atZone(zone).toInstant().toEpochMilli()
            assertEquals(fire, due.fireAtMillis); assertEquals(dates, due.exportDates); assertNull(due.pendingExport)
            assertTrue(entries.upsert(entry))
            operationId = "profile-api-${profile.id}-$fire"
            val acceptedSettings = checkNotNull(snapshotFactory.restoreForRun(profile, settings, lookbackDays = 8))
            assertEquals(pin, acceptedSettings.executionEnginePin)
            assertTrue(acceptedSettings.executionEngineAuthorityIsFrozen)
            bytes("accepted-settings-snapshot.json", snapshotJson.encodeToByteArray())
            bytes("accepted-engine-pin.json", pinJson.encodeToByteArray())
            room = openHistory()
            val scheduler = mockk<ScheduledProfileScheduler>(relaxed = true)
            fun worker(profileStore: ExportProfileRepository, entryStore: ScheduledProfileEntryStore,
                source: HealthRepository, api: APIEndpointExportRunner, historyDb: ExportHistoryDatabase,
                attempt: Int): ScheduledProfileExportWorker {
                val factory = object : WorkerFactory() {
                    override fun createWorker(appContext: Context, workerClassName: String, workerParameters: WorkerParameters) =
                        ScheduledProfileExportWorker(appContext, workerParameters, settingsStore, source, mockk(),
                            ExportHistoryRepositoryImpl(historyDb.exportHistoryDao()),
                            AppModule.provideScheduledProfileApiExports(api),
                            AppModule.provideScheduledProfileAgentDataExports(mockk()), mockk(),
                            profileStore, entryStore, ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settingsStore),
                            ProfileFolderAdoptionScope(settingsStore, profileStore),
                            AppModule.provideScheduledProfileReconciliation(Lazy { scheduler }),
                            AppModule.provideScheduledProfileDriveExports(appContext, mockk()),
                            FakeBillingRepository(initialUnlocked = true), DistributionPolicy.play(),
                            notifications = AppModule.provideScheduledProfileWorkerNotifications(),
                            receiverCoverage = AppModule.provideScheduledProfileReceiverCoverage(appContext, mockk(), mockk()))
                }
                return TestListenableWorkerBuilder<ScheduledProfileExportWorker>(context)
                    .setWorkerFactory(factory).setForegroundUpdater { _, _, _ -> Futures.immediateFuture(null) }
                    .setRunAttemptCount(attempt)
                    .setInputData(workDataOf(ScheduledProfileExportWorker.INPUT_PROFILE_ID to profile.id)).build()
            }
            val permissions = mockk<PermissionController>()
            coEvery { permissions.getGrantedPermissions() } returns setOf(HealthPermission.getReadPermission(StepsRecord::class), HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND)
            val features = mockk<HealthConnectFeatures>()
            every { features.getFeatureStatus(any()) } answers {
                if (firstArg<Int>() == HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND)
                    HealthConnectFeatures.FEATURE_STATUS_AVAILABLE else HealthConnectFeatures.FEATURE_STATUS_UNAVAILABLE
            }
            val client = mockk<HealthConnectClient>()
            every { client.permissionController } returns permissions
            every { client.features } returns features
            coEvery { client.aggregate(any()) } coAnswers {
                val request = firstArg<AggregateRequest>()
                val range = field(request, "timeRangeFilter") as TimeRangeFilter
                val day = requireNotNull(range.startTime).atZone(zone).toLocalDate()
                val index = sdkDates.size
                sdkDates += day
                json("sdk-step-request-${ordinal(index)}.json", buildJsonObject {
                    put("date", day.toString()); put("start", range.startTime.toString()); put("end", range.endTime.toString())
                    put("steps", steps[day])
                })
                assertEquals(dates.take(sdkDates.size), sdkDates)
                assertEquals(setOf(StepsRecord.COUNT_TOTAL), field(request, "metrics"))
                assertEquals(day.atStartOfDay(zone).toInstant(), range.startTime)
                assertEquals(day.plusDays(1).atStartOfDay(zone).toInstant(), range.endTime)
                assertTrue(requests.isEmpty() && payloads.isEmpty())
                mockk<AggregationResult>().also { response ->
                    every { response[StepsRecord.COUNT_TOTAL] } returns steps.getValue(day)
                }
            }
            coEvery { client.aggregateGroupByPeriod(any<AggregateGroupByPeriodRequest>()) } returns emptyList()
            coEvery { client.readRecords(any<ReadRecordsRequest<ExerciseSessionRecord>>()) } coAnswers {
                val request = firstArg<ReadRecordsRequest<ExerciseSessionRecord>>()
                val range = request.timeRangeFilter
                val day = requireNotNull(range.startTime).atZone(zone).toLocalDate()
                val index = exerciseDates.size
                exerciseDates += day
                json("sdk-exercise-request-${ordinal(index)}.json", buildJsonObject {
                    put("date", day.toString()); put("start", range.startTime.toString()); put("end", range.endTime.toString())
                    put("record_type", request.recordType.simpleName); put("page_token", request.pageToken)
                })
                assertEquals(dates.take(exerciseDates.size), exerciseDates)
                assertEquals(ExerciseSessionRecord::class, request.recordType)
                assertNull(request.pageToken)
                assertEquals(day.atStartOfDay(zone).toInstant(), range.startTime)
                assertEquals(day.plusDays(1).atStartOfDay(zone).toInstant(), range.endTime)
                ReadRecordsResponse(emptyList(), null)
            }
            val sdkContext = mockk<Context>()
            val userManager = mockk<UserManager>()
            every { sdkContext.getSystemService(Context.USER_SERVICE) } returns userManager
            every { userManager.isUserUnlocked } returns true
            val health = HealthRepositoryImpl(HealthProviderRegistry(
                HealthConnectDataProvider(HealthConnectManager(sdkContext, client))), settingsStore)
            val credentials = mockk<APIExportCredentialStore>()
            coEvery { credentials.requestConfiguration(endpoint) } coAnswers {
                configurationReads++
                APIExportRequestConfiguration(endpoint, null, emptyList(), "a".repeat(64))
            }
            val core = spyk(HealthMdCoreService())
            if (shadowCase == ShadowCase.RETAINED_REGISTRY) {
                val retainedRegistry = core.getMetricRegistryAtAuthority(
                    AndroidExportProfile.android_frozen_v4.coreProfile, pin.registryVersion, pin.registrySha256,
                )
                assertEquals(ExportEnginePin.HISTORICAL_REGISTRY_SHA256, retainedRegistry.registrySha256)
                assertEquals(1u, pin.renderProfileRevision)
                assertTrue(ExportEnginePinValidator().validate(pin, core.checkReadiness(), retainedRegistry).isCompatible)
                json("retained-authority.json", buildJsonObject {
                    put("kind", "newly_persisted_retained_registry_not_old_install")
                    put("registry_sha256", retainedRegistry.registrySha256)
                    put("registry_version", pin.registryVersion.toInt())
                    put("render_profile_revision", pin.renderProfileRevision.toInt())
                    put("core_source_revision", pin.coreSourceRevision)
                })
            } else {
                assertEquals(ExportEnginePin.create(ExportEngineMode.shadow, AndroidExportProfile.android_frozen_v4,
                    zone.id, core.checkReadiness(), core.getMetricRegistry(AndroidExportProfile.android_frozen_v4.coreProfile)), pin)
            }
            every { core.createSemanticSession(any()) } answers {
                bytes("semantic-configuration.json", firstArg<ByteArray>().copyOf())
                val actual: HealthMdCoreSemanticSession = callOriginal()
                spyk(actual).also { session ->
                    every { session.processBatch(any()) } answers {
                        val index = ordinal(semanticBatches++)
                        bytes("semantic-batch-$index.json", firstArg<ByteArray>().copyOf())
                        val response: ByteArray = callOriginal()
                        bytes("semantic-response-$index.json", response.copyOf())
                        response
                    }
                }
            }
            val engine = spyk(RustExportEngine(core))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                val input = firstArg<ExportRenderInput>()
                bytes("render-configuration.json", input.configurationBytes())
                bytes("semantic-result.json", input.semanticResultBytes())
                input.renderBatches().forEachIndexed { index, batch -> bytes("render-batch-${ordinal(index)}.json", batch) }
                val plan: ExportArtifactPlan = callOriginal()
                fullRustPlan = plan
                json("full-rust-plan.json", planJson(plan))
                plan
            }
            val envelope = APIExportEnvelopeBuilder(JsonExporter())
            val native = ProductionAPIExportNativePlanBuilder(envelope)
            val rust = HealthMdRustAPIExportPlanner(coreService = core, rustEngine = engine)
            val uploader = object : APIExportUploader {
                override suspend fun upload(endpointUrl: String, payload: String, authorizationHeader: String?,
                    requestHeaders: List<APIExportRequestHeader>): APIExportUploadResult {
                    val index = payloads.size
                    try {
                        val body = payload.encodeToByteArray()
                        payloads += body
                        bytes("memory-upload-${ordinal(index)}.json", body)
                        assertEquals(endpoint, endpointUrl)
                        assertNull(authorizationHeader)
                        assertTrue(requestHeaders.isEmpty())
                        assertEquals(dates, sdkDates)
                        assertSame(requests[0], requests[1])
                        assertNotNull(fullRustPlan)
                        assertArrayEquals(checkNotNull(nativePlan).items[index].content, body)
                        assertArrayEquals(checkNotNull(filteredRustPlan).items[index].content, body)
                        assertEquals(0, candidateCreations)
                        if (shadowCase == ShadowCase.CREATED) {
                            assertEquals(listOf(1, 1, 1), listOf(scheduledCandidates, scheduledRegistryReads, scheduledHosts))
                            assertTrue((scheduledEvidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
                            assertEquals(checkNotNull(nativePlan), checkNotNull(scheduledPlan))
                            assertEquals(1, checkNotNull(scheduledHost).closeCalls)
                            assertEquals(0, checkNotNull(scheduledHost).cancelCalls)
                            assertFalse(checkNotNull(scheduledHost).isProcessAlive)
                        } else if (shadowCase == ShadowCase.HOST_FAILURE) {
                            assertTrue(injectedOpenedFailure); assertTrue(openedResponseSeen)
                            assertEquals(listOf(1, 1, 1), listOf(scheduledCandidates, scheduledRegistryReads, scheduledHosts))
                            val failure = scheduledEvidence.single() as TypeScriptApiShadowEvidence.Failed
                            assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE, failure.reason)
                            assertEquals(1, checkNotNull(scheduledHost).closeCalls); assertEquals(1, checkNotNull(scheduledHost).cancelCalls)
                            assertFalse(checkNotNull(scheduledHost).isProcessAlive); assertNull(scheduledPlan)
                        } else {
                            assertFalse(cooperativeCancel) // No uploader call is permitted before cooperative recovery.
                            assertEquals(listOf(0, 0, 0), listOf(scheduledCandidates, scheduledRegistryReads, scheduledHosts))
                            assertTrue(scheduledEvidence.isEmpty()); assertTrue(frames.isEmpty())
                        }
                        val held = checkNotNull(FileAPIExportOperationStore(journalContext).load(operationId))
                        json("journal-before-upload-${ordinal(index)}.json", journalJson(held))
                        assertEquals(index, held.acknowledgedBatchCount)
                        assertEquals(snapshotJson, held.settingsSnapshotJson); assertEquals(pinJson, held.enginePinJson)
                        assertEquals(ExportEngineMode.shadow, held.mode); assertEquals(dates, held.requestedDates)
                        assertEquals(listOf(dates.take(7), dates.takeLast(1)), held.batches.map { it.ownerDates })
                        assertEquals(2, held.batches.size)
                        held.batches.zip(checkNotNull(nativePlan).items).forEach { (saved, selected) ->
                            assertArrayEquals(selected.content, saved.bytes)
                            assertEquals(selected.sha256, saved.sha256)
                            assertEquals(selected.relativePath, saved.relativePath)
                        }
                        if (index == 1) throw APIExportClientException(ExportFailureReason.NETWORK_ERROR,
                            retryable = true, statusCode = 503, message = "synthetic fixed HTTP failure")
                        return APIExportUploadResult(202)
                    } catch (error: Throwable) {
                        if (error !is APIExportClientException) {
                            boundaryFailures += error
                            bytes("uploader-boundary-failure-${ordinal(index)}.txt", error.stackTraceToString().encodeToByteArray())
                        }
                        throw error
                    }
                }
            }
            val observer = checkNotNull(QualifiedForegroundApiTypeScriptShadow.observer(
                enabled = true, candidate = { candidateCreations++; error("Eight-date owner cannot construct a candidate") },
                evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
            ))
            val scheduledObserver = QualifiedScheduledApiTypeScriptShadow.observer(
                enabled = observing,
                candidate = { actualPin, nativeRegistry ->
                    scheduledCandidates++
                    assertEquals(pin, actualPin)
                    assertTrue(payloads.isEmpty())
                    val installed = checkNotNull(FileAPIExportOperationStore(journalContext).load(operationId))
                    assertEquals(0, installed.acknowledgedBatchCount)
                    assertEquals(pinJson, installed.enginePinJson); assertEquals(snapshotJson, installed.settingsSnapshotJson)
                    val planner = NativeTypeScriptApiShadowPlanner(
                        registryProvider = { request ->
                            scheduledRegistryReads++
                            assertNull(request.suppliedPin); assertFalse(request.settings.executionEngineAuthorityIsFrozen)
                            assertEquals("android-frozen-v4", request.captureContext?.exportProfileID)
                            assertEquals(requests.first().records, request.records)
                            assertEquals(requests.first().ids, request.ids)
                            nativeRegistry
                        },
                        hostFactory = {
                            scheduledHosts++
                            val process = TypeScriptDailyShadowProcessHost().also { scheduledHost = it }
                            object : TypeScriptDailyShadowHostClient {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    val index = frameOrdinal++
                                    val tag = ordinal(index)
                                    bytes("host-control-$tag.json", controlJSON.encodeToByteArray())
                                    bytes("host-chunk-$tag.txt", chunkBase64.encodeToByteArray())
                                    val response = process.execute(controlJSON, chunkBase64)
                                    bytes("host-response-$tag.json", response.encodeToByteArray())
                                    frames += buildJsonObject {
                                        put("ordinal", index); put("control_utf8", controlJSON)
                                        put("chunk_base64", chunkBase64); put("response_utf8", response)
                                    }
                                    val command = Json.parseToJsonElement(controlJSON).jsonObject
                                    val op = command.getValue("op").jsonPrimitive.content
                                    if (op == "open") {
                                        openedResponseSeen = Json.parseToJsonElement(response).jsonObject.getValue("ok").jsonPrimitive.boolean
                                    }
                                    if (op == "beginInput" && openedResponseSeen &&
                                        (shadowCase == ShadowCase.HOST_FAILURE || cooperativeCancel)) {
                                        assertTrue(Json.parseToJsonElement(response).jsonObject.getValue("ok").jsonPrimitive.boolean)
                                        json("opened-host-edge.json", buildJsonObject {
                                            put("phase", "after_real_open_and_begin_input_before_return")
                                            put("kind", if (cooperativeCancel) "notification_child_cancellation" else "ordinary_failure")
                                            put("packet_ordinal", index)
                                        })
                                        if (cooperativeCancel) {
                                            enteredOpenedHost.complete(Unit)
                                            // Actual runInterruptible worker is interrupted by the real child Job cancellation.
                                            CountDownLatch(1).await()
                                            error("Cancellation barrier unexpectedly returned")
                                        }
                                        injectedOpenedFailure = true
                                        throw InjectedOpenedHostFailure()
                                    }
                                    return response
                                }
                                override fun cancel() = process.cancel()
                                override fun close() = process.close()
                            }
                        },
                    )
                    APITypeScriptCandidatePlanner { request -> planner.plan(request).also { scheduledPlan = it } }
                },
                evidence = TypeScriptApiShadowEvidenceSink(scheduledEvidence::add),
            )
            val runner = APIEndpointExportRunner(
                captureSource = apiExportCaptureSource(health), envelopeBuilder = envelope, uploader = uploader,
                credentialStore = credentials, policyResolver = policy,
                nativePlanner = APIExportNativePlanBuilder { request ->
                    requests += request
                    json("request.json", buildJsonObject {
                        put("request_id", request.ids.requestId); put("session_id", request.ids.sessionId)
                        put("dates", dateArray(request.requestedDates))
                        put("records_utf8", JsonArray(request.records.map {
                            JsonPrimitive(Json.encodeToString(HealthData.serializer(), it))
                        }))
                        put("failure_count", request.failedDateDetails.size); put("mode", request.mode.name)
                        put("profile", request.profile.name); put("supplied_pin", request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical))
                        put("exported_at", request.exportedAt.toString()); put("clock_zone", request.calendarTimeZone)
                        put("capture_sleep_day_attribution", request.captureContext?.sleepDayAttribution?.name)
                        put("capture_profile_id", request.captureContext?.exportProfileID)
                        put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), request.settings))
                        put("max_days_per_batch", request.maxDaysPerBatch)
                        put("max_encoded_bytes_decimal", request.maxEncodedBytes.toString())
                    })
                    try { native.plan(request).also { nativePlan = it; json("native-plan.json", planJson(it)) } }
                    catch (error: Throwable) { boundaryFailures += error; throw error }
                },
                rustPlanner = APIExportRustPlanner { request ->
                    requests += request
                    try { rust.plan(request).also { result ->
                        filteredRustPlan = result.plan; json("rust-plan.json", planJson(result.plan))
                        if (shadowCase == ShadowCase.ALREADY_PRESENT) {
                            val nativeItems = checkNotNull(nativePlan).items
                            store.create(DurableAPIExportOperation(operationId, "a".repeat(64), request.mode,
                                pinJson, snapshotJson, dates, dates.toSet(), emptyList(), nativeItems.mapIndexed { index, item ->
                                    DurableAPIExportBatch(index, item.relativePath,
                                        if (index == 0) dates.take(7) else dates.takeLast(1), item.content)
                                }))
                            duplicateInstalled = true
                            json("equivalent-installed-during-prepare.json", journalJson(checkNotNull(store.load(operationId))))
                        }
                        if (shadowCase == ShadowCase.RUST_FAILURE) throw InjectedCompletedRustFailure()
                    } }
                    catch (error: Throwable) {
                        if (error !is InjectedCompletedRustFailure) boundaryFailures += error
                        throw error
                    }
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add), idSource = APIExportIdSource { idReads++; ids },
                clock = { clockReads++; exportedAt }, zoneIdProvider = { zoneReads++; zone },
                nonLegacyUploadAttempts = 1, operationStore = store,
                foregroundTypeScriptShadowObserver = observer,
                scheduledTypeScriptShadowObserver = scheduledObserver,
            )
            val owner = worker(profiles, entries, health, runner, checkNotNull(room),
                if (shadowCase == ShadowCase.NON_FIRST) 1 else 0)
            val firstWorker = if (cooperativeCancel) coroutineScope {
                val work = async(Dispatchers.Default) { owner.doWork() }
                withTimeout(10_000) { enteredOpenedHost.await() }
                val installed = checkNotNull(FileAPIExportOperationStore(journalContext).load(operationId))
                json("journal-before-cooperative-cancel.json", journalJson(installed))
                assertEquals(0, installed.acknowledgedBatchCount); assertTrue(payloads.isEmpty())
                assertEquals(pinJson, installed.enginePinJson); assertEquals(snapshotJson, installed.settingsSnapshotJson)
                assertEquals(2, installed.batches.size)
                assertTrue(work.isActive)
                // Notification action cancels ONLY the registered exporter child, never the Worker parent.
                assertTrue(ScheduledExportCancellationCoordinator.requestCancellation(owner.id))
                val completed = withTimeout(10_000) { work.await() }
                assertFalse(work.isCancelled)
                cooperativeWorkerReturned = true
                completed
            } else owner.doWork()
            json("worker-first-result.json", buildJsonObject { put("class", firstWorker.javaClass.name) })
            assertEquals(if (cooperativeCancel) ListenableWorker.Result.success() else ListenableWorker.Result.retry(), firstWorker)
            boundaryFailures.firstOrNull()?.let { throw it }
            assertEquals(dates, sdkDates)
            assertEquals(dates, exerciseDates)
            assertEquals(listOf(1, 2, 2, 1, 0, 1), listOf(configurationReads, providerReads, attributionReads, clockReads, zoneReads, idReads))
            val request = requests.first()
            assertEquals(2, requests.size)
            assertSame(request, requests.last())
            assertEquals(dates, request.requestedDates)
            assertEquals(dates.map { HealthData(it, activity = ActivityData(steps = steps.getValue(it).toInt())) }, request.records)
            assertTrue(request.failedDateDetails.isEmpty())
            assertEquals(pin, request.suppliedPin)
            assertEquals(pinJson, request.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical))
            assertTrue(request.settings.executionEngineAuthorityIsFrozen)
            assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS), request.captureContext)
            assertEquals(AndroidExportProfile.android_frozen_v4, request.profile)
            assertEquals(7, request.maxDaysPerBatch)
            assertEquals(8_388_608uL, request.maxEncodedBytes)
            val selected = checkNotNull(nativePlan)
            val retained = checkNotNull(filteredRustPlan)
            assertEquals(selected, retained)
            assertEquals(Json.parseToJsonElement(fixture.getValue("native_api_plan_utf8").jsonPrimitive.content), planJson(selected))
            assertEquals(Json.parseToJsonElement(fixture.getValue("artifact_plan_utf8").jsonPrimitive.content), planJson(checkNotNull(fullRustPlan)))
            assertTrue(ExportArtifactPlanComparator().compare(selected, retained).matches)
            if (shadowCase == ShadowCase.RUST_FAILURE) {
                assertTrue(diagnostics.single() is ShadowRustFailureDiagnostic)
            } else {
                assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertEquals(0, candidateCreations)
            assertTrue(evidence.isEmpty())
            val batchDates = listOf(dates.take(7), dates.takeLast(1))
            assertEquals(2, selected.items.size)
            assertEquals(if (cooperativeCancel) 0 else 2, payloads.size)
            for ((index, ownerDates) in batchDates.withIndex()) {
                val item = selected.items[index]
                assertEquals("api/${ids.requestId}-${index.toString().padStart(4, '0')}.json", item.relativePath)
                assertEquals(ExportArtifactWriteMode.api_post, item.writeMode)
                assertEquals("application/json", item.mediaType)
                val observedBody = if (cooperativeCancel) item.content else payloads[index]
                assertArrayEquals(item.content, observedBody)
                assertArrayEquals(fixture.getValue("native_api_bodies_utf8").jsonArray[index].jsonPrimitive.content.encodeToByteArray(), observedBody)
                val body = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(observedBody)).jsonObject
                assertEquals(ownerDates.size, body.getValue("record_count").jsonPrimitive.int)
                val range = body.getValue("date_range").jsonObject
                assertEquals(ownerDates.first().toString(), range.getValue("start").jsonPrimitive.content)
                assertEquals(ownerDates.last().toString(), range.getValue("end").jsonPrimitive.content)
                assertEquals(ownerDates.map(LocalDate::toString), body.getValue("records").jsonArray.map {
                    it.jsonObject.getValue("date").jsonPrimitive.content
                })
            }
            val expectedHelpers = dates.map { "health/$it.json" }
            assertEquals(expectedHelpers + selected.items.map { it.relativePath }, checkNotNull(fullRustPlan).items.map { it.relativePath })
            assertEquals(8, semanticBatches)

            val heldJournal = checkNotNull(FileAPIExportOperationStore(journalContext).load(operationId))
            json("journal-after-partial.json", journalJson(heldJournal))
            json("journal-files-after-partial.json", fileInventory(privateRoot))
            val initialFrontier = if (cooperativeCancel) 0 else 1
            assertEquals(initialFrontier, heldJournal.acknowledgedBatchCount)
            assertEquals(snapshotJson, heldJournal.settingsSnapshotJson); assertEquals(pinJson, heldJournal.enginePinJson)
            assertEquals(dates.toSet(), heldJournal.recordDates); assertTrue(heldJournal.captureFailures.isEmpty())
            if (shadowCase == ShadowCase.CREATED) {
                val process = checkNotNull(scheduledHost)
                val expected = listOf("semantic_configuration" to fixture.getValue("semantic_configuration_utf8").jsonPrimitive.content) +
                    fixture.getValue("semantic_batches_utf8").jsonArray.map { "semantic_batch" to it.jsonPrimitive.content } +
                    listOf("render_configuration" to fixture.getValue("render_configuration_utf8").jsonPrimitive.content) +
                    fixture.getValue("render_batches_utf8").jsonArray.map { "render_batch" to it.jsonPrimitive.content }
                assertEquals(expected.size, process.uploads.size)
                expected.zip(process.uploads).forEach { (input, upload) ->
                    assertEquals(input.first, upload.first); assertArrayEquals(input.second.encodeToByteArray(), upload.second)
                    assertFalse(TypeScriptDailyShadowTestSupport.strictUtf8(upload.second).contains(endpoint))
                }
                val semantic = ByteArray(fixture.getValue("semantic_result_utf8").jsonPrimitive.content.encodeToByteArray().size)
                var next = 0
                process.semanticReads.forEach { (offset, content) ->
                    assertEquals(next, offset); content.copyInto(semantic, offset); next += content.size
                }
                assertEquals(semantic.size, next)
                assertArrayEquals(fixture.getValue("semantic_result_utf8").jsonPrimitive.content.encodeToByteArray(), semantic)
                assertEquals("5398800d509e6e6e4b683293da0f8ceb4afd903ff16287d4d7fccaaee4249372", sha256Hex(semantic))
                assertEquals(frameOrdinal, frames.size)
                frames.forEachIndexed { index, frame -> assertEquals(index, frame.getValue("ordinal").jsonPrimitive.int) }
                assertEquals(1, process.closeCalls); assertEquals(0, process.cancelCalls); assertEquals(0L, process.diagnosticBytes)
                json("accepted-host-trace.json", buildJsonObject { put("observed_packet_count", frames.size); put("frames", JsonArray(frames)) })
            }
            if (shadowCase == ShadowCase.HOST_FAILURE || cooperativeCancel) {
                val process = checkNotNull(scheduledHost)
                assertTrue(openedResponseSeen)
                assertEquals(listOf(1, 1, 1), listOf(scheduledCandidates, scheduledRegistryReads, scheduledHosts))
                assertEquals(1, process.closeCalls); assertEquals(1, process.cancelCalls)
                assertFalse(process.isProcessAlive); assertEquals(0L, process.diagnosticBytes)
                assertNull(scheduledPlan)
                assertEquals(listOf("open", "beginInput"), frames.map {
                    Json.parseToJsonElement(it.getValue("control_utf8").jsonPrimitive.content).jsonObject.getValue("op").jsonPrimitive.content
                })
                if (cooperativeCancel) {
                    assertTrue(cooperativeWorkerReturned); assertTrue(scheduledEvidence.isEmpty())
                } else {
                    assertTrue(injectedOpenedFailure)
                    assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE,
                        (scheduledEvidence.single() as TypeScriptApiShadowEvidence.Failed).reason)
                }
                json("failed-host-prefix.json", buildJsonObject { put("frames", JsonArray(frames)) })
            }
            assertEquals(shadowCase == ShadowCase.ALREADY_PRESENT, duplicateInstalled)
            val candidatesBeforeCold = listOf(scheduledCandidates, scheduledRegistryReads, scheduledHosts, frames.size)
            val pendingEntry = checkNotNull(entries.entry(profile.id))
            bytes("pending-entry-observed.json", Json.encodeToString(ScheduledProfileEntry.serializer(), pendingEntry).encodeToByteArray())
            val pending = pendingEntry.pendingExports.single()
            assertEquals(fire, pendingEntry.lastSuccessEpochMillis)
            assertEquals((if (cooperativeCancel) dates else dates.takeLast(1)).map(LocalDate::toEpochDay), pending.ownerEpochDays)
            assertEquals(operationId, pending.durableOperationId)
            assertEquals(snapshotJson, pending.settingsSnapshotJson)
            assertEquals(endpoint, pending.apiEndpointUrl); assertEquals(ExportTarget.API_ENDPOINT, pending.target)
            bytes("pending-entry-after-partial.json", Json.encodeToString(ScheduledProfileEntry.serializer(), pendingEntry).encodeToByteArray())
            val partialHistory = checkNotNull(room).exportHistoryDao().getAllEntries().first().map { it.toDomain() }
            json("history-after-partial.json", historyJson(partialHistory))
            if (cooperativeCancel) {
                // No successful POST means Worker cancellation records no success history.
                assertTrue(partialHistory.isEmpty())
            } else {
                assertEquals(1, partialHistory.size)
                assertEquals(7, partialHistory.single().successCount); assertEquals(8, partialHistory.single().totalCount)
                assertEquals("profile-$operationId", partialHistory.single().reconciliationKey)
                assertEquals(ExportFailureReason.NETWORK_ERROR, partialHistory.single().failureReason)
                assertEquals(listOf(FailedDateDetail(dates.last(), ExportFailureReason.NETWORK_ERROR, "HTTP 503")),
                    partialHistory.single().failedDateDetails)
                assertEquals(dates.first(), partialHistory.single().dateRangeStart)
                assertEquals(dates.last(), partialHistory.single().dateRangeEnd)
                assertEquals(7, partialHistory.single().fileCount)
            }
            val changedLive = settings.copy(includeMetadata = false, groupByCategory = false,
                metricSelection = MetricSelectionState(emptySet()), exportFormats = setOf(ExportFormat.CSV))
            val editedSnapshot = snapshotFactory.captureFromCurrent(changedLive, ExportTarget.API_ENDPOINT)
            assertNotEquals(snapshotJson, editedSnapshot)
            assertTrue(profiles.updateProfile(profile.id, settingsSnapshotJson = editedSnapshot))
            liveSettings = changedLive
            liveAttribution = SleepDayAttribution.MORNING_ENDS
            TimeZone.setDefault(TimeZone.getTimeZone("Pacific/Chatham"))
            val attributionBeforeCold = attributionReads
            val providerBeforeCold = providerReads
            dataScope.coroutineContext.job.cancelAndJoin()
            checkNotNull(room).close(); room = null
            dataScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val reopenedPreferences = openPreferences()
            val reopenedProfiles = ExportProfileRepository(reopenedPreferences, context)
            val reopenedEntries = ScheduledProfileEntryStore(reopenedPreferences, context)
            assertEquals(editedSnapshot, checkNotNull(reopenedProfiles.profileById(profile.id)).settingsSnapshotJson)
            assertEquals(pendingEntry, reopenedEntries.entry(profile.id))
            room = openHistory()
            val noHealth = mockk<HealthRepository>()
            val reopenedStore = FileAPIExportOperationStore(journalContext)
            val resumed = APIEndpointExportRunner(
                captureSource = object : APIExportCaptureSource {
                    override fun isBeforeFirstUnlock(): Boolean { resumeCaptureCalls++; error("Cold replay cannot query capture state") }
                    override suspend fun capture(date: LocalDate, settings: ExportSettings): HealthData {
                        resumeCaptureCalls++; error("Cold replay cannot recapture")
                    }
                },
                envelopeBuilder = APIExportEnvelopeBuilder(JsonExporter()),
                uploader = object : APIExportUploader {
                    override suspend fun upload(endpointUrl: String, payload: String, authorizationHeader: String?,
                        requestHeaders: List<APIExportRequestHeader>): APIExportUploadResult {
                        val body = payload.encodeToByteArray()
                        resumedPayloads += body
                        bytes("resumed-upload-${ordinal(resumedPayloads.lastIndex)}.json", body)
                        assertEquals(endpoint, endpointUrl); assertNull(authorizationHeader); assertTrue(requestHeaders.isEmpty())
                        assertArrayEquals(heldJournal.batches[initialFrontier + resumedPayloads.lastIndex].bytes, body)
                        val beforeAck = checkNotNull(FileAPIExportOperationStore(journalContext).load(operationId))
                        assertEquals(initialFrontier + resumedPayloads.lastIndex, beforeAck.acknowledgedBatchCount)
                        assertEquals(pinJson, beforeAck.enginePinJson); assertEquals(snapshotJson, beforeAck.settingsSnapshotJson)
                        return APIExportUploadResult(202)
                    }
                }, credentialStore = credentials,
                policyResolver = APIExportEnginePolicyResolver { resumePolicyCalls++; error("Saved pin owns policy") },
                nativePlanner = APIExportNativePlanBuilder { resumeNativeCalls++; error("Cold replay cannot native-plan") },
                rustPlanner = APIExportRustPlanner { resumeRustCalls++; error("Cold replay cannot Rust-plan") },
                idSource = APIExportIdSource { resumeIdCalls++; error("Cold replay cannot allocate IDs") },
                clock = { resumeClockCalls++; error("Cold replay cannot read a new clock") },
                zoneIdProvider = { error("Accepted snapshot owns UTC") },
                nonLegacyUploadAttempts = 1, operationStore = reopenedStore,
                typeScriptShadowObserver = APITypeScriptShadowObserver { _, _ -> resumeObserverCalls++; error("Cold replay cannot observe") },
                foregroundTypeScriptShadowObserver = observer,
                scheduledTypeScriptShadowObserver = scheduledObserver,
            )
            val secondWorker = worker(reopenedProfiles, reopenedEntries, noHealth, resumed, checkNotNull(room), 1).doWork()
            json("worker-second-result.json", buildJsonObject { put("class", secondWorker.javaClass.name) })
            assertEquals(ListenableWorker.Result.success(), secondWorker)
            assertEquals(2 - initialFrontier, resumedPayloads.size)
            heldJournal.batches.drop(initialFrontier).zip(resumedPayloads).forEach { (batch, body) -> assertArrayEquals(batch.bytes, body) }
            assertEquals(List(7) { 0 }, listOf(resumeCaptureCalls, resumeNativeCalls, resumeRustCalls,
                resumeClockCalls, resumeIdCalls, resumePolicyCalls, resumeObserverCalls))
            val complete = checkNotNull(FileAPIExportOperationStore(journalContext).load(operationId))
            json("journal-after-resume.json", journalJson(complete))
            json("journal-files-after-resume.json", fileInventory(privateRoot))
            assertEquals(2, complete.acknowledgedBatchCount)
            assertTrue(heldJournal.immutableContentEquals(complete))
            assertEquals(pinJson, complete.enginePinJson); assertEquals(snapshotJson, complete.settingsSnapshotJson)
            val finalEntry = checkNotNull(reopenedEntries.entry(profile.id))
            assertTrue(finalEntry.pendingExports.isEmpty()); assertEquals(fire, finalEntry.lastSuccessEpochMillis)
            bytes("entry-after-success.json", Json.encodeToString(ScheduledProfileEntry.serializer(), finalEntry).encodeToByteArray())
            val finalHistory = checkNotNull(room).exportHistoryDao().getAllEntries().first().map { it.toDomain() }
            json("history-after-success.json", historyJson(finalHistory))
            assertEquals(1, finalHistory.size) // UNIQUE reconciliationKey + INSERT REPLACE, not two rows.
            assertEquals("profile-$operationId", finalHistory.single().reconciliationKey)
            assertEquals(if (cooperativeCancel) 8 else 1, finalHistory.single().successCount)
            assertEquals(if (cooperativeCancel) 8 else 1, finalHistory.single().totalCount)
            assertEquals(if (cooperativeCancel) dates.first() else dates.last(), finalHistory.single().dateRangeStart)
            assertEquals(dates.last(), finalHistory.single().dateRangeEnd)
            assertNull(finalHistory.single().failureReason)
            assertTrue(finalHistory.single().failedDateDetails.isEmpty())
            assertEquals(if (cooperativeCancel) 8 else 1, finalHistory.single().fileCount)
            assertEquals(attributionBeforeCold, attributionReads); assertEquals(providerBeforeCold, providerReads)
            coVerify(exactly = 0) { noHealth.hasBackgroundReadPermission() }
            coVerify(exactly = 2) { scheduler.reconcile() }
            checkNotNull(room).close(); room = null
            room = openHistory()
            val coldHistory = checkNotNull(room).exportHistoryDao().getAllEntries().first().map { it.toDomain() }
            assertEquals(finalHistory, coldHistory)
            json("history-cold-readback.json", historyJson(coldHistory))
            assertEquals(candidatesBeforeCold, listOf(scheduledCandidates, scheduledRegistryReads, scheduledHosts, frames.size))
            assertEquals(2, configurationReads)
            assertEquals(0, candidateCreations); assertTrue(evidence.isEmpty())
            assertEquals(dates, sdkDates); assertEquals(dates, exerciseDates)
            observe()
        } catch (error: Throwable) {
            if (!Files.exists(output.resolve("observation.json"))) observe()
            bytes("failure.txt", error.stackTraceToString().encodeToByteArray())
            throw error
        } finally {
            room?.close()
            dataScope.coroutineContext.job.cancelAndJoin()
            ScheduledExportCancellationCoordinator.resetForTests()
            TimeZone.setDefault(oldZone)
            if (oldLibrary == null) System.clearProperty(property) else System.setProperty(property, oldLibrary)
        }
    }

    private fun historyJson(entries: List<ExportHistoryEntry>): JsonArray = JsonArray(entries.map { item -> buildJsonObject {
        put("id", item.id); put("timestamp", item.timestamp); put("source", item.source.name)
        put("date_range_start", item.dateRangeStart.toString()); put("date_range_end", item.dateRangeEnd.toString())
        put("success_count", item.successCount); put("total_count", item.totalCount)
        put("failure_reason", item.failureReason?.name); put("reconciliation_key", item.reconciliationKey)
        put("target", item.target.name); put("target_label", item.targetLabel); put("profile_name", item.profileName)
        put("file_count", item.fileCount); put("warning_summary", item.warningSummary)
        put("export_mode", item.exportMode.name); put("drive_operation_id", item.driveOperationId)
        put("failed_date_details", JsonArray(item.failedDateDetails.map { failure -> buildJsonObject {
            put("date", failure.date.toString()); put("reason", failure.reason.name); put("error_details", failure.errorDetails)
        } }))
    } })

    private fun fileInventory(root: java.io.File): JsonArray = JsonArray(
        root.walkTopDown().filter { it.isFile }.sortedBy { it.relativeTo(root).invariantSeparatorsPath }.map { file ->
            val content = file.readBytes()
            buildJsonObject {
                put("relative_path", file.relativeTo(root).invariantSeparatorsPath)
                put("byte_count", content.size); put("sha256", sha256Hex(content))
            }
        }.toList(),
    )

    private fun ordinal(index: Int) = index.toString().padStart(3, '0')
    private fun dateArray(dates: List<LocalDate>) = JsonArray(dates.map { JsonPrimitive(it.toString()) })

    private fun field(request: AggregateRequest, name: String): Any =
        AggregateRequest::class.java.getDeclaredField(name).let { field ->
            field.isAccessible = true
            requireNotNull(field.get(request))
        }

    private fun planJson(plan: ExportArtifactPlan): JsonObject = buildJsonObject {
        put("schema", plan.schema); put("artifact_plan_version", plan.artifactPlanVersion.toLong())
        put("request_id", plan.requestId); put("session_id", plan.sessionId); put("profile", plan.profile.name)
        put("total_byte_count", plan.totalByteCount.toLong())
        put("items", JsonArray(plan.items.map { item -> buildJsonObject {
            put("artifact_id", item.artifactId); put("relative_path", item.relativePath); put("media_type", item.mediaType)
            put("write_mode", item.writeMode.name); put("byte_count", item.byteCount.toLong()); put("sha256", item.sha256)
            put("content_base64", Base64.getEncoder().encodeToString(item.content))
        } }))
    }
}
