package com.healthmd.export

import android.app.Application
import android.content.Context
import android.os.UserManager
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
import com.healthmd.rawexport.withInteractiveRouteConsent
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
class APIFileJournalNativeOwnerRecoveryTest {
    @Test fun actualNativeApiBodiesSurviveFileJournalColdReopenWithoutRecapture(): Unit = runBlocking {
        assumeTrue("Explicit synthetic native characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_API_FILE_JOURNAL_RECOVERY") == "1")
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_API_FILE_JOURNAL_RECOVERY_OUTPUT")))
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
        val progress = mutableListOf<Triple<Int, Int, String>>()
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
        var resumeCaptureCalls = 0
        var resumeNativeCalls = 0
        var resumeRustCalls = 0
        var resumeClockCalls = 0
        var resumeIdCalls = 0
        var resumePolicyCalls = 0
        var resumeObserverCalls = 0
        val resumedPayloads = mutableListOf<ByteArray>()
        var resumedResult: ExportResult? = null
        val operationId = "synthetic-api-file-journal-eight-days"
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
        var result: ExportResult? = null
        fun bytes(name: String, content: ByteArray) { Files.write(output.resolve(name), content, CREATE_NEW) }
        fun json(name: String, content: JsonElement) = bytes(name, content.toString().encodeToByteArray())
        fun observe() = json("observation.json", buildJsonObject {
            put("sdk_dates", dateArray(sdkDates)); put("exercise_dates", dateArray(exerciseDates))
            put("configuration_reads", configurationReads); put("provider_reads", providerReads)
            put("attribution_reads", attributionReads); put("clock_reads", clockReads); put("zone_reads", zoneReads)
            put("id_reads", idReads); put("candidate_creations", candidateCreations); put("candidate_evidence", evidence.size)
            put("request_count", requests.size); put("upload_count", payloads.size); put("semantic_batch_count", semanticBatches)
            put("result_success_count", result?.successCount); put("result_total_count", result?.totalCount)
            put("result_failure_count", result?.failedDateDetails?.size); put("cancelled", result?.wasCancelled)
            put("resume_capture_calls", resumeCaptureCalls); put("resume_native_calls", resumeNativeCalls)
            put("resume_rust_calls", resumeRustCalls); put("resume_clock_calls", resumeClockCalls)
            put("resume_id_calls", resumeIdCalls); put("resume_policy_calls", resumePolicyCalls)
            put("resume_observer_calls", resumeObserverCalls); put("resume_uploads", resumedPayloads.size)
            put("resume_success_count", resumedResult?.successCount); put("resume_total_count", resumedResult?.totalCount)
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
            assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
            val settingsStore = mockk<SettingsRepository>()
            coEvery { settingsStore.getSelectedHealthProviderId() } coAnswers { providerReads++; "health_connect" }
            coEvery { settingsStore.getSleepDayAttribution() } coAnswers { attributionReads++; SleepDayAttribution.NIGHT_BEGINS }
            val snapshotFactory = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settingsStore)
            val snapshotJson = snapshotFactory.captureFromCurrent(settings, ExportTarget.API_ENDPOINT)
            val decodedSnapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(snapshotJson)
            assertEquals(snapshotJson, AndroidExportSettingsSnapshotCodec.encodeCanonical(decodedSnapshot))
            val pin = checkNotNull(decodedSnapshot.enginePin)
            assertEquals(ExportEngineMode.shadow, pin.engine)
            assertEquals(AndroidExportProfile.android_frozen_v4, pin.profile)
            assertEquals("UTC", pin.ianaTimeZone)
            assertTrue(ExportEnginePinCodec.isStructurallyValid(pin))
            val pinJson = ExportEnginePinCodec.encodeCanonical(pin)
            val profile = ExportProfile("synthetic-api-file-profile", "Synthetic file API", snapshotJson,
                ExportTarget.API_ENDPOINT, apiEndpointUrl = endpoint, createdAtEpochMillis = 0, updatedAtEpochMillis = 0)
            val acceptedSettings = checkNotNull(snapshotFactory.restoreForRun(profile, settings, lookbackDays = 8))
            assertEquals(pin, acceptedSettings.executionEnginePin)
            assertTrue(acceptedSettings.executionEngineAuthorityIsFrozen)
            assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS), acceptedSettings.executionSleepCaptureContext)
            bytes("accepted-settings-snapshot.json", snapshotJson.encodeToByteArray())
            bytes("accepted-engine-pin.json", pinJson.encodeToByteArray())
            val permissions = mockk<PermissionController>()
            coEvery { permissions.getGrantedPermissions() } returns setOf(HealthPermission.getReadPermission(StepsRecord::class))
            val features = mockk<HealthConnectFeatures>()
            every { features.getFeatureStatus(any()) } returns HealthConnectFeatures.FEATURE_STATUS_UNAVAILABLE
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
            assertEquals(ExportEnginePin.create(ExportEngineMode.shadow, AndroidExportProfile.android_frozen_v4,
                zone.id, core.checkReadiness(), core.getMetricRegistry(AndroidExportProfile.android_frozen_v4.coreProfile)), pin)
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
                    try { rust.plan(request).also { filteredRustPlan = it.plan; json("rust-plan.json", planJson(it.plan)) } }
                    catch (error: Throwable) { boundaryFailures += error; throw error }
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add), idSource = APIExportIdSource { idReads++; ids },
                clock = { clockReads++; exportedAt }, zoneIdProvider = { zoneReads++; zone },
                nonLegacyUploadAttempts = 1, operationStore = store,
                foregroundTypeScriptShadowObserver = observer,
            )
            result = withInteractiveRouteConsent {
                runner.exportDates(dates, acceptedSettings, onProgress = { current, total, day ->
                    progress += Triple(current, total, day)
                }, durableOperationId = operationId, durableSettingsSnapshotJson = snapshotJson)
            }
            boundaryFailures.firstOrNull()?.let { throw it }
            assertEquals(dates, sdkDates)
            assertEquals(dates, exerciseDates)
            assertEquals(listOf(1, 1, 1, 1, 0, 1), listOf(configurationReads, providerReads, attributionReads, clockReads, zoneReads, idReads))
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
            assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
            assertEquals(0, candidateCreations)
            assertTrue(evidence.isEmpty())
            val batchDates = listOf(dates.take(7), dates.takeLast(1))
            assertEquals(2, selected.items.size)
            assertEquals(2, payloads.size)
            for ((index, ownerDates) in batchDates.withIndex()) {
                val item = selected.items[index]
                assertEquals("api/${ids.requestId}-${index.toString().padStart(4, '0')}.json", item.relativePath)
                assertEquals(ExportArtifactWriteMode.api_post, item.writeMode)
                assertEquals("application/json", item.mediaType)
                assertArrayEquals(item.content, payloads[index])
                assertArrayEquals(fixture.getValue("native_api_bodies_utf8").jsonArray[index].jsonPrimitive.content.encodeToByteArray(), payloads[index])
                val body = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(payloads[index])).jsonObject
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
            assertEquals(dates.mapIndexed { index, day -> Triple(index + 1, 8, day.toString()) }, progress)
            assertEquals(7, checkNotNull(result).successCount)
            assertEquals(8, checkNotNull(result).totalCount)
            assertEquals(listOf(FailedDateDetail(dates.last(), ExportFailureReason.NETWORK_ERROR, "HTTP 503")),
                checkNotNull(result).failedDateDetails)
            assertEquals(503, checkNotNull(result).httpStatusCode)
            assertEquals(mapOf(dates.last() to operationId), checkNotNull(result).retryOperationIds)
            assertFalse(checkNotNull(result).wasCancelled)

            val heldJournal = checkNotNull(FileAPIExportOperationStore(journalContext).load(operationId))
            json("journal-after-partial.json", journalJson(heldJournal))
            json("journal-files-after-partial.json", fileInventory(privateRoot))
            assertEquals(1, heldJournal.acknowledgedBatchCount)
            assertEquals(snapshotJson, heldJournal.settingsSnapshotJson); assertEquals(pinJson, heldJournal.enginePinJson)
            assertEquals(dates.toSet(), heldJournal.recordDates); assertTrue(heldJournal.captureFailures.isEmpty())
            // Change live presentation/zone. Restoration must use the accepted profile and pin.
            TimeZone.setDefault(TimeZone.getTimeZone("Europe/Berlin"))
            val changedLive = settings.copy(includeMetadata = false, groupByCategory = false,
                metricSelection = MetricSelectionState(emptySet()), exportFormats = setOf(ExportFormat.CSV))
            val restored = checkNotNull(snapshotFactory.restoreForRun(profile, changedLive, lookbackDays = 8))
            assertEquals(pinJson, restored.executionEnginePin?.let(ExportEnginePinCodec::encodeCanonical))
            assertEquals(acceptedSettings, restored)
            bytes("restored-settings.json", Json.encodeToString(ExportSettings.serializer(), restored).encodeToByteArray())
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
                        assertArrayEquals(heldJournal.batches[1].bytes, body)
                        val beforeAck = checkNotNull(FileAPIExportOperationStore(journalContext).load(operationId))
                        assertEquals(1, beforeAck.acknowledgedBatchCount)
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
            )
            resumedResult = resumed.exportDates(listOf(dates.last()), restored,
                durableOperationId = operationId, durableSettingsSnapshotJson = snapshotJson,
                requireExistingDurableOperation = true)
            assertEquals(1, checkNotNull(resumedResult).successCount); assertEquals(1, checkNotNull(resumedResult).totalCount)
            assertTrue(checkNotNull(resumedResult).failedDateDetails.isEmpty())
            assertEquals(1, resumedPayloads.size); assertArrayEquals(payloads[1], resumedPayloads.single())
            assertEquals(List(7) { 0 }, listOf(resumeCaptureCalls, resumeNativeCalls, resumeRustCalls,
                resumeClockCalls, resumeIdCalls, resumePolicyCalls, resumeObserverCalls))
            val complete = checkNotNull(FileAPIExportOperationStore(journalContext).load(operationId))
            json("journal-after-resume.json", journalJson(complete))
            json("journal-files-after-resume.json", fileInventory(privateRoot))
            assertEquals(2, complete.acknowledgedBatchCount)
            assertTrue(heldJournal.immutableContentEquals(complete))
            assertEquals(pinJson, complete.enginePinJson); assertEquals(snapshotJson, complete.settingsSnapshotJson)
            assertEquals(2, configurationReads)
            assertEquals(0, candidateCreations); assertTrue(evidence.isEmpty())
            assertEquals(dates, sdkDates); assertEquals(dates, exerciseDates)
            observe()
        } catch (error: Throwable) {
            if (!Files.exists(output.resolve("observation.json"))) observe()
            bytes("failure.txt", error.stackTraceToString().encodeToByteArray())
            throw error
        } finally {
            TimeZone.setDefault(oldZone)
            if (oldLibrary == null) System.clearProperty(property) else System.setProperty(property, oldLibrary)
        }
    }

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
