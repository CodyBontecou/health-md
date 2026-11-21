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
class APIEightDayNativeOwnerCharacterizationTest {
    @Test fun defaultEightDayManualRangeSplitsAfterSevenNativeOwnerDates(): Unit = runBlocking {
        assumeTrue("Explicit synthetic native characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_MANUAL_API_EIGHT_DAY_NATIVE") == "1")
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_MANUAL_API_EIGHT_DAY_NATIVE_OUTPUT")))
        require(Files.isDirectory(output) && Files.list(output).use { !it.findAny().isPresent })
        runOwner(output, observed = false, reversedCaller = false)
    }

    @Test fun orderedEightDayOwnerComparesNodeBeforeBothNativeUploads(): Unit = runBlocking {
        assumeTrue("Explicit synthetic eight-day owner observation only",
            System.getenv("HEALTHMD_CHARACTERIZE_MANUAL_API_EIGHT_DAY_SHADOW") == "1")
        val parent = Path.of(requireNotNull(System.getenv("HEALTHMD_MANUAL_API_EIGHT_DAY_SHADOW_OUTPUT")))
        require(Files.isDirectory(parent))
        runOwner(Files.createDirectory(parent.resolve("ordered")), observed = true, reversedCaller = false)
    }

    @Test fun reversedEightDayCallerKeepsBothNativeBodiesWithoutStartingNode(): Unit = runBlocking {
        assumeTrue("Explicit synthetic eight-day owner observation only",
            System.getenv("HEALTHMD_CHARACTERIZE_MANUAL_API_EIGHT_DAY_SHADOW") == "1")
        val parent = Path.of(requireNotNull(System.getenv("HEALTHMD_MANUAL_API_EIGHT_DAY_SHADOW_OUTPUT")))
        require(Files.isDirectory(parent))
        runOwner(Files.createDirectory(parent.resolve("reversed")), observed = true, reversedCaller = true)
    }

    @Test fun contiguousManualRangesCaptureEachNativeBodyAndCompleteRetainedPlan(): Unit = runBlocking {
        val output = contiguousRangeOutput("NATIVE")
        for (count in 3..7) {
            runOwner(Files.createDirectory(output.resolve(count.toString())), observed = false,
                reversedCaller = false, dayCount = count)
        }
    }

    @Test fun contiguousManualRangesCompareNodeBeforeNativeUploads(): Unit = runBlocking {
        val output = contiguousRangeOutput("SHADOW")
        for (count in 3..7) {
            runOwner(Files.createDirectory(output.resolve(count.toString())), observed = true,
                reversedCaller = false, dayCount = count)
        }
        runOwner(Files.createDirectory(output.resolve("5-reversed")), observed = true, reversedCaller = true, dayCount = 5)
    }

    private fun contiguousRangeOutput(mode: String): Path {
        assumeTrue("Explicit synthetic contiguous manual API owner only",
            System.getenv("HEALTHMD_CHARACTERIZE_MANUAL_API_CONTIGUOUS_$mode") == "1")
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_MANUAL_API_CONTIGUOUS_${mode}_OUTPUT")))
        require(output.isAbsolute && Files.isDirectory(output) && output.toRealPath() == output &&
            Files.list(output).use { !it.findAny().isPresent })
        return output
    }

    private suspend fun runOwner(output: Path, observed: Boolean, reversedCaller: Boolean, dayCount: Int = 8) {
        require(dayCount in 3..8)
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        val property = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val oldLibrary = System.getProperty(property)
        val oldZone = TimeZone.getDefault()
        val zone = ZoneId.of("UTC")
        val first = LocalDate.of(2026, 7, 27)
        val dates = List(dayCount) { first.plusDays(it.toLong()) }
        val callerDates = if (reversedCaller) dates.reversed() else dates
        val shouldObserve = observed && !reversedCaller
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
        var registryReads = 0
        var candidateCalls = 0
        var hostCreations = 0
        var candidatePlan: ExportArtifactPlan? = null
        var host: TypeScriptDailyShadowProcessHost? = null
        var traceOrdinal = 0
        val acceptedFrames = mutableListOf<JsonObject>()
        val fixtureBytes = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-manual-api-eight-day-native-capture-v1.json"))
        assertEquals(46371, fixtureBytes.size)
        assertEquals("f0f2dea27360dce566ecdd2fe90e0f67579deafec922a39eaf6eb6d6f080f6c2", sha256Hex(fixtureBytes))
        val fixture = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixtureBytes)).jsonObject.getValue("case").jsonObject
        fun fixtureText(name: String) = fixture.getValue(name).jsonPrimitive.content
        val rangeOracle = if (dayCount == 8) null else {
            val oraclePath = TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-frozen-api-success-range-rust-v1.json")
            val bytes = Files.readAllBytes(oraclePath)
            assertEquals("bc494736b78f153cd4a0230630b6a1b663b1ec94f42953209bbf2f954bb32cc5", sha256Hex(bytes))
            val manifest = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
            assertEquals("healthmd.migration.android-v4-api-success-range-rust/v1", manifest.getValue("schema").jsonPrimitive.content)
            assertEquals(sha256Hex(fixtureBytes), manifest.getValue("donor_sha256").jsonPrimitive.content)
            manifest.getValue("cases").jsonArray.map { it.jsonObject }.single {
                it.getValue("count").jsonPrimitive.int == dayCount && !it.getValue("gap").jsonPrimitive.boolean &&
                    it.getValue("cancel_after_probe") is JsonNull
            }
        }

        var semanticBatches = 0
        var result: ExportResult? = null
        fun bytes(name: String, content: ByteArray) { Files.write(output.resolve(name), content, CREATE_NEW) }
        fun json(name: String, content: JsonElement) = bytes(name, content.toString().encodeToByteArray())
        fun observe() = json("observation.json", buildJsonObject {
            put("sdk_dates", dateArray(sdkDates)); put("exercise_dates", dateArray(exerciseDates))
            put("configuration_reads", configurationReads); put("provider_reads", providerReads)
            put("attribution_reads", attributionReads); put("clock_reads", clockReads); put("zone_reads", zoneReads)
            put("id_reads", idReads); put("candidate_creations", candidateCreations); put("candidate_evidence", evidence.size)
            put("candidate_calls", candidateCalls); put("registry_reads", registryReads); put("host_creations", hostCreations)
            put("observer_enabled", observed); put("original_caller_reversed", reversedCaller)
            put("observed_packet_count", acceptedFrames.size)
            put("host_close_calls", host?.closeCalls ?: 0); put("host_cancel_calls", host?.cancelCalls ?: 0)
            put("request_count", requests.size); put("upload_count", payloads.size); put("semantic_batch_count", semanticBatches)
            put("result_success_count", result?.successCount); put("result_total_count", result?.totalCount)
            put("result_failure_count", result?.failedDateDetails?.size); put("cancelled", result?.wasCancelled)
        })
        json("source-inputs.json", buildJsonObject {
            put("sdk_dates", dateArray(dates)); put("step_counts", JsonArray(steps.values.map(::JsonPrimitive)))
            if (observed) put("original_requested_dates", dateArray(callerDates))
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
            assertEquals(!reversedCaller, QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(callerDates, settings))
            val settingsStore = mockk<SettingsRepository>()
            coEvery { settingsStore.getSelectedHealthProviderId() } coAnswers { providerReads++; "health_connect" }
            coEvery { settingsStore.getSleepDayAttribution() } coAnswers { attributionReads++; SleepDayAttribution.NIGHT_BEGINS }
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
                    if (shouldObserve) {
                        assertEquals(List(4) { 1 }, listOf(candidateCreations, candidateCalls, registryReads, hostCreations))
                        assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
                        assertEquals(checkNotNull(nativePlan), checkNotNull(candidatePlan))
                        assertEquals(1, checkNotNull(host).closeCalls); assertEquals(0, checkNotNull(host).cancelCalls)
                        assertFalse(checkNotNull(host).isProcessAlive)
                        assertTrue(acceptedFrames.isNotEmpty())
                    } else {
                        assertEquals(List(4) { 0 }, listOf(candidateCreations, candidateCalls, registryReads, hostCreations))
                        assertTrue(evidence.isEmpty()); assertTrue(acceptedFrames.isEmpty()); assertNull(host)
                    }
                    return APIExportUploadResult(202)
                }
            }
            val observer = QualifiedForegroundApiTypeScriptShadow.observer(
                enabled = observed,
                candidate = {
                    candidateCreations++
                    assertTrue(shouldObserve)
                    assertTrue(payloads.isEmpty())
                    val planner = NativeTypeScriptApiShadowPlanner(
                        registryProvider = { request ->
                            registryReads++
                            assertTrue(payloads.isEmpty())
                            core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                        },
                        hostFactory = {
                            hostCreations++
                            assertTrue(payloads.isEmpty())
                            val process = TypeScriptDailyShadowProcessHost().also { host = it }
                            object : TypeScriptDailyShadowHostClient {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    val index = traceOrdinal++
                                    val tag = ordinal(index)
                                    bytes("host-control-$tag.json", controlJSON.encodeToByteArray())
                                    bytes("host-chunk-$tag.txt", chunkBase64.encodeToByteArray())
                                    val response = process.execute(controlJSON, chunkBase64)
                                    bytes("host-response-$tag.json", response.encodeToByteArray())
                                    acceptedFrames += buildJsonObject {
                                        put("ordinal", index); put("control_utf8", controlJSON)
                                        put("chunk_base64", chunkBase64); put("response_utf8", response)
                                        put("control_sha256", sha256Hex(controlJSON.encodeToByteArray()))
                                        put("chunk_sha256", sha256Hex(chunkBase64.encodeToByteArray()))
                                        put("response_sha256", sha256Hex(response.encodeToByteArray()))
                                    }
                                    json("host-observed-frame-$tag.json", acceptedFrames.last())
                                    return response
                                }
                                override fun cancel() = process.cancel()
                                override fun close() = process.close()
                            }
                        },
                    )
                    APITypeScriptCandidatePlanner { request ->
                        candidateCalls++
                        assertTrue(payloads.isEmpty())
                        assertEquals(dates, request.requestedDates)
                        assertEquals(requests.first().records, request.records)
                        assertTrue(request.failedDateDetails.isEmpty()); assertNull(request.suppliedPin)
                        assertEquals("android-frozen-v4", request.captureContext?.exportProfileID)
                        assertEquals(checkNotNull(nativePlan), checkNotNull(filteredRustPlan))
                        planner.plan(request).also { candidatePlan = it }
                    }
                },
                evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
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
                    native.plan(request).also { nativePlan = it; json("native-plan.json", planJson(it)) }
                },
                rustPlanner = APIExportRustPlanner { request ->
                    requests += request
                    rust.plan(request).also { filteredRustPlan = it.plan; json("rust-plan.json", planJson(it.plan)) }
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add), idSource = APIExportIdSource { idReads++; ids },
                clock = { clockReads++; exportedAt }, zoneIdProvider = { zoneReads++; zone },
                foregroundTypeScriptShadowObserver = observer,
            )
            result = withInteractiveRouteConsent {
                runner.exportForegroundDates(callerDates, settings) { current, total, day -> progress += Triple(current, total, day) }
            }
            observe()
            assertEquals(dates, sdkDates)
            assertEquals(dates, exerciseDates)
            assertEquals(List(6) { 1 }, listOf(configurationReads, providerReads, attributionReads, clockReads, zoneReads, idReads))
            val request = requests.first()
            assertEquals(2, requests.size)
            assertSame(request, requests.last())
            assertEquals(dates, request.requestedDates)
            assertEquals(dates.map { HealthData(it, activity = ActivityData(steps = steps.getValue(it).toInt())) }, request.records)
            assertTrue(request.failedDateDetails.isEmpty())
            assertNull(request.suppliedPin)
            assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS), request.captureContext)
            assertEquals(AndroidExportProfile.android_frozen_v4, request.profile)
            assertEquals(7, request.maxDaysPerBatch)
            assertEquals(8_388_608uL, request.maxEncodedBytes)
            val selected = checkNotNull(nativePlan)
            val retained = checkNotNull(filteredRustPlan)
            assertEquals(selected, retained)
            assertTrue(ExportArtifactPlanComparator().compare(selected, retained).matches)
            assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
            val expectedFull = if (rangeOracle == null) {
                assertEquals(Json.parseToJsonElement(fixtureText("native_api_plan_utf8")), planJson(selected))
                Json.parseToJsonElement(fixtureText("artifact_plan_utf8")).jsonObject
            } else {
                val finish = rangeOracle.getValue("finish").jsonArray.first().jsonObject
                assertTrue(finish.getValue("ok").jsonPrimitive.boolean)
                val bytes = Base64.getDecoder().decode(finish.getValue("bytes_base64").jsonPrimitive.content)
                assertEquals(finish.getValue("sha256").jsonPrimitive.content, sha256Hex(bytes))
                assertEquals(rangeOracle.getValue("semantic_result_sha256").jsonPrimitive.content,
                    sha256Hex(Files.readAllBytes(output.resolve("semantic-result.json"))))
                Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
            }
            assertEquals(expectedFull, planJson(checkNotNull(fullRustPlan)))
            if (shouldObserve) {
                val actualHost = checkNotNull(host)
                assertEquals(List(4) { 1 }, listOf(candidateCreations, candidateCalls, registryReads, hostCreations))
                assertEquals(selected, checkNotNull(candidatePlan))
                assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
                val expectedUploads = if (rangeOracle == null) {
                    assertEquals(8, fixture.getValue("semantic_batches_utf8").jsonArray.size)
                    assertEquals(1, fixture.getValue("render_batches_utf8").jsonArray.size)
                    (listOf("semantic_configuration" to fixtureText("semantic_configuration_utf8")) +
                        fixture.getValue("semantic_batches_utf8").jsonArray.map { "semantic_batch" to it.jsonPrimitive.content } +
                        listOf("render_configuration" to fixtureText("render_configuration_utf8")) +
                        fixture.getValue("render_batches_utf8").jsonArray.map { "render_batch" to it.jsonPrimitive.content })
                        .map { (kind, text) -> kind to text.encodeToByteArray() }
                } else {
                    fun captured(name: String) = Files.readAllBytes(output.resolve(name))
                    listOf("semantic_configuration" to captured("semantic-configuration.json")) +
                        List(dayCount) { "semantic_batch" to captured("semantic-batch-${ordinal(it)}.json") } +
                        listOf("render_configuration" to captured("render-configuration.json"),
                            "render_batch" to captured("render-batch-000.json"))
                }
                assertEquals(expectedUploads.size, actualHost.uploads.size)
                expectedUploads.zip(actualHost.uploads).forEach { (expected, actual) ->
                    assertEquals(expected.first, actual.first)
                    assertArrayEquals(expected.second, actual.second)
                    assertFalse(TypeScriptDailyShadowTestSupport.strictUtf8(actual.second).contains(endpoint))
                }
                val expectedSemantic = if (rangeOracle == null) fixtureText("semantic_result_utf8").encodeToByteArray()
                    else Files.readAllBytes(output.resolve("semantic-result.json"))
                val semantic = ByteArray(expectedSemantic.size)
                var nextOffset = 0
                actualHost.semanticReads.forEach { (offset, content) ->
                    assertEquals(nextOffset, offset)
                    content.copyInto(semantic, offset)
                    nextOffset += content.size
                }
                assertEquals(semantic.size, nextOffset)
                assertArrayEquals(expectedSemantic, semantic)
                val expectedSemanticHash = rangeOracle?.getValue("semantic_result_sha256")?.jsonPrimitive?.content
                    ?: "5398800d509e6e6e4b683293da0f8ceb4afd903ff16287d4d7fccaaee4249372"
                assertEquals(expectedSemanticHash, sha256Hex(semantic))
                assertEquals(1, actualHost.closeCalls); assertEquals(0, actualHost.cancelCalls)
                assertEquals(0L, actualHost.diagnosticBytes); assertFalse(actualHost.isProcessAlive)
                assertEquals(traceOrdinal, acceptedFrames.size)
                assertTrue(acceptedFrames.isNotEmpty())
                acceptedFrames.forEachIndexed { index, frame ->
                    assertEquals(index, frame.getValue("ordinal").jsonPrimitive.int)
                    assertTrue(Json.parseToJsonElement(frame.getValue("response_utf8").jsonPrimitive.content)
                        .jsonObject.getValue("ok").jsonPrimitive.boolean)
                }
                val controls = acceptedFrames.map { Json.parseToJsonElement(it.getValue("control_utf8").jsonPrimitive.content).jsonObject }
                assertEquals("open", controls.first().getValue("op").jsonPrimitive.content)
                assertEquals("disposeSession", controls.last().getValue("op").jsonPrimitive.content)
                assertEquals(1, controls.count { it.getValue("op").jsonPrimitive.content == "finishPlan" })
                assertEquals(checkNotNull(fullRustPlan).items.size,
                    controls.count { it.getValue("op").jsonPrimitive.content == "artifactDescriptor" })
                json("accepted-host-trace.json", buildJsonObject {
                    put("observed_packet_count", acceptedFrames.size)
                    put("frames", JsonArray(acceptedFrames))
                })
            } else {
                assertEquals(List(4) { 0 }, listOf(candidateCreations, candidateCalls, registryReads, hostCreations))
                assertTrue(evidence.isEmpty()); assertTrue(acceptedFrames.isEmpty()); assertNull(host)
            }
            val batchDates = dates.chunked(FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS)
            assertEquals(batchDates.size, selected.items.size)
            assertEquals(batchDates.size, payloads.size)
            for ((index, ownerDates) in batchDates.withIndex()) {
                val item = selected.items[index]
                assertEquals("api/${ids.requestId}-${index.toString().padStart(4, '0')}.json", item.relativePath)
                assertEquals(ExportArtifactWriteMode.api_post, item.writeMode)
                assertEquals("application/json", item.mediaType)
                assertArrayEquals(item.content, payloads[index])
                val expectedBody = if (rangeOracle == null) {
                    fixture.getValue("native_api_bodies_utf8").jsonArray[index].jsonPrimitive.content.encodeToByteArray()
                } else {
                    val expectedItem = expectedFull.getValue("items").jsonArray[dayCount + index].jsonObject
                    Base64.getDecoder().decode(expectedItem.getValue("content_base64").jsonPrimitive.content)
                }
                assertArrayEquals(expectedBody, payloads[index])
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
            assertEquals(dayCount, semanticBatches)
            assertEquals(dates.mapIndexed { index, day -> Triple(index + 1, dayCount, day.toString()) }, progress)
            assertEquals(dayCount, checkNotNull(result).successCount)
            assertEquals(dayCount, checkNotNull(result).totalCount)
            assertTrue(checkNotNull(result).failedDateDetails.isEmpty())
            assertFalse(checkNotNull(result).wasCancelled)
        } catch (error: Throwable) {
            if (!Files.exists(output.resolve("observation.json"))) observe()
            bytes("failure.txt", error.stackTraceToString().encodeToByteArray())
            throw error
        } finally {
            TimeZone.setDefault(oldZone)
            if (oldLibrary == null) System.clearProperty(property) else System.setProperty(property, oldLibrary)
        }
    }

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
