package com.healthmd.domain.exportengine

import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.APIExportCaptureSource
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.APIExportRequestConfiguration
import com.healthmd.data.export.APIExportRequestHeader
import com.healthmd.data.export.APIExportUploadResult
import com.healthmd.data.export.APIExportUploader
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.frozenForAPIAction
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.slot
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class ComparingTypeScriptApiShadowObserverTest {
    private val endpointMarker = "https://synthetic.invalid/private-endpoint"
    private val gatewayMarker = "https://synthetic.invalid/private-agent-data"
    private val day = LocalDate.of(2026, 3, 15)
    private val captured = HealthData(day, activity = ActivityData(steps = 1234))
    private fun settings() = ExportSettings(
        apiEndpointUrl = endpointMarker,
        executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("America/Los_Angeles"),
            SleepDayAttribution.NIGHT_BEGINS, AndroidExportProfile.android_frozen_v4.publicProfileId),
        executionSleepCaptureAuthorityIsFrozen = true,
    )
    private fun request(
        settings: ExportSettings = settings(), mode: ExportEngineMode = ExportEngineMode.shadow,
        records: List<HealthData> = listOf(captured), dates: List<LocalDate> = listOf(day),
        failures: List<FailedDateDetail> = emptyList(),
    ) = FrozenAPIExportRequest.capture(dates, records, failures, settings, mode,
        APIExportIds("api-observer-request", "api-observer-session"), "America/Los_Angeles",
        Instant.parse("2026-03-16T00:00:00Z"))
    private fun native(request: FrozenAPIExportRequest) =
        ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request)

    private fun alternate(
        request: FrozenAPIExportRequest, bytes: ByteArray = native(request).items.single().content,
        requestId: String = request.ids.requestId, sessionId: String = request.ids.sessionId,
        profile: AndroidExportProfile = request.profile, path: String = apiArtifactPath(requestId, 0),
        media: String = "application/json", mode: ExportArtifactWriteMode = ExportArtifactWriteMode.api_post,
    ) = ExportArtifactPlan(ExportArtifactPlan.SCHEMA, profile.contractVersions.artifactPlan,
        requestId, sessionId, profile, listOf(testArtifact(path, media, mode, bytes, requestId, sessionId, profile)))

    @Test fun preparedRequestRedactsDestinationUrlsWhileNativeCaptureAndPostKeepOriginalAuthority() = runTest {
        val fixture = ApiShadowFixture.cases().first { it.captured.id == "steps-only" }
        val frozen = fixture.request()
        val settings = frozen.settings.copy(
            exportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = endpointMarker,
            agentDataGatewayUrl = gatewayMarker,
        )
        val data = frozen.records.single()
        val captureSettings = slot<ExportSettings>()
        val captureSource = mockk<APIExportCaptureSource>()
        every { captureSource.isBeforeFirstUnlock() } returns false
        coEvery { captureSource.capture(data.date, capture(captureSettings)) } returns data
        val credentials = mockk<APIExportCredentialStore>()
        val requestConfiguration = APIExportRequestConfiguration(
            endpointUrl = settings.apiEndpointUrl,
            authorizationHeader = "Bearer synthetic-destination-token",
            requestHeaders = listOf(APIExportRequestHeader("X-Synthetic-Key", "synthetic-header")),
            destinationFingerprint = "a".repeat(64),
        )
        coEvery { credentials.requestConfiguration(settings.apiEndpointUrl) } returns requestConfiguration
        val uploader = mockk<APIExportUploader>()
        coEvery { uploader.upload(any(), any(), any(), any()) } returns APIExportUploadResult(202)
        val nativePlans = mutableListOf<ExportArtifactPlan>()
        val rustRequests = mutableListOf<FrozenAPIExportRequest>()
        val observations = mutableListOf<Pair<FrozenAPIExportRequest, ExportArtifactPlan>>()
        val runner = APIEndpointExportRunner(
            captureSource = captureSource,
            envelopeBuilder = APIExportEnvelopeBuilder(JsonExporter()),
            uploader = uploader,
            credentialStore = credentials,
            policyResolver = APIExportEnginePolicyResolver {
                ResolvedExportEnginePolicy(ExportEngineMode.shadow, AndroidExportProfile.android_frozen_v4,
                    ExportEnginePolicyTarget.API_V1_FROZEN_V4)
            },
            nativePlanner = APIExportNativePlanBuilder { request -> native(request).also { nativePlans += it } },
            rustPlanner = APIExportRustPlanner { request ->
                rustRequests += request
                APIExportRustPlan(testPin(ExportEngineMode.shadow).copy(ianaTimeZone = frozen.calendarTimeZone),
                    nativePlans.single())
            },
            idSource = APIExportIdSource { frozen.ids },
            clock = { frozen.exportedAt },
            zoneIdProvider = { ZoneId.of(frozen.calendarTimeZone) },
            maxDaysPerBatch = frozen.maxDaysPerBatch,
            maxEncodedBytes = frozen.maxEncodedBytes,
            typeScriptShadowObserver = APITypeScriptShadowObserver { request, plan -> observations += request to plan },
        )

        val result = runner.exportDates(frozen.requestedDates, settings,
            expectedDestinationFingerprint = requestConfiguration.destinationFingerprint)

        assertTrue(result.isFullSuccess)
        assertEquals(1, result.successCount)
        assertEquals(settings.frozenForAPIAction(), captureSettings.captured)
        val (observed, incumbent) = observations.single()
        assertSame(rustRequests.single(), observed)
        assertSame(nativePlans.single(), incumbent)
        assertEquals(captureSettings.captured.copy(apiEndpointUrl = "", agentDataGatewayUrl = ""), observed.settings)
        ApiShadowFixture.assertPlan(fixture.variant.getValue("native_api_plan").jsonObject, incumbent)
        coVerify(exactly = 1) { credentials.requestConfiguration(settings.apiEndpointUrl) }
        coVerify(exactly = 1) { captureSource.capture(data.date, any()) }
        coVerify(exactly = 1) {
            uploader.upload(requestConfiguration.endpointUrl, incumbent.items.single().content.decodeToString(),
                requestConfiguration.authorizationHeader, requestConfiguration.requestHeaders)
        }
    }

    @Test fun exactNativeFixturePlansCompareOnceWithoutChangingRequestOrIncumbent() = runTest {
        for (fixture in ApiShadowFixture.cases()) {
            val request = fixture.request()
            val incumbent = native(request)
            ApiShadowFixture.assertPlan(fixture.variant.getValue("native_api_plan").jsonObject, incumbent)
            val before = incumbent.items.single().content
            var calls = 0
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            val result = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                calls++; assertSame(request, it); incumbent
            }, TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, incumbent)
            assertEquals(Unit, result)
            assertEquals(1, calls)
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            assertEquals(TYPESCRIPT_API_SHADOW_CANDIDATE, evidence.single().candidateId)
            assertArrayEquals(before, incumbent.items.single().content)
            assertTrue(currentCoroutineContext().isActive)
        }
    }

    @Test fun mismatchingCompleteBytesEmitHealthFreeDimensionsWithoutNormalizingOrSelectingCandidate() = runTest {
        val request = request(); val incumbent = native(request)
        val original = incumbent.items.single().content
        val candidate = alternate(request, bytes = original + '\n'.code.toByte())
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { candidate },
            TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, incumbent)
        val comparison = (evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison
        assertFalse(comparison.matches)
        assertTrue(comparison.dimensions.containsAll(setOf(ExportArtifactMismatchDimension.BYTES,
            ExportArtifactMismatchDimension.SHA256, ExportArtifactMismatchDimension.BYTE_LENGTH,
            ExportArtifactMismatchDimension.ARTIFACT_ID)))
        assertArrayEquals(original, incumbent.items.single().content)
        val diagnostic = evidence.single().toString()
        for (privateText in listOf(request.ids.requestId, request.ids.sessionId, endpointMarker,
                incumbent.items.single().relativePath, "healthmd.api_export", day.toString())) {
            assertFalse("Evidence must not expose private fields", diagnostic.contains(privateText))
        }
    }

    @Test fun invalidCandidateIdentityAndApiMetadataFailBeforeComparison() = runTest {
        val request = request(); val incumbent = native(request)
        val invalid = listOf(
            alternate(request, requestId = "other-request"), alternate(request, sessionId = "other-session"),
            alternate(request, profile = AndroidExportProfile.android_analytical_v5),
            alternate(request, path = "api/other-0000.json"), alternate(request, media = "application/octet-stream"),
            alternate(request, mode = ExportArtifactWriteMode.overwrite),
            ExportArtifactPlan(ExportArtifactPlan.SCHEMA, 1u, request.ids.requestId, request.ids.sessionId, request.profile, emptyList()),
        )
        for (plan in invalid) {
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { plan },
                TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, incumbent)
            assertEquals(TypeScriptDailyShadowFailureReason.INVALID_PLAN,
                (evidence.single() as TypeScriptApiShadowEvidence.Failed).reason)
        }
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
            throw ExportArtifactPlanValidationException(ExportArtifactPlanValidationIssue.VERSION)
        }, TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, incumbent)
        assertEquals(TypeScriptDailyShadowFailureReason.INVALID_PLAN,
            (evidence.single() as TypeScriptApiShadowEvidence.Failed).reason)
    }

    @Test fun typedUnexpectedAndSyntheticCancellationFailuresKeepActualParentActiveAndFixedReasons() = runTest {
        val request = request(); val incumbent = native(request)
        val failures = listOf<Throwable>(IllegalStateException("private payload sentinel"),
            CancellationException("synthetic cancellation in active parent"), AssertionError("private assertion"),
            TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE),
            TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.INPUT_TOO_LARGE),
            TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED))
        for (failure in failures) {
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { throw failure },
                TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, incumbent)
            val expected = (failure as? TypeScriptDailyShadowException)?.reason
                ?: TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE
            if (expected == TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) {
                assertTrue(evidence.single() is TypeScriptApiShadowEvidence.Skipped)
            } else assertEquals(expected, (evidence.single() as TypeScriptApiShadowEvidence.Failed).reason)
            assertTrue(currentCoroutineContext().isActive)
            assertFalse(evidence.single().toString().contains("private"))
            assertFalse(evidence.single().toString().contains(request.ids.sessionId))
        }
    }

    @Test fun diagnosticFaultsIncludingSyntheticCancellationCannotEscapeAnActiveObserver() = runTest {
        val request = request(); val incumbent = native(request); val before = incumbent.items.single().content
        for (fault in listOf<Throwable>(IllegalStateException("private diagnostic"), CancellationException("fake diagnostic cancellation"))) {
            var emitted = 0
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { incumbent },
                TypeScriptApiShadowEvidenceSink { emitted++; throw fault }).observe(request, incumbent)
            assertEquals(1, emitted); assertTrue(currentCoroutineContext().isActive)
            assertArrayEquals(before, incumbent.items.single().content)
        }
    }

    @Test fun freshRustUsesItsActualOriginalPolicyPlanAndSkipsBeforeCandidate() = runTest {
        for (fixture in ApiShadowFixture.cases()) {
            val originalRequest = fixture.request()
            val request = FrozenAPIExportRequest.capture(originalRequest.requestedDates, originalRequest.records,
                originalRequest.failedDateDetails, originalRequest.settings, ExportEngineMode.rust,
                originalRequest.ids, originalRequest.calendarTimeZone, originalRequest.exportedAt,
                originalRequest.maxDaysPerBatch, originalRequest.maxEncodedBytes)
            val full = Json.parseToJsonElement(fixture.text("original_default_false_rust_plan_utf8")).jsonObject
            val item = full.getValue("items").jsonArray.map { it.jsonObject }.single {
                it.getValue("write_mode").jsonPrimitive.content == "api_post"
            }
            val body = Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content)
            val incumbent = alternate(request, bytes = body)
            assertEquals(item.getValue("artifact_id").jsonPrimitive.content, incumbent.items.single().artifactId)
            if (fixture.captured.id == "steps-body-bmi") assertEquals(1096, body.size)
            var candidates = 0; val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { candidates++; error("must skip Rust policy") },
                TypeScriptApiShadowEvidenceSink(evidence::add)).observe(request, incumbent)
            assertEquals(0, candidates); assertTrue(evidence.single() is TypeScriptApiShadowEvidence.Skipped)
            assertArrayEquals(body, incumbent.items.single().content)
        }
    }

    @Test fun pinsLegacyFailureOnlyMultiDayAndMissingOrUnsupportedCaptureScopeSkipWithoutStartingCandidate() = runTest {
        val base = settings()
        val requests = listOf(
            request(mode = ExportEngineMode.legacy),
            request(settings = base.copy(executionEnginePin = testPin(ExportEngineMode.shadow))),
            request(settings = base.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)),
            request(settings = base.copy(executionSleepCaptureContext = base.executionSleepCaptureContext!!.copy(exportProfileID = null))),
            request(settings = base.copy(executionSleepCaptureContext = base.executionSleepCaptureContext!!.copy(exportProfileID = AndroidExportProfile.android_analytical_v5.publicProfileId))),
            request(settings = base.copy(includeGranularData = true)),
            request(settings = base.copy(detailOverrides = mapOf("heart" to "detailed"))),
            request(settings = base.copy(detailOverrides = mapOf("sleep" to "sessions"))),
            request(records = emptyList(), failures = listOf(FailedDateDetail(day, ExportFailureReason.NO_HEALTH_DATA))),
            request(records = listOf(captured, captured.copy(date = day.plusDays(1))), dates = listOf(day, day.plusDays(1))),
        )
        var calls = 0; val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        val observer = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { calls++; error("unsupported") },
            TypeScriptApiShadowEvidenceSink(evidence::add))
        for (request in requests) observer.observe(request, native(request))
        assertEquals(0, calls); assertEquals(requests.size, evidence.size)
        assertTrue(evidence.all { it is TypeScriptApiShadowEvidence.Skipped })
    }

    @Test fun actualParentOrChildCancellationPropagatesRatherThanBecomingDiagnosticFailure() = runTest {
        val request = request(); val incumbent = native(request)
        val beforeParent = Job()
        var startedBeforeCancellation = 0
        try {
            withContext(beforeParent) {
                currentCoroutineContext().cancel(CancellationException("cancelled before observer"))
                ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                    startedBeforeCancellation++; incumbent
                }).observe(request, incumbent)
            }
            fail("Expected cancellation before candidate")
        } catch (_: CancellationException) { assertEquals(0, startedBeforeCancellation) }
        finally { beforeParent.complete() }
        val parent = Job(); var emitted = 0
        try {
            withContext(parent) {
                ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                    parent.cancel(CancellationException("real parent cancelled"))
                    throw CancellationException("candidate observes parent cancellation")
                }, TypeScriptApiShadowEvidenceSink { emitted++ }).observe(request, incumbent)
            }
            fail("Expected parent cancellation")
        } catch (_: CancellationException) { assertTrue(parent.isCancelled) }
        assertEquals(0, emitted)
        val childParent = Job()
        try {
            withContext(childParent) {
                ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                    currentCoroutineContext().cancel(CancellationException("real child cancelled"))
                    throw CancellationException("candidate observes child cancellation")
                }).observe(request, incumbent)
            }
            fail("Expected child cancellation")
        } catch (_: CancellationException) { assertFalse(childParent.isCancelled) }
        finally { childParent.complete() }
        val sinkParent = Job()
        try {
            withContext(sinkParent) {
                ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner { incumbent },
                    TypeScriptApiShadowEvidenceSink { sinkParent.cancel(CancellationException("real cancellation in sink")) })
                    .observe(request, incumbent)
            }
            fail("Expected sink parent cancellation")
        } catch (_: CancellationException) { assertTrue(sinkParent.isCancelled) }
    }

    @Test fun vmFatalErrorsFromCandidateOrSinkPropagateByIdentity() = runTest {
        val request = request(); val incumbent = native(request)
        for (fatal in listOf<Throwable>(object : VirtualMachineError("synthetic fatal") {}, ThreadDeath())) {
            for (fromSink in listOf(false, true)) {
                val observer = ComparingTypeScriptApiShadowObserver(APITypeScriptCandidatePlanner {
                    if (!fromSink) throw fatal else incumbent
                }, TypeScriptApiShadowEvidenceSink { throw fatal })
                try { observer.observe(request, incumbent); fail("Expected fatal") }
                catch (error: Throwable) { assertSame(fatal, error) }
            }
        }
    }
}
