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
            assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(dates, settings))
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
                    assertEquals(0, candidateCreations)
                    return APIExportUploadResult(202)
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
                runner.exportForegroundDates(dates, settings) { current, total, day -> progress += Triple(current, total, day) }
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
            assertEquals(8, checkNotNull(result).successCount)
            assertEquals(8, checkNotNull(result).totalCount)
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
