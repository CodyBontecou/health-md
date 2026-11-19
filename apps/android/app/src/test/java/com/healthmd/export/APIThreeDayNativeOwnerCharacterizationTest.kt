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
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.*
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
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

/** Synthetic native SDK callbacks only; transport records bytes in memory, no HTTP or credential store. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35])
class APIThreeDayNativeOwnerCharacterizationTest {
    @Test fun defaultThreeDayManualRangeCapturesInteriorNoDataAndPreservesNativeBatch(): Unit = runBlocking {
        assumeTrue("Explicit synthetic manual API native characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_MANUAL_API_THREE_DAY_NATIVE") == "1")
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_MANUAL_API_THREE_DAY_NATIVE_OUTPUT")))
        require(Files.isDirectory(output))
        runOwner(output, observed = false, reversedCaller = false)
    }

    @Test fun orderedThreeDayOwnerComparesNodeBeforeFirstUpload(): Unit = runBlocking {
        assumeTrue("Explicit synthetic three-day owner shadow only",
            System.getenv("HEALTHMD_CHARACTERIZE_MANUAL_API_THREE_DAY_SHADOW") == "1")
        val parent = Path.of(requireNotNull(System.getenv("HEALTHMD_MANUAL_API_THREE_DAY_SHADOW_OUTPUT")))
        require(Files.isDirectory(parent))
        runOwner(Files.createDirectory(parent.resolve("ordered")), observed = true, reversedCaller = false)
    }

    @Test fun reversedThreeDayCallerKeepsNativeSortedBodyWithoutStartingNode(): Unit = runBlocking {
        assumeTrue("Explicit synthetic three-day owner shadow only",
            System.getenv("HEALTHMD_CHARACTERIZE_MANUAL_API_THREE_DAY_SHADOW") == "1")
        val parent = Path.of(requireNotNull(System.getenv("HEALTHMD_MANUAL_API_THREE_DAY_SHADOW_OUTPUT")))
        require(Files.isDirectory(parent))
        runOwner(Files.createDirectory(parent.resolve("reversed")), observed = true, reversedCaller = true)
    }

    private suspend fun runOwner(output: Path, observed: Boolean, reversedCaller: Boolean) {
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        val key = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val oldLibrary = System.getProperty(key)
        val oldZone = TimeZone.getDefault()
        val first = LocalDate.of(2026, 7, 10)
        val dates = (0L..2L).map(first::plusDays)
        val callerDates = if (reversedCaller) dates.reversed() else dates
        val shouldObserve = observed && !reversedCaller
        val sourceSteps = linkedMapOf(dates[0] to 1L, dates[1] to null, dates[2] to 3L)
        val zone = ZoneId.of("UTC")
        val exportedAt = Instant.parse("2026-07-13T12:00:00Z")
        val ids = APIExportIds("migration-api-three-day-request", "migration-api-three-day-session")
        val endpoint = "https://synthetic.invalid/manual-three-day"
        val events = mutableListOf<String>()
        val sdkDates = mutableListOf<LocalDate>()
        val exerciseReads = mutableListOf<LocalDate>()
        val nativeRequests = mutableListOf<FrozenAPIExportRequest>()
        val rustRequests = mutableListOf<FrozenAPIExportRequest>()
        val nativePlans = mutableListOf<ExportArtifactPlan>()
        val rustPlans = mutableListOf<ExportArtifactPlan>()
        val semanticConfigurations = mutableListOf<ByteArray>()
        val semanticBatches = mutableListOf<ByteArray>()
        val semanticResponses = mutableListOf<ByteArray>()
        val renderInputs = mutableListOf<ExportRenderInput>()
        val payloads = mutableListOf<String>()
        val boundaryFailures = mutableListOf<Throwable>()
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        val progress = mutableListOf<Triple<Int, Int, String>>()
        var credentialsRead = 0
        var attributionReads = 0
        var providerReads = 0
        var clockReads = 0
        var zoneReads = 0
        var idsReads = 0
        var candidateCreations = 0
        var candidateRegistryReads = 0
        var candidateHostCreations = 0
        var candidateCalls = 0
        var candidatePlan: ExportArtifactPlan? = null
        var candidateHost: TypeScriptDailyShadowProcessHost? = null
        var traceOrdinal = 0
        val acceptedFrames = mutableListOf<JsonObject>()
        val fixtureBytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-manual-api-three-day-native-capture-v1.json"))
        assertEquals(26456, fixtureBytes.size)
        assertEquals("0f96af3791b1f3f8be956a923ccd1c73ef18092f112afde137908892e59ebbd5", sha256Hex(fixtureBytes))
        val fixture = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixtureBytes)).jsonObject.getValue("case").jsonObject
        fun fixtureText(name: String) = fixture.getValue(name).jsonPrimitive.content
        var result: ExportResult? = null
        fun bytes(name: String, value: ByteArray) { Files.write(output.resolve(name), value, CREATE_NEW) }
        fun document(name: String, value: JsonElement) = bytes(name, value.toString().encodeToByteArray())
        fun observe() = document("observation.json", buildJsonObject {
            put("schema", "healthmd.migration.android-manual-api-three-day-native")
            put("sdk_dates", JsonArray(sdkDates.map { JsonPrimitive(it.toString()) }))
            put("exercise_read_dates", JsonArray(exerciseReads.map { JsonPrimitive(it.toString()) }))
            put("credentials_configuration_reads", credentialsRead)
            put("native_capture_attribution_reads", attributionReads); put("provider_selection_reads", providerReads)
            put("clock_reads", clockReads); put("zone_reads", zoneReads); put("id_reads", idsReads)
            put("native_requests", nativeRequests.size); put("rust_requests", rustRequests.size)
            put("native_plans", nativePlans.size); put("rust_plans", rustPlans.size)
            put("semantic_sessions", semanticConfigurations.size); put("semantic_batches", semanticBatches.size)
            put("render_calls", renderInputs.size); put("memory_uploads", payloads.size)
            put("candidate_creations", candidateCreations); put("candidate_registry_reads", candidateRegistryReads)
            put("candidate_host_creations", candidateHostCreations); put("candidate_evidence_count", evidence.size)
            put("candidate_calls", candidateCalls)
            put("caller_reversed", reversedCaller); put("observer_enabled", observed)
            put("host_frames", acceptedFrames.size)
            put("host_close_calls", candidateHost?.closeCalls ?: 0)
            put("host_cancel_calls", candidateHost?.cancelCalls ?: 0)
            put("events", JsonArray(events.map(::JsonPrimitive)))
            put("boundary_failure_classes", JsonArray(boundaryFailures.map { JsonPrimitive(it.javaClass.name) }))
            put("progress", JsonArray(progress.map { (current, total, day) -> buildJsonObject {
                put("current", current); put("total", total); put("date", day)
            } }))
            put("result", result?.let { value -> buildJsonObject {
                put("success_count", value.successCount); put("total_count", value.totalCount)
                put("partial_success", value.isPartialSuccess); put("was_cancelled", value.wasCancelled)
                put("failed_date_details", JsonArray(value.failedDateDetails.map(::failureJson)))
            } } ?: JsonNull)
        })
        document("source-inputs.json", buildJsonObject {
            put("source", "APIExportEnvelopeBuilderTest.batchesRetainFailureOnlyDaysAndScopeExactDateRanges")
            put("host_library_sha256", sha256Hex(Files.readAllBytes(library)))
            put("requested_dates", JsonArray(dates.map { JsonPrimitive(it.toString()) }))
            if (observed) put("original_requested_dates", JsonArray(callerDates.map { JsonPrimitive(it.toString()) }))
            put("sdk_steps", JsonArray(sourceSteps.map { (day, steps) -> buildJsonObject {
                put("date", day.toString()); put("value", steps?.let(::JsonPrimitive) ?: JsonNull)
            } }))
            put("exported_at", exportedAt.toString()); put("request_id", ids.requestId); put("session_id", ids.sessionId)
            put("max_days_per_batch", FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS)
            put("max_encoded_bytes_decimal", FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES.toString())
        })
        try {
            System.setProperty(key, library.toString())
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
            assertEquals(ExportEngineMode.shadow, ProfileScopedAPIExportEnginePolicyResolver().resolve().mode)
            val settings = ExportSettings(exportTarget = ExportTarget.API_ENDPOINT, apiEndpointUrl = endpoint,
                dataTypes = DataTypeSelection().deselectAll().copy(activity = true), includeMetadata = true,
                groupByCategory = true, includeGranularData = false)
            val settingsStore = mockk<SettingsRepository>()
            coEvery { settingsStore.getSelectedHealthProviderId() } coAnswers { providerReads++; "health_connect" }
            coEvery { settingsStore.getSleepDayAttribution() } coAnswers {
                attributionReads++; SleepDayAttribution.NIGHT_BEGINS
            }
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
                val ordinal = sdkDates.size
                sdkDates += day
                events += "capture:$day"
                document("sdk-step-request-${ordinal.toString().padStart(3, '0')}.json", buildJsonObject {
                    put("start", range.startTime.toString()); put("end", range.endTime.toString())
                    put("owner_date", day.toString()); put("metrics", field(request, "metrics").toString())
                    put("returned_steps", sourceSteps.getValue(day)?.let(::JsonPrimitive) ?: JsonNull)
                })
                assertEquals(dates.take(sdkDates.size), sdkDates)
                assertEquals(setOf(StepsRecord.COUNT_TOTAL), field(request, "metrics"))
                assertEquals(day.atStartOfDay(zone).toInstant(), range.startTime)
                assertEquals(day.plusDays(1).atStartOfDay(zone).toInstant(), range.endTime)
                assertTrue(nativePlans.isEmpty() && rustPlans.isEmpty() && payloads.isEmpty())
                mockk<AggregationResult>().also { aggregate ->
                    every { aggregate[StepsRecord.COUNT_TOTAL] } returns sourceSteps.getValue(day)
                }
            }
            coEvery { client.aggregateGroupByPeriod(any<AggregateGroupByPeriodRequest>()) } returns emptyList()
            coEvery { client.readRecords(any<ReadRecordsRequest<ExerciseSessionRecord>>()) } coAnswers {
                val request = firstArg<ReadRecordsRequest<ExerciseSessionRecord>>()
                val range = request.timeRangeFilter
                val day = requireNotNull(range.startTime).atZone(zone).toLocalDate()
                val ordinal = exerciseReads.size
                exerciseReads += day
                document("sdk-exercise-request-${ordinal.toString().padStart(3, '0')}.json", buildJsonObject {
                    put("record_type", request.recordType.simpleName)
                    put("owner_date", day.toString()); put("start", range.startTime.toString()); put("end", range.endTime.toString())
                    put("page_token", request.pageToken)
                })
                assertEquals(ExerciseSessionRecord::class, request.recordType)
                assertNull(request.pageToken)
                assertEquals(dates.take(exerciseReads.size), exerciseReads)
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
            val credentials = object : APIExportCredentialStore {
                override suspend fun requestConfiguration(endpointUrl: String): APIExportRequestConfiguration {
                    credentialsRead++; events += "memory-configuration"
                    assertEquals(endpoint, endpointUrl)
                    return APIExportRequestConfiguration(endpoint, null, emptyList(), "a".repeat(64))
                }
                override suspend fun authorizationHeader(): String? = error("No authorization lookup permitted")
                override suspend fun hasAuthorization(): Boolean = error("No authorization lookup permitted")
                override suspend fun saveAuthorization(value: String): Unit = error("No authorization write permitted")
                override suspend fun clearAuthorization(): Unit = error("No authorization write permitted")
                override suspend fun requestHeaders(): List<APIExportRequestHeader> = error("No header lookup permitted")
                override suspend fun hasRequestHeaders(): Boolean = error("No header lookup permitted")
                override suspend fun saveRequestHeaders(rawValue: String): Unit = error("No header write permitted")
                override suspend fun clearRequestHeaders(): Unit = error("No header write permitted")
                override suspend fun destinationFingerprint(endpointUrl: String): String? = error("Only fixed memory configuration permitted")
            }
            val core = io.mockk.spyk(HealthMdCoreService())
            every { core.createSemanticSession(any()) } answers {
                val raw = firstArg<ByteArray>().copyOf(); semanticConfigurations += raw
                bytes("semantic-configuration.json", raw)
                val actual: com.healthmd.core.HealthMdCoreSemanticSession = callOriginal()
                io.mockk.spyk(actual).also { session ->
                    every { session.processBatch(any()) } answers {
                        val rawBatch = firstArg<ByteArray>().copyOf()
                        val ordinal = semanticBatches.size.toString().padStart(3, '0')
                        semanticBatches += rawBatch; bytes("semantic-batch-$ordinal.json", rawBatch)
                        val response: ByteArray = callOriginal()
                        semanticResponses += response.copyOf(); bytes("semantic-response-$ordinal.json", response)
                        response
                    }
                }
            }
            val engine = io.mockk.spyk(RustExportEngine(core))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                val input = firstArg<ExportRenderInput>(); renderInputs += input
                bytes("render-configuration.json", input.configurationBytes())
                bytes("semantic-result.json", input.semanticResultBytes())
                input.renderBatches().forEachIndexed { index, raw -> bytes("render-batch-${index.toString().padStart(3, '0')}.json", raw) }
                val plan: ExportArtifactPlan = callOriginal()
                document("full-rust-plan.json", planJson(plan))
                plan
            }
            val envelope = APIExportEnvelopeBuilder(JsonExporter())
            val native = ProductionAPIExportNativePlanBuilder(envelope)
            val rust = HealthMdRustAPIExportPlanner(coreService = core, rustEngine = engine)
            val uploader = object : APIExportUploader {
                override suspend fun upload(endpointUrl: String, payload: String, authorizationHeader: String?,
                    requestHeaders: List<APIExportRequestHeader>): APIExportUploadResult {
                    val ordinal = payloads.size.toString().padStart(3, '0')
                    payloads += payload; events += "memory-upload"
                    bytes("memory-upload-$ordinal.json", payload.encodeToByteArray())
                    assertEquals(endpoint, endpointUrl); assertNull(authorizationHeader); assertTrue(requestHeaders.isEmpty())
                    assertEquals(1, nativePlans.size); assertEquals(1, rustPlans.size)
                    assertSame(nativeRequests.single(), rustRequests.single())
                    assertArrayEquals(nativePlans.single().items.single().content, payload.encodeToByteArray())
                    if (shouldObserve) {
                        assertEquals(1, candidateCreations); assertEquals(1, candidateRegistryReads)
                        assertEquals(1, candidateHostCreations); assertEquals(1, candidateCalls)
                        assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
                        assertTrue(ExportArtifactPlanComparator().compare(nativePlans.single(), requireNotNull(candidatePlan)).matches)
                        assertEquals(1, requireNotNull(candidateHost).closeCalls)
                        assertEquals(0, requireNotNull(candidateHost).cancelCalls)
                        assertFalse(requireNotNull(candidateHost).isProcessAlive)
                        assertTrue(acceptedFrames.isNotEmpty())
                    } else {
                        assertEquals(0, candidateCreations); assertEquals(0, candidateRegistryReads)
                        assertEquals(0, candidateHostCreations); assertEquals(0, candidateCalls)
                        assertTrue(acceptedFrames.isEmpty()); assertTrue(evidence.isEmpty())
                    }
                    return APIExportUploadResult(202)
                }
            }
            val observer = QualifiedForegroundApiTypeScriptShadow.observer(enabled = observed, candidate = {
                candidateCreations++
                assertTrue(shouldObserve)
                val planner = NativeTypeScriptApiShadowPlanner(
                    registryProvider = { request ->
                        candidateRegistryReads++
                        assertTrue(payloads.isEmpty())
                        core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                    },
                    hostFactory = {
                        candidateHostCreations++
                        assertTrue(payloads.isEmpty())
                        val process = TypeScriptDailyShadowProcessHost().also { candidateHost = it }
                        object : TypeScriptDailyShadowHostClient {
                            override fun execute(controlJSON: String, chunkBase64: String): String {
                                val ordinal = traceOrdinal++.toString().padStart(3, '0')
                                bytes("host-control-$ordinal.json", controlJSON.encodeToByteArray())
                                bytes("host-chunk-$ordinal.txt", chunkBase64.encodeToByteArray())
                                val response = process.execute(controlJSON, chunkBase64)
                                bytes("host-response-$ordinal.json", response.encodeToByteArray())
                                acceptedFrames += buildJsonObject {
                                    put("ordinal", ordinal); put("control_utf8", controlJSON)
                                    put("chunk_base64", chunkBase64); put("response_utf8", response)
                                }
                                document("host-accepted-frame-$ordinal.json", acceptedFrames.last())
                                return response
                            }
                            override fun cancel() = process.cancel()
                            override fun close() = process.close()
                        }
                    })
                APITypeScriptCandidatePlanner { request ->
                    candidateCalls++
                    assertTrue(payloads.isEmpty())
                    assertEquals(dates, request.requestedDates)
                    assertEquals(nativeRequests.single().records, request.records)
                    assertEquals(nativeRequests.single().failedDateDetails, request.failedDateDetails)
                    assertNull(request.suppliedPin)
                    assertEquals("android-frozen-v4", request.captureContext?.exportProfileID)
                    assertTrue(ExportArtifactPlanComparator().compare(nativePlans.single(), rustPlans.single()).matches)
                    planner.plan(request).also { candidatePlan = it; events += "candidate-compared" }
                }
            }, evidence = TypeScriptApiShadowEvidenceSink(evidence::add))
            val runner = APIEndpointExportRunner(captureSource = apiExportCaptureSource(health), envelopeBuilder = envelope,
                uploader = uploader, credentialStore = credentials, policyResolver = ProfileScopedAPIExportEnginePolicyResolver(),
                nativePlanner = APIExportNativePlanBuilder { request ->
                    nativeRequests += request; events += "native-plan"
                    document("request.json", requestJson(request))
                    try { native.plan(request).also { nativePlans += it; document("native-plan.json", planJson(it)) } }
                    catch (error: Throwable) { boundaryFailures += error; throw error }
                },
                rustPlanner = APIExportRustPlanner { request ->
                    rustRequests += request; events += "rust-plan"
                    try { rust.plan(request).also { rustPlans += it.plan; document("rust-plan.json", planJson(it.plan)) } }
                    catch (error: Throwable) { boundaryFailures += error; throw error }
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add), idSource = APIExportIdSource { idsReads++; ids },
                clock = { clockReads++; exportedAt }, zoneIdProvider = { zoneReads++; zone }, foregroundTypeScriptShadowObserver = observer)
            result = withInteractiveRouteConsent {
                runner.exportForegroundDates(callerDates, settings) { current, total, day -> progress += Triple(current, total, day) }
            }
            observe()
            boundaryFailures.firstOrNull()?.let { throw it }
            assertEquals(dates, sdkDates); assertEquals(1, credentialsRead)
            assertEquals(1, attributionReads); assertEquals(1, providerReads)
            assertEquals(1, clockReads); assertEquals(1, zoneReads); assertEquals(1, idsReads)
            assertEquals(1, nativeRequests.size); assertEquals(1, rustRequests.size)
            val request = nativeRequests.single()
            assertSame(request, rustRequests.single())
            assertEquals(ids, request.ids); assertEquals(exportedAt, request.exportedAt)
            assertEquals("UTC", request.calendarTimeZone)
            assertEquals(ExportEngineMode.shadow, request.mode); assertEquals(AndroidExportProfile.android_frozen_v4, request.profile)
            assertEquals(dates, request.requestedDates)
            assertEquals(listOf(HealthData(dates[0], activity = ActivityData(steps = 1)),
                HealthData(dates[2], activity = ActivityData(steps = 3))), request.records)
            assertEquals(listOf(FailedDateDetail(dates[1], ExportFailureReason.NO_HEALTH_DATA)), request.failedDateDetails)
            assertNull(request.suppliedPin)
            assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS), request.captureContext)
            assertEquals(7, request.maxDaysPerBatch); assertEquals(8_388_608uL, request.maxEncodedBytes)
            assertEquals(1, nativePlans.size); assertEquals(1, rustPlans.size)
            assertEquals(nativePlans.single(), rustPlans.single())
            assertTrue(ExportArtifactPlanComparator().compare(nativePlans.single(), rustPlans.single()).matches)
            assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
            assertEquals(1, nativePlans.single().items.size); assertEquals(1, payloads.size)
            val item = nativePlans.single().items.single()
            assertEquals(ExportArtifactWriteMode.api_post, item.writeMode)
            assertEquals("application/json", item.mediaType)
            assertArrayEquals(item.content, payloads.single().encodeToByteArray())
            assertEquals(item.content.size.toULong(), item.byteCount); assertEquals(sha256Hex(item.content), item.sha256)
            val body = Json.parseToJsonElement(payloads.single()).jsonObject
            assertEquals("2", body.getValue("record_count").jsonPrimitive.content)
            assertEquals(exportedAt.toString(), body.getValue("exported_at").jsonPrimitive.content)
            assertEquals(dates[0].toString(), body.getValue("date_range").jsonObject.getValue("start").jsonPrimitive.content)
            assertEquals(dates[2].toString(), body.getValue("date_range").jsonObject.getValue("end").jsonPrimitive.content)
            assertEquals(listOf(dates[0].toString(), dates[2].toString()), body.getValue("records").jsonArray.map {
                it.jsonObject.getValue("date").jsonPrimitive.content
            })
            val failure = body.getValue("failed_date_details").jsonArray.single().jsonObject
            assertEquals(dates[1].atStartOfDay(zone).toInstant().toString(), failure.getValue("date").jsonPrimitive.content)
            assertEquals(APIExportEnvelopeBuilder.failureReasonWireValue(ExportFailureReason.NO_HEALTH_DATA),
                failure.getValue("reason").jsonPrimitive.content)
            assertEquals(2, checkNotNull(result).successCount); assertEquals(3, checkNotNull(result).totalCount)
            assertTrue(checkNotNull(result).isPartialSuccess); assertFalse(checkNotNull(result).wasCancelled)
            assertEquals(request.failedDateDetails, checkNotNull(result).failedDateDetails)
            assertEquals(Json.parseToJsonElement(fixtureText("native_api_plan_utf8")), planJson(nativePlans.single()))
            assertEquals(Json.parseToJsonElement(fixtureText("artifact_plan_utf8")),
                Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(Files.readAllBytes(output.resolve("full-rust-plan.json")))))
            assertArrayEquals(fixtureText("native_api_body_utf8").encodeToByteArray(), payloads.single().encodeToByteArray())
            if (shouldObserve) {
                val host = requireNotNull(candidateHost)
                assertEquals(1, candidateCreations); assertEquals(1, candidateRegistryReads)
                assertEquals(1, candidateHostCreations); assertEquals(1, candidateCalls)
                assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
                val expectedUploads = listOf("semantic_configuration" to fixtureText("semantic_configuration_utf8")) +
                    fixture.getValue("semantic_batches_utf8").jsonArray.map { "semantic_batch" to it.jsonPrimitive.content } +
                    listOf("render_configuration" to fixtureText("render_configuration_utf8")) +
                    fixture.getValue("render_batches_utf8").jsonArray.map { "render_batch" to it.jsonPrimitive.content }
                assertEquals(expectedUploads.size, host.uploads.size)
                expectedUploads.zip(host.uploads).forEach { (expected, actual) ->
                    assertEquals(expected.first, actual.first)
                    assertArrayEquals(expected.second.encodeToByteArray(), actual.second)
                    assertFalse(TypeScriptDailyShadowTestSupport.strictUtf8(actual.second).contains(endpoint))
                }
                val semantic = ByteArray(fixtureText("semantic_result_utf8").encodeToByteArray().size)
                host.semanticReads.forEach { (offset, content) -> content.copyInto(semantic, offset) }
                assertArrayEquals(fixtureText("semantic_result_utf8").encodeToByteArray(), semantic)
                assertEquals("37a8530843903a964f5a9b17d1da0c70ea1f9df3edc1474c11594b36fe440e2d", sha256Hex(semantic))
                assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
                assertEquals(0L, host.diagnosticBytes); assertFalse(host.isProcessAlive)
                assertTrue(events.indexOf("candidate-compared") < events.indexOf("memory-upload"))
                document("accepted-host-trace.json", buildJsonObject { put("frames", JsonArray(acceptedFrames)) })
            } else {
                assertEquals(0, candidateCreations); assertEquals(0, candidateRegistryReads)
                assertEquals(0, candidateHostCreations); assertEquals(0, candidateCalls)
                assertTrue(evidence.isEmpty()); assertNull(candidateHost); assertTrue(acceptedFrames.isEmpty())
            }
            assertEquals(1, semanticConfigurations.size); assertTrue(semanticBatches.isNotEmpty()); assertEquals(1, renderInputs.size)
            assertTrue(events.indexOf("memory-upload") > events.indexOf("rust-plan"))
            assertEquals(dates.mapIndexed { index, day -> Triple(index + 1, 3, day.toString()) }, progress)
            coVerify(exactly = 3) { client.aggregate(any()) }
            assertEquals(dates, exerciseReads)
            coVerify(exactly = 3) { client.readRecords(any<ReadRecordsRequest<ExerciseSessionRecord>>()) }
            assertFalse(TypeScriptDailyShadowTestSupport.strictUtf8(renderInputs.single().configurationBytes()).contains(endpoint))
        } catch (error: Throwable) {
            if (!Files.exists(output.resolve("observation.json"))) observe()
            bytes("failure.txt", error.stackTraceToString().encodeToByteArray())
            throw error
        } finally {
            TimeZone.setDefault(oldZone)
            if (oldLibrary == null) System.clearProperty(key) else System.setProperty(key, oldLibrary)
        }
    }

    private fun field(request: AggregateRequest, name: String): Any = AggregateRequest::class.java.getDeclaredField(name).let {
        it.isAccessible = true; requireNotNull(it.get(request))
    }

    private fun failureJson(value: FailedDateDetail): JsonObject = buildJsonObject {
        put("date", value.date.toString()); put("reason", value.reason.name); put("error_details", value.errorDetails)
    }

    private fun requestJson(value: FrozenAPIExportRequest): JsonObject = buildJsonObject {
        put("request_id", value.ids.requestId); put("session_id", value.ids.sessionId)
        put("requested_dates", JsonArray(value.requestedDates.map { JsonPrimitive(it.toString()) }))
        put("records_utf8", JsonArray(value.records.map { JsonPrimitive(Json.encodeToString(HealthData.serializer(), it)) }))
        put("failed_date_details", JsonArray(value.failedDateDetails.map(::failureJson)))
        put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), value.settings))
        put("calendar_time_zone", value.calendarTimeZone); put("exported_at", value.exportedAt.toString())
        put("max_days_per_batch", value.maxDaysPerBatch); put("max_encoded_bytes_decimal", value.maxEncodedBytes.toString())
        put("mode", value.mode.name); put("profile", value.profile.name)
        put("supplied_pin_json", value.suppliedPin?.let(ExportEnginePinCodec::encodeCanonical))
        put("capture_context", value.captureContext?.let { context -> buildJsonObject {
            put("calendar_time_zone", context.zoneId.id); put("sleep_day_attribution", context.sleepDayAttribution.name)
            put("export_profile_id", context.exportProfileID)
        } } ?: JsonNull)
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
