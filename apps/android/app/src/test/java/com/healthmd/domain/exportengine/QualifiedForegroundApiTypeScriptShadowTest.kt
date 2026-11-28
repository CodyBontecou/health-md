package com.healthmd.domain.exportengine

import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.APIExportClient
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.APIExportOperationStore
import com.healthmd.data.export.APIExportRequestConfiguration
import com.healthmd.data.export.APIExportRequestHeader
import com.healthmd.data.export.APIExportUploader
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.apiExportCaptureSource
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepDayAttributionOverride
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.rawexport.withInteractiveRouteConsent
import com.healthmd.testing.FakeExportEntitlements
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.confirmVerified
import io.mockk.every
import io.mockk.mockk
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.Proxy
import java.nio.file.Files
import java.nio.file.Path
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

private const val NO_DATA_OWNER_RENDER_SHA256 = "b9143c5d7758df6d7fbe0e300ba9839c393651489e8738b1e067c6a11982d5b4"
private const val SINGLE_SUCCESS_OWNER_RENDER_SHA256 = "7a8a2c7b118bd8749dd4b71f407ed53be1dbceaee94639e8a55f72a898309741"
private const val TWO_SUCCESS_OWNER_RENDER_SHA256 = "bc05d3c4efd005de6684692b89205c99b2946629da98089e5fa9da3e0b50f9c5"

class QualifiedForegroundApiTypeScriptShadowTest {
    @Test fun onlyAnExplicitApiShadowDebugBuildConstructsAnObserver() {
        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild(true, "debug", "shadow"))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild(false, "debug", "shadow"))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild(true, "e2e", "shadow"))
        for (mode in listOf("legacy", "rust", "")) {
            val enabled = QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild(true, "debug", mode)
            assertNull(QualifiedForegroundApiTypeScriptShadow.observer(enabled, { error("Disabled host was created") }))
        }
    }

    @Test fun previewSelectionRequiresFlaggedE2eShadowAndSyntheticLaunch() {
        for (build in listOf("release", "debug", "e2e")) {
            for (engine in listOf("legacy", "shadow", "rust", "")) {
                for (enabled in listOf(false, true)) {
                    for (syntheticLaunch in listOf(false, true)) {
                        assertEquals(build == "e2e" && engine == "shadow" && enabled && syntheticLaunch,
                            QualifiedForegroundApiTypeScriptShadow.canSelectSyntheticPreview(build, engine, enabled, syntheticLaunch))
                    }
                }
            }
        }
    }

    @Test fun manualApiShadowKeepsBothNativePostsExactWithAnUnlabeledCapture(): Unit = runBlocking {
        requireOwningGate()
        val baseline = upload(Journey.DISABLED, statuses = listOf(503, 202))
        val shadow = upload(Journey.QUALIFIED, statuses = listOf(503, 202))
        assertEquals(baseline, shadow)
    }

    @Test fun absentManualConsentAndDuplicateDatesKeepTheIncumbentOnly(): Unit = runBlocking {
        requireOwningGate()
        val baseline = upload(Journey.DISABLED, statuses = listOf(202))
        for (journey in listOf(Journey.GENERIC, Journey.NO_CONSENT, Journey.DUPLICATE)) {
            assertEquals(baseline, upload(journey, statuses = listOf(202)))
        }
    }

    @Test fun manualMixedBodyApiComparesBeforeBothNativePosts(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.QUALIFIED, statuses = listOf(503, 202), captureId = "steps-body-bmi")
        Unit
    }

    @Test fun manualMixedBodyApiRetainsBothNativePostsWhenTheHostFailsAfterOpen(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.FAIL_AFTER_OPEN, statuses = listOf(503, 202), captureId = "steps-body-bmi")
        Unit
    }

    @Test fun manualMixedBodyApiKeepsExactIncumbentPostWithoutObservation(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.REFUSED_MIXED_BODY, statuses = listOf(503, 202), captureId = "steps-body-bmi")
        Unit
    }

    @Test fun manualApiStepsAndNoDataRangeComparesBeforeBothNativePosts(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.QUALIFIED, statuses = listOf(503, 202), noDataRange = true)
        Unit
    }

    @Test fun manualApiStepsAndNoDataRangePreservesNativePostsAfterOpenedHostFault(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.FAIL_AFTER_OPEN, statuses = listOf(503, 202), noDataRange = true)
        Unit
    }

    @Test fun manualApiStepsAndNoDataRangeKeepsExactNativePostsWithoutObservation(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.NO_CONSENT, statuses = listOf(503, 202), noDataRange = true)
        Unit
    }

    @Test fun manualApiRangeCallerCancellationClosesOpenedHostBeforeAnyPost(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.CANCEL_CALLER, statuses = emptyList(), noDataRange = true)
        Unit
    }

    @Test fun manualApiTwoSuccessfulDaysComparesBeforeBothNativePosts(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.QUALIFIED, statuses = listOf(503, 202), twoSuccessfulDays = true)
        Unit
    }

    @Test fun manualApiTwoSuccessfulDaysRetainsNativePostsAfterOpenedHostFault(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.FAIL_AFTER_OPEN, statuses = listOf(503, 202), twoSuccessfulDays = true)
        Unit
    }

    @Test fun manualApiTwoSuccessfulDaysKeepsExactNativePostsWithoutObservation(): Unit = runBlocking {
        requireOwningGate()
        upload(Journey.NO_CONSENT, statuses = listOf(503, 202), twoSuccessfulDays = true)
        Unit
    }

    @Test fun manualApiPreviewComparesTwoSuccessfulDaysWithoutOpeningEffects(): Unit = runBlocking {
        requireOwningGate()
        val fixture = TypeScriptTwoSuccessApiFixture.cases().single {
            it.text("case_id") == "steps-only-two-success-default"
        }
        verifyStepsPreview(
            fixture.request(), fixture.value, TWO_SUCCESS_OWNER_RENDER_SHA256, PreviewControl.REVERSED,
        )
    }

    @Test fun manualApiPreviewComparesOneSuccessfulDayWithoutOpeningEffects(): Unit = runBlocking {
        requireOwningGate()
        val fixture = ApiShadowFixture.cases().single {
            it.captured.id == "steps-only" &&
                it.text("max_encoded_bytes") == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES.toString()
        }
        val archivedRust = fixture.text("full_rust_artifact_plan_utf8")
        assertEquals("64c6751b3a397268c93ed3d3dc68f7ea74a15f5e5f87ecb645774797f6d79d41",
            sha256Hex(archivedRust.encodeToByteArray()))
        verifyStepsPreview(
            fixture.request(), fixture.variant, SINGLE_SUCCESS_OWNER_RENDER_SHA256, PreviewControl.DUPLICATE,
            rustOracle = apiOnly(archivedRust),
        )
    }

    @Test fun manualApiPreviewComparesThreeDaysWithInteriorNoDataWithoutOpeningEffects(): Unit = runBlocking {
        requireOwningGate()
        val path = TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-manual-api-three-day-native-capture-v1.json")
        val bytes = Files.readAllBytes(path)
        assertEquals(26456, bytes.size)
        assertEquals("0f96af3791b1f3f8be956a923ccd1c73ef18092f112afde137908892e59ebbd5", sha256Hex(bytes))
        val row = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
            .getValue("case").jsonObject
        assertEquals("utc-three-days-interior-no-health-data", row.getValue("id").jsonPrimitive.content)
        val captured = row.getValue("captured_request").jsonObject
        fun text(key: String) = captured.getValue(key).jsonPrimitive.content
        val dates = captured.getValue("requested_dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) }
        val records = captured.getValue("records_utf8").jsonArray.map {
            Json.decodeFromString(HealthData.serializer(), it.jsonPrimitive.content)
        }
        val failure = captured.getValue("failed_date_details").jsonArray.single().jsonObject
        val failedDate = LocalDate.parse(failure.getValue("date").jsonPrimitive.content)
        assertEquals(dates[1], failedDate)
        assertEquals("NO_HEALTH_DATA", failure.getValue("reason").jsonPrimitive.content)
        assertEquals(JsonNull, failure.getValue("error_details"))
        assertEquals(listOf(dates.first(), dates.last()), records.map(HealthData::date))
        val request = FrozenAPIExportRequest.capture(
            requestedDates = dates,
            records = records,
            failedDateDetails = listOf(FailedDateDetail(failedDate, ExportFailureReason.NO_HEALTH_DATA)),
            settings = Json.decodeFromString(ExportSettings.serializer(), text("settings_utf8")),
            mode = ExportEngineMode.shadow,
            ids = APIExportIds(text("request_id"), text("session_id")),
            calendarTimeZone = text("calendar_time_zone"),
            exportedAt = Instant.parse(text("exported_at")),
            maxDaysPerBatch = text("max_days_per_batch").toInt(),
            maxEncodedBytes = text("max_encoded_bytes_decimal").toULong(),
        )
        val nativeOracle = Json.parseToJsonElement(row.getValue("native_api_plan_utf8").jsonPrimitive.content).jsonObject
        val frames = JsonObject(row + ("native_api_plan" to nativeOracle))
        verifyStepsPreview(
            request, frames, "de36190863f4858b8581c3cb7497c438926fe7eb23ee1d91ec18b268d266aba6",
            PreviewControl.REVERSED, rustOracle = apiOnly(row.getValue("artifact_plan_utf8").jsonPrimitive.content),
        )
    }

    private enum class PreviewControl {
        DISABLED, QUALIFIED, REVERSED, DUPLICATE, PRELOADED, RUST_UNAVAILABLE, HOST_UNAVAILABLE,
    }

    private suspend fun verifyStepsPreview(
        requestFixture: FrozenAPIExportRequest,
        frames: JsonObject,
        ownerRenderSha256: String,
        callerControl: PreviewControl,
        rustOracle: JsonObject = frames.getValue("native_api_plan").jsonObject,
    ) {
        val expected = previewSteps(requestFixture, frames, ownerRenderSha256, rustOracle, PreviewControl.DISABLED)
        val controls = listOf(PreviewControl.QUALIFIED, callerControl, PreviewControl.PRELOADED,
            PreviewControl.RUST_UNAVAILABLE, PreviewControl.HOST_UNAVAILABLE)
        for (control in controls) {
            assertEquals("Preview changed for $control", expected,
                previewSteps(requestFixture, frames, ownerRenderSha256, rustOracle, control))
        }
    }

    private suspend fun previewSteps(
        requestFixture: FrozenAPIExportRequest,
        frames: JsonObject,
        ownerRenderSha256: String,
        rustOracle: JsonObject,
        control: PreviewControl,
    ): ExportPreview {
        val dates = requestFixture.requestedDates
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val events = mutableListOf<String>()
        val health = mockk<HealthRepository>()
        every { health.isBeforeFirstUnlock() } returns false
        coEvery { health.resolveCaptureContext(clock.zoneId, SleepDayAttributionOverride.StoredPreference) } coAnswers {
            events += "context"
            clock
        }
        for (date in dates) {
            coEvery {
                health.fetchHealthDataRange(listOf(date), any(), false, clock.zoneId, false,
                    clock.explicitSleepDayAttributionOverride, ExportDetailSelection())
            } coAnswers {
                events += "capture:$date"
                listOfNotNull(requestFixture.records.singleOrNull { it.date == date })
            }
        }
        val settings = requestFixture.settings.copy(
            exportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = "https://synthetic.invalid/preview-body-must-not-post",
            agentDataGatewayUrl = "https://synthetic.invalid/preview-gateway-must-not-post",
            executionSleepCaptureContext = if (control == PreviewControl.PRELOADED) clock else null,
            executionSleepCaptureAuthorityIsFrozen = control == PreviewControl.PRELOADED,
        )
        val credentials = mockk<APIExportCredentialStore>()
        val uploader = mockk<APIExportUploader>()
        val store = mockk<APIExportOperationStore>()
        val core = HealthMdCoreService()
        val envelope = APIExportEnvelopeBuilder(JsonExporter())
        val native = ProductionAPIExportNativePlanBuilder(envelope)
        val rust = HealthMdRustAPIExportPlanner(coreService = core)
        val expected = frames.getValue("native_api_plan").jsonObject
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        val observer = QualifiedForegroundApiTypeScriptShadow.observer(
            enabled = control != PreviewControl.DISABLED && QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild(),
            candidate = {
                events += "candidate"
                val candidate = NativeTypeScriptApiShadowPlanner(
                    TypeScriptApiShadowRegistryProvider {
                        core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                    },
                    TypeScriptDailyShadowHostFactory {
                        val host = TypeScriptDailyShadowProcessHost().also(hosts::add)
                        if (control != PreviewControl.HOST_UNAVAILABLE) host else
                            object : TypeScriptDailyShadowHostClient by host {
                                override fun execute(controlJSON: String, chunkBase64: String): String =
                                    error("Synthetic opened preview host unavailable")
                            }
                    },
                )
                APITypeScriptCandidatePlanner { request ->
                    assertEquals(dates, request.requestedDates)
                    assertEquals(requestFixture.records, request.records)
                    assertEquals(requestFixture.failedDateDetails, request.failedDateDetails)
                    assertEquals(clock.copy(exportProfileID = "android-frozen-v4"), request.captureContext)
                    assertNull(request.suppliedPin)
                    assertEquals("", request.settings.apiEndpointUrl)
                    assertEquals("", request.settings.agentDataGatewayUrl)
                    candidate.plan(request).also { ApiShadowFixture.assertPlan(expected, it) }
                }
            }, evidence = TypeScriptApiShadowEvidenceSink { evidence += it },
        )
        val nativePlans = mutableListOf<ExportArtifactPlan>()
        val runner = APIEndpointExportRunner(
            captureSource = apiExportCaptureSource(health),
            envelopeBuilder = envelope,
            uploader = uploader,
            credentialStore = credentials,
            policyResolver = ProfileScopedAPIExportEnginePolicyResolver(),
            nativePlanner = APIExportNativePlanBuilder { request ->
                events += "kotlin"
                assertNull(request.suppliedPin)
                assertEquals(requestFixture.records, request.records)
                assertEquals(requestFixture.failedDateDetails, request.failedDateDetails)
                if (dates.size == 2) assertTwoSuccessfulDaysQualification(request)
                else assertTrue(QualifiedForegroundApiTypeScriptShadow.admits(request))
                native.plan(request).also {
                    ApiShadowFixture.assertPlan(expected, it)
                    nativePlans += it
                }
            },
            rustPlanner = APIExportRustPlanner { request ->
                events += "rust"
                if (control == PreviewControl.RUST_UNAVAILABLE) error("Synthetic incumbent unavailable")
                rust.plan(request).also { ApiShadowFixture.assertPlan(rustOracle, it.plan) }
            },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
            idSource = APIExportIdSource { requestFixture.ids },
            clock = { requestFixture.exportedAt },
            zoneIdProvider = { clock.zoneId },
            operationStore = store,
            foregroundTypeScriptShadowObserver = observer,
        )
        val progress = mutableListOf<Triple<Int, Int, String>>()
        val callerDates = when (control) {
            PreviewControl.REVERSED -> dates.reversed()
            PreviewControl.DUPLICATE -> listOf(dates.single(), dates.single())
            else -> dates
        }
        val preview = runner.previewDates(callerDates, settings) { current, total, date ->
            progress += Triple(current, total, date)
        }
        confirmVerified(credentials, uploader, store)
        val captureOrder = dates.reversed()
        assertEquals(captureOrder.mapIndexed { index, date -> Triple(index + 1, dates.size, date.toString()) }, progress)
        assertEquals(dates.size, preview.requestedDateCount)
        assertEquals(requestFixture.records.size, preview.previewedDateCount)
        assertFalse(preview.isTruncated)
        val day = preview.days.single()
        assertEquals(dates, day.requestedDates)
        assertEquals(dates.first(), day.date)
        assertNull(day.failureReason)
        assertTrue(day.issues.isEmpty())
        assertTrue(day.sideEffects.isEmpty())
        val file = day.files.single()
        val item = nativePlans.single().items.single()
        assertEquals(ExportFormat.JSON, file.format)
        assertEquals(item.relativePath, file.relativePath)
        assertArrayEquals(item.content, file.content.encodeToByteArray())
        val expectedItem = expected.getValue("items").jsonArray.single().jsonObject
        assertEquals(expectedItem.getValue("byte_count").jsonPrimitive.int, file.byteCount)
        assertEquals(expectedItem.getValue("sha256").jsonPrimitive.content, item.sha256)

        val observes = control == PreviewControl.QUALIFIED || control == PreviewControl.HOST_UNAVAILABLE
        val context = if (control == PreviewControl.PRELOADED) emptyList() else listOf("context")
        assertEquals(context + captureOrder.map { "capture:$it" } + listOf("kotlin", "rust") +
            if (observes) listOf("candidate") else emptyList(), events)
        if (control == PreviewControl.RUST_UNAVAILABLE) assertTrue(diagnostics.single() is ShadowRustFailureDiagnostic)
        else assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
        if (!observes) {
            assertTrue(hosts.isEmpty())
            assertTrue(evidence.isEmpty())
        } else {
            val host = hosts.single()
            assertEquals(1, host.closeCalls)
            assertFalse(host.isProcessAlive)
            assertEquals(0L, host.diagnosticBytes)
            if (control == PreviewControl.HOST_UNAVAILABLE) {
                assertEquals(1, host.cancelCalls)
                assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE,
                    (evidence.single() as TypeScriptApiShadowEvidence.Failed).reason)
            } else {
                assertEquals(0, host.cancelCalls)
                assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
                assertExactRangeFrames(frames, host, ownerRenderSha256, archivedDayCap = requestFixture.maxDaysPerBatch)
            }
        }
        return preview
    }

    private enum class Journey {
        DISABLED, QUALIFIED, FAIL_AFTER_OPEN, CANCEL_CALLER, GENERIC, NO_CONSENT, DUPLICATE, REFUSED_MIXED_BODY,
    }

    private class CallerCancellationBoundary {
        val beforeRenderBatch = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
    }

    private data class OwnerOutcome(
        val result: ExportResult,
        val progress: List<Triple<Int, Int, String>>,
    )

    private fun requireOwningGate() {
        assumeTrue("Run in the explicit synthetic API foreground test lane",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_API") == "1")
        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        val library = requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY"))
        assertTrue(Files.isRegularFile(Path.of(library)))
        assertEquals(library, System.getProperty("uniffi.component.healthmd_core_uniffi.libraryOverride"))
        assertEquals(ExportEngineMode.shadow, ProfileScopedAPIExportEnginePolicyResolver().resolve().mode)
    }

    private suspend fun upload(
        journey: Journey,
        statuses: List<Int>,
        captureId: String = "steps-only",
        noDataRange: Boolean = false,
        twoSuccessfulDays: Boolean = false,
    ): OwnerOutcome? {
        val fixture = ApiShadowFixture.cases().single {
            it.captured.id == captureId &&
                it.text("max_encoded_bytes") == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES.toString()
        }
        val isMixedBody = captureId == "steps-body-bmi"
        val observes = journey == Journey.QUALIFIED || journey == Journey.FAIL_AFTER_OPEN
        val cancellation = if (journey == Journey.CANCEL_CALLER) CallerCancellationBoundary() else null
        val range = if (noDataRange) TypeScriptMixedApiFixture.cases().single {
            it.text("case_id") == "steps-only-none-default"
        } else null
        val twoSuccess = if (twoSuccessfulDays) TypeScriptTwoSuccessApiFixture.cases().single {
            it.text("case_id") == "steps-only-two-success-default"
        } else null
        val rangePlan = range?.value ?: twoSuccess?.value
        val fixed = range?.request() ?: twoSuccess?.request() ?: fixture.request()
        val data = fixed.records.first()
        val day = data.date
        val dates = fixed.requestedDates
        if (rangePlan != null) {
            assertEquals(listOf(day, day.plusDays(1)), dates)
            assertEquals(2, fixed.maxDaysPerBatch)
            if (twoSuccess != null) {
                assertEquals(listOf(data, data.copy(date = dates.last())), fixed.records)
                assertTrue(fixed.failedDateDetails.isEmpty())
            }
        }
        // This is the ordinary historical context shape produced by HealthRepositoryImpl.
        val captureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        assertNull(captureContext.exportProfileID)
        val loopback = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))
        val events = CopyOnWriteArrayList<String>()
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        MockWebServer().use { server ->
            server.start(loopback, 0)
            val endpoint = "http://127.0.0.1:${server.port}/synthetic-api"
            statuses.forEach { server.enqueue(MockResponse().setResponseCode(it)) }
            val client = OkHttpClient.Builder()
                .proxy(Proxy.NO_PROXY)
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)
                .dns(object : Dns {
                    override fun lookup(hostname: String): List<InetAddress> {
                        check(hostname == "127.0.0.1")
                        return listOf(loopback)
                    }
                })
                .callTimeout(10, TimeUnit.SECONDS)
                .addInterceptor { chain ->
                    val request = chain.request()
                    check(request.url.toString() == endpoint)
                    events += "post"
                    chain.proceed(request)
                }.build()
            try {
                val core = HealthMdCoreService()
                val health = mockk<HealthRepository>()
                every { health.isBeforeFirstUnlock() } returns false
                coEvery { health.resolveCaptureContext(captureContext.zoneId, SleepDayAttributionOverride.StoredPreference) } coAnswers {
                    events += "context"
                    captureContext
                }
                dates.forEach { date ->
                    coEvery {
                        health.fetchHealthDataRange(listOf(date), any(), false, captureContext.zoneId, false,
                            captureContext.explicitSleepDayAttributionOverride, ExportDetailSelection())
                    } coAnswers {
                        events += if (rangePlan == null) "capture" else "capture:$date"
                        // The production source derives NO_HEALTH_DATA when the range has no record for this date.
                        listOfNotNull(fixed.records.singleOrNull { it.date == date })
                    }
                }
                val auth = "Bearer synthetic-foreground-token"
                val header = APIExportRequestHeader("X-Synthetic-Owner", "synthetic-owner-header")
                val fingerprint = "a".repeat(64)
                val gateway = "https://synthetic.invalid/private-gateway"
                val configuration = APIExportRequestConfiguration(endpoint, auth, listOf(header), fingerprint)
                val credentials = mockk<APIExportCredentialStore>()
                coEvery { credentials.requestConfiguration(endpoint) } coAnswers {
                    events += "credentials"
                    configuration
                }
                val input = fixture.captured.settings()
                val settings = input.copy(
                    dataTypes = input.dataTypes.copy(workouts = false),
                    exportTarget = ExportTarget.API_ENDPOINT,
                    apiEndpointUrl = endpoint,
                    agentDataGatewayUrl = gateway,
                    executionSleepCaptureAuthorityIsFrozen = false,
                    executionSleepCaptureContext = null,
                )
                val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
                val nativeRequests = mutableListOf<FrozenAPIExportRequest>()
                val rustRequests = mutableListOf<FrozenAPIExportRequest>()
                val candidateRequests = mutableListOf<FrozenAPIExportRequest>()
                val nativePlans = mutableListOf<ExportArtifactPlan>()
                val rustPlans = mutableListOf<ExportArtifactPlan>()
                val candidatePlans = mutableListOf<ExportArtifactPlan>()
                val requestsBeforeCandidate = mutableListOf<Int>()
                val rustDiagnostics = mutableListOf<ShadowExportDiagnostic>()
                var candidateCreations = 0
                val observer = QualifiedForegroundApiTypeScriptShadow.observer(
                    enabled = journey != Journey.DISABLED && QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild(),
                    candidate = {
                        candidateCreations++
                        val planner = NativeTypeScriptApiShadowPlanner(
                            TypeScriptApiShadowRegistryProvider { request ->
                                core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                            },
                            TypeScriptDailyShadowHostFactory {
                                val host = TypeScriptDailyShadowProcessHost().also(hosts::add)
                                if (journey != Journey.FAIL_AFTER_OPEN && cancellation == null) {
                                    host
                                } else {
                                    object : TypeScriptDailyShadowHostClient by host {
                                        override fun execute(controlJSON: String, chunkBase64: String): String {
                                            val control = Json.parseToJsonElement(controlJSON).jsonObject
                                            val op = control.getValue("op").jsonPrimitive.content
                                            if (op == "beginInput") {
                                                if (journey == Journey.FAIL_AFTER_OPEN) error("Synthetic opened API host is unavailable")
                                                if (cancellation != null && control.getValue("kind").jsonPrimitive.content == "render_batch") {
                                                    cancellation.beforeRenderBatch.complete(Unit)
                                                    check(cancellation.release.await(45, TimeUnit.SECONDS))
                                                    error("Caller cancellation did not interrupt the opened API host exchange")
                                                }
                                            }
                                            return host.execute(controlJSON, chunkBase64)
                                        }
                                    }
                                }
                            },
                        )
                        APITypeScriptCandidatePlanner { request ->
                            events += "candidate"
                            candidateRequests += request
                            requestsBeforeCandidate += server.requestCount
                            planner.plan(request).also { candidatePlans += it }
                        }
                    }, evidence = TypeScriptApiShadowEvidenceSink { evidence += it },
                )
                if (journey == Journey.REFUSED_MIXED_BODY || rangePlan != null) assertNotNull(observer)
                val envelope = APIExportEnvelopeBuilder(JsonExporter())
                val nativeBuilder = ProductionAPIExportNativePlanBuilder(envelope)
                val rustBuilder = HealthMdRustAPIExportPlanner(coreService = core)
                val runner = APIEndpointExportRunner(
                    captureSource = apiExportCaptureSource(health),
                    envelopeBuilder = envelope,
                    uploader = APIExportClient(client, FakeExportEntitlements()),
                    credentialStore = credentials,
                    policyResolver = ProfileScopedAPIExportEnginePolicyResolver(),
                    nativePlanner = APIExportNativePlanBuilder { request ->
                        events += "kotlin"
                        nativeRequests += request
                        nativeBuilder.plan(request).also { nativePlans += it }
                    },
                    rustPlanner = APIExportRustPlanner { request ->
                        events += "rust"
                        rustRequests += request
                        rustBuilder.plan(request).also { rustPlans += it.plan }
                    },
                    diagnosticSink = ShadowExportDiagnosticSink(rustDiagnostics::add),
                    idSource = APIExportIdSource { fixed.ids },
                    clock = { fixed.exportedAt },
                    zoneIdProvider = { captureContext.zoneId },
                    foregroundTypeScriptShadowObserver = observer,
                )
                val progress = mutableListOf<Triple<Int, Int, String>>()
                val onProgress: (Int, Int, String) -> Unit = { index, total, date -> progress += Triple(index, total, date) }
                if (cancellation != null) {
                    coroutineScope {
                        val caller = launch {
                            withInteractiveRouteConsent { runner.exportForegroundDates(dates, settings, onProgress) }
                            error("Cancelled foreground API call unexpectedly returned")
                        }
                        try {
                            withTimeout(30_000) { cancellation.beforeRenderBatch.await() }
                            assertTrue(hosts.single().isProcessAlive)
                            assertEquals(0, server.requestCount)
                            withTimeout(10_000) { caller.cancelAndJoin() }
                            assertTrue(caller.isCancelled)
                        } finally {
                            caller.cancel()
                            cancellation.release.countDown()
                        }
                    }

                    assertEquals(0, server.requestCount)
                    assertEquals(listOf("credentials", "context") + dates.map { "capture:$it" } +
                        listOf("kotlin", "rust", "candidate"), events.toList())
                    assertEquals(dates.mapIndexed { index, date -> Triple(index + 1, dates.size, date.toString()) }, progress)
                    coVerify(exactly = 1) { credentials.requestConfiguration(endpoint) }
                    assertEquals(1, candidateCreations)
                    assertEquals(listOf(0), requestsBeforeCandidate)
                    assertTrue(candidatePlans.isEmpty())
                    assertTrue(evidence.isEmpty())

                    val specimen = requireNotNull(range)
                    val expected = specimen.value.getValue("native_api_plan").jsonObject
                    val native = nativeRequests.single()
                    assertSame(native, rustRequests.single())
                    assertNoDataRangeQualification(native)
                    assertEquals(7, native.maxDaysPerBatch)
                    assertEquals(8_388_608uL, native.maxEncodedBytes)
                    ApiShadowFixture.assertPlan(expected, nativePlans.single())
                    ApiShadowFixture.assertPlan(expected, rustPlans.single())
                    assertTrue((rustDiagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)

                    val candidate = candidateRequests.single()
                    assertEquals(native.ids, candidate.ids)
                    assertEquals(native.requestedDates, candidate.requestedDates)
                    assertEquals(native.failedDateDetails, candidate.failedDateDetails)
                    assertEquals(captureContext.copy(exportProfileID = native.profile.publicProfileId), candidate.captureContext)
                    assertNull(candidate.suppliedPin)
                    assertEquals("", candidate.settings.apiEndpointUrl)
                    assertEquals("", candidate.settings.agentDataGatewayUrl)
                    val host = hosts.single()
                    assertEquals(1, host.cancelCalls)
                    assertEquals(1, host.closeCalls)
                    assertFalse(host.isProcessAlive)
                    assertEquals(0L, host.diagnosticBytes)
                    assertExactRangeFrames(specimen.value, host, NO_DATA_OWNER_RENDER_SHA256, beforeRenderBatch = true)
                    assertNoTransportSecrets(host, listOf(endpoint, auth, header.name, header.value, gateway, fingerprint))
                    return null
                }
                val result = when (journey) {
                    Journey.GENERIC -> withInteractiveRouteConsent { runner.exportDates(listOf(day), settings, onProgress) }
                    Journey.NO_CONSENT, Journey.REFUSED_MIXED_BODY ->
                        runner.exportForegroundDates(dates, settings, onProgress)
                    Journey.DUPLICATE -> withInteractiveRouteConsent {
                        runner.exportForegroundDates(listOf(day, day), settings, onProgress)
                    }
                    else -> withInteractiveRouteConsent { runner.exportForegroundDates(dates, settings, onProgress) }
                }

                if (range == null) {
                    assertTrue(result.isFullSuccess)
                } else {
                    assertTrue(result.isPartialSuccess)
                    assertFalse(result.wasCancelled)
                    assertEquals(1, result.successCount)
                    assertEquals(2, result.totalCount)
                }
                assertEquals(ExportTarget.API_ENDPOINT, result.target)
                assertEquals(202, result.httpStatusCode)
                assertEquals(dates.mapIndexed { index, date -> Triple(index + 1, dates.size, date.toString()) }, progress)
                coVerify(exactly = 1) { credentials.requestConfiguration(endpoint) }
                val expected = (rangePlan ?: fixture.variant).getValue("native_api_plan").jsonObject
                val native = nativeRequests.single()
                assertSame(native, rustRequests.single())
                assertEquals(captureContext, native.captureContext)
                assertEquals(7, native.maxDaysPerBatch)
                assertEquals(8_388_608uL, native.maxEncodedBytes)
                ApiShadowFixture.assertPlan(expected, nativePlans.single())
                if (range != null) {
                    assertEquals(dates, native.requestedDates)
                    assertEquals(listOf(data), native.records)
                    val failure = FailedDateDetail(dates.last(), ExportFailureReason.NO_HEALTH_DATA)
                    assertEquals(listOf(failure), native.failedDateDetails)
                    assertEquals(listOf(failure), result.failedDateDetails)
                    assertNoDataRangeQualification(native)
                    assertNull(native.suppliedPin)
                    ApiShadowFixture.assertPlan(expected, rustPlans.single())
                    val archived = range.value.getValue("rust_native_units_full_plan").jsonObject
                    ApiShadowFixture.assertPlan(apiOnly(archived.toString()), nativePlans.single())
                    assertTrue((rustDiagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
                } else if (twoSuccess != null) {
                    assertFalse(result.wasCancelled)
                    assertEquals(2, result.successCount)
                    assertEquals(2, result.totalCount)
                    assertTrue(result.failedDateDetails.isEmpty())
                    assertEquals(dates, native.requestedDates)
                    assertEquals(fixed.records, native.records)
                    assertTrue(native.failedDateDetails.isEmpty())
                    assertTwoSuccessfulDaysQualification(native)
                    assertNull(native.suppliedPin)
                    ApiShadowFixture.assertPlan(expected, rustPlans.single())
                    val archived = twoSuccess.text("rust_native_units_full_plan")
                    assertEquals("e26d6d6b2f13ebdc08b73513d0ef95458406427aeaa74d492b7b0697bb14fb64",
                        sha256Hex(archived.encodeToByteArray()))
                    ApiShadowFixture.assertPlan(apiOnly(archived), nativePlans.single())
                    assertTrue((rustDiagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
                } else if (isMixedBody) {
                    assertEquals(data, native.records.single())
                    assertNull(native.suppliedPin)
                    // Shape admission is independent of the runner's manual consent gate.
                    assertTrue(QualifiedForegroundApiTypeScriptShadow.admits(native))
                    assertRetainedMixedRustDifference(fixture, nativePlans.single(), rustPlans.single(), rustDiagnostics)
                } else {
                    ApiShadowFixture.assertPlan(expected, rustPlans.single())
                }
                val item = nativePlans.single().items.single()
                val compareEvents = if (observes) listOf("candidate") else emptyList()
                val captures = if (rangePlan == null) listOf("capture") else dates.map { "capture:$it" }
                assertEquals(listOf("credentials", "context") + captures + listOf("kotlin", "rust") +
                    compareEvents + List(statuses.size) { "post" }, events.toList())
                val expectedBytes = when {
                    range != null -> 972
                    twoSuccess != null -> 1344
                    isMixedBody -> 1061
                    else -> 864
                }
                assertEquals(statuses.size, server.requestCount)
                repeat(statuses.size) {
                    val post = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
                    assertEquals("POST", post.method)
                    assertEquals("/synthetic-api", post.path)
                    assertEquals("application/json; charset=utf-8", post.getHeader("Content-Type"))
                    assertEquals("application/json", post.getHeader("Accept"))
                    assertEquals("Health.md Android API Export", post.getHeader("User-Agent"))
                    assertEquals(auth, post.getHeader("Authorization"))
                    assertEquals(header.value, post.getHeader(header.name))
                    val bytes = post.body.readByteArray()
                    assertArrayEquals(item.content, bytes)
                    assertEquals(expectedBytes, bytes.size)
                    assertEquals(item.sha256, sha256Hex(bytes))
                }

                if (observes) {
                    assertEquals(1, candidateCreations)
                    val candidate = candidateRequests.single()
                    assertEquals(listOf(0), requestsBeforeCandidate)
                    assertEquals(captureContext.copy(exportProfileID = native.profile.publicProfileId), candidate.captureContext)
                    assertEquals(native.records.size, candidate.records.size)
                    native.records.zip(candidate.records).forEach { (original, supplied) ->
                        assertSame(original, supplied)
                    }
                    assertEquals(native.settings.copy(executionSleepCaptureContext = candidate.captureContext), candidate.settings)
                    assertEquals("", candidate.settings.apiEndpointUrl)
                    assertEquals("", candidate.settings.agentDataGatewayUrl)
                    assertEquals(native.ids, candidate.ids)
                    assertEquals(native.requestedDates, candidate.requestedDates)
                    assertEquals(native.failedDateDetails, candidate.failedDateDetails)
                    val host = hosts.single()
                    assertEquals(1, host.closeCalls)
                    assertFalse(host.isProcessAlive)
                    assertEquals(0L, host.diagnosticBytes)
                    if (journey == Journey.FAIL_AFTER_OPEN) {
                        assertEquals(1, host.cancelCalls)
                        assertTrue(host.uploads.isEmpty())
                        assertTrue(host.semanticReads.isEmpty())
                        assertTrue(candidatePlans.isEmpty())
                        assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE,
                            (evidence.single() as TypeScriptApiShadowEvidence.Failed).reason)
                        return OwnerOutcome(result, progress.toList())
                    }
                    assertEquals(0, host.cancelCalls)
                    ApiShadowFixture.assertPlan(expected, candidatePlans.single())
                    assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
                    assertNoTransportSecrets(host, listOf(endpoint, auth, header.name, header.value, gateway, fingerprint))
                    val render = host.uploads.single { it.first == "render_configuration" }.second
                    val api = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(render))
                        .jsonObject.getValue("api").jsonObject
                    assertEquals(7, api.getValue("max_days_per_batch").jsonPrimitive.int)
                    assertEquals(8_388_608, api.getValue("max_encoded_bytes").jsonPrimitive.int)
                    if (range != null) assertExactRangeFrames(range.value, host, NO_DATA_OWNER_RENDER_SHA256)
                    if (twoSuccess != null) assertExactRangeFrames(twoSuccess.value, host, TWO_SUCCESS_OWNER_RENDER_SHA256)
                    if (isMixedBody) {
                        assertEquals(1508, render.size)
                        assertEquals("fc19d24d863ae8b133560f0518cc95195f74bb423c9c9be7e8b9c166299a4c9f",
                            sha256Hex(render))
                    }
                } else {
                    assertEquals(0, candidateCreations)
                    assertTrue(candidateRequests.isEmpty())
                    assertTrue(candidatePlans.isEmpty())
                    assertTrue(hosts.isEmpty())
                    assertTrue(evidence.isEmpty())
                }
                return OwnerOutcome(result, progress.toList())
            } finally {
                for (host in hosts) if (host.isProcessAlive) host.close()
                client.connectionPool.evictAll()
            }
        }
    }

    private fun assertNoDataRangeQualification(request: FrozenAPIExportRequest) {
        val dates = request.requestedDates
        val first = dates.first()
        val second = dates.last()
        val record = request.records.single()
        val failure = request.failedDateDetails.single()
        assertTrue(QualifiedForegroundApiTypeScriptShadow.admits(request))
        assertTrue(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(dates))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(listOf(first, first)))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(dates.reversed()))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(listOf(first, second.plusDays(1))))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(dates + second.plusDays(1)))

        fun rejects(
            records: List<HealthData> = request.records,
            failures: List<FailedDateDetail> = request.failedDateDetails,
            settings: ExportSettings = request.settings,
            cap: Int = request.maxDaysPerBatch,
        ) {
            val other = FrozenAPIExportRequest.capture(
                requestedDates = dates, records = records, failedDateDetails = failures,
                settings = settings, mode = request.mode, ids = request.ids,
                calendarTimeZone = request.calendarTimeZone, exportedAt = request.exportedAt,
                maxDaysPerBatch = cap, maxEncodedBytes = request.maxEncodedBytes,
            )
            assertFalse(QualifiedForegroundApiTypeScriptShadow.admits(other))
        }
        rejects(failures = listOf(failure.copy(errorDetails = "synthetic detail")))
        rejects(failures = listOf(failure.copy(reason = ExportFailureReason.ACCESS_DENIED)))
        rejects(records = listOf(record.copy(date = second)), failures = listOf(failure.copy(date = first)))
        rejects(records = listOf(record, record.copy(date = second, activity = record.activity.copy(steps = -1))),
            failures = emptyList())
        rejects(settings = request.settings.copy(metricSelection = request.settings.metricSelection.copy(enabledMetrics = setOf("steps"))))
        rejects(cap = 2)
    }

    private fun assertTwoSuccessfulDaysQualification(request: FrozenAPIExportRequest) {
        val dates = request.requestedDates
        val records = request.records
        assertTrue(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(dates))
        assertTrue(QualifiedForegroundApiTypeScriptShadow.admits(request))

        fun rejects(
            changed: List<HealthData> = records,
            settings: ExportSettings = request.settings,
            cap: Int = request.maxDaysPerBatch,
        ) {
            val refused = FrozenAPIExportRequest.capture(
                requestedDates = dates, records = changed, failedDateDetails = emptyList(),
                settings = settings, mode = request.mode, ids = request.ids,
                calendarTimeZone = request.calendarTimeZone, exportedAt = request.exportedAt,
                maxDaysPerBatch = cap, maxEncodedBytes = request.maxEncodedBytes,
            )
            assertFalse(QualifiedForegroundApiTypeScriptShadow.admits(refused))
        }
        val second = records.last()
        rejects(changed = listOf(records.first(), second.copy(activity = second.activity.copy(steps = -1))))
        rejects(changed = listOf(records.first(), second.copy(body = second.body.copy(weight = 81.0))))
        rejects(settings = request.settings.copy(metricSelection = request.settings.metricSelection.copy(enabledMetrics = setOf("steps"))))
        rejects(cap = 2)
    }

    private fun assertNoTransportSecrets(host: TypeScriptDailyShadowProcessHost, sentinels: List<String>) {
        val transportInputs = host.uploads.map { TypeScriptDailyShadowTestSupport.strictUtf8(it.second) }
        for (sentinel in sentinels) {
            assertFalse(transportInputs.any { it.contains(sentinel) })
        }
    }

    private fun assertExactRangeFrames(
        sample: JsonObject,
        host: TypeScriptDailyShadowProcessHost,
        ownerRenderSha256: String,
        beforeRenderBatch: Boolean = false,
        archivedDayCap: Int = 2,
    ) {
        fun text(key: String) = sample.getValue(key).jsonPrimitive.content
        fun texts(key: String) = sample.getValue(key).jsonArray.map { it.jsonPrimitive.content }

        // Independently pinned owner frames use the shipped cap even when the archive used a smaller probe cap.
        val ownerRender = text("render_configuration_utf8").replace(
            "\"max_days_per_batch\":$archivedDayCap,",
            "\"max_days_per_batch\":${FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS},",
        )
        assertEquals(ownerRenderSha256, sha256Hex(ownerRender.encodeToByteArray()))
        val expectedPrefix = listOf("semantic_configuration" to text("semantic_configuration_utf8")) +
            texts("semantic_batches_utf8").map { "semantic_batch" to it } +
            listOf("render_configuration" to ownerRender)
        val expectedInputs = if (beforeRenderBatch) expectedPrefix else
            expectedPrefix + texts("render_batches_utf8").map { "render_batch" to it }
        assertEquals(expectedInputs.map { it.first }, host.uploads.map { it.first })
        for ((index, actual) in host.uploads.withIndex()) {
            assertArrayEquals(expectedInputs[index].second.encodeToByteArray(), actual.second)
        }
        val semantic = ByteArrayOutputStream()
        host.semanticReads.forEach { (offset, bytes) ->
            assertEquals(semantic.size(), offset)
            semantic.write(bytes)
        }
        assertArrayEquals(text("semantic_result_utf8").encodeToByteArray(), semantic.toByteArray())
    }

    private fun assertRetainedMixedRustDifference(
        fixture: ApiShadowFixture,
        native: ExportArtifactPlan,
        rust: ExportArtifactPlan,
        diagnostics: List<ShadowExportDiagnostic>,
    ) {
        // The shipped Rust planner keeps the old API-unit policy; the standalone archive
        // also contains the opt-in native-unit oracle that matches Kotlin.
        val historical = fixture.text("original_default_false_rust_plan_utf8")
        assertEquals("4023b2707d31bfe724a5d7c4cf0ca8fcd41fd339b5ff04b1323fb64b66d4cea2", sha256Hex(historical.encodeToByteArray()))
        val nativeUnits = fixture.text("full_rust_artifact_plan_utf8")
        assertEquals("58416b0b917309a7d08e22ad28701944d2e0928917c80cfed9c8db5b941ac52f", sha256Hex(nativeUnits.encodeToByteArray()))
        ApiShadowFixture.assertPlan(apiOnly(historical), rust)
        ApiShadowFixture.assertPlan(apiOnly(nativeUnits), native)
        assertEquals(1096uL, rust.totalByteCount)
        val diagnostic = diagnostics.single() as ShadowComparisonDiagnostic
        assertEquals(AndroidExportProfile.android_frozen_v4, diagnostic.profile)
        assertEquals(setOf(ExportArtifactMismatchDimension.ARTIFACT_ID, ExportArtifactMismatchDimension.BYTE_LENGTH,
            ExportArtifactMismatchDimension.SHA256, ExportArtifactMismatchDimension.BYTES), diagnostic.comparison.dimensions)
    }

    private fun apiOnly(archivedPlan: String): JsonObject {
        val plan = Json.parseToJsonElement(archivedPlan).jsonObject
        val api = plan.getValue("items").jsonArray.single {
            it.jsonObject.getValue("write_mode").jsonPrimitive.content == "api_post"
        }
        return JsonObject(plan + mapOf(
            "items" to JsonArray(listOf(api)),
            "total_byte_count" to api.jsonObject.getValue("byte_count"),
        ))
    }
}
