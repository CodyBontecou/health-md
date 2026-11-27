package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.core.CoreMetricRegistryProfile
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.direct.DirectLocalShadowWriteMode
import com.healthmd.direct.DirectLocalWriteShadowArtifact
import com.healthmd.direct.QualifiedDirectLocalWriteTypeScriptShadow
import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.BodyData
import com.healthmd.domain.model.BulletStyle
import com.healthmd.domain.model.CustomFrontmatterField
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExactSourceIdentity
import com.healthmd.domain.model.ExactSourceTimestamp
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.FrontmatterKeyStyle
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MarkdownTemplateConfig
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepSessionEntry
import com.healthmd.domain.model.SleepStageEntry
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WorkoutRouteAccess
import com.healthmd.domain.model.WorkoutType
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.Base64
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Duration.Companion.nanoseconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** One immutable post-capture source, actual production owner bytecode, real packaged Hermes. */
class PlannerHermesBoundaryTest {
    @Test fun nativePlannerReachesPackagedHermesWithFrozenCapture() = runBlocking {
        verifyFrozenCapture(
            fixtureName = "android-frozen-native-capture-v1.json",
            fixtureSize = 40022,
            fixtureSha = "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92",
            fixtureCase = "steps-only",
            folderStructure = "",
        )
    }

    @Test fun nativePlannerPreservesIsoWeekFolderWithFrozenCapture() = runBlocking {
        verifyFrozenCapture(
            fixtureName = "android-frozen-iso-week-native-capture-v1.json",
            fixtureSize = 9268,
            fixtureSha = "41b3a3263a0bf2a747cd35d4c3011a9159cb940b3138b293cf9d8d836831c67d",
            fixtureCase = "steps-iso-week",
            folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE,
        )
    }

    @Test fun nativePlannerOmitsMarkdownMetadataWithFrozenCapture() = runBlocking {
        verifyFrozenCapture(
            fixtureName = "android-frozen-metadata-disabled-native-capture-v1.json",
            fixtureSize = 9124,
            fixtureSha = "c0a003b5bb43b252d22b308966e89d19944dad146ebc6a884693f47b96cc54f7",
            fixtureCase = "steps-metadata-disabled",
            folderStructure = "",
            includeMetadata = false,
        )
    }

    @Test fun qualifiedBuildObservesOnlyTheFrozenForegroundDay() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
        verifyQualifiedCapture(context, findCase(corpus, "steps-only"), jsonOnly = true)
    }

    @Test fun qualifiedBuildObservesBothFrozenFourFormatMetadataSettings() = runBlocking {
        val context = isolatedContext()
        val original = readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
        val withoutMetadata = readCorpus(context, "android-frozen-metadata-disabled-native-capture-v1.json", 9124,
            "c0a003b5bb43b252d22b308966e89d19944dad146ebc6a884693f47b96cc54f7")
        val enabled = findCase(original, "steps-only")
        val disabled = findCase(withoutMetadata, "steps-metadata-disabled")
        assertTrue(frozenSettings(enabled).includeMetadata)
        assertFalse(frozenSettings(disabled).includeMetadata)
        verifyQualifiedCapture(context, enabled, jsonOnly = false)
        verifyQualifiedCapture(context, disabled, jsonOnly = false)
    }

    @Test fun qualifiedBuildObservesFreshMarkdownOnlyThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-foreground-markdown-owner-v1.json", 6992,
            "e21e06adf2ae840bff49e16faf1c4fc401c6a93a11c534ffd24359860d5883bb")
        val sample = findCase(corpus, "foreground-steps-markdown-only")
        val settings = frozenSettings(sample)
        assertEquals(setOf(ExportFormat.MARKDOWN), settings.selectedExportFormats)
        assertTrue(settings.includeMetadata)
        val plan = Json.parseToJsonElement(sample.text("artifact_plan_utf8")).jsonObject
        val markdown = plan.getValue("items").jsonArray.single().jsonObject
        assertEquals("health/2026-03-15.md", markdown.text("relative_path"))
        assertEquals("118", markdown.text("byte_count"))
        assertEquals("c73af937c466f2968fca8af6935105622839fdb6b640cbae18297024738ee031",
            markdown.text("sha256"))
        verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true,
            verifyTransport = true, expectedArtifactCount = 1)
    }

    @Test fun qualifiedBuildObservesFreshCustomDateKeyThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-foreground-custom-date-key-owner-v1.json", 9010,
            "1e3a644f19bdc3dfac71f1d36bf0e570503a5d9cac8c361ca9988a88f8c02bab")
        val sample = findCase(corpus, "foreground-steps-custom-date-key-day")
        val settings = frozenSettings(sample)
        assertEquals("day", settings.formatCustomization.frontmatterConfig.customDateKey)
        assertTrue(settings.includeMetadata)
        val plan = Json.parseToJsonElement(sample.text("artifact_plan_utf8")).jsonObject
        assertEquals("376", plan.text("total_byte_count"))
        val items = plan.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(listOf("117", "54", "125", "80"), items.map { it.text("byte_count") })
        verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true, verifyTransport = true)
    }

    @Test fun qualifiedBuildObservesFirstScheduledCaptureThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val owner = readCorpus(context, "android-frozen-scheduled-first-capture-host-frames-v1.json",
            11203, "244980d6a69a33c9af7031416047a52e61c1365814ec7a14f4a329fdfd817198")
        assertEquals("healthmd.synthetic_scheduled_first_capture_frames", owner.text("schema"))
        assertEquals("1", owner.text("schema_version"))
        assertEquals("ff95452711985c74ad78bd0de756b96836234480", owner.text("source_checkpoint"))
        assertEquals("3aa7ab797a30416d1910886f3e792a5ec581b42ed53fa719f97e68aedef8355b",
            owner.text("settings_snapshot_sha256"))
        val corpus = readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
        assertEquals("43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92",
            owner.text("immutable_donor_sha256"))
        val sample = findCase(corpus, "steps-only")
        val planText = sample.text("artifact_plan_utf8")
        assertEquals(owner.text("artifact_plan_sha256"), sha256(planText.encodeToByteArray()))
        val expected = Json.parseToJsonElement(planText).jsonObject
        assertEquals("378", expected.text("total_byte_count"))
        assertEquals(listOf("118", "55", "125", "80"),
            expected.getValue("items").jsonArray.map { it.jsonObject.text("byte_count") })

        val captured = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        val capturedPin = requireNotNull(ExportEnginePinCodec.decodeOrNull(owner.text("native_pin_utf8")))
        verifyScheduledCapture(context, captured, frozenSettings(sample), expected, capturedPin,
            verifyExistingCapture = true, verifyHistoricalPin = true,
            legacyTranscript = owner.getValue("owner_transcripts").jsonArray, legacySample = sample)
    }

    @Test fun qualifiedBuildObservesFreshScheduledSingletonFamilyThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val owner = readCorpus(context, "android-frozen-scheduled-singleton-family-host-frames-v1.json",
            33231, "c2df895d814452975dbe32b7a9ee259dec7c5e22d413f3a2ffe152a5fe524a1e")
        assertEquals("healthmd.synthetic_scheduled_singleton_family_frames", owner.text("schema"))
        assertEquals("1", owner.text("schema_version"))
        assertEquals("ff9932d8336c282a072d57de2412e39ba74a56e3", owner.text("source_checkpoint"))
        assertEquals("4f035a7d00ba1b8e1dbde5f61932e6f132f84bffd2233a7d4f2d34c672eb9f50",
            owner.text("native_owner_receipt_sha256"))
        assertEquals("3aa7ab797a30416d1910886f3e792a5ec581b42ed53fa719f97e68aedef8355b",
            owner.text("settings_snapshot_sha256"))
        val donorSha = "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92"
        assertEquals(donorSha, owner.text("immutable_donor_sha256"))
        val donor = findCase(readCorpus(context, "android-frozen-native-capture-v1.json", 40022, donorSha), "steps-only")
        val cases = owner.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("2026-03-15", "2026-03-16"), cases.map { it.text("date") })
        assertEquals(listOf("1234", "2345"), cases.map { it.text("steps") })
        val pinnedExpectations = requireNotNull(ExportEnginePinCodec.decodeOrNull(owner.text("native_pin_utf8")))
        val settings = frozenSettings(donor)
        for (case in cases) {
            val day = LocalDate.parse(case.text("date"))
            val data = Json.decodeFromString(HealthData.serializer(), case.text("capture_utf8"))
            assertEquals(HealthData(day, activity = com.healthmd.domain.model.ActivityData(steps = case.text("steps").toInt())), data)
            val expected = Json.parseToJsonElement(case.text("artifact_plan_utf8")).jsonObject
            val items = expected.getValue("items").jsonArray.map { it.jsonObject }
            assertEquals("378", expected.text("total_byte_count"))
            assertEquals(listOf("118", "55", "125", "80"), items.map { it.text("byte_count") })
            assertEquals(listOf(".md", "-bases.md", ".json", ".csv").map { "health/$day$it" },
                items.map { it.text("relative_path") })
            val frames = case.getValue("frames").jsonArray.map { it.jsonArray }
            assertEquals(25, frames.size)
            verifyScheduledCapture(context, data, settings, expected, pinnedExpectations,
                verifyExistingCapture = day.dayOfMonth == 16, exactTranscript = frames)
        }
    }

    /** Exercises selected format masks with the historical primary Markdown setting. */
    @Test fun qualifiedBuildObservesScheduledMixedBodyFormatMasksThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-scheduled-mixed-format-mask-host-frames-v1.json", 57661, "4a6225cc2e53f2763229ba21a5433fc534af0e225384f32ac654c596a2cdce29")
        assertEquals("healthmd.synthetic_scheduled_mixed_format_mask_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("2", "14"), cases.map { it.text("mask") })
        val donor = findCase(readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92"), "steps-body-bmi")
        val captured = Json.decodeFromString(HealthData.serializer(), donor.text("capture_utf8"))
        val types = DataTypeSelection().deselectAll().copy(activity = true, body = true)
        for (case in cases) {
            val snapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(case.text("settings_snapshot_utf8"))
            val pin = requireNotNull(ExportEnginePinCodec.decodeOrNull(case.text("accepted_pin_utf8")))
            assertEquals(pin, snapshot.enginePin)
            val settings = snapshot.restoreOnto(ExportSettings())
            assertEquals(types, settings.dataTypes)
            assertEquals(ExportTarget.DEVICE_FOLDER, settings.scheduledExportTarget)
            assertEquals(ExportFormat.MARKDOWN, settings.exportFormat)
            val expectedFormats = if (case.text("mask") == "2") setOf(ExportFormat.OBSIDIAN_BASES)
                else setOf(ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
            assertEquals(expectedFormats, settings.selectedExportFormats)
            val expected = Json.parseToJsonElement(case.text("native_plan_utf8")).jsonObject
            val paths = expected.getValue("items").jsonArray.map { it.jsonObject.text("relative_path") }
            assertEquals(expectedFormats.sortedBy(ExportFormat::ordinal).map {
                "health/${captured.date}.${it.fileExtension}"
            }, paths)
            val frames = appendOwnedHandleTemplates(case.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
            assertEquals(17 + 2 * expectedFormats.size, frames.size)
            verifyScheduledCapture(context, captured, settings, expected, pin, verifyExistingCapture = true,
                exactTranscript = frames, capturedDataTypes = types)
        }
    }

    /** Production Worker/journal creation and READY recovery are covered in the owning JVM gate. */
    @Test fun qualifiedBuildObservesFreshScheduledMixedBodyThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val owner = readPinnedCorpus(context, "android-frozen-scheduled-mixed-body-host-frames-v1.json",
            32711, "357e92921c8ae081125c420c90baf2ded85dcae43810e1a8ce79e2162e519397")
        assertEquals("healthmd.synthetic_scheduled_mixed_body_host_frames", owner.text("schema"))
        assertEquals("1", owner.text("schema_version"))
        val donor = findCase(readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92"), "steps-body-bmi")
        val capture = donor.text("capture_utf8")
        assertEquals("ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            sha256(capture.encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), capture)
        val day = LocalDate.of(2026, 3, 15)
        assertEquals(day, data.date)
        assertEquals(1_234, data.activity.steps)
        assertEquals(81.0.toRawBits(), checkNotNull(data.body.weight).toRawBits())
        assertEquals(1.8.toRawBits(), checkNotNull(data.body.height).toRawBits())
        assertEquals(25.0.toRawBits(), checkNotNull(data.body.bmi).toRawBits())
        val snapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(owner.text("settings_snapshot_utf8"))
        val settings = snapshot.restoreOnto(ExportSettings())
        val types = DataTypeSelection().deselectAll().copy(activity = true, body = true)
        assertEquals(types, settings.dataTypes)
        assertEquals(ExportTarget.DEVICE_FOLDER, settings.exportTarget)
        assertEquals(ExportTarget.DEVICE_FOLDER, settings.scheduledExportTarget)
        assertTrue(settings.executionEngineAuthorityIsFrozen)
        assertTrue(settings.executionSleepCaptureAuthorityIsFrozen)
        assertEquals(AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
            settings.executionSleepCaptureContext)
        val pin = requireNotNull(ExportEnginePinCodec.decodeOrNull(owner.text("native_pin_utf8")))
        assertEquals(pin, snapshot.enginePin)
        val plan = owner.text("native_plan_utf8")
        assertEquals("bf8d5c085b755e7d02b846842ec8baddaab10872ded8fbca2bc5b23a6215e213",
            sha256(plan.encodeToByteArray()))
        val expected = Json.parseToJsonElement(plan).jsonObject
        assertEquals("713", expected.text("total_byte_count"))
        val items = expected.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(listOf("231", "97", "213", "172"), items.map { it.text("byte_count") })
        assertEquals(listOf(".md", "-bases.md", ".json", ".csv").map { "health/$day$it" },
            items.map { it.text("relative_path") })
        val frames = appendOwnedHandleTemplates(owner.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
        assertEquals(25, frames.size)
        verifyScheduledCapture(context, data, settings, expected, pin, verifyExistingCapture = true,
            verifyHistoricalPin = true, exactTranscript = frames, capturedDataTypes = types)
    }

    /** Real two-date prepared owner composition; Worker/journal/native destination effects are separate JVM evidence. */
    @Test fun qualifiedFreshScheduledRangeConsumesBothOriginalDaysThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        // This independently pinned two-runtime fixture exceeds the legacy corpus limit.
        val corpus = readPinnedCorpus(context, "android-frozen-scheduled-two-day-range-host-frames-v1.json", 142750, "0a91130301e0260df73702c0f93d15e1fa00d1918cf43905941b59a1891b989d")
        assertEquals("healthmd.synthetic_scheduled_two_day_range_host_frames", corpus.text("schema"))
        assertEquals(1, corpus.getValue("schema_version").jsonPrimitive.int)
        assertEquals(2, corpus.getValue("cohort_count").jsonPrimitive.int)
        assertEquals(2, corpus.getValue("owner_days_per_cohort").jsonPrimitive.int)
        assertEquals(16, corpus.getValue("artifact_count").jsonPrimitive.int)
        assertEquals(100, corpus.getValue("exchange_count").jsonPrimitive.int)
        val cohorts = corpus.getValue("cohorts").jsonArray.map { it.jsonObject }
        assertEquals(listOf("node24", "node26"), cohorts.map { it.text("id") })
        val core = HealthMdCoreService()
        val profile = AndroidExportProfile.android_frozen_v4
        val readiness = core.checkReadiness()
        assertTrue(readiness.isReady)
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, "UTC", readiness, registry)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        var totalExchanges = 0
        for (cohort in cohorts) {
            val dates = cohort.getValue("owner_dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) }
            assertEquals(listOf(LocalDate.of(2026, 3, 15), LocalDate.of(2026, 3, 16)), dates)
            val days = cohort.getValue("days").jsonArray.map { it.jsonObject }
            assertEquals(dates.map { it.toString() }, days.map { it.text("owner_date") })
            val snapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(cohort.text("settings_snapshot_utf8"))
            val capturedPin = requireNotNull(ExportEnginePinCodec.decodeOrNull(cohort.text("native_pin_utf8")))
            assertEquals(capturedPin, snapshot.enginePin)
            // Same packaged-current-pin rule as existing scheduled helper; immutable fixture
            // contributes expectations, never authority for an old stored native job.
            assertEquals(capturedPin.copy(coreSourceRevision = readiness.buildInfo.coreSourceRevision), pin)
            val settings = snapshot.restoreOnto(ExportSettings()).copy(executionEnginePin = pin)
            assertEquals(clock, settings.executionSleepCaptureContext)
            assertTrue(settings.executionEngineAuthorityIsFrozen)
            assertTrue(settings.executionSleepCaptureAuthorityIsFrozen)
            val operation = "profile-folder-frozen-range-${cohort.text("id")}"
            val pinJson = ExportEnginePinCodec.encodeCanonical(pin)
            val data = days.map { Json.decodeFromString(HealthData.serializer(), it.text("capture_utf8")) }
            assertEquals(listOf(1234, 2345), data.map { it.activity.steps })
            val traces = days.map { row ->
                val raw = row.text("accepted_trace_utf8")
                assertEquals(row.text("accepted_trace_sha256"), sha256(raw.encodeToByteArray()))
                Json.parseToJsonElement(raw).jsonObject
            }
            val expected = traces.map { it.getValue("native_plan").jsonObject }
            val requests = data.mapIndexed { i, captured -> FrozenDailyAggregateExportRequest.capture(captured, settings,
                profile, ExportEngineMode.shadow, DailyAggregateExportIds(expected[i].text("request_id"), expected[i].text("session_id"))) }
            val native = ProductionDailyAggregateNativePlanBuilder(MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
            val baselinePlans = requests.map(native::plan)
            baselinePlans.forEachIndexed { i, plan -> assertPlan(expected[i], plan, artifactCount = 4) }
            val factory = nativeTypeScriptDailyShadowHostFactory(context)
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val candidates = linkedMapOf<LocalDate, ExportArtifactPlan>()
            val nativePlans = linkedMapOf<LocalDate, ExportArtifactPlan>()
            val rustPlans = linkedMapOf<LocalDate, DailyAggregateRustPlan>()
            var factories = 0
            var registryReads = 0
            val observer = checkNotNull(QualifiedScheduledFolderTypeScriptShadow.observer(enabled = true,
                candidate = { acceptedPin ->
                    factories++
                    assertEquals(pin, acceptedPin)
                    DailyAggregateTypeScriptCandidatePlanner { supplied ->
                        val i = dates.indexOf(supplied.data.date)
                        assertTrue(i >= 0)
                        assertSame(data[i], supplied.data)
                        assertNull(supplied.suppliedPin)
                        assertEquals(pin, requests[i].suppliedPin)
                        assertEquals(pin, checkNotNull(rustPlans[dates[i]]).pin)
                        assertEquals(clock.copy(exportProfileID = profile.publicProfileId), supplied.captureContext)
                        val trace = traces[i]
                        assertEquals(expected[i], trace.getValue("candidate_plan"))
                        val frames = trace.getValue("frames").jsonArray.map { it.jsonObject }
                        assertEquals(25, frames.size)
                        val read = frames.single { Json.parseToJsonElement(it.text("control_utf8")).jsonObject.text("op") == "readSemanticResult" }
                        val bytes = Base64.getDecoder().decode(Json.parseToJsonElement(read.text("response_utf8")).jsonObject
                            .getValue("result").jsonObject.text("chunkBase64"))
                        assertArrayEquals(days[i].text("semantic_result_utf8").encodeToByteArray(), bytes)
                        assertEquals(days[i].text("semantic_result_sha256"), sha256(bytes))
                        val packaged = NativeTypeScriptDailyShadowPlanner(registryProvider = {
                            registryReads++
                            core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                        }, hostFactory = {
                            SubsetFrameWitness(factory.create(), appendOwnedHandleTemplates(frames), expectedUploads = 4).also(transports::add)
                        })
                        packaged.plan(supplied).also { candidates[dates[i]] = it; totalExchanges += frames.size }
                    }
                }, evidence = TypeScriptDailyShadowEvidenceSink(evidence::add)))
            fun assertNoCandidate() {
                assertEquals(0, factories); assertEquals(0, registryReads)
                assertTrue(transports.isEmpty()); assertTrue(evidence.isEmpty()); assertTrue(candidates.isEmpty())
            }
            // Existing capture / nonfresh owner cannot confer a CREATED role. No store is
            // accessed in this isolated test; its actual disposition is proved by Worker JVM.
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operation, dates, settings, true) {
                requests.forEachIndexed { i, request ->
                    assertNull(request.forFreshScheduledFolderShadow())
                    observer.observe(request, baselinePlans[i])
                }
            }
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operation, dates, settings, false) {
                for (i in dates.indices) QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(
                    operation, dates, dates[i], pinJson, settings) { observer.observe(requests[i], baselinePlans[i]) }
            }
            val historicalPin = pin.copy(registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256, renderProfileRevision = 1u)
            assertTrue(ExportEnginePinCodec.isStructurallyValid(historicalPin))
            val historical = settings.copy(executionEnginePin = historicalPin)
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operation, dates, historical, true) {
                for (i in dates.indices) {
                    val request = FrozenDailyAggregateExportRequest.capture(data[i], historical, profile, ExportEngineMode.shadow, requests[i].ids)
                    QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(operation, dates, dates[i],
                        ExportEnginePinCodec.encodeCanonical(historicalPin), historical) {
                        assertNull(request.forFreshScheduledFolderShadow())
                        observer.observe(request, baselinePlans[i])
                    }
                }
            }
            assertNoCandidate()
            val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
                zoneIdProvider = { error("Prepared range supplies accepted native clock") })
            var idIndex = 0
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request -> native.plan(request).also { nativePlans[request.data.date] = it } },
                rustPlanner = DailyAggregateRustPlanner { request -> rust.plan(request).also { rustPlans[request.data.date] = it } },
                idSource = DailyAggregateExportIdSource { requests[idIndex++].ids },
                scheduledFolderTypeScriptShadowObserver = observer,
            )
            // ONE fresh scope owns BOTH original dates. Each created day consumes one role;
            // an invalid smaller scope first must not consume or inherit any role.
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operation, dates, settings, true) {
                QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(operation, listOf(dates.first()), dates.first(), pinJson, settings) {
                    observer.observe(requests[0], baselinePlans[0])
                }
                assertNoCandidate()
                for (i in dates.indices) {
                    QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(operation, dates, dates[i], pinJson, settings) {
                        val planned = planner.plan(data[i], settings)
                        check(planned is LocalDailyAggregatePlanningResult.Planned)
                        assertSame(nativePlans[dates[i]], planned.plan)
                        assertPlan(expected[i], planned.plan, artifactCount = 4)
                        assertPlan(expected[i], checkNotNull(rustPlans[dates[i]]).plan, artifactCount = 4)
                        observer.observe(requests[i], planned.plan) // same role: no second candidate
                    }
                    QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(operation, dates, dates[i], pinJson, settings) {
                        observer.observe(requests[i], checkNotNull(nativePlans[dates[i]])) // consumed original day
                    }
                    assertEquals(i + 1, factories); assertEquals(i + 1, registryReads)
                }
            }
            assertEquals(2, idIndex); assertEquals(dates, nativePlans.keys.toList()); assertEquals(dates, rustPlans.keys.toList())
            assertEquals(2, factories); assertEquals(2, registryReads); assertEquals(2, transports.size)
            assertEquals(2, evidence.size); assertTrue(evidence.all { it is TypeScriptDailyShadowEvidence.Compared && it.comparison.matches })
            for (i in dates.indices) {
                assertPlan(expected[i], checkNotNull(candidates[dates[i]]), artifactCount = 4)
                assertPlan(expected[i], checkNotNull(nativePlans[dates[i]]), artifactCount = 4)
                assertEquals(pin, requests[i].suppliedPin)
                transports[i].assertComplete() // exact own semantics, all frames/items, dispose/close1/cancel0
                observer.observe(requests[i], checkNotNull(nativePlans[dates[i]])) // role ended
            }
            assertEquals(2, factories); assertEquals(2, transports.size)
        }
        assertEquals(100, totalExchanges)
    }

    /** Packaged planner/guard composition from both real Today Refresh slots; Worker/store effects remain the separate owning JVM proof. */
    @Test fun qualifiedTodayRefreshSlotsPreserveBothNativePlansThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readPinnedCorpus(context, "android-frozen-scheduled-today-refresh-host-frames-v1.json", 61188, "e6cff01f4b22b2489512bf3ccf1ec6b6d7cfbf06502e2a093721704c6193be16")
        assertEquals("healthmd.synthetic_scheduled_today_refresh_host_frames", corpus.text("schema"))
        assertEquals(1, corpus.getValue("schema_version").jsonPrimitive.int)
        assertEquals(2, corpus.getValue("session_count").jsonPrimitive.int)
        assertEquals(8, corpus.getValue("artifact_count").jsonPrimitive.int)
        assertEquals(50, corpus.getValue("exchange_count").jsonPrimitive.int)
        val slots = corpus.getValue("slots").jsonArray.map { it.jsonObject }
        assertEquals(listOf("1786359600000", "1786370400000"), slots.map { it.text("refresh_slot_epoch_ms") })
        val date = LocalDate.of(2026, 8, 10)
        val dates = listOf(date)
        val core = HealthMdCoreService()
        val profile = AndroidExportProfile.android_frozen_v4
        val readiness = core.checkReadiness()
        assertTrue(readiness.isReady)
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, "UTC", readiness, registry)
        val snapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(corpus.text("settings_snapshot_utf8"))
        val capturedPin = requireNotNull(ExportEnginePinCodec.decodeOrNull(corpus.text("native_pin_utf8")))
        assertEquals(capturedPin, snapshot.enginePin)
        // Immutable synthetic expectation only. Never reinterpret a persisted older native pin as JS authority.
        assertEquals(capturedPin.copy(coreSourceRevision = readiness.buildInfo.coreSourceRevision), pin)
        val settings = snapshot.restoreOnto(ExportSettings()).copy(executionEnginePin = pin)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        assertEquals(clock, settings.executionSleepCaptureContext)
        assertTrue(settings.executionEngineAuthorityIsFrozen && settings.executionSleepCaptureAuthorityIsFrozen)
        val pinJson = ExportEnginePinCodec.encodeCanonical(pin)
        val data = slots.map { Json.decodeFromString(HealthData.serializer(), it.text("capture_utf8")) }
        assertEquals(listOf(1234, 2345), data.map { it.activity.steps })
        assertTrue(data.all { it.date == date })
        val expected = slots.map { it.getValue("native_plan").jsonObject }
        assertNotEquals(expected[0].text("request_id"), expected[1].text("request_id"))
        assertNotEquals(expected[0].text("session_id"), expected[1].text("session_id"))
        val requests = data.mapIndexed { index, captured -> FrozenDailyAggregateExportRequest.capture(captured, settings,
            profile, ExportEngineMode.shadow, DailyAggregateExportIds(expected[index].text("request_id"), expected[index].text("session_id"))) }
        val native = ProductionDailyAggregateNativePlanBuilder(MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val baseline = requests.map(native::plan)
        baseline.forEachIndexed { index, plan -> assertPlan(expected[index], plan, artifactCount = 4) }
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val transports = mutableListOf<SubsetFrameWitness>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val candidateRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
        val candidates = mutableListOf<ExportArtifactPlan>()
        val acceptedPins = mutableListOf<ExportEnginePin>()
        val nativePlans = mutableListOf<ExportArtifactPlan>()
        val rustPlans = mutableListOf<DailyAggregateRustPlan>()
        var registryReads = 0
        var totalExchanges = 0
        val observer = checkNotNull(QualifiedScheduledFolderTypeScriptShadow.observer(enabled = true,
            candidate = { acceptedPin ->
                // The observer isolates nonfatal faults; all acceptance assertions live after planner.plan.
                val index = acceptedPins.size
                acceptedPins += acceptedPin
                DailyAggregateTypeScriptCandidatePlanner { supplied ->
                    candidateRequests += supplied
                    val frames = slots[index].getValue("frames").jsonArray.map { it.jsonObject }
                    NativeTypeScriptDailyShadowPlanner(registryProvider = {
                        registryReads++
                        core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                    }, hostFactory = {
                        SubsetFrameWitness(factory.create(), appendOwnedHandleTemplates(frames), expectedUploads = 4).also(transports::add)
                    }).plan(supplied).also { candidates += it; totalExchanges += frames.size }
                }
            }, evidence = TypeScriptDailyShadowEvidenceSink(evidence::add)))
        fun assertFrontier(count: Int) {
            assertEquals(count, acceptedPins.size); assertEquals(count, registryReads)
            assertEquals(count, candidateRequests.size); assertEquals(count, candidates.size)
            assertEquals(count, transports.size); assertEquals(count, evidence.size)
            assertTrue(acceptedPins.all { it == pin })
            assertTrue(evidence.all { it is TypeScriptDailyShadowEvidence.Compared && it.comparison.matches })
        }
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Prepared Today Refresh supplies its accepted native UTC clock") })
        var idIndex = 0
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { request -> native.plan(request).also(nativePlans::add) },
            rustPlanner = DailyAggregateRustPlanner { request -> rust.plan(request).also(rustPlans::add) },
            idSource = DailyAggregateExportIdSource { requests[idIndex++].ids },
            scheduledFolderTypeScriptShadowObserver = observer,
        )
        for (index in slots.indices) {
            val operation = slots[index].text("operation_id")
            assertTrue(operation.startsWith("profile-folder-"))
            assertTrue(operation.endsWith("-${slots[index].text("refresh_slot_epoch_ms")}"))
            assertEquals(expected[index], slots[index].getValue("rust_plan"))
            assertEquals(expected[index], slots[index].getValue("node_candidate_plan"))
            val frames = slots[index].getValue("frames").jsonArray.map { it.jsonObject }
            assertEquals(25, frames.size)
            val semantic = slots[index].text("semantic_result_utf8").encodeToByteArray()
            assertEquals(slots[index].text("semantic_result_sha256"), sha256(semantic))
            val read = frames.single { Json.parseToJsonElement(it.text("control_utf8")).jsonObject.text("op") == "readSemanticResult" }
            assertArrayEquals(semantic, Base64.getDecoder().decode(Json.parseToJsonElement(read.text("response_utf8"))
                .jsonObject.getValue("result").jsonObject.text("chunkBase64")))
            // A fresh Worker scope without CREATED authority and a satisfied/nonfirst slot cannot allocate a host.
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operation, dates, settings, true) {
                observer.observe(requests[index], baseline[index])
            }
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operation, dates, settings, false) {
                QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(operation, dates, date, pinJson, settings) {
                    observer.observe(requests[index], baseline[index])
                }
            }
            assertFrontier(index)
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operation, dates, settings, true) {
                QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(operation, dates, date, pinJson, settings) {
                    val selection = planner.plan(data[index], settings)
                    check(selection is LocalDailyAggregatePlanningResult.Planned)
                    assertSame(nativePlans[index], selection.plan)
                    assertEquals(ExportEngineMode.shadow, selection.mode)
                    assertPlan(expected[index], selection.plan, artifactCount = 4)
                    assertPlan(expected[index], rustPlans[index].plan, artifactCount = 4)
                    assertEquals(pin, rustPlans[index].pin)
                    observer.observe(requests[index], selection.plan) // consumed one-shot comparison role
                }
                QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(operation, dates, date, pinJson, settings) {
                    observer.observe(requests[index], nativePlans[index]) // consumed original date role
                }
            }
            assertFrontier(index + 1)
            val supplied = candidateRequests[index]
            assertSame(data[index], supplied.data); assertNull(supplied.suppliedPin)
            assertEquals(requests[index].ids, supplied.ids)
            assertEquals(clock.copy(exportProfileID = profile.publicProfileId), supplied.captureContext)
            assertEquals(pin, requests[index].suppliedPin)
            assertPlan(expected[index], candidates[index], artifactCount = 4)
            transports[index].assertComplete() // all exact controls/bytes/items, dispose/close1, cancel0
            observer.observe(requests[index], nativePlans[index]) // ended role cannot be reused
            assertFrontier(index + 1)
        }
        assertEquals(2, idIndex); assertEquals(2, nativePlans.size); assertEquals(2, rustPlans.size)
        assertEquals(50, totalExchanges)
    }

    /** Replays the two native scheduled Drive renderer captures without a destination or Worker. */
    @Test fun packagedHermesScheduledDriveMatchesBothNativeOverwritePlans() = runBlocking {
        val context = isolatedContext()
        val corpus = readPinnedCorpus(context, "android-frozen-scheduled-drive-renderer-host-frames-v1.json", 15024, "d68d67755d7ff2de1ab4b93febf74a029176b55ba63b91cd7648ccfe19f9edf8")
        assertEquals("healthmd.migration_android_frozen_scheduled_drive_renderer_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("2026-03-15", corpus.text("owner_date"))
        assertEquals("75fcf329e6d6895c70b7ec693b537bfbf97f04cc64d87d277e5ac6e974cc9911", corpus.text("source_receipt_sha256"))
        val operation = "android_frozen_v4_daily_overwrite_shadow"
        assertEquals(operation, corpus.text("operation"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("root-1", "root-2"), cases.map { it.text("case_id") })
        val semanticHashes = listOf("98e68e8335a0a0040fb88aa736add9807be1b606841f9391cf04ebbe85b723aa",
            "e2a08d1c3d896dac29f972432b81596b4931417c4d96d674156b462a5da1b2da")
        val planHashes = listOf("f8e6688e20ba4f516270b655f735d56c74c223c1d9b35591bc685ce12ab74a37",
            "efc876c36257683ad996f66eb072b5b2ebcdcb96375184629be9acfefcb27232")
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        for ((index, sample) in cases.withIndex()) {
            assertEquals("1", sample.text("capture_count"))
            val semantic = sample.text("semantic_result_utf8").encodeToByteArray()
            assertEquals(715, semantic.size)
            assertEquals(semanticHashes[index], sha256(semantic))
            val configuration = Json.parseToJsonElement(sample.text("render_configuration_utf8")).jsonObject
            assertEquals("UTC", configuration.text("calendar_time_zone"))
            assertEquals(listOf(JsonPrimitive("json")), configuration.getValue("formats").jsonArray)
            assertEquals(JsonNull, configuration.getValue("api"))
            val paths = configuration.getValue("paths").jsonObject
            assertEquals("", paths.text("base_directory"))
            assertEquals("", paths.text("folder_template"))
            assertEquals("", paths.getValue("format_folders").jsonObject.text("json"))
            val planText = sample.text("artifact_plan_utf8")
            assertEquals(planHashes[index], sha256(planText.encodeToByteArray()))
            val expected = Json.parseToJsonElement(planText).jsonObject
            val item = expected.getValue("items").jsonArray.single().jsonObject
            assertEquals("2026-03-15.json", item.text("relative_path"))
            assertEquals("application/json", item.text("media_type"))
            assertEquals("overwrite", item.text("write_mode"))
            assertEquals("125", item.text("byte_count"))
            assertEquals("c3d3839b4e1f3b95e437cb5858aa0ca14434a74cdd67c9ab7997ef0546eed69d", item.text("sha256"))
            val observed = ObservedHermesTransport(factory.create())
            observed.use { host ->
                val transport = NativeTypeScriptDailyShadowPlanner.Transport(host)
                val opened = transport.call("open", "operation" to JsonPrimitive(operation)).jsonObject
                assertEquals("1", opened.text("interfaceVersion"))
                fun upload(kind: String, text: String) = transport.upload(kind, 0, text.encodeToByteArray())
                assertEquals(JsonNull, upload("semantic_configuration", sample.text("semantic_configuration_utf8")))
                val semanticBatch = sample.getValue("semantic_batches_utf8").jsonArray.single().jsonPrimitive.content
                val progress = upload("semantic_batch", semanticBatch).jsonObject
                assertEquals("completed", progress.text("state"))
                val descriptor = transport.call("semanticDescriptor").jsonObject
                assertEquals(progress.getValue("result"), descriptor)
                assertEquals(semantic.size.toString(), descriptor.text("byteCountDecimal"))
                assertEquals(semanticHashes[index], descriptor.text("sha256"))
                val readSemantic = transport.call("readSemanticResult", "offsetDecimal" to JsonPrimitive("0"),
                    "maximumBytes" to JsonPrimitive(semantic.size)).jsonObject
                assertEquals("0", readSemantic.text("offsetDecimal"))
                assertArrayEquals(semantic, Base64.getDecoder().decode(readSemantic.text("chunkBase64")))
                assertEquals(JsonNull, upload("render_configuration", sample.text("render_configuration_utf8")))
                val renderBatch = sample.getValue("render_batches_utf8").jsonArray.single().jsonPrimitive.content
                val accepted = upload("render_batch", renderBatch).jsonObject
                assertEquals("1", accepted.text("nextBatchIndex"))
                assertTrue(accepted.getValue("finalBatchAccepted").jsonPrimitive.boolean)
                val header = transport.call("finishPlan").jsonObject
                assertEquals(7, header.size)
                for ((frozen, actual) in listOf("schema" to "schema", "artifact_plan_version" to "artifactPlanVersion",
                    "request_id" to "requestId", "session_id" to "sessionId", "profile" to "profile",
                    "total_byte_count" to "totalByteCountDecimal")) {
                    assertEquals(expected.text(frozen), header.text(actual))
                }
                assertEquals("1", header.text("artifactCount"))
                val metadata = transport.call("artifactDescriptor", "index" to JsonPrimitive(0)).jsonObject
                assertEquals(6, metadata.size)
                for ((frozen, actual) in listOf("artifact_id" to "artifactId", "relative_path" to "relativePath",
                    "media_type" to "mediaType", "write_mode" to "writeMode", "byte_count" to "byteCountDecimal", "sha256" to "sha256")) {
                    assertEquals(item.text(frozen), metadata.text(actual))
                }
                val readArtifact = transport.call("readArtifact", "index" to JsonPrimitive(0),
                    "offsetDecimal" to JsonPrimitive("0"), "maximumBytes" to JsonPrimitive(125)).jsonObject
                assertEquals("0", readArtifact.text("offsetDecimal"))
                val artifact = Base64.getDecoder().decode(readArtifact.text("chunkBase64"))
                assertEquals(125, artifact.size)
                assertEquals(item.text("sha256"), sha256(artifact))
                assertArrayEquals(Base64.getDecoder().decode(item.text("content_base64")), artifact)
                assertEquals(JsonNull, transport.call("disposeSession"))
            }
            observed.assertExact(sample)
            try {
                observed.execute("""{"version":1,"op":"open","operation":"$operation"}""", "")
                fail("Closed Drive renderer host accepted another session")
            } catch (error: HealthMdDailyShadowHost.HostException) {
                assertEquals("host_disposed", error.code)
            }
        }
    }

    /** Compares the scheduled planning seam after capture. Worker publication remains native-owned. */
    @Test fun packagedHermesScheduledMixedBodyDriveMatchesBothNativePlans() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val fixture = readPinnedCorpus(context, "android-frozen-scheduled-mixed-body-drive-host-frames-v1.json",
            86056, "245df582bf9cd41fadadf9261e0676c5ac359abaab10d729d5898659fee40c04")
        assertEquals("healthmd.synthetic_scheduled_mixed_body_drive_frames", fixture.text("schema"))
        assertEquals("1", fixture.text("schema_version"))
        assertEquals("87a42eadc61564b2d256f4473c34ecd95677b0b5", fixture.text("verified_owner_checkpoint"))
        val samples = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("node24-root-1", "node24-root-2", "node26-root-1", "node26-root-2"),
            samples.map { it.text("case_id") })

        val donor = findCase(readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92"), "steps-body-bmi")
        val data = Json.decodeFromString(HealthData.serializer(), donor.text("capture_utf8"))
        val date = LocalDate.of(2026, 3, 15)
        assertEquals(date, data.date)
        assertEquals(1_234, data.activity.steps)
        assertEquals(81.0.toRawBits(), checkNotNull(data.body.weight).toRawBits())
        assertEquals(1.8.toRawBits(), checkNotNull(data.body.height).toRawBits())
        assertEquals(25.0.toRawBits(), checkNotNull(data.body.bmi).toRawBits())

        val profile = AndroidExportProfile.android_frozen_v4
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val core = HealthMdCoreService()
        val readiness = core.checkReadiness()
        assertTrue(readiness.isReady)
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, "UTC", readiness, registry)
        val archivedSnapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(fixture.text("snapshot_utf8"))
        val archivedPin = requireNotNull(ExportEnginePinCodec.decodeOrNull(fixture.text("pin_utf8")))
        assertEquals(archivedPin, archivedSnapshot.enginePin)
        assertEquals(archivedPin.copy(coreSourceRevision = readiness.buildInfo.coreSourceRevision), pin)
        val snapshot = AndroidExportSettingsSnapshotCodec.encodeCanonical(archivedSnapshot.copy(enginePin = pin))
        val settings = archivedSnapshot.restoreOnto(ExportSettings()).copy(executionEnginePin = pin)
        assertEquals(ExportTarget.GOOGLE_DRIVE, settings.exportTarget)
        assertEquals(ExportTarget.GOOGLE_DRIVE, settings.scheduledExportTarget)
        assertEquals(DataTypeSelection().deselectAll().copy(activity = true, body = true), settings.dataTypes)
        assertEquals(setOf(ExportFormat.JSON), settings.selectedExportFormats)
        assertEquals(clock, settings.executionSleepCaptureContext)
        assertNull(settings.executionProviderCaptureAuthority)
        val authority = com.healthmd.domain.model.HealthProviderCaptureAuthority(
            selectedProviderId = "health_connect", providerIds = listOf("health_connect"), connectionIds = emptyMap())
        val captured = settings.copy(executionProviderCaptureAuthority = authority,
            executionProviderCaptureAuthorityIsFrozen = true)
        val plannerSettings = captured.copy(exportTarget = ExportTarget.DEVICE_FOLDER)
        val native = ProductionDailyAggregateNativePlanBuilder(MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen Drive capture supplies its native clock") })
        val hostFactory = nativeTypeScriptDailyShadowHostFactory(context)
        val originalIds = mutableSetOf<String>()
        for (sample in samples) {
            val expected = sample.getValue("native_plan").jsonObject
            val expectedItem = expected.getValue("items").jsonArray.single().jsonObject
            assertEquals("2026-03-15.json", expectedItem.text("relative_path"))
            assertEquals("213", expectedItem.text("byte_count"))
            assertEquals("d553718454735b0b15bef0e50d7574ad93f1e89a99648a8a7cdfe523cb554fea",
                expectedItem.text("sha256"))
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            assertTrue(originalIds.add(ids.requestId))
            assertTrue(originalIds.add(ids.sessionId))
            val frames = appendOwnedHandleTemplates(sample.getValue("frames").jsonArray.map { it.jsonObject })
            assertEquals(19, frames.size)

            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<DailyAggregateRustPlan>()
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var starts = 0
            var registryReads = 0
            var candidatePlan: ExportArtifactPlan? = null
            val observer = checkNotNull(QualifiedScheduledDriveTypeScriptShadow.observer(
                enabled = true,
                candidate = { acceptedPin ->
                    starts++
                    assertEquals(pin, acceptedPin)
                    assertEquals(pin, rustPlans.last().pin)
                    assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                    val candidate = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(hostFactory.create(), frames).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        assertEquals(ids, request.ids)
                        assertSame(data, request.data)
                        assertEquals(clock.copy(exportProfileID = profile.publicProfileId), request.captureContext)
                        assertNull(request.suppliedPin)
                        assertEquals(listOf(ExportFormat.JSON), request.formats)
                        assertEquals("2026-03-15.json", request.relativePath(ExportFormat.JSON))
                        candidate.plan(request).also { candidatePlan = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertEquals(pin, request.suppliedPin)
                    assertEquals(clock, request.captureContext)
                    native.plan(request).also(nativePlans::add)
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    rust.plan(request).also {
                        assertFalse(it.recoveredPresentationMismatch)
                        rustPlans += it
                    }
                },
                idSource = DailyAggregateExportIdSource { ids },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                scheduledDriveTypeScriptShadowObserver = observer,
            )
            fun assertSelected(result: LocalDailyAggregatePlanningResult) {
                check(result is LocalDailyAggregatePlanningResult.Planned)
                assertEquals(ExportEngineMode.shadow, result.mode)
                assertSame(nativePlans.last(), result.plan)
                assertPlan(expected, result.plan, artifactCount = 1)
                assertPlan(expected, rustPlans.last().plan, artifactCount = 1)
                assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertSelected(planner.plan(data, plannerSettings))
            val profileId = "synthetic-hermes"
            val operation = "profile-drive-$profileId-${sample.text("case_id")}"
            QualifiedScheduledDriveTypeScriptShadow.withFreshWorker(
                context, operation, profileId, listOf(date), settings, snapshot, true,
            ) {
                QualifiedScheduledDriveTypeScriptShadow.withFreshBundle(
                    "$operation-crossed", profileId, "scheduled", listOf(data), captured, snapshot,
                    listOf(date), emptyList(),
                ) {
                    assertSelected(planner.plan(data, plannerSettings))
                }
                assertEquals(0, starts)
                assertEquals(0, registryReads)
                assertTrue(transports.isEmpty())
                assertTrue(evidence.isEmpty())
                assertNull(candidatePlan)

                QualifiedScheduledDriveTypeScriptShadow.withFreshBundle(
                    operation, profileId, "scheduled", listOf(data), captured, snapshot, listOf(date), emptyList(),
                ) {
                    assertSelected(planner.plan(data, plannerSettings))
                }
            }
            assertEquals(1, starts)
            assertEquals(1, registryReads)
            assertEquals(3, nativePlans.size)
            assertEquals(3, rustPlans.size)
            assertEquals(3, diagnostics.size)
            assertPlan(expected, checkNotNull(candidatePlan), artifactCount = 1)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
        }
        assertEquals(8, originalIds.size)
    }

    @Test fun qualifiedFreshGatewayRendererMatchesBothNativePlansThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-gateway-renderer-host-frames-v1.json", 34451, "fff840c59baa87cc9f185d37598afb89990a8889242f6b106a02a50a1f5ffec6")
        assertEquals("healthmd.synthetic_foreground_gateway_renderer_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("b85f0d11cf82244ec56cb6123b8b436491707dab4af1e47c84c1dda1a7e20ee3", corpus.text("owner_witness_sha256"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("fd5466eca11cd43c4fe38faf683e8abad373596d", provenance.text("actual_source_base"))
        assertEquals("f1e6a5b69a285d568e94547b926fc8041e071f02f7b83dfc57b9d01351be0813", provenance.text("combined_source_sha256"))
        assertEquals("1034aae08043f977b2b635101e54ed707298d956", provenance.text("integrated_checkpoint"))
        assertEquals("66b1dc139db6d3c3d4df8ad7d60235d12e6aad8acec823c1a54b70b8d9cd8113", provenance.text("integration_receipt_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val data = Json.decodeFromString(HealthData.serializer(), corpus.text("capture_utf8"))
        val date = LocalDate.of(2026, 3, 16)
        assertEquals(date, data.date)
        assertEquals(2_345, data.activity.steps)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
        val saved = ExportSettings(exportTarget = ExportTarget.AGENT_DATA_GATEWAY,
            exportFormat = ExportFormat.MARKDOWN, exportFormats = formats.toSet())
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val folder = saved.copy(exportTarget = ExportTarget.DEVICE_FOLDER, executionSleepCaptureContext = clock,
            executionSleepCaptureAuthorityIsFrozen = true)
        assertEquals("", folder.agentDataGatewayUrl)
        assertEquals(date, QualifiedForegroundGatewayTypeScriptShadow.admittedForegroundDay(listOf(date), saved))
        assertNull(QualifiedForegroundGatewayTypeScriptShadow.admittedForegroundDay(listOf(date, date), saved))
        assertNull(QualifiedForegroundGatewayTypeScriptShadow.admittedForegroundDay(listOf(date),
            saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)))
        assertNull(QualifiedForegroundGatewayTypeScriptShadow.admittedForegroundDay(listOf(date), folder))

        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("node24", "node26"), cases.map { it.text("id") })
        val core = HealthMdCoreService()
        val nativeBuilder = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rustBuilder = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val originalIds = mutableSetOf<String>()
        var totalFrames = 0
        var totalArtifacts = 0
        for (row in cases) {
            val expected = row.getValue("artifact_plan").jsonObject
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            assertTrue(originalIds.add(ids.requestId))
            assertTrue(originalIds.add(ids.sessionId))
            val rawFrames = row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject }
            val frames = appendOwnedHandleTemplates(rawFrames)
            assertEquals(21, frames.size)

            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val incumbentRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
            val rustPlans = mutableListOf<ExportArtifactPlan>()
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var candidates = 0
            var registryReads = 0
            var candidatePlan: ExportArtifactPlan? = null
            val observer = checkNotNull(QualifiedForegroundGatewayTypeScriptShadow.observer(
                enabled = true,
                candidate = {
                    candidates++
                    assertEquals(nativePlans.size, diagnostics.size)
                    assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                    val renderer = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        assertEquals(ids, request.ids)
                        assertEquals(data, request.data)
                        assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), request.captureContext)
                        assertNull(request.suppliedPin)
                        assertEquals(formats, request.formats)
                        assertEquals(listOf("health/$date.md", "health/$date.json"), formats.map(request::relativePath))
                        renderer.plan(request).also { candidatePlan = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    incumbentRequests += request
                    nativeBuilder.plan(request).also(nativePlans::add)
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    rustBuilder.plan(request).also { rustPlans += it.plan }
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                idSource = DailyAggregateExportIdSource { ids },
                foregroundGatewayTypeScriptShadowObserver = observer,
            )
            fun assertSelected(result: LocalDailyAggregatePlanningResult) {
                check(result is LocalDailyAggregatePlanningResult.Planned)
                assertEquals(ExportEngineMode.shadow, result.mode)
                assertEquals(formats, result.formats)
                assertSame(nativePlans.last(), result.plan)
                assertPlan(expected, result.plan, artifactCount = 2)
                assertPlan(expected, rustPlans.last(), artifactCount = 2)
                assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                assertEquals(clock, incumbentRequests.last().captureContext)
                assertNull(incumbentRequests.last().suppliedPin)
            }
            assertSelected(planner.plan(data, folder))
            QualifiedForegroundTypeScriptShadow.withOwnerDay(date, freshSingleDay = true) {
                assertSelected(planner.plan(data, folder))
            }
            QualifiedForegroundGatewayTypeScriptShadow.withOwnerDay(date.minusDays(1)) {
                assertSelected(planner.plan(data, folder))
            }
            assertEquals(0, candidates)
            assertEquals(0, registryReads)
            assertTrue(transports.isEmpty())
            assertTrue(evidence.isEmpty())
            assertNull(candidatePlan)

            QualifiedForegroundGatewayTypeScriptShadow.withOwnerDay(date) {
                assertSelected(planner.plan(data, folder))
            }
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertPlan(expected, checkNotNull(candidatePlan), artifactCount = 2)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            assertEquals(4, nativePlans.size)
            assertEquals(4, rustPlans.size)
            assertEquals(4, diagnostics.size)
            assertPlan(expected, nativePlans.last(), artifactCount = 2)
            totalFrames += frames.size
            totalArtifacts += nativePlans.last().items.size
        }
        assertEquals(4, originalIds.size)
        assertEquals(42, totalFrames)
        assertEquals(4, totalArtifacts)
    }

    @Test fun qualifiedFreshMixedBodyGatewayRendererMatchesBothNativePlansThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val traces = readCorpus(context, "android-frozen-foreground-format-subsets-host-frames-v1.json",
            80798, "86c3c686e6af19559e3cd7a20606b2cafc8b0f16c0ec89afb8ec87b8346cacf7")
        val oracle = readCorpus(context, "android-frozen-foreground-format-subsets-v1.json",
            23923, "5f4ecf42f2b829ef7997eb5732bf169fd263721cb03b673861cd24609c0a4af3")
        assertEquals("5f4ecf42f2b829ef7997eb5732bf169fd263721cb03b673861cd24609c0a4af3",
            traces.text("canonical_sha256"))
        val donorSha = "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92"
        assertEquals(donorSha, traces.text("donor_sha256"))
        assertEquals(donorSha, oracle.text("donor_fixture_sha256"))
        assertEquals("steps-body-bmi", oracle.text("donor_id"))
        val capture = findCase(readCorpus(context, "android-frozen-native-capture-v1.json", 40022, donorSha),
            "steps-body-bmi").text("capture_utf8")
        assertEquals("ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            sha256(capture.encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), capture)
        val date = LocalDate.of(2026, 3, 15)
        assertEquals(date, data.date)
        assertEquals(1_234, data.activity.steps)
        assertEquals(81.0.toRawBits(), checkNotNull(data.body.weight).toRawBits())
        assertEquals(1.8.toRawBits(), checkNotNull(data.body.height).toRawBits())
        assertEquals(25.0.toRawBits(), checkNotNull(data.body.bmi).toRawBits())

        fun maskFive(corpus: JsonObject) = corpus.getValue("cases").jsonArray.map { it.jsonObject }
            .single { it.text("mask") == "5" }
        val trace = maskFive(traces)
        val canonical = maskFive(oracle)
        val table = traces.getValue("frames").jsonArray
        val frames = trace.getValue("frame_indices").jsonArray.map { table[it.jsonPrimitive.int].jsonArray }
        assertEquals(21, frames.size)
        assertEquals(listOf("markdown", "json"), canonical.getValue("formats").jsonArray.map { it.jsonPrimitive.content })
        val planText = canonical.text("artifact_plan_utf8")
        assertEquals("5f93f59c89699148191c9fc12799bc5723c149352602f7e43ec20f81bcc3ca15",
            sha256(planText.encodeToByteArray()))
        val expected = Json.parseToJsonElement(planText).jsonObject
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        val paths = listOf("health/$date.md", "health/$date.json")

        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
        val original = Json.decodeFromString(ExportSettings.serializer(), trace.text("settings_utf8"))
        val saved = original.copy(exportTarget = ExportTarget.AGENT_DATA_GATEWAY)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val folder = saved.copy(exportTarget = ExportTarget.DEVICE_FOLDER, executionSleepCaptureContext = clock,
            executionSleepCaptureAuthorityIsFrozen = true)
        assertEquals(formats, folder.selectedExportFormats.sortedBy(ExportFormat::ordinal))
        assertEquals("", folder.agentDataGatewayUrl)
        assertEquals(date, QualifiedForegroundGatewayTypeScriptShadow.admittedForegroundDay(listOf(date), saved))
        assertNull(QualifiedForegroundGatewayTypeScriptShadow.admittedForegroundDay(listOf(date, date.plusDays(1)), saved))
        assertNull(QualifiedForegroundGatewayTypeScriptShadow.admittedForegroundDay(listOf(date), folder))

        val core = HealthMdCoreService()
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val nativePlans = mutableListOf<ExportArtifactPlan>()
        val rustPlans = mutableListOf<ExportArtifactPlan>()
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val transports = mutableListOf<SubsetFrameWitness>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        var candidateStarts = 0
        var registryReads = 0
        var candidatePlan: ExportArtifactPlan? = null
        val observer = checkNotNull(QualifiedForegroundGatewayTypeScriptShadow.observer(
            enabled = true,
            candidate = {
                candidateStarts++
                assertEquals(nativePlans.size, diagnostics.size)
                assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                assertPlan(expected, nativePlans.last(), artifactCount = 2)
                assertPlan(expected, rustPlans.last(), artifactCount = 2)
                val renderer = NativeTypeScriptDailyShadowPlanner(
                    registryProvider = {
                        registryReads++
                        core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                    },
                    hostFactory = { SubsetFrameWitness(factory.create(), frames).also(transports::add) },
                )
                DailyAggregateTypeScriptCandidatePlanner { request ->
                    assertEquals(ids, request.ids)
                    assertSame(data, request.data)
                    assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), request.captureContext)
                    assertNull(request.suppliedPin)
                    assertEquals(formats, request.formats)
                    assertEquals(paths, formats.map(request::relativePath))
                    renderer.plan(request).also { candidatePlan = it }
                }
            },
            evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
        ))
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { request ->
                assertEquals(clock, request.captureContext)
                assertNull(request.suppliedPin)
                native.plan(request).also(nativePlans::add)
            },
            rustPlanner = DailyAggregateRustPlanner { request ->
                rust.plan(request).also {
                    assertFalse(it.recoveredPresentationMismatch)
                    rustPlans += it.plan
                }
            },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
            idSource = DailyAggregateExportIdSource { ids },
            foregroundGatewayTypeScriptShadowObserver = observer,
        )
        fun assertSelected(result: LocalDailyAggregatePlanningResult) {
            check(result is LocalDailyAggregatePlanningResult.Planned)
            assertEquals(ExportEngineMode.shadow, result.mode)
            assertEquals(formats, result.formats)
            assertSame(nativePlans.last(), result.plan)
            assertPlan(expected, result.plan, artifactCount = 2)
            assertPlan(expected, rustPlans.last(), artifactCount = 2)
            assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
        }
        assertSelected(planner.plan(data, folder))
        QualifiedForegroundTypeScriptShadow.withOwnerDay(date, freshSingleDay = true) {
            assertSelected(planner.plan(data, folder))
        }
        QualifiedForegroundGatewayTypeScriptShadow.withOwnerDay(date.minusDays(1)) {
            assertSelected(planner.plan(data, folder))
        }
        assertEquals(0, candidateStarts)
        assertEquals(0, registryReads)
        assertTrue(transports.isEmpty())
        assertTrue(evidence.isEmpty())
        assertNull(candidatePlan)

        QualifiedForegroundGatewayTypeScriptShadow.withOwnerDay(date) {
            assertSelected(planner.plan(data, folder))
        }
        assertEquals(1, candidateStarts)
        assertEquals(1, registryReads)
        assertPlan(expected, checkNotNull(candidatePlan), artifactCount = 2)
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        transports.single().assertComplete()
        assertEquals(4, nativePlans.size)
        assertEquals(4, rustPlans.size)
        assertEquals(4, diagnostics.size)
    }

    @Test fun qualifiedFreshRichSummaryMatchesAllThreeNativePlansThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-rich-summary-host-frames-v1.json", 424416, "16f36fe87aca5ba4d745b19e05ce7b1acabe30fcc188fe34c566b6ec1bcf6368")
        assertEquals("healthmd.synthetic_foreground_rich_summary_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("254321bf7c8a441af8da9b4b3c022248fd8c321a7fedf9b8e44edede41f4b3da", corpus.text("owner_observations_sha256"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("8aa49bf52994962d7091dc68c70288da20ed119b", provenance.text("actual_source_base"))
        assertEquals("6dd8c5e78ce4b8177319de3817b698974bfb4ca727374eeea5bceb8ef474490f", provenance.text("combined_source_sha256"))
        assertEquals("51c56bdf61f4d6f97a120aa0c8845811685a6b0c", provenance.text("integrated_checkpoint"))
        assertEquals("7cafb7e03c800ff8da91d91aaf7fb4cf12c79abe11881a04d997b328f3689b5a", provenance.text("integration_receipt_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("full-day-summary-control", "protein-121", "omit-sugar"), cases.map { it.text("id") })
        val mismatchCase = cases.single { it.text("id") == "protein-121" }
        val core = HealthMdCoreService()
        val nativeBuilder = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rustBuilder = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        var totalFrames = 0
        var totalArtifacts = 0
        for (row in cases) {
            val data = Json.decodeFromString(HealthData.serializer(), row.text("capture_utf8"))
            val original = Json.decodeFromString(ExportSettings.serializer(), row.text("initial_settings_utf8"))
            assertEquals(LocalDate.of(2026, 3, 15), data.date)
            assertEquals(formats, original.selectedExportFormats.toList())
            assertNull(original.executionSleepCaptureContext)
            assertNull(original.executionEnginePin)
            assertTrue(original.includeMetadata)
            assertTrue(original.groupByCategory)
            assertFalse(original.includeGranularData)
            val settings = original.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val expected = Json.parseToJsonElement(row.text("kotlin_plan_utf8")).jsonObject
            val standalone = row.text("standalone_rust_plan_utf8")
            assertEquals(row.text("standalone_rust_plan_sha256"), sha256(standalone.encodeToByteArray()))
            assertEquals(expected, Json.parseToJsonElement(standalone).jsonObject)
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val frames = appendOwnedHandleTemplates(row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
            assertEquals(25, frames.size)

            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<ExportArtifactPlan>()
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var candidates = 0
            var registryReads = 0
            var candidatePlan: ExportArtifactPlan? = null
            var substituteRustPlan = false
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.richSummaryObserver(
                enabled = true,
                candidate = {
                    candidates++
                    assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                    val renderer = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        assertEquals(ids, request.ids)
                        assertEquals(data, request.data)
                        assertEquals(formats, request.formats)
                        assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), request.captureContext)
                        assertTrue(request.usesDefaultFlatStepFormats)
                        assertNull(request.suppliedPin)
                        renderer.plan(request).also { candidatePlan = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertEquals(clock, request.captureContext)
                    assertNull(request.suppliedPin)
                    nativeBuilder.plan(request).also(nativePlans::add)
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    val actual = rustBuilder.plan(request)
                    rustPlans += actual.plan
                    if (substituteRustPlan) {
                        val mismatchCapture = Json.decodeFromString(HealthData.serializer(), mismatchCase.text("capture_utf8"))
                        val alternate = FrozenDailyAggregateExportRequest.capture(
                            mismatchCapture, settings, request.profile, request.mode, ids)
                        val mismatch = rustBuilder.plan(alternate)
                        val expectedMismatch = Json.parseToJsonElement(mismatchCase.text("standalone_rust_plan_utf8")).jsonObject
                        assertPlan(expectedMismatch, mismatch.plan, artifactCount = 4)
                        assertEquals(actual.pin, mismatch.pin)
                        mismatch
                    } else actual
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                idSource = DailyAggregateExportIdSource { ids },
                foregroundRichSummaryTypeScriptShadowObserver = observer,
            )
            fun assertSelected(result: LocalDailyAggregatePlanningResult, incumbentsMatch: Boolean) {
                check(result is LocalDailyAggregatePlanningResult.Planned)
                assertEquals(ExportEngineMode.shadow, result.mode)
                assertEquals(formats, result.formats)
                assertSame(nativePlans.last(), result.plan)
                assertPlan(expected, result.plan, artifactCount = 4)
                assertPlan(expected, rustPlans.last(), artifactCount = 4)
                assertEquals(incumbentsMatch, (diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertSelected(planner.plan(data, settings), incumbentsMatch = true)
            if (row.text("id") == "full-day-summary-control") {
                substituteRustPlan = true
                QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                    assertSelected(planner.plan(data, settings), incumbentsMatch = false)
                }
                substituteRustPlan = false
            }
            assertEquals(0, candidates)
            assertEquals(0, registryReads)
            assertTrue(transports.isEmpty())
            assertTrue(evidence.isEmpty())
            assertNull(candidatePlan)

            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                assertSelected(planner.plan(data, settings), incumbentsMatch = true)
            }
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertPlan(expected, checkNotNull(candidatePlan), artifactCount = 4)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            assertPlan(expected, nativePlans.last(), artifactCount = 4)
            totalFrames += frames.size
            totalArtifacts += nativePlans.last().items.size
        }
        assertEquals(75, totalFrames)
        assertEquals(12, totalArtifacts)
    }

    @Test fun qualifiedFreshRichSummaryWithoutMetadataMatchesThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-rich-summary-metadata-off-host-frames-v1.json", 150101, "87e24f39c06628b7ede1b0ea29f6d9f9549cf261df4e92cdac0be9ed1df6542a")
        assertEquals("healthmd.synthetic_foreground_rich_summary_metadata_off_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("7f8964e7ee357339ec8f544aec7d0916b409ca908e2abbd123339fe6c2335129", provenance.text("owner_witness_sha256"))
        assertEquals("0b95575a2d809eae6cc82f47f4d9defc1a73e5d9", provenance.text("actual_source_base"))
        assertEquals("c64ad6f20d017dea58f28baa4d36c07dd01568469f12c5be60034dd552b8071f", provenance.text("combined_source_sha256"))
        assertEquals("1959cf07d67e02cc658c4242a411168ce9788570", provenance.text("integrated_checkpoint"))
        assertEquals("956fe23fb5025517cff5e28ec610f1525babe54418ac8baf3baf13a708371ff2", provenance.text("integration_receipt_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val data = Json.decodeFromString(HealthData.serializer(), corpus.text("capture_utf8"))
        val original = Json.decodeFromString(ExportSettings.serializer(), corpus.text("saved_metadata_off_utf8"))
        val metadataOn = Json.decodeFromString(ExportSettings.serializer(), corpus.text("saved_metadata_on_utf8"))
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        assertEquals(LocalDate.of(2026, 3, 15), data.date)
        assertEquals(formats, original.selectedExportFormats.toList())
        assertNull(original.executionSleepCaptureContext)
        assertNull(original.executionEnginePin)
        assertFalse(original.includeMetadata)
        assertTrue(original.groupByCategory)
        assertFalse(original.includeGranularData)
        assertEquals(original.copy(includeMetadata = true), metadataOn)
        val settings = original.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val alternativeSettings = metadataOn.copy(executionSleepCaptureContext = clock,
            executionSleepCaptureAuthorityIsFrozen = true)

        val expected = Json.parseToJsonElement(corpus.text("kotlin_plan_utf8")).jsonObject
        val rustOracle = corpus.text("standalone_rust_plan_utf8")
        assertEquals("13e8ab76a7d72862e079c839e4cc382587cbdfc7fe7c4c75b26719a900f69f45", sha256(rustOracle.encodeToByteArray()))
        assertEquals(expected, Json.parseToJsonElement(rustOracle).jsonObject)
        val alternative = Json.parseToJsonElement(corpus.text("metadata_on_standalone_rust_plan_utf8")).jsonObject
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        assertEquals(ids.requestId, alternative.text("request_id"))
        assertEquals(ids.sessionId, alternative.text("session_id"))
        val items = expected.getValue("items").jsonArray.map { it.jsonObject }
        val alternativeItems = alternative.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(listOf("1112", "1022", "2566", "2140"), items.map { it.text("byte_count") })
        assertEquals("2135", alternativeItems.first().text("byte_count"))
        assertEquals(items.drop(1), alternativeItems.drop(1))
        assertFalse(items.first().text("sha256") == alternativeItems.first().text("sha256"))
        val frames = appendOwnedHandleTemplates(corpus.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
        assertEquals(25, frames.size)

        val core = HealthMdCoreService()
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val nativePlans = mutableListOf<ExportArtifactPlan>()
        val rustPlans = mutableListOf<ExportArtifactPlan>()
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val transports = mutableListOf<SubsetFrameWitness>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        var candidates = 0
        var registryReads = 0
        var candidatePlan: ExportArtifactPlan? = null
        var substituteRustPlan = false
        val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.richSummaryObserver(
            enabled = true,
            candidate = {
                candidates++
                assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                val renderer = NativeTypeScriptDailyShadowPlanner(
                    registryProvider = {
                        registryReads++
                        core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                    },
                    hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                )
                DailyAggregateTypeScriptCandidatePlanner { request ->
                    assertEquals(ids, request.ids)
                    assertEquals(data, request.data)
                    assertEquals(formats, request.formats)
                    assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), request.captureContext)
                    assertFalse(request.includeMetadata)
                    assertTrue(request.usesDefaultFlatRichSummaryWithoutMetadata)
                    assertFalse(request.usesDefaultFlatStepFormats)
                    assertNull(request.suppliedPin)
                    renderer.plan(request).also { candidatePlan = it }
                }
            },
            evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
        ))
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { request ->
                assertEquals(clock, request.captureContext)
                assertFalse(request.includeMetadata)
                assertTrue(request.usesDefaultFlatRichSummaryWithoutMetadata)
                assertFalse(request.usesDefaultFlatStepFormats)
                assertNull(request.suppliedPin)
                native.plan(request).also(nativePlans::add)
            },
            rustPlanner = DailyAggregateRustPlanner { request ->
                val actual = rust.plan(request)
                rustPlans += actual.plan
                if (substituteRustPlan) {
                    val metadataOnRequest = FrozenDailyAggregateExportRequest.capture(
                        data, alternativeSettings, request.profile, request.mode, ids)
                    val mismatch = rust.plan(metadataOnRequest)
                    assertPlan(alternative, native.plan(metadataOnRequest), artifactCount = 4)
                    assertPlan(alternative, mismatch.plan, artifactCount = 4)
                    assertEquals(actual.pin, mismatch.pin)
                    mismatch
                } else actual
            },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
            idSource = DailyAggregateExportIdSource { ids },
            foregroundRichSummaryTypeScriptShadowObserver = observer,
        )
        fun assertSelected(result: LocalDailyAggregatePlanningResult, incumbentsMatch: Boolean) {
            check(result is LocalDailyAggregatePlanningResult.Planned)
            assertEquals(ExportEngineMode.shadow, result.mode)
            assertEquals(formats, result.formats)
            assertSame(nativePlans.last(), result.plan)
            assertPlan(expected, result.plan, artifactCount = 4)
            assertPlan(expected, rustPlans.last(), artifactCount = 4)
            assertEquals(incumbentsMatch, (diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
        }
        assertSelected(planner.plan(data, settings), incumbentsMatch = true)
        substituteRustPlan = true
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
            assertSelected(planner.plan(data, settings), incumbentsMatch = false)
        }
        substituteRustPlan = false
        assertEquals(0, candidates)
        assertEquals(0, registryReads)
        assertTrue(transports.isEmpty())
        assertTrue(evidence.isEmpty())
        assertNull(candidatePlan)

        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
            assertSelected(planner.plan(data, settings), incumbentsMatch = true)
        }
        assertEquals(1, candidates)
        assertEquals(1, registryReads)
        assertEquals(3, nativePlans.size)
        assertEquals(3, rustPlans.size)
        assertEquals(3, diagnostics.size)
        assertPlan(expected, checkNotNull(candidatePlan), artifactCount = 4)
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        transports.single().assertComplete()
        assertPlan(expected, nativePlans.last(), artifactCount = 4)
    }

    @Test fun qualifiedFreshGroupedGranularVariantsMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-grouped-granular-host-frames-v1.json", 336213, "f5f2badddefcf5fad1f541a658efe93d92052c680dfef5e2571014e97c7e0b84")
        assertEquals("healthmd.synthetic_foreground_grouped_granular_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("9ccd5314b15e0b78a7deb6b0ee21e04b7dc2e2ae73f57eaf69a9cd5420456f91", corpus.text("owner_observations_sha256"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("046990d9e7599d77a4b86d3c801cd947e2d66ab5", provenance.text("actual_source_base"))
        assertEquals("6d30ef8ac5b9435fd2b5fd306a9673a441ebae58f41020418d4bbd7147d04b5c", provenance.text("combined_source_sha256"))
        assertEquals("f89bf129a679b2b05ffa4da7d09b6231ae303923", provenance.text("integrated_checkpoint"))
        assertEquals("3ce1e00a73963dacd66fac730dd9a201a2dead9db0a8312b4258e5c527155ff4", provenance.text("integration_receipt_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("heart-point-clock", "omit-glucose-point"), cases.map { it.text("id") })
        val mismatchCase = cases.single { it.text("id") == "omit-glucose-point" }
        val core = HealthMdCoreService()
        val nativeBuilder = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rustBuilder = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        var totalFrames = 0
        var totalArtifacts = 0
        for (row in cases) {
            val data = Json.decodeFromString(HealthData.serializer(), row.text("capture_utf8"))
            val original = Json.decodeFromString(ExportSettings.serializer(), row.text("initial_settings_utf8"))
            assertEquals(LocalDate.of(2026, 3, 15), data.date)
            assertEquals(formats, original.selectedExportFormats.toList())
            assertNull(original.executionSleepCaptureContext)
            assertNull(original.executionEnginePin)
            assertTrue(original.includeMetadata)
            assertTrue(original.groupByCategory)
            assertTrue(original.includeGranularData)
            val settings = original.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val expected = Json.parseToJsonElement(row.text("kotlin_plan_utf8")).jsonObject
            val standalone = row.text("standalone_rust_plan_utf8")
            assertEquals(row.text("standalone_rust_plan_sha256"), sha256(standalone.encodeToByteArray()))
            assertEquals(expected, Json.parseToJsonElement(standalone).jsonObject)
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val frames = appendOwnedHandleTemplates(row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
            assertEquals(25, frames.size)

            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<ExportArtifactPlan>()
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var candidates = 0
            var registryReads = 0
            var candidatePlan: ExportArtifactPlan? = null
            var substituteRustPlan = false
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.richSummaryObserver(
                enabled = true,
                candidate = {
                    candidates++
                    assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                    val renderer = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        assertEquals(ids, request.ids)
                        assertEquals(data, request.data)
                        assertEquals(formats, request.formats)
                        assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), request.captureContext)
                        assertTrue(request.usesDefaultFlatGroupedGranular)
                        assertNull(request.suppliedPin)
                        renderer.plan(request).also { candidatePlan = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertEquals(clock, request.captureContext)
                    assertTrue(request.usesDefaultFlatGroupedGranular)
                    assertNull(request.suppliedPin)
                    nativeBuilder.plan(request).also(nativePlans::add)
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    val actual = rustBuilder.plan(request)
                    rustPlans += actual.plan
                    if (substituteRustPlan) {
                        val mismatchCapture = Json.decodeFromString(HealthData.serializer(), mismatchCase.text("capture_utf8"))
                        val alternate = FrozenDailyAggregateExportRequest.capture(
                            mismatchCapture, settings, request.profile, request.mode, ids)
                        val mismatch = rustBuilder.plan(alternate)
                        val expectedMismatch = Json.parseToJsonElement(mismatchCase.text("standalone_rust_plan_utf8")).jsonObject
                        assertPlan(expectedMismatch, mismatch.plan, artifactCount = 4)
                        assertEquals(actual.pin, mismatch.pin)
                        mismatch
                    } else actual
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                idSource = DailyAggregateExportIdSource { ids },
                foregroundRichSummaryTypeScriptShadowObserver = observer,
            )
            fun assertSelected(result: LocalDailyAggregatePlanningResult, incumbentsMatch: Boolean) {
                check(result is LocalDailyAggregatePlanningResult.Planned)
                assertEquals(ExportEngineMode.shadow, result.mode)
                assertEquals(formats, result.formats)
                assertSame(nativePlans.last(), result.plan)
                assertPlan(expected, result.plan, artifactCount = 4)
                assertPlan(expected, rustPlans.last(), artifactCount = 4)
                assertEquals(incumbentsMatch, (diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertSelected(planner.plan(data, settings), incumbentsMatch = true)
            if (row.text("id") == "heart-point-clock") {
                substituteRustPlan = true
                QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                    assertSelected(planner.plan(data, settings), incumbentsMatch = false)
                }
                substituteRustPlan = false
            }
            assertEquals(0, candidates)
            assertEquals(0, registryReads)
            assertTrue(transports.isEmpty())
            assertTrue(evidence.isEmpty())
            assertNull(candidatePlan)

            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                assertSelected(planner.plan(data, settings), incumbentsMatch = true)
            }
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertPlan(expected, checkNotNull(candidatePlan), artifactCount = 4)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            assertPlan(expected, nativePlans.last(), artifactCount = 4)
            totalFrames += frames.size
            totalArtifacts += nativePlans.last().items.size
        }
        assertEquals(50, totalFrames)
        assertEquals(8, totalArtifacts)
    }

    @Test fun qualifiedFreshFourFormatGranularMetadataOffMatchesThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-grouped-granular-metadata-off-host-frames-v1.json", 147361, "9b40316557d261faf29dd0ba366c11f3821fcc736d3a9cc7b15642f610658ea5")
        assertEquals("healthmd.synthetic_foreground_grouped_granular_metadata_off_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("054de264a340ddde6469293af4dc084123719f05", corpus.text("integrated_owner_checkpoint"))
        assertEquals("34ad347a4bebb00656e0e458d971301677b6c49888e66e943c2021e957aa7c54", corpus.text("integrated_owner_receipt_sha256"))
        assertEquals("9e5cc78d01e0acd2cba87a6f564cb4b34527ec39870fffcefff1e52709aa2240", corpus.text("owner_witness_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val capture = corpus.text("capture_utf8")
        assertEquals("ea0b0c5daddd92710d5816fa2d9fea03d4952d9237117e4a4f24bdb283498e4c", sha256(capture.encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), capture)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        val original = Json.decodeFromString(ExportSettings.serializer(), corpus.text("settings_utf8"))
        assertEquals(ExportSettings(exportFormats = formats.toSet(),
            includeMetadata = false, includeGranularData = true), original)
        val rawPlan = corpus.text("standalone_rust_plan_utf8")
        assertEquals(16472, rawPlan.encodeToByteArray().size)
        assertEquals("3ec23930aea226b7559e4fba1f1df84deb414af49035e6570ecf933f3f16c795", sha256(rawPlan.encodeToByteArray()))
        val expected = Json.parseToJsonElement(rawPlan).jsonObject
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        val frames = appendOwnedHandleTemplates(corpus.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
        assertEquals(25, frames.size)

        val profile = AndroidExportProfile.android_frozen_v4
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = original.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val core = HealthMdCoreService()
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Synthetic scoped already-captured UTC clock required") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, clock.zoneId.id, core.checkReadiness(),
            core.getMetricRegistry(CoreMetricRegistryProfile.ANDROID_FROZEN_V4))
        val nativePlans = mutableListOf<ExportArtifactPlan>()
        val rustPlans = mutableListOf<DailyAggregateRustPlan>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val transports = mutableListOf<SubsetFrameWitness>()
        var candidateStarts = 0
        var registryReads = 0
        var genericStarts = 0
        var candidatePlan: ExportArtifactPlan? = null
        val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.richSummaryObserver(true, {
            candidateStarts++
            assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
            val renderer = NativeTypeScriptDailyShadowPlanner(
                registryProvider = {
                    registryReads++
                    core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                },
                hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
            )
            DailyAggregateTypeScriptCandidatePlanner { request ->
                assertEquals(ids, request.ids)
                assertEquals(data, request.data)
                assertEquals(formats, request.formats)
                assertEquals(clock.copy(exportProfileID = profile.publicProfileId), request.captureContext)
                assertFalse(request.includeMetadata)
                assertFalse(request.usesDefaultFlatGroupedGranular)
                assertTrue(request.usesDefaultFlatGroupedGranularWithoutMetadata)
                assertFalse(request.groupedGranularFormatSubsetForegroundCandidate)
                assertNull(request.suppliedPin)
                renderer.plan(request).also { candidatePlan = it }
            }
        }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { request ->
                assertEquals(clock, request.captureContext)
                assertFalse(request.includeMetadata)
                assertFalse(request.groupedGranularFormatSubsetForegroundCandidate)
                assertFalse(request.usesDefaultFlatGroupedGranular)
                assertEquals(request.suppliedPin == null, request.usesDefaultFlatGroupedGranularWithoutMetadata)
                native.plan(request).also(nativePlans::add)
            },
            rustPlanner = DailyAggregateRustPlanner { request -> rust.plan(request).also(rustPlans::add) },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
            idSource = DailyAggregateExportIdSource { ids },
            typeScriptShadowObserver = QualifiedForegroundTypeScriptShadow.observer(true, {
                genericStarts++
                error("Metadata-off granular comparison belongs in the matched slot")
            }),
            foregroundRichSummaryTypeScriptShadowObserver = observer,
        )

        fun assertNativeSelected(result: LocalDailyAggregatePlanningResult) {
            check(result is LocalDailyAggregatePlanningResult.Planned)
            assertEquals(ExportEngineMode.shadow, result.mode)
            assertEquals(formats, result.formats)
            assertSame(nativePlans.last(), result.plan)
            assertPlan(expected, result.plan, artifactCount = formats.size)
            assertPlan(expected, rustPlans.last().plan, artifactCount = formats.size)
            assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
        }
        assertNativeSelected(planner.plan(data, settings))
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
            assertNativeSelected(planner.plan(data, settings.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)))
        }
        assertEquals(pin, rustPlans.last().pin)
        assertEquals(0, candidateStarts)
        assertEquals(0, registryReads)
        assertEquals(0, genericStarts)
        assertTrue(transports.isEmpty() && evidence.isEmpty())
        assertNull(candidatePlan)

        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
            assertNativeSelected(planner.plan(data, settings))
        }
        assertEquals(1, candidateStarts)
        assertEquals(1, registryReads)
        assertEquals(0, genericStarts)
        assertPlan(expected, checkNotNull(candidatePlan), artifactCount = formats.size)
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        transports.single().assertComplete()
        assertEquals(listOf(1716uL, 1022uL, 5176uL, 3355uL), nativePlans.last().items.map { it.byteCount })
        assertEquals("9ec7973ac1c9ea1f38d496a8b097421315765868bd7230b3095db7ddc1b6b62e",
            nativePlans.last().items.first().sha256)
    }

    @Test fun qualifiedFreshGroupedGranularFormatMasksMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-grouped-granular-format-mask-host-frames-v1.json", 446666, "537889020e57d90b7cb5aec973d57325692f6f995f9b9d94e898ffa4d0d8f53e")
        assertEquals("healthmd.synthetic_foreground_grouped_granular_mask_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("7958c56264aed730be0cedd60ababefb85904c6a", corpus.text("integrated_owner_checkpoint"))
        assertEquals("1b5eef1d57fc3409eac038324a9bce198c67379365b0f294b7b1da58ad3fdb1c", corpus.text("integrated_owner_receipt_sha256"))
        assertEquals("5dbd7faa2c5af21569fe6a08108b0b21801aafe4ba11716a60be9bfca5dd5317", corpus.text("owner_witness_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val capture = corpus.text("capture_utf8")
        assertEquals("ea0b0c5daddd92710d5816fa2d9fea03d4952d9237117e4a4f24bdb283498e4c", sha256(capture.encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), capture)
        val pool = corpus.getValue("byte_strings").jsonArray.map { it.jsonPrimitive.content }
        assertEquals(330, pool.size)
        fun exact(refs: JsonElement): String = refs.jsonArray.joinToString("") { pool[it.jsonPrimitive.int] }
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals((1..15).toList(), cases.map { it.getValue("mask").jsonPrimitive.int })
        val formatOrder = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)

        val profile = AndroidExportProfile.android_frozen_v4
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val core = HealthMdCoreService()
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Synthetic pre-captured UTC authority required") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, clock.zoneId.id, core.checkReadiness(),
            core.getMetricRegistry(CoreMetricRegistryProfile.ANDROID_FROZEN_V4))
        var totalFrames = 0
        var totalArtifacts = 0
        val seenAliases = mutableListOf<Int>()
        for (row in cases) {
            val mask = row.getValue("mask").jsonPrimitive.int
            val formats = formatOrder.filterIndexed { index, _ -> mask and (1 shl index) != 0 }
            val original = Json.decodeFromString(ExportSettings.serializer(), row.text("settings_utf8"))
            assertEquals(ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet(),
                includeGranularData = true), original)
            val settings = original.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val rawPlan = exact(row.getValue("rust_plan_refs"))
            val planBytes = rawPlan.encodeToByteArray()
            assertEquals(row.getValue("plan_bytes").jsonPrimitive.int, planBytes.size)
            assertEquals(row.text("plan_sha256"), sha256(planBytes))
            if (mask == 4) assertEquals("c4caf0f9ff45317104166082144bdb83cf647b7d6fb6b7cd9b7bb5b573ba24f1", sha256(planBytes))
            if (mask == 15) assertEquals("eae2c28915616f3ea496b2c5d3d183d6c2626ef8760708ae5184350248d68457", sha256(planBytes))
            val expected = Json.parseToJsonElement(rawPlan).jsonObject
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val items = expected.getValue("items").jsonArray
            assertEquals(formats.size, items.size)
            val basesIndex = formats.indexOf(ExportFormat.OBSIDIAN_BASES)
            if (basesIndex >= 0) {
                val alias = ExportFormat.MARKDOWN !in formats
                val suffix = if (alias) ".md" else "-bases.md"
                assertEquals("health/${data.date}$suffix", items[basesIndex].jsonObject.text("relative_path"))
                if (alias) seenAliases += mask
            }
            val resolvedFrames = row.getValue("frames").jsonArray.map { packed ->
                val fields = packed.jsonArray
                assertEquals(3, fields.size)
                buildJsonObject {
                    put("control_utf8", exact(fields[0]))
                    put("chunk_base64", exact(fields[1]))
                    put("response_utf8", exact(fields[2]))
                }
            }
            val frames = appendOwnedHandleTemplates(resolvedFrames)
            assertEquals(17 + formats.size * 2, frames.size)

            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<DailyAggregateRustPlan>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val transports = mutableListOf<SubsetFrameWitness>()
            var candidateStarts = 0
            var registryReads = 0
            var genericStarts = 0
            var candidatePlan: ExportArtifactPlan? = null
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.richSummaryObserver(true, {
                candidateStarts++
                assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                val renderer = NativeTypeScriptDailyShadowPlanner(
                    registryProvider = {
                        registryReads++
                        core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                    },
                    hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                )
                DailyAggregateTypeScriptCandidatePlanner { candidate ->
                    assertEquals(ids, candidate.ids)
                    assertEquals(data, candidate.data)
                    assertEquals(formats, candidate.formats)
                    assertEquals(clock.copy(exportProfileID = profile.publicProfileId), candidate.captureContext)
                    assertTrue(candidate.usesDefaultFlatGroupedGranular)
                    assertEquals(mask != 15, candidate.groupedGranularFormatSubsetForegroundCandidate)
                    assertEquals(mask == 4, candidate.groupedGranularJsonForegroundCandidate)
                    assertNull(candidate.suppliedPin)
                    renderer.plan(candidate).also { candidatePlan = it }
                }
            }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertEquals(clock, request.captureContext)
                    assertFalse(request.groupedGranularFormatSubsetForegroundCandidate)
                    assertEquals(request.suppliedPin == null, request.usesDefaultFlatGroupedGranular)
                    if (request.suppliedPin == null && mask != 15) {
                        assertFalse(NativeTypeScriptDailyShadowPlanner.admitsLocalOverwriteDetail(request.forFreshForegroundShadow()))
                    }
                    native.plan(request).also(nativePlans::add)
                },
                rustPlanner = DailyAggregateRustPlanner { request -> rust.plan(request).also(rustPlans::add) },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                idSource = DailyAggregateExportIdSource { ids },
                typeScriptShadowObserver = QualifiedForegroundTypeScriptShadow.observer(true, {
                    genericStarts++
                    error("This capture must use the matched foreground comparison")
                }),
                foregroundRichSummaryTypeScriptShadowObserver = observer,
            )
            fun assertNativeSelected(result: LocalDailyAggregatePlanningResult) {
                check(result is LocalDailyAggregatePlanningResult.Planned)
                assertEquals(ExportEngineMode.shadow, result.mode)
                assertEquals(formats, result.formats)
                assertSame(nativePlans.last(), result.plan)
                assertPlan(expected, result.plan, artifactCount = formats.size)
                assertPlan(expected, rustPlans.last().plan, artifactCount = formats.size)
                assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
            }
            if (mask == 6) {
                assertNativeSelected(planner.plan(data, settings))
                QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                    assertNativeSelected(planner.plan(data, settings.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)))
                }
                assertEquals(pin, rustPlans.last().pin)
                assertEquals(0, candidateStarts)
                assertEquals(0, registryReads)
                assertEquals(0, genericStarts)
                assertTrue(transports.isEmpty() && evidence.isEmpty())
                assertNull(candidatePlan)
            }
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                assertNativeSelected(planner.plan(data, settings))
            }
            assertEquals(1, candidateStarts)
            assertEquals(1, registryReads)
            assertEquals(0, genericStarts)
            assertPlan(expected, checkNotNull(candidatePlan), artifactCount = formats.size)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            totalFrames += frames.size
            totalArtifacts += nativePlans.last().items.size
        }
        assertEquals(319, totalFrames)
        assertEquals(32, totalArtifacts)
        assertEquals(listOf(2, 6, 10, 14), seenAliases)
    }

    @Test fun qualifiedFreshGroupedGranularJsonMatchesNativePlanThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-grouped-granular-json-host-frames-v1.json", 118690, "56ef5fab3d78a13bd97b854d1b541cf9accb3265e4c9ed35a1f091c10c38acd8")
        assertEquals("healthmd.synthetic_foreground_grouped_granular_json_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("71dbdb7fb75253e9c9c9fd9c04ade72f139680b8", corpus.text("integrated_owner_checkpoint"))
        assertEquals("a1b5fb5ea0b0cf4b8af260e2669e7273e56d30a639607a17bb9974801d2f26ec", corpus.text("integrated_owner_receipt_sha256"))
        assertEquals("559418b8429fc4825e4cf87a4ede774f8ff424bde5c9cafefd0c7caaba5da14a", corpus.text("owner_witness_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val capture = corpus.text("capture_utf8")
        assertEquals("ea0b0c5daddd92710d5816fa2d9fea03d4952d9237117e4a4f24bdb283498e4c", sha256(capture.encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), capture)
        val original = Json.decodeFromString(ExportSettings.serializer(), corpus.text("settings_utf8"))
        assertEquals(ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            includeGranularData = true), original)
        val rawPlan = corpus.text("standalone_rust_plan_utf8")
        assertEquals(7426, rawPlan.encodeToByteArray().size)
        assertEquals("c4caf0f9ff45317104166082144bdb83cf647b7d6fb6b7cd9b7bb5b573ba24f1", sha256(rawPlan.encodeToByteArray()))
        val expected = Json.parseToJsonElement(rawPlan).jsonObject
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        val frames = appendOwnedHandleTemplates(corpus.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
        assertEquals(19, frames.size)

        val profile = AndroidExportProfile.android_frozen_v4
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = original.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val core = HealthMdCoreService()
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Synthetic scoped already-captured UTC clock required") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, clock.zoneId.id, core.checkReadiness(),
            core.getMetricRegistry(CoreMetricRegistryProfile.ANDROID_FROZEN_V4))
        val nativePlans = mutableListOf<ExportArtifactPlan>()
        val rustPlans = mutableListOf<DailyAggregateRustPlan>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val transports = mutableListOf<SubsetFrameWitness>()
        var candidateStarts = 0
        var registryReads = 0
        var genericStarts = 0
        var candidatePlan: ExportArtifactPlan? = null
        val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.richSummaryObserver(true, {
            candidateStarts++
            assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
            val renderer = NativeTypeScriptDailyShadowPlanner(
                registryProvider = {
                    registryReads++
                    core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                },
                hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
            )
            DailyAggregateTypeScriptCandidatePlanner { request ->
                assertEquals(ids, request.ids)
                assertEquals(data, request.data)
                assertEquals(listOf(ExportFormat.JSON), request.formats)
                assertEquals(clock.copy(exportProfileID = profile.publicProfileId), request.captureContext)
                assertTrue(request.usesDefaultFlatGroupedGranular)
                assertTrue(request.groupedGranularJsonForegroundCandidate)
                assertNull(request.suppliedPin)
                renderer.plan(request).also { candidatePlan = it }
            }
        }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { request ->
                assertEquals(clock, request.captureContext)
                assertFalse(request.groupedGranularJsonForegroundCandidate)
                assertEquals(request.suppliedPin == null, request.usesDefaultFlatGroupedGranular)
                if (request.suppliedPin == null) {
                    assertFalse(NativeTypeScriptDailyShadowPlanner.admitsLocalOverwriteDetail(request.forFreshForegroundShadow()))
                }
                native.plan(request).also(nativePlans::add)
            },
            rustPlanner = DailyAggregateRustPlanner { request -> rust.plan(request).also(rustPlans::add) },
            diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
            idSource = DailyAggregateExportIdSource { ids },
            typeScriptShadowObserver = QualifiedForegroundTypeScriptShadow.observer(true, {
                genericStarts++
                error("Grouped JSON comparison belongs in the matched slot")
            }),
            foregroundRichSummaryTypeScriptShadowObserver = observer,
        )

        fun assertNativeSelected(result: LocalDailyAggregatePlanningResult) {
            check(result is LocalDailyAggregatePlanningResult.Planned)
            assertEquals(ExportEngineMode.shadow, result.mode)
            assertEquals(listOf(ExportFormat.JSON), result.formats)
            assertSame(nativePlans.last(), result.plan)
            assertPlan(expected, result.plan, artifactCount = 1)
            assertPlan(expected, rustPlans.last().plan, artifactCount = 1)
            assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
        }
        assertNativeSelected(planner.plan(data, settings))
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date.plusDays(1), freshSingleDay = true) {
            assertNativeSelected(planner.plan(data, settings))
        }
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
            assertNativeSelected(planner.plan(data, settings.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)))
        }
        assertEquals(pin, rustPlans.last().pin)
        assertEquals(0, candidateStarts)
        assertEquals(0, registryReads)
        assertEquals(0, genericStarts)
        assertTrue(transports.isEmpty() && evidence.isEmpty())
        assertNull(candidatePlan)

        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
            assertNativeSelected(planner.plan(data, settings))
        }
        assertEquals(1, candidateStarts)
        assertEquals(1, registryReads)
        assertEquals(0, genericStarts)
        assertPlan(expected, checkNotNull(candidatePlan), artifactCount = 1)
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        transports.single().assertComplete()
        assertEquals(5176uL, nativePlans.last().items.single().byteCount)
    }

    @Test fun qualifiedFreshBerlinDetailMatchesAllFourNativePlansThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-berlin-detail-host-frames-v1.json", 147540, "e1b83f47e095c526096e5e9bf7076db47ee03abd7b7159b56d10717a2d3fd8e8")
        assertEquals("healthmd.synthetic_foreground_berlin_detail_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("47106754d67633f178cb07264082681fdcb5f5598aeed294c483326123985598", corpus.text("owner_witness_sha256"))
        assertEquals("b36bcfeb002292852c3eadb74bc1f004be280c2f", corpus.text("integrated_owner_checkpoint"))
        assertEquals("ccf1f59b574935719092fdd2d3e8ce93b755ff2e0c9979dfcbf524eccb028fb8", corpus.text("integrated_owner_receipt_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val data = Json.decodeFromString(HealthData.serializer(), corpus.text("capture_utf8"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("sleep-detailed-all-formats", "heart-summary-json-csv",
            "sleep-sessions-markdown-bases", "berlin-global-detail-json-control"), cases.map { it.text("id") })
        val counts = listOf(4, 2, 2, 1)
        val core = HealthMdCoreService()
        val nativeBuilder = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rustBuilder = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Original frozen Berlin clock required") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val profile = AndroidExportProfile.android_frozen_v4
        val clock = AndroidCaptureContext(ZoneId.of("Europe/Berlin"), SleepDayAttribution.NIGHT_BEGINS)
        val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, clock.zoneId.id, core.checkReadiness(),
            core.getMetricRegistry(CoreMetricRegistryProfile.ANDROID_FROZEN_V4))
        var totalFrames = 0
        var totalArtifacts = 0
        for ((index, row) in cases.withIndex()) {
            val itemCount = counts[index]
            val original = Json.decodeFromString(ExportSettings.serializer(), row.text("settings_utf8"))
            assertNull(original.executionSleepCaptureContext)
            assertNull(original.executionEnginePin)
            val settings = original.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val formats = settings.selectedExportFormats.sortedBy(ExportFormat::ordinal)
            assertEquals(itemCount, formats.size)
            val expected = Json.parseToJsonElement(row.text("standalone_rust_plan_utf8")).jsonObject
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val frames = appendOwnedHandleTemplates(row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
            assertEquals(17 + itemCount * 2, frames.size)
            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<DailyAggregateRustPlan>()
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val transports = mutableListOf<SubsetFrameWitness>()
            var candidates = 0
            var registryReads = 0
            var candidatePlan: ExportArtifactPlan? = null
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.richSummaryObserver(
                enabled = true,
                candidate = {
                    candidates++
                    assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                    val renderer = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        assertEquals(ids, request.ids)
                        assertEquals(data, request.data)
                        assertEquals(formats, request.formats)
                        assertEquals(clock.copy(exportProfileID = profile.publicProfileId), request.captureContext)
                        assertTrue(request.usesDefaultFlatBerlinDetail)
                        assertNull(request.suppliedPin)
                        renderer.plan(request).also { candidatePlan = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertEquals(clock, request.captureContext)
                    assertEquals(request.suppliedPin == null, request.usesDefaultFlatBerlinDetail)
                    nativeBuilder.plan(request).also(nativePlans::add)
                },
                rustPlanner = DailyAggregateRustPlanner { request -> rustBuilder.plan(request).also(rustPlans::add) },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                idSource = DailyAggregateExportIdSource { ids },
                foregroundRichSummaryTypeScriptShadowObserver = observer,
            )
            fun assertSelected(result: LocalDailyAggregatePlanningResult) {
                check(result is LocalDailyAggregatePlanningResult.Planned)
                assertEquals(ExportEngineMode.shadow, result.mode)
                assertEquals(formats, result.formats)
                assertSame(nativePlans.last(), result.plan)
                assertPlan(expected, result.plan, artifactCount = itemCount)
                assertPlan(expected, rustPlans.last().plan, artifactCount = itemCount)
                assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertSelected(planner.plan(data, settings))
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                assertSelected(planner.plan(data, settings.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)))
            }
            assertEquals(pin, rustPlans.last().pin)
            assertEquals(0, candidates)
            assertEquals(0, registryReads)
            assertTrue(transports.isEmpty() && evidence.isEmpty())
            assertNull(candidatePlan)

            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                assertSelected(planner.plan(data, settings))
            }
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertPlan(expected, checkNotNull(candidatePlan), artifactCount = itemCount)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            totalFrames += frames.size
            totalArtifacts += nativePlans.last().items.size
        }
        assertEquals(86, totalFrames)
        assertEquals(9, totalArtifacts)
    }

    @Test fun qualifiedFreshRichSummaryFormatMasksMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-rich-summary-format-family-host-frames-v1.json", 1738380, "110138f89d2efb2f6309b82fb73ae30d4ec3c8989541f011a95c37c8a4124ec6")
        assertEquals("healthmd.synthetic_foreground_rich_summary_format_family_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("43f599872c4e6f4a36e0545934d82ff132a04d1bcf6a878138cb1e25d6e57b4a", corpus.text("owner_observations_sha256"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("7030587d8fa4f1e86cb2f4a740ed0da2b8bc2946", provenance.text("actual_source_base"))
        assertEquals("93d435e48cb3cbe6386f05c7e5a35bff90ac9ef4582136c97e557049199c521c", provenance.text("combined_source_sha256"))
        assertEquals("2ccd8c5cfec8a32b58d6a4dee9da78f3a3b5b8cf", provenance.text("integrated_checkpoint"))
        assertEquals("2efaee7230df3a5242506e6260999f05602e488d17cb08900bfcd65403e7c1b5", provenance.text("integration_receipt_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val data = Json.decodeFromString(HealthData.serializer(), corpus.text("capture_utf8"))
        val date = LocalDate.of(2026, 3, 15)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        assertEquals(date, data.date)
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals((1..15).toList(), cases.map { it.getValue("mask").jsonPrimitive.int })
        val canonicalFormats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        val core = HealthMdCoreService()
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        var totalHosts = 0
        var totalFrames = 0
        var totalArtifacts = 0
        for (row in cases) {
            val mask = row.getValue("mask").jsonPrimitive.int
            val formats = canonicalFormats.filterIndexed { index, _ -> mask and (1 shl index) != 0 }
            val settings = Json.decodeFromString(ExportSettings.serializer(), row.text("saved_settings_utf8"))
            assertEquals(formats.first(), settings.exportFormat)
            assertEquals(formats, settings.selectedExportFormats.toList())
            assertTrue(settings.includeMetadata)
            assertTrue(settings.groupByCategory)
            assertFalse(settings.includeGranularData)
            assertNull(settings.executionSleepCaptureContext)
            assertNull(settings.executionEnginePin)
            val frozen = settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val expected = row.getValue("native_plan").jsonObject
            val standalone = row.text("standalone_rust_plan_utf8")
            assertEquals(row.text("standalone_rust_plan_sha256"), sha256(standalone.encodeToByteArray()))
            assertEquals(expected, Json.parseToJsonElement(standalone).jsonObject)
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val expectedPaths = formats.map { format ->
                when (format) {
                    ExportFormat.OBSIDIAN_BASES -> if (ExportFormat.MARKDOWN in formats) "health/$date-bases.md"
                        else "health/$date.md"
                    else -> "health/$date.${format.fileExtension}"
                }
            }
            val items = expected.getValue("items").jsonArray.map { it.jsonObject }
            assertEquals(expectedPaths, items.map { it.text("relative_path") })
            val frames = appendOwnedHandleTemplates(row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
            assertEquals(17 + 2 * formats.size, frames.size)

            var nativePlan: ExportArtifactPlan? = null
            var rustPlan: ExportArtifactPlan? = null
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var candidatePlan: ExportArtifactPlan? = null
            var candidates = 0
            var registryReads = 0
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.richSummaryObserver(
                enabled = true,
                candidate = {
                    candidates++
                    assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                    val renderer = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        assertEquals(ids, request.ids)
                        assertEquals(data, request.data)
                        assertEquals(formats, request.formats)
                        assertEquals(expectedPaths, formats.map(request::relativePath))
                        assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), request.captureContext)
                        assertTrue(request.usesDefaultFlatStepFormats)
                        assertTrue(request.includeMetadata)
                        assertNull(request.suppliedPin)
                        renderer.plan(request).also { candidatePlan = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertEquals(clock, request.captureContext)
                    assertTrue(request.usesDefaultFlatStepFormats)
                    assertNull(request.suppliedPin)
                    native.plan(request).also { nativePlan = it }
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    rust.plan(request).also { rustPlan = it.plan }
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                idSource = DailyAggregateExportIdSource { ids },
                foregroundRichSummaryTypeScriptShadowObserver = observer,
            )
            fun assertSelected(result: LocalDailyAggregatePlanningResult) {
                check(result is LocalDailyAggregatePlanningResult.Planned)
                assertEquals(ExportEngineMode.shadow, result.mode)
                assertEquals(formats, result.formats)
                assertSame(nativePlan, result.plan)
                assertPlan(expected, result.plan, artifactCount = formats.size)
                assertPlan(expected, checkNotNull(rustPlan), artifactCount = formats.size)
                assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertSelected(planner.plan(data, frozen))
            assertEquals(0, candidates)
            assertEquals(0, registryReads)
            assertTrue(transports.isEmpty())
            assertTrue(evidence.isEmpty())
            assertNull(candidatePlan)

            QualifiedForegroundTypeScriptShadow.withOwnerDay(date, freshSingleDay = true) {
                assertSelected(planner.plan(data, frozen))
            }
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertEquals(2, diagnostics.size)
            assertPlan(expected, checkNotNull(candidatePlan), artifactCount = formats.size)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            totalHosts += transports.size
            totalFrames += frames.size
            totalArtifacts += checkNotNull(nativePlan).items.size
        }
        assertEquals(15, totalHosts)
        assertEquals(319, totalFrames)
        assertEquals(32, totalArtifacts)
    }

    @Test fun qualifiedFreshRichSummaryWithoutMetadataFormatMasksMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-rich-summary-metadata-off-format-family-host-frames-v1.json", 1706062, "642d4cf07c68b53de090184ad172642c39c3728cbbe5204bd032cfdb723483df")
        assertEquals("healthmd.synthetic_foreground_rich_summary_metadata_off_format_family_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("17104734682ca4d450e14505c2fb9616433664f7a4e77be378577a612dbc0348", corpus.text("owner_observations_sha256"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("66d0048ea0c1545c001bf276c17675cd74ad6bda", provenance.text("actual_source_base"))
        assertEquals("945f1d51d3cf082278095c8be2161eed221bce901f364a47b1dbe5c4ede114a8", provenance.text("combined_source_sha256"))
        assertEquals("1488496ad8ca598aa40d2f4456139254967b5987", provenance.text("integrated_checkpoint"))
        assertEquals("e890ed2c76b47e9ea7571e1f203be875affe85a79e372b1fd0b0b3081906f386", provenance.text("integration_receipt_sha256"))
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val data = Json.decodeFromString(HealthData.serializer(), corpus.text("capture_utf8"))
        val date = LocalDate.of(2026, 3, 15)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        assertEquals(date, data.date)
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals((1..15).toList(), cases.map { it.getValue("mask").jsonPrimitive.int })
        val canonicalFormats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        val core = HealthMdCoreService()
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        var totalHosts = 0
        var totalFrames = 0
        var totalArtifacts = 0
        for (row in cases) {
            val mask = row.getValue("mask").jsonPrimitive.int
            val formats = canonicalFormats.filterIndexed { index, _ -> mask and (1 shl index) != 0 }
            val settings = Json.decodeFromString(ExportSettings.serializer(), row.text("saved_settings_utf8"))
            assertEquals(formats.first(), settings.exportFormat)
            assertEquals(formats, settings.selectedExportFormats.toList())
            assertFalse(settings.includeMetadata)
            assertTrue(settings.groupByCategory)
            assertFalse(settings.includeGranularData)
            assertNull(settings.executionSleepCaptureContext)
            assertNull(settings.executionEnginePin)
            val frozen = settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val expected = row.getValue("native_plan").jsonObject
            val standalone = row.text("standalone_rust_plan_utf8")
            assertEquals(row.text("standalone_rust_plan_sha256"), sha256(standalone.encodeToByteArray()))
            assertEquals(expected, Json.parseToJsonElement(standalone).jsonObject)
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val expectedPaths = formats.map { format ->
                when (format) {
                    ExportFormat.OBSIDIAN_BASES -> if (ExportFormat.MARKDOWN in formats) "health/$date-bases.md"
                        else "health/$date.md"
                    else -> "health/$date.${format.fileExtension}"
                }
            }
            val items = expected.getValue("items").jsonArray.map { it.jsonObject }
            assertEquals(expectedPaths, items.map { it.text("relative_path") })
            val frames = appendOwnedHandleTemplates(row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
            assertEquals(17 + 2 * formats.size, frames.size)

            var nativePlan: ExportArtifactPlan? = null
            var rustPlan: ExportArtifactPlan? = null
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var candidatePlan: ExportArtifactPlan? = null
            var candidates = 0
            var registryReads = 0
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.richSummaryObserver(
                enabled = true,
                candidate = {
                    candidates++
                    assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
                    val renderer = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        assertEquals(ids, request.ids)
                        assertEquals(data, request.data)
                        assertEquals(formats, request.formats)
                        assertEquals(expectedPaths, formats.map(request::relativePath))
                        assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), request.captureContext)
                        assertTrue(request.usesDefaultFlatRichSummaryWithoutMetadata)
                        assertEquals(mask == 5, request.usesDefaultFlatStepFormats)
                        assertFalse(request.includeMetadata)
                        assertNull(request.suppliedPin)
                        renderer.plan(request).also { candidatePlan = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertEquals(clock, request.captureContext)
                    assertTrue(request.usesDefaultFlatRichSummaryWithoutMetadata)
                    assertEquals(mask == 5, request.usesDefaultFlatStepFormats)
                    assertNull(request.suppliedPin)
                    native.plan(request).also { nativePlan = it }
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    rust.plan(request).also { rustPlan = it.plan }
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                idSource = DailyAggregateExportIdSource { ids },
                foregroundRichSummaryTypeScriptShadowObserver = observer,
            )
            fun assertSelected(result: LocalDailyAggregatePlanningResult) {
                check(result is LocalDailyAggregatePlanningResult.Planned)
                assertEquals(ExportEngineMode.shadow, result.mode)
                assertEquals(formats, result.formats)
                assertSame(nativePlan, result.plan)
                assertPlan(expected, result.plan, artifactCount = formats.size)
                assertPlan(expected, checkNotNull(rustPlan), artifactCount = formats.size)
                assertTrue((diagnostics.last() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertSelected(planner.plan(data, frozen))
            assertEquals(0, candidates)
            assertEquals(0, registryReads)
            assertTrue(transports.isEmpty())
            assertTrue(evidence.isEmpty())
            assertNull(candidatePlan)

            QualifiedForegroundTypeScriptShadow.withOwnerDay(date, freshSingleDay = true) {
                assertSelected(planner.plan(data, frozen))
            }
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertEquals(2, diagnostics.size)
            assertPlan(expected, checkNotNull(candidatePlan), artifactCount = formats.size)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            totalHosts += transports.size
            totalFrames += frames.size
            totalArtifacts += checkNotNull(nativePlan).items.size
        }
        assertEquals(15, totalHosts)
        assertEquals(319, totalFrames)
        assertEquals(32, totalArtifacts)
    }

    @Test fun explicitFreshSparseV5FramedCandidateMatchesPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        assertTrue(com.healthmd.BuildConfig.DEBUG)
        assertEquals("shadow", com.healthmd.BuildConfig.EXPORT_ENGINE_ANDROID_ANALYTICAL_V5)
        val corpus = readPinnedCorpus(context, "android-v5-sparse-steps-json-framed-owner-v1.json", 5052, "bfdd84028ea1c54ee54efbe6acb7ec832b948969995fd27f3aa83e4eb4bd5137")
        assertEquals("healthmd.synthetic_android_v5_sparse_steps_framed_owner", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("e2357ee3e606b70ca8913498bf1e607b4f1a661b", provenance.text("actual_source_base"))
        assertEquals("175c8afb59b02d32e4d28355ac723f5e343fa74cf9c1c88982e20d407bd7e99c", provenance.text("owning_source_sha256"))
        assertEquals("191c52dd2cb3d3b5c79b7b741d423f637e981cd2", provenance.text("integrated_checkpoint"))
        assertEquals("86eeda24e17e5625535bed028f4a430d61f1647fbbfe500d82514905317f7281", provenance.text("integration_receipt_sha256"))
        assertEquals("19cdcd0d09d2e977be8a1e01b27142ccae9d1dd89eafe018bb412001289d677f", provenance.text("independent_observation_sha256"))

        val canonical = corpus.text("canonical_plan_oracle_utf8")
        val oracle = Json.parseToJsonElement(canonical).jsonObject
        assertEquals(1808, canonical.encodeToByteArray().size)
        assertEquals("af7a8ef6331fb059b91f4a5f33726c64dd1fd69c35a51e0e8b96e0a6643ac5bc", sha256(canonical.encodeToByteArray()))
        assertEquals("healthmd.migration_android_v5_sparse_steps_json_plan", oracle.text("schema"))
        val planText = oracle.text("expected_plan_utf8")
        assertEquals(oracle.text("expected_plan_sha256"), sha256(planText.encodeToByteArray()))
        val expected = Json.parseToJsonElement(planText).jsonObject
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        val profile = AndroidExportProfile.android_analytical_v5
        val date = LocalDate.of(2026, 3, 15)
        val data = Json.decodeFromString(HealthData.serializer(), corpus.text("post_filter_capture_utf8"))
        val saved = Json.decodeFromString(ExportSettings.serializer(), corpus.text("saved_native_settings_utf8"))
        assertEquals(date, data.date)
        assertEquals(1234, data.activity.steps)
        assertEquals(listOf(ExportFormat.JSON), saved.selectedExportFormats.toList())
        assertNull(saved.executionSleepCaptureContext)
        assertNull(saved.executionEnginePin)
        assertFalse(saved.executionSleepCaptureAuthorityIsFrozen)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val operationSettings = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)

        val exactFrames = corpus.text("framed_accepted_utf8")
        assertEquals("c451ff8693cf7f9cf40b311a738683885733266bdee97a288afdac8283e580f3", sha256(exactFrames.encodeToByteArray()))
        val frames = Json.parseToJsonElement(exactFrames).jsonArray.map { it.jsonObject }
        assertEquals(2, frames.size)
        assertEquals("""{"version":1,"op":"planSparseV5"}""", frames.first().text("control_utf8"))
        assertArrayEquals(oracle.text("typed_request_utf8").encodeToByteArray(),
            Base64.getDecoder().decode(frames.first().text("chunk_base64")))
        assertEquals("""{"version":1,"op":"disposeSession"}""", frames.last().text("control_utf8"))
        assertEquals("", frames.last().text("chunk_base64"))
        assertEquals("""{"ok":true,"result":null}""", frames.last().text("response_utf8"))

        fun assertSparsePlan(actual: ExportArtifactPlan) {
            assertEquals(expected.text("schema"), actual.schema)
            assertEquals(expected.text("artifact_plan_version").toUInt(), actual.artifactPlanVersion)
            assertEquals(profile.name, expected.text("profile"))
            assertEquals(profile, actual.profile)
            assertEquals(ids.requestId, actual.requestId)
            assertEquals(ids.sessionId, actual.sessionId)
            assertEquals(197uL, actual.totalByteCount)
            assertEquals(expected.text("total_byte_count").toULong(), actual.totalByteCount)
            assertArtifact(expected.getValue("items").jsonArray.single().jsonObject, actual.items.single())
        }
        val core = HealthMdCoreService()
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        var offered = 0
        var candidateStarts = 0
        var registryReads = 0
        var hosts = 0
        var closes = 0
        var cancels = 0
        var accepted = 0
        var matchedCandidate: ExportArtifactPlan? = null
        var packagedHost: TypeScriptDailyShadowHostClient? = null
        val candidate = NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory {
            hosts++
            val host = factory.create().also { packagedHost = it }
            object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val frame = frames[accepted]
                    assertEquals(frame.text("control_utf8"), controlJSON)
                    assertEquals(frame.text("chunk_base64"), chunkBase64)
                    val response = host.execute(controlJSON, chunkBase64)
                    assertEquals(frame.text("response_utf8"), response)
                    accepted++
                    return response
                }
                override fun cancel() {
                    cancels++
                    host.cancel()
                }
                override fun close() {
                    closes++
                    host.close()
                }
            }
        })

        suspend fun verifySelected(marked: Boolean) {
            var nativePlan: ExportArtifactPlan? = null
            var rustPlan: ExportArtifactPlan? = null
            var nativeRequest: FrozenDailyAggregateExportRequest? = null
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            // Only the isolated test offers explicit comparison. The production app has no v5 candidate binding.
            val observer = DailyAggregateTypeScriptShadowObserver { request, incumbent ->
                offered++
                assertSame(nativeRequest, request)
                assertSame(nativePlan, incumbent)
                assertSparsePlan(incumbent)
                assertSparsePlan(checkNotNull(rustPlan))
                assertEquals(profile, request.profile)
                assertEquals(ExportEngineMode.shadow, request.mode)
                assertEquals(clock, request.captureContext)
                assertNull(request.suppliedPin)
                assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
                if (marked) {
                    candidateStarts++
                    val readiness = core.checkReadiness()
                    assertTrue(readiness.isReady)
                    assertEquals(2u, readiness.buildInfo.renderProfileRevision)
                    registryReads++
                    val registry = core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                    val plan = candidate.plan(request, saved, registry)
                    assertSparsePlan(plan)
                    assertTrue(ExportArtifactPlanComparator().compare(incumbent, plan).matches)
                    matchedCandidate = plan
                }
            }
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    nativeRequest = request
                    native.plan(request).also { nativePlan = it }
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    assertSame(nativeRequest, request)
                    rust.plan(request).also { rustPlan = it.plan }
                },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                idSource = DailyAggregateExportIdSource { ids },
                typeScriptShadowObserver = observer,
            )
            val chosen = planner.plan(data, operationSettings)
            check(chosen is LocalDailyAggregatePlanningResult.Planned)
            assertEquals(ExportEngineMode.shadow, chosen.mode)
            assertEquals(listOf(ExportFormat.JSON), chosen.formats)
            assertEquals(1, diagnostics.size)
            assertSame(nativePlan, chosen.plan)
            assertSparsePlan(chosen.plan)
        }
        verifySelected(marked = false)
        assertEquals(listOf(1, 0, 0, 0, 0, 0, 0),
            listOf(offered, candidateStarts, registryReads, hosts, accepted, closes, cancels))
        assertNull(packagedHost)
        assertNull(matchedCandidate)

        verifySelected(marked = true)
        assertEquals(listOf(2, 1, 1, 1, 2, 1, 0),
            listOf(offered, candidateStarts, registryReads, hosts, accepted, closes, cancels))
        assertSparsePlan(checkNotNull(matchedCandidate))
        try {
            checkNotNull(packagedHost).execute(frames.first().text("control_utf8"), frames.first().text("chunk_base64"))
            fail("Closed sparse v5 Hermes host accepted another operation")
        } catch (error: HealthMdDailyShadowHost.HostException) {
            assertEquals("host_disposed", error.code)
        }
    }

    @Test fun explicitWakeDateV6PreviewCandidateMatchesPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-framed-owner-v1.json", 8026, "c86b206c5a483619f8c8a80094ad920ce9dd2c8f7ad4cb03637b0accd0e87502")
        assertEquals("healthmd.synthetic_android_v6_read_only_preview_framed_owner", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("3794b9afdc166425c6406ae25a9d795103bfcbdc", provenance.text("actual_source_base"))
        assertEquals("a8edcf5f1758975925a8a6090958c2463e3d8b9dfa90bc4f6bc4a4c3c7253994", provenance.text("owning_source_sha256"))
        assertEquals("d11f2235ffb3cd34b65d171c10a0e34ae061c2f6", provenance.text("integrated_checkpoint"))
        assertEquals("abd25778b2811ae370edf6935b724ef8685b6174e83fa11814f54a06e605e314", provenance.text("integration_receipt_sha256"))
        assertEquals("ddb72da77ec28ffab239ef8bec860167624b24e77e9d86dc9751119b963cfbb9", provenance.text("independent_observation_sha256"))

        val canonical = corpus.text("canonical_plan_oracle_utf8")
        assertEquals(3141, canonical.encodeToByteArray().size)
        assertEquals("abd4d9ffb1e598f992a49a57b7553bd106553efc8acd064bb88ad05b1cff4e4c", sha256(canonical.encodeToByteArray()))
        val oracle = Json.parseToJsonElement(canonical).jsonObject
        assertEquals("healthmd.migration_android_v6_wake_date_preview_json_oracle", oracle.text("schema"))
        val expectedText = oracle.text("public_plan_utf8")
        assertEquals(1551, expectedText.encodeToByteArray().size)
        assertEquals(oracle.text("public_plan_sha256"), sha256(expectedText.encodeToByteArray()))
        val expected = Json.parseToJsonElement(expectedText).jsonObject
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        val profile = AndroidExportProfile.android_sleep_v6

        // The retained store bytes authorize only the native pinned renderer. The client below has no pin input.
        val pinText = corpus.text("retained_native_pin_utf8")
        assertEquals(479, pinText.encodeToByteArray().size)
        assertEquals("97865559f3db0314cc1e225194cf51699dc8a1533b6b31b056f803e7f20ab606", sha256(pinText.encodeToByteArray()))
        val pin = checkNotNull(ExportEnginePinCodec.decodeOrNull(pinText.trim()))
        assertEquals(pinText, ExportEnginePinCodec.encodeCanonical(pin) + "\n")
        assertEquals(profile, pin.profile)
        assertEquals(ExportEngineMode.rust, pin.engine)
        val nativeContext = AndroidCaptureContext(ZoneId.of(pin.ianaTimeZone), SleepDayAttribution.MORNING_ENDS)
        val data = Json.decodeFromString(HealthData.serializer(), corpus.text("post_capture_utf8"))
        assertEquals(LocalDate.of(2026, 11, 1), data.date)
        val settings = ExportSettings(
            exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON), includeMetadata = false,
            metricSelection = com.healthmd.domain.model.MetricSelectionState(enabledMetrics = setOf("sleep_total", "sleep_light", "steps")),
            executionEnginePin = pin, executionEngineAuthorityIsFrozen = true,
            executionSleepCaptureContext = nativeContext, executionSleepCaptureAuthorityIsFrozen = true,
        )
        val framesText = corpus.text("framed_accepted_utf8")
        assertEquals("e028127695d84d13833a7c05ca41461f2919d61d2544d78a159251a3d286f2bb", sha256(framesText.encodeToByteArray()))
        val frames = Json.parseToJsonElement(framesText).jsonArray.map { it.jsonObject }
        assertEquals(2, frames.size)
        val typed = oracle.getValue("typed_request").jsonObject.toString().encodeToByteArray()
        assertEquals("""{"version":1,"op":"planWakeDateV6Preview"}""", frames.first().text("control_utf8"))
        assertArrayEquals(typed, Base64.getDecoder().decode(frames.first().text("chunk_base64")))
        assertEquals("""{"version":1,"op":"disposeSession"}""", frames.last().text("control_utf8"))
        assertEquals("", frames.last().text("chunk_base64"))
        assertEquals("""{"ok":true,"result":null}""", frames.last().text("response_utf8"))

        fun assertWakeDatePlan(plan: ExportArtifactPlan) {
            assertEquals(expected.text("schema"), plan.schema)
            assertEquals(2u, plan.artifactPlanVersion)
            assertEquals(profile.name, expected.text("profile"))
            assertEquals(profile, plan.profile)
            assertEquals(ids.requestId, plan.requestId)
            assertEquals(ids.sessionId, plan.sessionId)
            assertEquals(791uL, plan.totalByteCount)
            assertEquals(expected.text("total_byte_count").toULong(), plan.totalByteCount)
            assertArtifact(expected.getValue("items").jsonArray.single().jsonObject, plan.items.single())
        }
        val core = HealthMdCoreService()
        assertTrue(ExportEnginePinValidator().validate(pin, core).isCompatible)
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen v6 planner must not consult the ambient clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        var candidates = 0
        var registryReads = 0
        var hosts = 0
        var closes = 0
        var cancels = 0
        var exchanges = 0
        var actualHost: TypeScriptDailyShadowHostClient? = null
        val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
            hosts++
            val host = factory.create().also { actualHost = it }
            object : TypeScriptDailyShadowHostClient by host {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val frame = frames[exchanges]
                    assertEquals(frame.text("control_utf8"), controlJSON)
                    assertEquals(frame.text("chunk_base64"), chunkBase64)
                    val response = host.execute(controlJSON, chunkBase64)
                    assertEquals(frame.text("response_utf8"), response)
                    exchanges++
                    return response
                }
                override fun cancel() {
                    cancels++
                    host.cancel()
                }
                override fun close() {
                    closes++
                    host.close()
                }
            }
        })

        var incumbentRequest: FrozenDailyAggregateExportRequest? = null
        var nativePlan: DailyAggregateRustPlan? = null
        var policyCalls = 0
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ request ->
            assertNull(request.suppliedPin)
            assertSame(incumbentRequest, request)
            candidates++
            val readiness = core.checkReadiness()
            registryReads++
            val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
            assertEquals(0, hosts)
            client.plan(request.data, checkNotNull(request.captureContext), request.ids, readiness, registry)
                .also(::assertWakeDatePlan)
        }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { error("v6 must use Rust") },
            policyResolver = LocalExportEnginePolicyResolver {
                policyCalls++
                assertEquals(profile, it)
                ResolvedExportEnginePolicy(ExportEngineMode.rust, profile, ExportEnginePolicyTarget.ANDROID_SLEEP_V6)
            },
            rustPlanner = DailyAggregateRustPlanner { selected ->
                incumbentRequest = selected
                rust.plan(selected).also { nativePlan = it }
            },
            idSource = DailyAggregateExportIdSource { ids },
            wakeDateV6PreviewShadowObserver = observer,
        )
        fun verifySelected(selected: LocalDailyAggregatePlanningResult, expectedPin: ExportEnginePin?) {
            check(selected is LocalDailyAggregatePlanningResult.Planned)
            assertEquals(ExportEngineMode.rust, selected.mode)
            assertEquals(listOf(ExportFormat.JSON), selected.formats)
            assertSame(checkNotNull(nativePlan).plan, selected.plan)
            assertWakeDatePlan(selected.plan)
            val captured = checkNotNull(incumbentRequest)
            assertEquals(profile, captured.profile)
            assertEquals(nativeContext, captured.captureContext)
            assertEquals(expectedPin, captured.suppliedPin)
        }

        val fresh = settings.copy(executionEnginePin = null, executionEngineAuthorityIsFrozen = false)
        val saved = fresh.copy(executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
        verifySelected(QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, settings, settings, data) {
            planner.plan(data, settings)
        }, pin)
        assertEquals(pin, checkNotNull(nativePlan).pin)
        assertEquals(pinText, ExportEnginePinCodec.encodeCanonical(pin) + "\n")
        assertEquals(0, policyCalls)
        assertTrue(evidence.isEmpty())
        assertEquals(listOf(0, 0, 0, 0, 0, 0), listOf(candidates, registryReads, hosts, exchanges, closes, cancels))
        assertNull(actualHost)

        verifySelected(QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, saved, fresh, data) {
            planner.plan(data, fresh)
        }, null)
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        assertEquals(1, policyCalls)
        assertEquals(listOf(1, 1, 1, 2, 1, 0), listOf(candidates, registryReads, hosts, exchanges, closes, cancels))
        try {
            checkNotNull(actualHost).execute(frames.first().text("control_utf8"), frames.first().text("chunk_base64"))
            fail("Closed v6 preview host accepted another operation")
        } catch (error: HealthMdDailyShadowHost.HostException) {
            assertEquals("host_disposed", error.code)
        }
        verifyWakeDateV6PreviewPair(context, core, rust, saved, fresh)
        verifyWakeDateV6SummaryScalars(context, core, rust, saved, nativeContext)
        verifyWakeDateV6SummaryFormats(context, core, rust, saved, nativeContext)
        verifyWakeDateV6RichSleep(context, core, rust, saved)
        verifyWakeDateV6ConfiguredLayouts(context, core, rust, saved, nativeContext)
        verifyWakeDateV6ConfiguredFrontmatter(context, core, rust, saved)
        verifyWakeDateV6CustomMarkdown(context, core, rust, saved)
        verifyWakeDateV6BroadAggregate(context, core, rust, saved)
        verifyWakeDateV6MixedRichSleepPair(context, core, rust, saved)
    }

    private suspend fun verifyWakeDateV6MixedRichSleepPair(
        context: Context, core: HealthMdCoreService, rust: HealthMdRustDailyAggregatePlanner, saved: ExportSettings,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-mixed-rich-sleep-two-day-replay-v1.json",
            660674, "8343b37197f030c2455ae94d171639699e968dc5dac63e7eceeb1eb4223a0985")
        assertEquals("healthmd.android_v6_wake_date_preview_mixed_rich_sleep_two_day_replay", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        val controls = corpus.getValue("controls").jsonArray.map { it.jsonObject }
        assertEquals(listOf("detailed-false", "detailed-true"), cases.map { it.text("id") })
        assertEquals(setOf("missing-older", "failing-older", "truncated"), controls.map { it.text("id") }.toSet())
        val hostPin = checkNotNull(ExportEnginePinCodec.decodeOrNull(corpus.getValue("pin").toString()))
        val readiness = core.checkReadiness()
        assertTrue(readiness.isReady)
        val runtimePin = hostPin.copy(coreSourceRevision = readiness.buildInfo.coreSourceRevision)
        assertEquals(AndroidExportProfile.android_sleep_v6, runtimePin.profile)
        assertEquals(ExportEngineMode.rust, runtimePin.engine)
        assertEquals(corpus.text("registry_sha256"), runtimePin.registrySha256)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val semanticCases = readWakeDateV6SemanticCases(context)

        suspend fun replay(sample: JsonObject, crossed: Boolean = false) {
            val days = sample.getValue("days").jsonArray.map { it.jsonObject }
            val requestedDates = sample.getValue("requested_dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) }
            val dates = requestedDates.sortedDescending()
            assertEquals(listOf(LocalDate.of(2026, 11, 1), LocalDate.of(2026, 10, 31)), dates)
            assertEquals(dates.reversed(), requestedDates)
            val rowsByDate = days.associateBy { LocalDate.parse(it.text("owner_date")) }
            assertEquals(dates.take(days.size), rowsByDate.keys.toList())
            val newest = days.first()
            val clock = AndroidCaptureContext(ZoneId.of(newest.text("calendar_timezone")), SleepDayAttribution.MORNING_ENDS)
            val formats = newest.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
            assertEquals(ExportFormat.entries, formats)
            val selection = newest.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet()
            val metadata = sample.getValue("include_metadata").jsonPrimitive.boolean
            val settings = saved.copy(exportFormat = formats.first(), exportFormats = formats.toSet(), includeMetadata = metadata,
                detailOverrides = mapOf(ExportDetailGroup.SLEEP.wireId to sample.text("detail_mode")),
                formatCustomization = saved.formatCustomization.copy(includeAndroidNativeFields = true),
                metricSelection = com.healthmd.domain.model.MetricSelectionState(enabledMetrics = selection))
            val captured = settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            assertEquals(runtimePin.ianaTimeZone, clock.zoneId.id)
            assertEquals("detailed", sample.text("detail_mode"))
            assertEquals(days.size, days.map { it.text("request_id") }.toSet().size)
            assertEquals(days.size, days.map { it.text("session_id") }.toSet().size)
            assertTrue(days.all { it.getValue("include_metadata").jsonPrimitive.boolean == metadata })
            assertTrue(days.all { row ->
                row.getValue("include_android_native_fields").jsonPrimitive.boolean && row.text("unit_preference") == "METRIC"
            })
            val expectComparison = days.size == dates.size && !crossed
            val nativeRequests = mutableMapOf<LocalDate, FrozenDailyAggregateExportRequest>()
            val nativeResults = mutableMapOf<LocalDate, DailyAggregateRustPlan>()
            val candidateDates = mutableListOf<LocalDate>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var hosts = 0
            var closes = 0
            var cancels = 0
            val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ request ->
                assertTrue(expectComparison)
                assertEquals(2, nativeResults.size)
                val date = request.data.date
                assertEquals(dates[candidateDates.size], date)
                candidateDates += date
                assertSame(nativeRequests.getValue(date), request)
                val native = nativeResults.getValue(date)
                val row = rowsByDate.getValue(date)
                val input = checkNotNull(QualifiedWakeDateV6PreviewShadow.boundAggregateInput())
                assertSame(native.v6BoundRenderInput, input)
                assertArrayEquals(native.v6BoundSemanticResult, input.semanticResultBytes())
                assertArrayEquals(row.text("render_configuration_utf8").encodeToByteArray(), input.configurationBytes())
                assertArrayEquals(row.getValue("render_batches_utf8").jsonArray.single().jsonPrimitive.content.encodeToByteArray(),
                    input.renderBatches().single())
                val frames = mutableListOf<BroadAggregateFrame>()
                val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
                    hosts++
                    val host = factory.create()
                    object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            frames += BroadAggregateFrame(Json.parseToJsonElement(controlJSON).jsonObject,
                                Base64.getDecoder().decode(chunkBase64))
                            return host.execute(controlJSON, chunkBase64)
                        }
                        override fun cancel() {
                            cancels++
                            host.cancel()
                        }
                        override fun close() {
                            closes++
                            host.close()
                        }
                    }
                })
                val raw = client.planAggregate(input, request)
                val expected = row.text("rust_aggregate_plan_utf8")
                assertEquals(row.text("rust_aggregate_plan_sha256"), sha256(expected.encodeToByteArray()))
                assertPinnedWakeDatePlan(expected, raw)
                assertBroadAggregateFrames(frames, input, raw, semanticCases)
                raw
            }, TypeScriptDailyShadowEvidenceSink(evidence::add)))

            var activeRow = newest
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { error("Wake-date pair must use Rust") },
                policyResolver = ProfileScopedLocalExportEnginePolicyResolver(),
                rustPlanner = DailyAggregateRustPlanner { request ->
                    nativeRequests[request.data.date] = request
                    rust.plan(request).also { nativeResults[request.data.date] = it }
                },
                idSource = DailyAggregateExportIdSource {
                    DailyAggregateExportIds(activeRow.text("request_id"), activeRow.text("session_id"))
                },
                wakeDateV6PreviewShadowObserver = observer,
            )
            val limit = sample.getValue("max_preview_days").jsonPrimitive.int
            val pair = QualifiedWakeDateV6PreviewShadow.freshRange(requestedDates.size, dates, limit, settings, captured)
            if (limit == 1) assertNull(pair) else assertNotNull(pair)
            val completedDays = mutableMapOf<LocalDate, ExportPreviewDay>()

            suspend fun planDay(date: LocalDate) {
                activeRow = rowsByDate.getValue(date)
                val data = wakeDateAggregateFixtureData(activeRow)
                val selected = QualifiedWakeDateV6PreviewShadow.withFreshOwner(requestedDates.size, settings, captured, data, pair) {
                    planner.plan(data, captured)
                }
                assertEquals(0, hosts)
                assertTrue(candidateDates.isEmpty())
                assertTrue(evidence.isEmpty())
                assertNull(QualifiedWakeDateV6PreviewShadow.boundAggregateInput())
                val planned = selected as LocalDailyAggregatePlanningResult.Planned
                assertEquals(ExportEngineMode.rust, planned.mode)
                assertEquals(formats, planned.formats)
                val native = nativeResults.getValue(date)
                assertEquals(runtimePin, native.pin)
                assertSame(native.plan, planned.plan)
                assertFalse(native.recoveredPresentationMismatch)
                val final = activeRow.text("public_plan_utf8")
                assertFalse(activeRow.getValue("aggregate_equals_public_plan").jsonPrimitive.boolean)
                assertEquals(activeRow.text("public_plan_sha256"), sha256(final.encodeToByteArray()))
                assertPinnedWakeDatePlan(final, planned.plan)
                completedDays[date] = ExportPreviewDay(date, files = formats.zip(planned.plan.items).map { (format, artifact) ->
                    ExportPreviewFile(format, artifact.relativePath, artifact.byteCount.toInt(), artifact.content.decodeToString())
                })
            }

            val modeled = sample.getValue("preview_days").jsonArray.map { it.jsonObject }
            for (day in if (crossed) modeled.reversed() else modeled) {
                val date = LocalDate.parse(day.text("owner_date"))
                val failure = day.getValue("failure").jsonPrimitive.contentOrNull
                if (failure != null) {
                    // This pinned older-day failure occurs before a native request.
                    completedDays[date] = ExportPreviewDay(date, failureReason = ExportFailureReason.valueOf(failure))
                } else {
                    planDay(date)
                }
                assertEquals(day.getValue("file_count").jsonPrimitive.int, completedDays.getValue(date).files.size)
            }
            val attempted = sample.getValue("attempted_dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) }
            assertEquals(if (limit == 1) dates.take(1) else dates, attempted)
            assertEquals(if (crossed) rowsByDate.keys.reversed() else rowsByDate.keys.toList(), nativeRequests.keys.toList())
            val preview = ExportPreview(requestedDates.size, sample.getValue("previewed_date_count").jsonPrimitive.int,
                sample.getValue("is_truncated").jsonPrimitive.boolean, dates.mapNotNull(completedDays::get))
            assertEquals(sample.getValue("preview_file_count").jsonPrimitive.int, preview.totalFileCount)
            pair?.compareCompleted(preview)
            if (expectComparison) {
                assertEquals(dates, candidateDates)
                assertEquals(listOf(2, 2, 0), listOf(hosts, closes, cancels))
                assertEquals(2, evidence.size)
                evidence.forEach { assertTrue((it as TypeScriptDailyShadowEvidence.Compared).comparison.matches) }
                pair?.compareCompleted(preview)
                assertEquals(dates, candidateDates)
                assertEquals(listOf(2, 2, 0), listOf(hosts, closes, cancels))
                assertEquals(2, evidence.size)
            } else {
                assertEquals(listOf(0, 0, 0), listOf(hosts, closes, cancels))
                assertTrue(candidateDates.isEmpty())
                assertTrue(evidence.isEmpty())
            }
            assertNull(QualifiedWakeDateV6PreviewShadow.boundAggregateInput())
        }

        val priorLocale = Locale.getDefault()
        Locale.setDefault(Locale.forLanguageTag(corpus.text("locale")))
        try {
            for (sample in cases) replay(sample)
            for (control in controls) replay(control)
            replay(cases.first(), crossed = true)
        } finally {
            Locale.setDefault(priorLocale)
        }
    }

    private suspend fun verifyWakeDateV6BroadAggregate(
        context: Context, core: HealthMdCoreService, rust: HealthMdRustDailyAggregatePlanner, saved: ExportSettings,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-broad-aggregate-replay-v1.json",
            364747, "8d98e3828c8ee5daed1c733f37f55a41e3c684c079106f23d531e25e805701a1")
        assertEquals("healthmd.android_v6_wake_date_preview_broad_aggregate_replay", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(13, cases.size)
        val profile = AndroidExportProfile.android_sleep_v6
        val pin = checkNotNull(ExportEnginePinCodec.decodeOrNull(corpus.getValue("pin").toString()))
        assertEquals(profile, pin.profile)
        assertEquals(corpus.text("registry_sha256"), pin.registrySha256)
        val readiness = core.checkReadiness()
        assertTrue(readiness.isReady)
        // The signed APK and the host capture have independent native build revisions.
        val runtimePin = pin.copy(coreSourceRevision = readiness.buildInfo.coreSourceRevision)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val semanticCases = readWakeDateV6SemanticCases(context)
        val controlSample = cases.single { it.text("id") == "body-only-explicit-bmi" }
        val refusal = corpus.getValue("refusal_cases").jsonArray.single().jsonObject
        assertEquals("nonfinite-weight", refusal.text("id"))
        val omitted = corpus.getValue("omitted_cases").jsonArray.single().jsonObject
        assertEquals("all-omitted", omitted.text("id"))
        val missing = HealthData(LocalDate.parse(controlSample.text("owner_date")))
        assertFalse(missing.hasAnyData)
        assertFalse(omitted.getValue("native_request_created").jsonPrimitive.boolean)
        assertTrue(omitted.getValue("preview_day_omitted").jsonPrimitive.boolean)

        suspend fun compareCase(
            sample: JsonObject, freshSingleton: Boolean = true, available: Boolean = true, refuse: Boolean = false,
            nonSleepDetail: Boolean = false, corruptSemanticDigest: Boolean = false, customRefusal: Boolean = false,
        ) {
            val customTemplate = sample["markdown_template"]?.jsonPrimitive
            val customConfig = customTemplate?.let { Json.parseToJsonElement(sample.text("render_configuration_utf8")).jsonObject }
            val markdown = customConfig?.getValue("markdown")?.jsonObject?.let { config ->
                assertEquals(checkNotNull(customTemplate).content, config.text("custom_template"))
                assertEquals(sample.getValue("template_utf8_bytes").jsonPrimitive.int,
                    customTemplate.content.encodeToByteArray().size)
                customMarkdownFixture(JsonObject(config + ("template" to customTemplate)))
            }
            val detailMode = sample["detail_mode"]?.jsonPrimitive?.content
            val data = if (refuse) missing.copy(body = BodyData(weight = Double.NaN)) else wakeDateAggregateFixtureData(sample)
            assertEquals(LocalDate.parse(sample.text("owner_date")), data.date)
            val clock = AndroidCaptureContext(ZoneId.of(sample.text("calendar_timezone")), SleepDayAttribution.MORNING_ENDS)
            val formats = sample.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
            val selected = if (refuse) setOf("weight")
                else sample.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet()
            val settings = saved.copy(exportFormat = formats.first(), exportFormats = formats.toSet(),
                includeMetadata = sample.getValue("include_metadata").jsonPrimitive.boolean,
                groupByCategory = customConfig?.getValue("group_by_category")?.jsonPrimitive?.boolean ?: saved.groupByCategory,
                metricSelection = com.healthmd.domain.model.MetricSelectionState(enabledMetrics = selected),
                detailOverrides = buildMap {
                    if (detailMode != null) put(ExportDetailGroup.SLEEP.wireId, detailMode)
                    if (nonSleepDetail) put(ExportDetailGroup.HEART.wireId, "detailed")
                },
                formatCustomization = saved.formatCustomization.copy(
                    unitPreference = UnitPreference.valueOf(sample.text("unit_preference")),
                    includeAndroidNativeFields = sample.getValue("include_android_native_fields").jsonPrimitive.boolean,
                    markdownTemplate = markdown ?: saved.formatCustomization.markdownTemplate,
                ))
            val captured = settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val ids = DailyAggregateExportIds(sample.text("request_id"), sample.text("session_id"))
            val frames = mutableListOf<BroadAggregateFrame>()
            var hosts = 0
            var closes = 0
            var cancels = 0
            val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
                hosts++
                val host = if (available) factory.create() else null
                object : TypeScriptDailyShadowHostClient {
                    override fun execute(controlJSON: String, chunkBase64: String): String {
                        val control = Json.parseToJsonElement(controlJSON).jsonObject
                        frames += BroadAggregateFrame(control, Base64.getDecoder().decode(chunkBase64))
                        val reply = checkNotNull(host) { "Synthetic host unavailable" }.execute(controlJSON, chunkBase64)
                        if (corruptSemanticDigest && control.text("op") == "commitInput") {
                            val result = Json.parseToJsonElement(reply).jsonObject["result"] as? JsonObject
                            if (result != null && "sha256" in result) {
                                val crossed = JsonObject(result.toMutableMap().apply { put("sha256", JsonPrimitive("0".repeat(64))) })
                                return buildJsonObject { put("ok", true); put("result", crossed) }.toString()
                            }
                        }
                        return reply
                    }
                    override fun cancel() {
                        cancels++
                        host?.cancel()
                    }
                    override fun close() {
                        closes++
                        host?.close()
                    }
                }
            })
            var incumbentRequest: FrozenDailyAggregateExportRequest? = null
            var incumbent: DailyAggregateRustPlan? = null
            var nativeFailure: Exception? = null
            var candidateRequest: FrozenDailyAggregateExportRequest? = null
            var raw: ExportArtifactPlan? = null
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ request ->
                candidateRequest = request
                val bound = checkNotNull(QualifiedWakeDateV6PreviewShadow.boundAggregateInput())
                assertSame(incumbent?.v6BoundRenderInput, bound)
                client.planAggregate(bound, request).also { raw = it }
            }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { error("Wake-date preview must use Rust") },
                policyResolver = ProfileScopedLocalExportEnginePolicyResolver(),
                rustPlanner = DailyAggregateRustPlanner { request ->
                    incumbentRequest = request
                    try {
                        rust.plan(request).also { incumbent = it }
                    } catch (error: Exception) {
                        nativeFailure = error
                        throw error
                    }
                },
                idSource = DailyAggregateExportIdSource { ids },
                wakeDateV6PreviewShadowObserver = observer,
            )
            val result = QualifiedWakeDateV6PreviewShadow.withFreshOwner(
                1, settings, captured, data, freshSingleton = freshSingleton,
            ) {
                planner.plan(data, captured)
            }
            if (refuse || customRefusal) {
                val expectedFailure = if (customRefusal) sample else refusal
                if (customRefusal) {
                    assertEquals(0, sample.getValue("native_files").jsonPrimitive.int)
                } else {
                    assertTrue(refusal.getValue("native_request_created").jsonPrimitive.boolean)
                }
                assertNotNull(incumbentRequest)
                val error = checkNotNull(nativeFailure)
                assertEquals(expectedFailure.text("native_failure"), error.javaClass.simpleName)
                assertEquals(expectedFailure.text("native_failure_message"), error.message)
                assertEquals(LocalDailyAggregatePlanningResult.Failed(ExportEngineMode.rust), result)
                assertNull(incumbent)
            } else {
                val native = checkNotNull(incumbent)
                val selectedResult = result as LocalDailyAggregatePlanningResult.Planned
                assertEquals(ExportEngineMode.rust, selectedResult.mode)
                assertEquals(formats, selectedResult.formats)
                assertEquals(runtimePin, native.pin)
                assertFalse(native.recoveredPresentationMismatch)
                assertSame(native.plan, selectedResult.plan)
                val expectedRawPlan = sample.text("rust_aggregate_plan_utf8")
                val expectedFinalPlan = sample["public_plan_utf8"]?.jsonPrimitive?.content ?: expectedRawPlan
                assertEquals(sample.getValue("aggregate_equals_public_plan").jsonPrimitive.boolean, expectedRawPlan == expectedFinalPlan)
                assertEquals(sample.text("rust_aggregate_plan_sha256"), sha256(expectedRawPlan.encodeToByteArray()))
                assertEquals(sample.text("public_plan_sha256"), sha256(expectedFinalPlan.encodeToByteArray()))
                if (!nonSleepDetail) assertPinnedWakeDatePlan(expectedFinalPlan, selectedResult.plan)
                if (detailMode != null) {
                    val request = checkNotNull(incumbentRequest)
                    assertFalse(request.includeGranularData)
                    assertEquals(detailMode, request.detail.choice(ExportDetailGroup.SLEEP).wireId)
                    if (nonSleepDetail) {
                        assertEquals("detailed", request.detail.choice(ExportDetailGroup.HEART).wireId)
                    } else {
                        assertTrue(ExportDetailGroup.entries.filter { it != ExportDetailGroup.SLEEP }
                            .all { request.detail.choice(it).wireId == "summary" })
                    }
                }
                if (freshSingleton && !nonSleepDetail) {
                    assertSame(incumbentRequest, candidateRequest)
                    val input = checkNotNull(native.v6BoundRenderInput)
                    assertArrayEquals(sample.text("render_configuration_utf8").encodeToByteArray(), input.configurationBytes())
                    assertArrayEquals(sample.getValue("render_batches_utf8").jsonArray.single().jsonPrimitive.content.encodeToByteArray(),
                        input.renderBatches().single())
                    assertArrayEquals(input.semanticResultBytes(), native.v6BoundSemanticResult)
                    assertEquals(1, hosts)
                    assertEquals(1, closes)
                    if (corruptSemanticDigest) {
                        assertEquals(1, cancels)
                        assertEquals(listOf("semantic_configuration", "semantic_batch"),
                            frames.filter { it.control.text("op") == "beginInput" }.map { it.control.text("kind") })
                        assertEquals("commitInput", frames.last().control.text("op"))
                        assertEquals(TypeScriptDailyShadowEvidence.Failed(profile, TypeScriptDailyShadowFailureReason.INVALID_RESPONSE),
                            evidence.single())
                        assertNull(raw)
                    } else if (available) {
                        assertEquals(0, cancels)
                        val rawPlan = checkNotNull(raw)
                        assertPinnedWakeDatePlan(expectedRawPlan, rawPlan)
                        assertTrue(sample.text("id"), (evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                        if (customConfig == null) {
                            assertBroadAggregateFrames(frames, input, rawPlan, semanticCases)
                        } else {
                            assertBroadAggregateFrames(frames, input, rawPlan, listOf(sample))
                            val nativeReads = sample["native_planned_raw_stream_chunk_lengths"] as? JsonArray
                            if (nativeReads != null) {
                                val configurationStart = frames.indexOfFirst {
                                    it.control.text("op") == "beginInput" && it.control.text("kind") == "render_configuration"
                                }
                                assertTrue(configurationStart >= 0)
                                val appended = frames.drop(configurationStart + 1)
                                    .takeWhile { it.control.text("op") == "appendInput" }.map { it.chunk.size }
                                assertEquals(listOf(65536, input.configurationBytes().size - 65536), appended)
                                assertEquals(nativeReads.map { it.jsonPrimitive.int },
                                    frames.filter { it.control.text("op") == "readArtifact" }
                                        .map { it.control.getValue("maximumBytes").jsonPrimitive.int })
                            }
                        }
                    } else {
                        assertEquals(1, cancels)
                        assertEquals("open", frames.single().control.text("op"))
                        assertEquals(TypeScriptDailyShadowEvidence.Failed(profile, TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE),
                            evidence.single())
                        assertNull(raw)
                    }
                    return
                }
                assertNull(native.v6BoundRenderInput)
                assertNull(native.v6BoundSemanticResult)
            }
            assertNull(candidateRequest)
            assertTrue(evidence.isEmpty())
            assertTrue(frames.isEmpty())
            assertEquals(0, hosts)
            assertEquals(0, closes)
            assertEquals(0, cancels)
        }

        val priorLocale = Locale.getDefault()
        Locale.setDefault(Locale.forLanguageTag(corpus.text("locale")))
        try {
            for (sample in cases) compareCase(sample)
            verifyWakeDateV6MixedRichSleep(context, runtimePin) { sample, nonSleepDetail ->
                compareCase(sample, nonSleepDetail = nonSleepDetail)
            }
            verifyWakeDateV6BroadCustomMarkdown(context, runtimePin) { sample, customRefusal ->
                compareCase(sample, customRefusal = customRefusal)
            }
            compareCase(controlSample, freshSingleton = false)
            compareCase(controlSample, available = false)
            compareCase(controlSample, corruptSemanticDigest = true)
            compareCase(controlSample, refuse = true)
        } finally {
            Locale.setDefault(priorLocale)
        }
    }

    private suspend fun verifyWakeDateV6MixedRichSleep(
        context: Context, runtimePin: ExportEnginePin, compareCase: suspend (JsonObject, Boolean) -> Unit,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-mixed-rich-sleep-replay-v1.json",
            651018, "0f169ae20db9386cb209695386967eb1f5dbe826b1c1b917ccc9ab614cef5da6")
        assertEquals("healthmd.android_v6_wake_date_preview_mixed_rich_sleep_aggregate_replay", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val hostPin = checkNotNull(ExportEnginePinCodec.decodeOrNull(corpus.getValue("pin").toString()))
        assertEquals(runtimePin, hostPin.copy(coreSourceRevision = runtimePin.coreSourceRevision))
        assertEquals(runtimePin.registrySha256, corpus.text("registry_sha256"))
        assertEquals(Locale.getDefault().toLanguageTag(), corpus.text("locale"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        val detailModes = listOf("summary", "sessions", "detailed")
        val sharedIdentityCase = "detailed-shared-sdk-client-id"
        assertEquals(detailModes.flatMap { detail -> listOf("$detail-false", "$detail-true") } + sharedIdentityCase,
            cases.map { it.text("id") })
        for (sample in cases) {
            val detail = sample.text("detail_mode")
            assertEquals(detail == "summary", sample.getValue("aggregate_equals_public_plan").jsonPrimitive.boolean)
            val metadata = sample.getValue("include_metadata").jsonPrimitive.boolean
            if (sample.text("id") == sharedIdentityCase) {
                assertEquals("detailed", detail)
                assertFalse(metadata)
                val stages = sample.getValue("frozen_capture").jsonObject.getValue("sleep").jsonObject
                    .getValue("stages").jsonArray
                val identities = stages.map { it.jsonObject.getValue("identity").jsonObject }
                assertEquals(listOf("mixed-fold", "mixed-fold"), identities.map { it.text("clientRecordId") })
                assertEquals(2, identities.map { it.text("syntheticId") }.toSet().size)
            } else {
                assertEquals("$detail-$metadata", sample.text("id"))
            }
            assertEquals(ExportFormat.entries.map(ExportFormat::name),
                sample.getValue("selected_formats").jsonArray.map { it.jsonPrimitive.content })
            compareCase(sample, false)
        }
        compareCase(cases.single { it.text("id") == "summary-true" }, true)
    }

    private suspend fun verifyWakeDateV6BroadCustomMarkdown(
        context: Context, runtimePin: ExportEnginePin, compareCase: suspend (JsonObject, Boolean) -> Unit,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-broad-custom-markdown-replay-v1.json",
            710682, "00865405e8015cccfcbf0176c34e18519f54b4efb0d556224fb87e5208080422")
        val boundary = readPinnedCorpus(context, "android-v6-wake-date-preview-broad-custom-markdown-boundary-replay-v1.json",
            469370, "e4d846485694aa23927a786396a2fa39438acc9efe12a333e454674b9273c86a")
        assertEquals("healthmd.android_v6_wake_date_preview_broad_custom_markdown_replay", corpus.text("schema"))
        assertEquals("healthmd.android_v6_wake_date_preview_broad_custom_markdown_boundary_replay", boundary.text("schema"))
        for (fixture in listOf(corpus, boundary)) {
            assertEquals("1", fixture.text("schema_version"))
            val hostPin = checkNotNull(ExportEnginePinCodec.decodeOrNull(fixture.getValue("pin").toString()))
            assertEquals(runtimePin, hostPin.copy(coreSourceRevision = runtimePin.coreSourceRevision))
            assertEquals(runtimePin.registrySha256, fixture.text("registry_sha256"))
            assertEquals(Locale.getDefault().toLanguageTag(), fixture.text("locale"))
        }
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("broad-metric-false", "broad-imperial-true", "mixed-rich-metric-false",
            "mixed-rich-imperial-true", "known-unclosed-without-markdown"), cases.map { it.text("id") })
        val exact = boundary.getValue("exact_control").jsonObject
        assertEquals("template-65536-utf8-bytes", exact.text("id"))
        assertEquals(65536, exact.getValue("template_utf8_bytes").jsonPrimitive.int)
        assertEquals(2, exact.getValue("native_planned_raw_stream_chunk_lengths").jsonArray.size)
        assertEquals(20, (cases + exact).sumOf { it.getValue("selected_formats").jsonArray.size })
        for (sample in cases + exact) {
            val rich = sample.getValue("rich").jsonPrimitive.boolean
            assertEquals(if (rich) "detailed" else "summary", sample.text("detail_mode"))
            assertEquals(!rich, sample.getValue("aggregate_equals_public_plan").jsonPrimitive.boolean)
            compareCase(sample, false)
        }

        val baseline = cases.first()
        val unclosed = corpus.getValue("refusal_cases").jsonArray.single().jsonObject
        val above = boundary.getValue("above_control").jsonObject
        assertEquals("known-unclosed", unclosed.text("id"))
        assertEquals("template-65537-utf8-bytes", above.text("id"))
        assertEquals(65537, above.getValue("template_utf8_bytes").jsonPrimitive.int)
        for (refusal in listOf(unclosed, above)) {
            val config = Json.parseToJsonElement(refusal.text("render_configuration_utf8")).jsonObject
            val template = config.getValue("markdown").jsonObject.getValue("custom_template")
            val formats = if (refusal === above) JsonArray(listOf(JsonPrimitive("MARKDOWN")))
                else baseline.getValue("selected_formats")
            compareCase(JsonObject(baseline + refusal + mapOf(
                "markdown_template" to template,
                "selected_formats" to formats,
                "include_metadata" to config.getValue("include_metadata"),
                "request_id" to config.getValue("request_id"),
                "session_id" to config.getValue("session_id"),
            )), true)
        }
    }

    private fun wakeDateAggregateFixtureData(sample: JsonObject): HealthData {
        val decoded = Json.decodeFromJsonElement(HealthData.serializer(), sample.getValue("frozen_capture"))
        val facts = sample["capture_facts"]?.jsonObject ?: return decoded
        val sleep = decoded.sleep
        return decoded.copy(sleep = fixtureSleepDurations(facts).copy(stages = sleep.stages, sessions = sleep.sessions,
            sessionStart = sleep.sessionStart, sessionEnd = sleep.sessionEnd))
    }

    private fun readWakeDateV6SemanticCases(context: Context): List<JsonObject> {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-semantic-replay-v1.json",
            1086029, "c459c5336dd7211447e88a4c9978ba161e5c32952ba801f104b40d5f36d31208")
        assertEquals("healthmd.android_v6_wake_date_preview_semantic_replay", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        return corpus.getValue("cases").jsonArray.map { it.jsonObject }.also { assertEquals(27, it.size) }
    }

    private data class BroadAggregateFrame(val control: JsonObject, val chunk: ByteArray)

    private fun assertBroadAggregateFrames(
        frames: List<BroadAggregateFrame>, input: ExportRenderInput, plan: ExportArtifactPlan,
        semanticCases: List<JsonObject>,
    ) {
        val calls = frames.iterator()
        fun next(op: String): BroadAggregateFrame = calls.next().also { frame ->
            assertEquals("1", frame.control.text("version"))
            assertEquals(op, frame.control.text("op"))
            if (op != "appendInput") assertEquals(0, frame.chunk.size)
        }
        assertEquals("android_v6_aggregate_semantic_preview_shadow", next("open").control.text("operation"))
        val captured = checkNotNull(input.v6CapturedSemanticInput)
        val config = captured.configurationBytes()
        val batch = captured.batchBytes()
        val matching = semanticCases.filter {
            it.text("session_id") == input.sessionId &&
                it.text("semantic_configuration_utf8") == config.decodeToString() &&
                it.getValue("semantic_batches_utf8").jsonArray.single().jsonPrimitive.content == batch.decodeToString()
        }
        assertTrue("Missing pinned semantic capture", matching.isNotEmpty())
        val semanticResult = input.semanticResultBytes()
        for (sample in matching) {
            assertArrayEquals(sample.text("semantic_result_utf8").encodeToByteArray(), semanticResult)
        }
        val uploads = listOf("semantic_configuration" to config, "semantic_batch" to batch,
            "render_configuration" to input.configurationBytes(), "render_batch" to input.renderBatches().single())
        for ((kind, bytes) in uploads) {
            val begin = next("beginInput").control
            assertEquals(kind, begin.text("kind"))
            assertEquals("0", begin.text("ordinalDecimal"))
            assertEquals(bytes.size.toString(), begin.text("byteCountDecimal"))
            assertEquals(sha256(bytes), begin.text("sha256"))
            var offset = 0
            var upload: String? = null
            while (offset < bytes.size) {
                val append = next("appendInput")
                val handle = append.control.text("upload")
                if (upload == null) upload = handle
                assertEquals(upload, handle)
                assertEquals(offset.toString(), append.control.text("offsetDecimal"))
                val end = minOf(offset + 65536, bytes.size)
                assertArrayEquals(bytes.copyOfRange(offset, end), append.chunk)
                offset = end
            }
            assertEquals(checkNotNull(upload), next("commitInput").control.text("upload"))
        }
        next("finishWakeDateV6Aggregate")
        plan.items.forEachIndexed { index, item ->
            val size = item.byteCount.toInt()
            for (offset in 0 until size step 65536) {
                val read = next("readArtifact").control
                assertEquals(index, read.getValue("index").jsonPrimitive.int)
                assertEquals(offset.toString(), read.text("offsetDecimal"))
                assertEquals(minOf(size - offset, 65536), read.getValue("maximumBytes").jsonPrimitive.int)
            }
        }
        next("disposeSession")
        assertFalse(calls.hasNext())
    }

    private suspend fun verifyWakeDateV6CustomMarkdown(
        context: Context, core: HealthMdCoreService, rust: HealthMdRustDailyAggregatePlanner, saved: ExportSettings,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-custom-markdown-oracle-v1.json",
            373468, "8aa6619e7dc3a8f98a6a338d9278ab7f91a71b1347cc10d283bd724b1c5375d9")
        val boundary = readPinnedCorpus(context, "android-v6-wake-date-preview-custom-markdown-boundary-oracle-v1.json",
            545307, "0b8e9fd89c67876235cad63e6f040a4aaae3d4fb275aba1445ae7251e71ba935")
        assertEquals("healthmd.android_v6_wake_date_preview_custom_markdown_oracle", corpus.text("schema"))
        assertEquals("healthmd.android_v6_wake_date_preview_custom_markdown_boundary_oracle", boundary.text("schema"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(9, cases.size)
        val record = richSleepFixtureRecord(cases.single { it.text("id") == "rich-detailed-true" })
        val profile = AndroidExportProfile.android_sleep_v6
        val readiness = core.checkReadiness()
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val priorLocale = Locale.getDefault()
        Locale.setDefault(Locale.US)
        try {
            for (sample in cases + boundary.getValue("exact_control").jsonObject) {
                val rich = sample.text("shape") == "rich"
                val facts = sample.getValue("capture_facts").jsonObject
                val clock = AndroidCaptureContext(ZoneId.of(sample.text("calendar_timezone")), SleepDayAttribution.MORNING_ENDS)
                val date = LocalDate.parse(sample.text("owner_date"))
                val data = if (rich) richSleepFixtureData(date, clock.zoneId, facts, record)
                    else HealthData(date, sleep = fixtureSleepDurations(facts), activity = ActivityData(steps = facts["steps"]?.jsonPrimitive?.intOrNull))
                val markdownConfig = sample.getValue("markdown_configuration").jsonObject
                val template = customMarkdownFixture(markdownConfig)
                val templateBytes = template.customTemplate.encodeToByteArray()
                assertEquals(markdownConfig.getValue("template_utf8_bytes").jsonPrimitive.int, templateBytes.size)
                val frontmatter = frontmatterFixtureConfiguration(sample.getValue("frontmatter_configuration").jsonObject)
                val formats = sample.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
                val timeFormat = TimeFormatPreference.valueOf(sample.text("time_format"))
                val settings = saved.copy(exportFormat = formats.first(), exportFormats = formats.toSet(),
                    includeMetadata = sample.getValue("include_metadata").jsonPrimitive.boolean,
                    groupByCategory = markdownConfig.getValue("group_by_category").jsonPrimitive.boolean,
                    detailOverrides = if (rich) mapOf(ExportDetailGroup.SLEEP.wireId to sample.text("detail_mode")) else emptyMap(),
                    formatCustomization = saved.formatCustomization.copy(timeFormat = timeFormat,
                        frontmatterConfig = frontmatter, markdownTemplate = template),
                    metricSelection = com.healthmd.domain.model.MetricSelectionState(enabledMetrics =
                        sample.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet()))
                val captured = settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
                val ids = DailyAggregateExportIds(sample.text("request_id"), sample.text("session_id"))
                val request = FrozenDailyAggregateExportRequest.capture(data, captured, profile, ExportEngineMode.rust, ids)
                val layout = checkNotNull(wakeDateV6ConfiguredLayout(request))
                val usesTemplate = ExportFormat.MARKDOWN in formats
                val controls = mutableListOf<String>()
                val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
                    val host = factory.create()
                    object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            val op = Json.parseToJsonElement(controlJSON).jsonObject.text("op")
                            controls += op
                            if (op == "stageWakeDateV6MarkdownTemplate") {
                                assertArrayEquals(templateBytes, Base64.getDecoder().decode(chunkBase64))
                            } else if (op == "planWakeDateV6ConfiguredFormats" && usesTemplate) {
                                val frame = Json.parseToJsonElement(Base64.getDecoder().decode(chunkBase64).decodeToString()).jsonObject
                                assertEquals("9", frame.text("interface_version"))
                                assertEquals(templateBytes.size, frame.getValue("markdown_template_bytes").jsonPrimitive.int)
                                assertEquals(sha256Hex(templateBytes), frame.text("markdown_template_sha256"))
                            }
                            return host.execute(controlJSON, chunkBase64)
                        }
                    }
                })
                val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
                var raw: ExportArtifactPlan? = null
                val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ frozen ->
                    assertSame(request, frozen)
                    client.plan(frozen.data, clock, ids, readiness, registry, frozen.formats, frozen.includeMetadata,
                        timeFormat, layout).also {
                        raw = it
                        assertPinnedWakeDatePlan(sample.text("rust_aggregate_plan_utf8"), it)
                    }
                }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
                QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, settings, captured, data) {
                    val native = rust.plan(request)
                    assertPinnedWakeDatePlan(sample.text("public_plan_utf8"), native.plan)
                    assertEquals(rich, native.v6BoundSemanticResult != null)
                    QualifiedWakeDateV6PreviewShadow.withNativeComposition(native.v6BoundSemanticResult) {
                        observer.observe(request, native.plan)
                    }
                }
                assertTrue(sample.text("id"), (evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                val reads = if (usesTemplate) checkNotNull(raw).items.sumOf { (it.content.size + 65535) / 65536 } else 0
                if (sample.text("id") == "utf8-64k-exact") assertEquals(2, reads)
                val expectedControls = if (usesTemplate) listOf("stageWakeDateV6MarkdownTemplate", "planWakeDateV6ConfiguredFormats") +
                    List(reads) { "readArtifact" } + "disposeSession"
                    else listOf("planWakeDateV6ConfiguredFormats", "disposeSession")
                assertEquals(expectedControls, controls)
            }

            val baseline = cases.first()
            val baselineFacts = baseline.getValue("capture_facts").jsonObject
            val clock = AndroidCaptureContext(ZoneId.of(baseline.text("calendar_timezone")), SleepDayAttribution.MORNING_ENDS)
            val selection = com.healthmd.domain.model.MetricSelectionState(enabledMetrics =
                baseline.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet())
            val refusalCases = corpus.getValue("refusal_cases").jsonArray + boundary.getValue("above_control")
            assertEquals(3, refusalCases.size)
            for (row in refusalCases) {
                val sample = row.jsonObject
                val markdownConfig = sample.getValue("markdown_configuration").jsonObject
                val template = customMarkdownFixture(markdownConfig)
                val formats = sample.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
                val settings = saved.copy(exportFormat = formats.first(), exportFormats = formats.toSet(), metricSelection = selection,
                    formatCustomization = saved.formatCustomization.copy(markdownTemplate = template),
                    executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
                val data = HealthData(LocalDate.parse(sample.text("owner_date")), sleep = fixtureSleepDurations(baselineFacts),
                    activity = ActivityData(steps = baselineFacts["steps"]?.jsonPrimitive?.intOrNull))
                val request = FrozenDailyAggregateExportRequest.capture(data, settings, profile, ExportEngineMode.rust,
                    DailyAggregateExportIds("custom-template-native-control", "custom-template-native-control-session"))
                val error = checkNotNull(runCatching { rust.plan(request) }.exceptionOrNull())
                assertEquals(sample.text("native_failure"), error.javaClass.simpleName)
                assertEquals(sample.text("native_failure_message"), error.message)
            }
        } finally {
            Locale.setDefault(priorLocale)
        }
    }

    private fun customMarkdownFixture(config: JsonObject) = MarkdownTemplateConfig(
        style = MarkdownTemplateStyle.CUSTOM,
        customTemplate = config.text("template"),
        sectionHeaderLevel = config.getValue("section_header_level").jsonPrimitive.int,
        includeSummary = config.getValue("include_summary").jsonPrimitive.boolean,
        useEmoji = config.getValue("use_emoji").jsonPrimitive.boolean,
        bulletStyle = BulletStyle.entries.single { it.symbol == config.text("bullet") },
    )

    private suspend fun verifyWakeDateV6ConfiguredFrontmatter(
        context: Context, core: HealthMdCoreService, rust: HealthMdRustDailyAggregatePlanner, saved: ExportSettings,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-configured-frontmatter-oracle-v1.json",
            675776, "ff46f65737344de15ec341760dc961c8a6aef3f3e4a8e9a453c5b6c6eb4f773a")
        assertEquals("healthmd.android_v6_wake_date_preview_configured_frontmatter_oracle", corpus.text("schema"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(17, cases.size)
        val record = richSleepFixtureRecord(cases.first { it.text("id") == "rich-detailed-true" })
        val profile = AndroidExportProfile.android_sleep_v6
        val readiness = core.checkReadiness()
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val priorLocale = Locale.getDefault()
        Locale.setDefault(Locale.US)
        try {
            var baselineData: HealthData? = null
            var baselineClock: AndroidCaptureContext? = null
            var baselineSettings: ExportSettings? = null
            val absentAliasWitness = cases.single { it.text("id") == "baseline-true" }
            val inputs = cases.map { it to false } + (absentAliasWitness to true)
            for ((sample, absentAlias) in inputs) {
                val rich = sample.text("shape") == "rich"
                val facts = sample.getValue("capture_facts").jsonObject
                val clock = AndroidCaptureContext(ZoneId.of(sample.text("calendar_timezone")), SleepDayAttribution.MORNING_ENDS)
                val date = LocalDate.parse(sample.text("owner_date"))
                val data = if (rich) richSleepFixtureData(date, clock.zoneId, facts, record)
                    else HealthData(date, sleep = fixtureSleepDurations(facts), activity = ActivityData(steps = facts["steps"]?.jsonPrimitive?.intOrNull))
                val formats = sample.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
                val timeFormat = TimeFormatPreference.valueOf(sample.text("time_format"))
                val originalConfig = frontmatterFixtureConfiguration(sample.getValue("frontmatter_configuration").jsonObject)
                val config = if (!absentAlias) originalConfig else originalConfig.copy(fields = originalConfig.fields.map { field ->
                    if (field.originalKey == "sleep_bedtime") field.copy(customKey = "schema_profile") else field
                })
                val settings = saved.copy(exportFormat = formats.first(), exportFormats = formats.toSet(),
                    includeMetadata = sample.getValue("include_metadata").jsonPrimitive.boolean,
                    detailOverrides = if (rich) mapOf(ExportDetailGroup.SLEEP.wireId to sample.text("detail_mode")) else emptyMap(),
                    formatCustomization = saved.formatCustomization.copy(timeFormat = timeFormat, frontmatterConfig = config),
                    metricSelection = com.healthmd.domain.model.MetricSelectionState(enabledMetrics =
                        sample.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet()))
                if (!absentAlias && sample.text("id") == "baseline-true") {
                    baselineData = data
                    baselineClock = clock
                    baselineSettings = settings
                }
                val captured = settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
                val ids = DailyAggregateExportIds(sample.text("request_id"), sample.text("session_id"))
                val request = FrozenDailyAggregateExportRequest.capture(data, captured, profile, ExportEngineMode.rust, ids)
                val layout = wakeDateV6ConfiguredLayout(request)
                assertEquals(!absentAlias && sample.text("id").startsWith("baseline-"), layout == null)
                val operation = if (layout == null) "planWakeDateV6SummaryFormats" else "planWakeDateV6ConfiguredFormats"
                val seen = mutableListOf<String>()
                val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
                    val host = factory.create()
                    object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            val op = Json.parseToJsonElement(controlJSON).jsonObject.text("op")
                            seen += op
                            if (op == "planWakeDateV6ConfiguredFormats") {
                                val frame = Json.parseToJsonElement(Base64.getDecoder().decode(chunkBase64).decodeToString()).jsonObject
                                assertEquals("8", frame.text("interface_version"))
                                val wire = frame.getValue("frontmatter").jsonObject
                                if (absentAlias) {
                                    assertEquals("schema_profile", wire.getValue("metric_keys").jsonObject.text("sleep_bedtime"))
                                    assertEquals(JsonNull, frame.getValue("bedtime"))
                                }
                                val nativeConfig = Json.parseToJsonElement(sample.text("render_configuration_utf8")).jsonObject
                                assertEquals(nativeConfig.getValue("placeholder_frontmatter"), wire.getValue("placeholders"))
                                assertEquals(nativeConfig.getValue("custom_frontmatter"), wire.getValue("custom"))
                            }
                            return host.execute(controlJSON, chunkBase64)
                        }
                    }
                })
                val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
                val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ frozen ->
                    assertSame(request, frozen)
                    client.plan(frozen.data, clock, ids, readiness, registry, frozen.formats, frozen.includeMetadata,
                        timeFormat, layout).also { assertPinnedWakeDatePlan(sample.text("rust_aggregate_plan_utf8"), it) }
                }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
                QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, settings, captured, data) {
                    val native = rust.plan(request)
                    assertPinnedWakeDatePlan(sample.text("public_plan_utf8"), native.plan)
                    assertEquals(rich, native.v6BoundSemanticResult != null)
                    QualifiedWakeDateV6PreviewShadow.withNativeComposition(native.v6BoundSemanticResult) {
                        observer.observe(request, native.plan)
                    }
                }
                assertTrue(sample.text("id"), (evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                assertEquals(listOf(operation, "disposeSession"), seen)
            }
            val refusalCases = corpus.getValue("refusal_cases").jsonArray
            val editorCases = corpus.getValue("editor_only_cases").jsonArray
            assertEquals(6, refusalCases.size)
            assertEquals(2, editorCases.size)
            val baseline = checkNotNull(baselineSettings)
            for (row in refusalCases + editorCases) {
                val sample = row.jsonObject
                val config = frontmatterFixtureConfiguration(sample.getValue("frontmatter_configuration").jsonObject)
                assertEquals(sample.getValue("editor_conflicts").jsonArray.map { it.jsonPrimitive.content }.toSet(), config.conflictingOutputKeys)
                val settings = baseline.copy(formatCustomization = baseline.formatCustomization.copy(frontmatterConfig = config),
                    executionSleepCaptureContext = checkNotNull(baselineClock), executionSleepCaptureAuthorityIsFrozen = true)
                val request = FrozenDailyAggregateExportRequest.capture(checkNotNull(baselineData), settings, profile, ExportEngineMode.rust,
                    DailyAggregateExportIds("frontmatter-native-control", "frontmatter-native-control-session"))
                val result = runCatching { rust.plan(request) }
                if (sample.getValue("native_accepted").jsonPrimitive.boolean) {
                    assertEquals(sample.getValue("native_output_file_count").jsonPrimitive.int, result.getOrThrow().plan.items.size)
                } else {
                    val error = checkNotNull(result.exceptionOrNull())
                    assertEquals(sample.text("native_failure"), error.javaClass.simpleName)
                    assertEquals(sample.text("native_failure_message"), error.message)
                }
            }
        } finally {
            Locale.setDefault(priorLocale)
        }
    }

    private fun frontmatterFixtureConfiguration(config: JsonObject) = FrontmatterConfiguration(
        fields = config.getValue("fields").jsonArray.map { value ->
            val field = value.jsonObject
            CustomFrontmatterField(field.text("original_key"), field.text("custom_key"), field.getValue("is_enabled").jsonPrimitive.boolean)
        },
        customFields = config.getValue("custom_fields").jsonObject.mapValues { it.value.jsonPrimitive.content },
        placeholderFields = config.getValue("placeholder_fields").jsonArray.map { it.jsonPrimitive.content },
        includeDate = config.getValue("include_date").jsonPrimitive.boolean,
        includeType = config.getValue("include_type").jsonPrimitive.boolean,
        customDateKey = config.text("date_key"),
        customTypeKey = config.text("type_key"),
        customTypeValue = config.text("type_value"),
        keyStyle = FrontmatterKeyStyle.valueOf(config.text("key_style")),
    )

    private suspend fun verifyWakeDateV6ConfiguredLayouts(
        context: Context, core: HealthMdCoreService, rust: HealthMdRustDailyAggregatePlanner,
        saved: ExportSettings, clock: AndroidCaptureContext,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-configured-layout-oracle-v1.json",
            183238, "fcc99534de4ef5bdea3d77964c264863a13c12d8bcc207711b12f1d8369b3575")
        assertEquals("healthmd.android_v6_wake_date_preview_configured_layout_oracle", corpus.text("schema"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(17, cases.size)
        val profile = AndroidExportProfile.android_sleep_v6
        val readiness = core.checkReadiness()
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val priorLocale = Locale.getDefault()
        try {
            for (sample in cases) {
                Locale.setDefault(Locale.forLanguageTag(sample.text("locale")))
                val config = sample.getValue("output_configuration").jsonObject
                val data = wakeDateScalarData(LocalDate.parse(sample.text("owner_date")), sample.getValue("accepted_facts").jsonObject)
                val formats = sample.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
                val markdown = MarkdownTemplateConfig(sectionHeaderLevel = config.getValue("markdown_section_header_level").jsonPrimitive.int,
                    bulletStyle = BulletStyle.entries.single { it.symbol == config.text("markdown_bullet") },
                    includeSummary = config.getValue("markdown_include_summary").jsonPrimitive.boolean,
                    useEmoji = config.getValue("markdown_use_emoji").jsonPrimitive.boolean)
                val settings = saved.copy(exportFormat = formats.first(), exportFormats = formats.toSet(),
                    includeMetadata = sample.getValue("include_metadata").jsonPrimitive.boolean,
                    groupByCategory = config.getValue("group_by_category").jsonPrimitive.boolean,
                    subfolder = config.text("subfolder"), folderOrganization = FolderOrganization.valueOf(config.text("folder_organization")),
                    folderStructure = config.text("folder_template"), filenameFormat = config.text("filename_template"),
                    formatCustomization = saved.formatCustomization.copy(markdownTemplate = markdown),
                    metricSelection = com.healthmd.domain.model.MetricSelectionState(enabledMetrics =
                        sample.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet()))
                val captured = settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
                val ids = DailyAggregateExportIds(sample.text("request_id"), sample.text("session_id"))
                val request = FrozenDailyAggregateExportRequest.capture(data, captured, profile, ExportEngineMode.rust, ids)
                assertEquals(config.text("resolved_directory"), request.aggregateSubfolder)
                assertEquals(config.text("resolved_basename"), request.baseName)
                val layout = wakeDateV6ConfiguredLayout(request)
                assertEquals(sample.text("id").startsWith("flat-"), layout == null)
                val operation = if (layout == null) "planWakeDateV6SummaryFormats" else "planWakeDateV6ConfiguredFormats"
                val controls = mutableListOf<String>()
                val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
                    val host = factory.create()
                    object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            val op = Json.parseToJsonElement(controlJSON).jsonObject.text("op")
                            controls += op
                            if (op == "planWakeDateV6ConfiguredFormats") {
                                val frame = Json.parseToJsonElement(Base64.getDecoder().decode(chunkBase64).decodeToString()).jsonObject
                                assertEquals("7", frame.text("interface_version"))
                                val payload = frame.getValue("layout").jsonObject
                                assertEquals(config.text("resolved_directory"), payload.text("directory"))
                                assertEquals(config.text("resolved_basename"), payload.text("basename"))
                                assertEquals(config.getValue("group_by_category"), payload.getValue("group_by_category"))
                                assertEquals(config.getValue("markdown_include_summary"), payload.getValue("include_summary"))
                                assertEquals(config.text("markdown_bullet"), payload.text("bullet"))
                                assertEquals(config.getValue("markdown_section_header_level"), payload.getValue("section_header_level"))
                                assertEquals(config.getValue("markdown_use_emoji"), payload.getValue("use_emoji"))
                            }
                            return host.execute(controlJSON, chunkBase64)
                        }
                    }
                })
                val expected = sample.text("public_plan_utf8")
                val native = rust.plan(request).plan
                assertPinnedWakeDatePlan(expected, native)
                val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
                val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ frozen ->
                    assertSame(request, frozen)
                    client.plan(frozen.data, clock, ids, readiness, registry, frozen.formats, frozen.includeMetadata,
                        frozen.customization.timeFormat, wakeDateV6ConfiguredLayout(frozen))
                }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
                QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, settings, captured, data) {
                    observer.observe(request, native)
                }
                assertTrue(sample.text("id"), (evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                assertEquals(listOf(operation, "disposeSession"), controls)
            }
        } finally {
            Locale.setDefault(priorLocale)
        }
    }

    private suspend fun verifyWakeDateV6RichSleep(
        context: Context, core: HealthMdCoreService, rust: HealthMdRustDailyAggregatePlanner, saved: ExportSettings,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-rich-sleep-oracle-v1.json",
            297136, "a28998f8a376e6eb37dbd7a507f3fa74496d0aa7ad998bdd6923b0dc2adf0d3d")
        assertEquals("healthmd.android_v6_wake_date_preview_rich_sleep_oracle", corpus.text("schema"))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        val detailed = cases.single { it.text("id") == "detailed-zero-stage" }
        val record = richSleepFixtureRecord(detailed)
        val profile = AndroidExportProfile.android_sleep_v6
        val readiness = core.checkReadiness()
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val hostFactory = nativeTypeScriptDailyShadowHostFactory(context)
        val priorLocale = Locale.getDefault()
        Locale.setDefault(Locale.US)
        try {
            for (sample in cases) {
                val facts = sample.getValue("capture_facts").jsonObject
                val clock = AndroidCaptureContext(ZoneId.of(sample.text("calendar_timezone")), SleepDayAttribution.MORNING_ENDS)
                val data = richSleepFixtureData(LocalDate.parse(sample.text("owner_date")), clock.zoneId, facts, record)
                val formats = sample.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
                val timeFormat = TimeFormatPreference.valueOf(sample.text("time_format"))
                val settings = saved.copy(exportFormat = formats.first(), exportFormats = formats.toSet(),
                    includeMetadata = sample.getValue("include_metadata").jsonPrimitive.boolean,
                    detailOverrides = mapOf(ExportDetailGroup.SLEEP.wireId to sample.text("detail_mode")),
                    formatCustomization = saved.formatCustomization.copy(timeFormat = timeFormat),
                    metricSelection = com.healthmd.domain.model.MetricSelectionState(enabledMetrics =
                        sample.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet()))
                val captured = settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
                val ids = DailyAggregateExportIds(sample.text("request_id"), sample.text("session_id"))
                val request = FrozenDailyAggregateExportRequest.capture(data, captured, profile, ExportEngineMode.rust, ids)
                val controls = mutableListOf<String>()
                val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
                    val host = hostFactory.create()
                    object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            val op = Json.parseToJsonElement(controlJSON).jsonObject.text("op")
                            controls += op
                            if (op == "planWakeDateV6SummaryFormats") {
                                val frame = Json.parseToJsonElement(Base64.getDecoder().decode(chunkBase64).decodeToString()).jsonObject
                                assertEquals("6", frame.text("interface_version"))
                                assertEquals(facts.getValue("total_sleep_elapsed_nanoseconds"), frame.getValue("total_sleep_nanoseconds"))
                                assertEquals(facts.getValue("source_start").jsonObject.text("utc_iso"), frame.getValue("bedtime").jsonObject.text("instant"))
                                assertEquals(facts.getValue("source_end").jsonObject.text("utc_iso"), frame.getValue("wake_time").jsonObject.text("instant"))
                            }
                            return host.execute(controlJSON, chunkBase64)
                        }
                    }
                })
                val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
                val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ frozen ->
                    assertSame(request, frozen)
                    client.plan(frozen.data, clock, ids, readiness, registry, frozen.formats, frozen.includeMetadata, timeFormat)
                        .also { assertPinnedWakeDatePlan(sample.text("rust_aggregate_plan_utf8"), it) }
                }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
                QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, settings, captured, data) {
                    val native = rust.plan(request)
                    assertPinnedWakeDatePlan(sample.text("public_plan_utf8"), native.plan)
                    val semantic = checkNotNull(native.v6BoundSemanticResult)
                    assertEquals(sample.text("semantic_result_utf8"), semantic.decodeToString())
                    QualifiedWakeDateV6PreviewShadow.withNativeComposition(semantic) { observer.observe(request, native.plan) }
                }
                assertTrue(sample.text("id"), (evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                assertEquals(listOf("planWakeDateV6SummaryFormats", "disposeSession"), controls)
            }
            val clock = AndroidCaptureContext(ZoneId.of(detailed.text("calendar_timezone")), SleepDayAttribution.MORNING_ENDS)
            val facts = detailed.getValue("capture_facts").jsonObject
            val valid = richSleepFixtureData(LocalDate.parse(detailed.text("owner_date")), clock.zoneId, facts, record)
            val captures = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            for (sample in corpus.getValue("refusal_cases").jsonArray.map { it.jsonObject }) {
                val malformed = when (sample.text("id")) {
                    "wrong-owner" -> valid.copy(date = LocalDate.parse(sample.text("owner_date")))
                    "missing-exact" -> valid.copy(sleep = valid.sleep.copy(sessions =
                        valid.sleep.sessions.map { it.copy(exactEndTime = null) }))
                    else -> error("Unknown rich sleep refusal")
                }
                val request = FrozenDailyAggregateExportRequest.capture(malformed, captures, profile, ExportEngineMode.rust,
                    DailyAggregateExportIds("rich-sleep-refusal", "rich-sleep-refusal-session"))
                assertTrue(runCatching { rust.plan(request) }.exceptionOrNull() is IllegalArgumentException)
            }
        } finally {
            Locale.setDefault(priorLocale)
        }
    }

    private fun assertPinnedWakeDatePlan(expected: String, actual: ExportArtifactPlan) {
        val plan = Json.parseToJsonElement(expected).jsonObject
        val items = plan.getValue("items").jsonArray
        assertEquals(plan.text("request_id"), actual.requestId)
        assertEquals(plan.text("session_id"), actual.sessionId)
        assertEquals(plan.text("total_byte_count").toULong(), actual.totalByteCount)
        assertEquals(items.size, actual.items.size)
        items.zip(actual.items).forEach { (item, output) -> assertArtifact(item.jsonObject, output) }
    }

    private fun richSleepFixtureRecord(sample: JsonObject): JsonObject {
        val plan = Json.parseToJsonElement(sample.text("public_plan_utf8")).jsonObject
        val json = plan.getValue("items").jsonArray.map { it.jsonObject }.single { it.text("relative_path").endsWith(".json") }
        return Json.parseToJsonElement(Base64.getDecoder().decode(json.text("content_base64")).decodeToString())
            .jsonObject.getValue("sleep").jsonObject
    }

    private fun fixtureSleepDurations(facts: JsonObject): SleepData {
        fun duration(id: String) = facts.text("${id}_elapsed_nanoseconds").toLong().nanoseconds
        return SleepData(totalDuration = duration("total_sleep"), deepSleep = duration("deep_sleep"),
            lightSleep = duration("light_sleep"), remSleep = duration("rem_sleep"), awakeTime = duration("awake"),
            inBedTime = duration("in_bed"))
    }

    private fun richSleepFixtureData(date: LocalDate, zone: ZoneId, facts: JsonObject, record: JsonObject): HealthData {
        fun clock(row: JsonObject, key: String) = row.getValue(key).jsonObject.let {
            ExactSourceTimestamp(it.text("epochSecond").toLong(), it.text("nano").toInt(), it["offset"]?.jsonPrimitive?.contentOrNull)
        }
        fun identity(row: JsonObject): ExactSourceIdentity = Json.decodeFromJsonElement(row.getValue("identity"))
        val session = record.getValue("sleepSessions").jsonArray.single().jsonObject
        val start = clock(session, "exactStartTime")
        val end = clock(session, "exactEndTime")
        val bedtime = LocalDateTime.parse(facts.text("bedtime_local"))
        val wake = LocalDateTime.parse(facts.text("wake_local"))
        val stages = record.getValue("sleepStages").jsonArray.take(facts.text("captured_stage_count").toInt()).map { value ->
            val stage = value.jsonObject
            val open = clock(stage, "exactStartTime")
            val close = clock(stage, "exactEndTime")
            SleepStageEntry(open.instant().atZone(zone).toLocalDateTime(), close.instant().atZone(zone).toLocalDateTime(),
                stage.text("stage"), open, close, identity(stage))
        }
        return HealthData(date, sleep = fixtureSleepDurations(facts).copy(stages = stages, sessionStart = bedtime, sessionEnd = wake,
            sessions = listOf(SleepSessionEntry(bedtime, wake, session.text("title"), session.text("notes"), session.text("source"),
                session.getValue("metadata").jsonObject.mapValues { it.value.jsonPrimitive.content }, start, end, identity(session)))))
    }

    private fun wakeDateScalarData(date: LocalDate, facts: JsonObject): HealthData {
        fun seconds(key: String) = (facts.getValue(key).jsonPrimitive.longOrNull ?: 0).seconds
        return HealthData(date, sleep = SleepData(
            totalDuration = seconds("total_sleep_seconds"), deepSleep = seconds("deep_sleep_seconds"),
            remSleep = seconds("rem_sleep_seconds"), lightSleep = seconds("light_sleep_seconds"),
            awakeTime = seconds("awake_seconds"), inBedTime = seconds("in_bed_seconds"),
        ), activity = ActivityData(steps = facts.getValue("steps").jsonPrimitive.intOrNull))
    }

    private suspend fun verifyWakeDateV6SummaryFormats(
        context: Context,
        core: HealthMdCoreService,
        rust: HealthMdRustDailyAggregatePlanner,
        saved: ExportSettings,
        clock: AndroidCaptureContext,
    ) {
        val formatCases = readPinnedCorpus(context, "android-v6-wake-date-preview-format-oracle-v1.json",
            208449, "36392ed2006a2137f44adc99cf5d54fff16ffc72c0f7ffc52d3143f40eccfefc").getValue("cases").jsonArray
        val edgeCases = readPinnedCorpus(context, "android-v6-wake-date-preview-format-edge-oracle-v1.json",
            12335, "56d239732250ce57c7e1dc4f028bacb5b00bca2724c3addb0fbcb5c7c6858daa").getValue("cases").jsonArray
        val metadataOracle = readPinnedCorpus(context, "android-v6-wake-date-preview-metadata-oracle-v1.json",
            222344, "9868a6c9a09cf4addbe19ba8dd0eb73d9e8b2d263f88b2608217fd2b7db55426")
        assertEquals("healthmd.android_v6_wake_date_preview_metadata_oracle", metadataOracle.text("schema"))
        assertEquals(JsonPrimitive(true), metadataOracle.getValue("include_metadata"))
        val metadataCases = metadataOracle.getValue("cases").jsonArray
        val timezoneOracle = readPinnedCorpus(context, "android-v6-wake-date-preview-timezone-oracle-v1.json",
            251118, "0afc5e339cc729f943c16fc6d3693bd3dbcfeb7ae11f314fe97a8a513650b73f")
        assertEquals("healthmd.android_v6_wake_date_preview_timezone_oracle", timezoneOracle.text("schema"))
        val timezoneCases = timezoneOracle.getValue("cases").jsonArray
        val offsetProbes = timezoneOracle.getValue("offset_probes").jsonArray
        assertEquals(4, offsetProbes.size)
        for (probe in offsetProbes) {
            val expression = probe.jsonObject
            val zone = ZoneId.of(expression.text("input"))
            assertEquals(expression.text("java_zone_id"), zone.id)
            assertTrue(zone.rules.isFixedOffset)
            assertFalse(isRegisteredWakeDateZone(zone))
        }
        assertEquals(36, formatCases.size)
        assertEquals(1, edgeCases.size)
        assertEquals(37, metadataCases.size)
        assertEquals(36, timezoneCases.size)
        val profile = AndroidExportProfile.android_sleep_v6
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val readiness = core.checkReadiness()
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val fixtures = (formatCases + edgeCases).map { it to false } + metadataCases.map { it to true } +
            timezoneCases.map { it to (it.jsonObject.getValue("include_metadata") == JsonPrimitive(true)) }
        for ((row, includeMetadata) in fixtures) {
            val sample = row.jsonObject
            val date = LocalDate.parse(sample.text("owner_date"))
            val rawPlan = sample.getValue("public_plan_utf8").jsonPrimitive.contentOrNull
            if (rawPlan == null) {
                assertEquals("all-omitted", sample.text("id"))
                assertFalse(NativeTypeScriptV6PreviewPlanner.admitsFacts(HealthData(date)))
                continue
            }
            val facts = sample.getValue("accepted_facts").jsonObject
            val data = wakeDateScalarData(date, facts)
            val formats = sample.getValue("selected_formats").jsonArray.map { ExportFormat.valueOf(it.jsonPrimitive.content) }
            val settings = saved.copy(exportFormat = formats.first(), exportFormats = formats.toSet(),
                includeMetadata = includeMetadata,
                metricSelection = com.healthmd.domain.model.MetricSelectionState(
                    enabledMetrics = sample.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet(),
                ))
            val capturedClock = sample["calendar_timezone"]?.let { clock.copy(zoneId = ZoneId.of(it.jsonPrimitive.content)) } ?: clock
            assertTrue(isRegisteredWakeDateZone(capturedClock.zoneId))
            val namedTimezone = capturedClock.zoneId != clock.zoneId
            val captured = settings.copy(executionSleepCaptureContext = capturedClock, executionSleepCaptureAuthorityIsFrozen = true)
            val ids = DailyAggregateExportIds(sample.text("request_id"), sample.text("session_id"))
            val request = FrozenDailyAggregateExportRequest.capture(data, captured, profile, ExportEngineMode.rust, ids)
            val native = rust.plan(request)
            assertEquals(capturedClock.zoneId.id, native.pin.ianaTimeZone)
            val incumbent = native.plan
            val expected = Json.parseToJsonElement(rawPlan).jsonObject
            val items = expected.getValue("items").jsonArray
            assertEquals(expected.text("total_byte_count").toULong(), incumbent.totalByteCount)
            assertEquals(formats.size, incumbent.items.size)
            items.zip(incumbent.items).forEach { (item, actual) -> assertArtifact(item.jsonObject, actual) }
            val operation = if (!namedTimezone && !includeMetadata && formats == listOf(ExportFormat.JSON))
                "planWakeDateV6Preview" else "planWakeDateV6SummaryFormats"
            val controls = mutableListOf<String>()
            var closed = 0
            val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
                val host = factory.create()
                object : TypeScriptDailyShadowHostClient by host {
                    override fun execute(controlJSON: String, chunkBase64: String): String {
                        val op = Json.parseToJsonElement(controlJSON).jsonObject.text("op")
                        controls += op
                        if (op == "planWakeDateV6SummaryFormats") {
                            val frame = Json.parseToJsonElement(Base64.getDecoder().decode(chunkBase64).decodeToString()).jsonObject
                            val version = if (namedTimezone) "5" else if (includeMetadata) "4" else "3"
                            assertEquals(version, frame.text("interface_version"))
                            assertEquals(capturedClock.zoneId.id, frame.text("calendar_timezone"))
                            assertEquals(if (namedTimezone || includeMetadata) JsonPrimitive(includeMetadata)
                                else null, frame["include_metadata"])
                            assertEquals(formats.map { it.renderWireValue() },
                                frame.getValue("formats").jsonArray.map { it.jsonPrimitive.content })
                            for ((key, value) in facts) assertEquals(value, frame.getValue(key))
                        }
                        return host.execute(controlJSON, chunkBase64)
                    }

                    override fun close() {
                        host.close()
                        closed++
                    }
                }
            })
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ frozen ->
                assertSame(request, frozen)
                client.plan(frozen.data, checkNotNull(frozen.captureContext), frozen.ids, readiness, registry,
                    frozen.formats, frozen.includeMetadata)
            }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
            QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, settings, captured, data) {
                observer.observe(request, incumbent)
            }
            assertTrue(sample.text("id"), (evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            assertEquals(listOf(operation, "disposeSession"), controls)
            assertEquals(1, closed)
        }
    }

    private suspend fun verifyWakeDateV6SummaryScalars(
        context: Context,
        core: HealthMdCoreService,
        rust: HealthMdRustDailyAggregatePlanner,
        saved: ExportSettings,
        clock: AndroidCaptureContext,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-scalar-oracle-v1.json",
            26020, "1c75a03d989dbdd358fc51bf1bee5f2a127d5dcbcdd16e865749e0f696720f76")
        assertEquals("healthmd.android_v6_wake_date_preview_scalar_oracle", corpus.text("schema"))
        val profile = AndroidExportProfile.android_sleep_v6
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(8, cases.size)
        for (case in cases) {
            val date = LocalDate.parse(case.text("owner_date"))
            val rawPlan = case.getValue("public_plan_utf8").jsonPrimitive.contentOrNull
            if (rawPlan == null) {
                assertEquals("all-omitted", case.text("id"))
                assertFalse(NativeTypeScriptV6PreviewPlanner.admitsFacts(HealthData(date)))
                continue
            }
            val facts = case.getValue("accepted_facts").jsonObject
            val data = wakeDateScalarData(date, facts)
            val settings = saved.copy(metricSelection = com.healthmd.domain.model.MetricSelectionState(
                enabledMetrics = case.getValue("selected_metrics").jsonArray.map { it.jsonPrimitive.content }.toSet(),
            ))
            val captured = settings.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val ids = DailyAggregateExportIds(case.text("request_id"), case.text("session_id"))
            val request = FrozenDailyAggregateExportRequest.capture(data, captured, profile, ExportEngineMode.rust, ids)
            val incumbent = rust.plan(request).plan
            val archived = Json.parseToJsonElement(rawPlan).jsonObject
            assertArtifact(archived.getValue("items").jsonArray.single().jsonObject, incumbent.items.single())
            assertEquals(case.text("public_body_utf8"), incumbent.items.single().content.decodeToString())

            val controls = mutableListOf<String>()
            var closed = 0
            val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
                val host = factory.create()
                object : TypeScriptDailyShadowHostClient by host {
                    override fun execute(controlJSON: String, chunkBase64: String): String {
                        val op = Json.parseToJsonElement(controlJSON).jsonObject.text("op")
                        controls += op
                        if (op == "planWakeDateV6Preview") {
                            val frame = Json.parseToJsonElement(Base64.getDecoder().decode(chunkBase64).decodeToString()).jsonObject
                            assertEquals("2", frame.text("interface_version"))
                            assertEquals(date.toString(), frame.text("owner_date"))
                            assertEquals(ids.requestId, frame.text("request_id"))
                            assertEquals(ids.sessionId, frame.text("session_id"))
                            for ((key, value) in facts) assertEquals(value, frame.getValue(key))
                        }
                        return host.execute(controlJSON, chunkBase64)
                    }

                    override fun close() {
                        host.close()
                        closed++
                    }
                }
            })
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ frozen ->
                assertSame(request, frozen)
                client.plan(frozen.data, clock, frozen.ids, core.checkReadiness(), registry)
            }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
            QualifiedWakeDateV6PreviewShadow.withFreshOwner(1, settings, captured, data) {
                observer.observe(request, incumbent)
            }
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            assertEquals(listOf("planWakeDateV6Preview", "disposeSession"), controls)
            assertEquals(1, closed)
        }
    }

    private suspend fun verifyWakeDateV6PreviewPair(
        context: Context,
        core: HealthMdCoreService,
        rust: HealthMdRustDailyAggregatePlanner,
        saved: ExportSettings,
        captured: ExportSettings,
    ) {
        val corpus = readPinnedCorpus(context, "android-v6-wake-date-preview-two-day-oracle-v1.json",
            12068, "32126305fa4a7ef5ad4b10b6e2638c6c67e0c2af639a882e7835a164f5423198")
        assertEquals("healthmd.android_v6_wake_date_preview_two_day_oracle", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val rows = corpus.getValue("days").jsonArray.map { it.jsonObject }
        val frames = rows.map { row -> row.getValue("frames").jsonArray.map { it.jsonObject } }
        assertEquals(listOf(2, 2), frames.map { it.size })
        val days = rows.zip(frames).map { (row, dayFrames) ->
            val postCapture = row.text("post_capture_utf8")
            assertArrayEquals(postCapture.encodeToByteArray(), Base64.getDecoder().decode(dayFrames.first().text("chunk_base64")))
            val typed = Json.parseToJsonElement(postCapture).jsonObject
            HealthData(
                date = LocalDate.parse(typed.text("owner_date")),
                sleep = SleepData(
                    totalDuration = typed.getValue("total_sleep_seconds").jsonPrimitive.long.seconds,
                    lightSleep = typed.getValue("light_sleep_seconds").jsonPrimitive.long.seconds,
                ),
                activity = ActivityData(steps = typed.getValue("steps").jsonPrimitive.int),
            )
        }
        val dates = days.map { it.date }
        assertEquals(listOf(LocalDate.of(2026, 11, 2), LocalDate.of(2026, 11, 1)), dates)
        assertEquals(dates.map(LocalDate::toString), rows.map { it.text("owner_date") })
        val expected = rows.map { Json.parseToJsonElement(it.text("public_plan_utf8")).jsonObject }
        val profile = AndroidExportProfile.android_sleep_v6
        val clock = checkNotNull(captured.executionSleepCaptureContext)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val incumbentRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
        val incumbentPlans = mutableListOf<ExportArtifactPlan>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        var hosts = 0
        var exchanges = 0
        var closes = 0
        val client = NativeTypeScriptV6PreviewPlanner(TypeScriptDailyShadowHostFactory {
            val dayFrames = frames[hosts++]
            val host = factory.create()
            var frameIndex = 0
            object : TypeScriptDailyShadowHostClient by host {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val frame = dayFrames[frameIndex++]
                    assertEquals(frame.text("control_utf8"), controlJSON)
                    assertEquals(frame.text("chunk_base64"), chunkBase64)
                    val response = host.execute(controlJSON, chunkBase64)
                    assertEquals(frame.text("response_utf8"), response)
                    exchanges++
                    return response
                }

                override fun close() {
                    host.close()
                    assertEquals(dayFrames.size, frameIndex)
                    closes++
                }
            }
        })
        val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ request ->
            assertEquals(2, incumbentPlans.size)
            assertSame(incumbentRequests[hosts], request)
            assertEquals(clock, request.captureContext)
            assertNull(request.suppliedPin)
            client.plan(request.data, clock, request.ids, core.checkReadiness(),
                core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry))
        }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { error("v6 must use Rust") },
            policyResolver = LocalExportEnginePolicyResolver {
                assertEquals(profile, it)
                ResolvedExportEnginePolicy(ExportEngineMode.rust, profile, ExportEnginePolicyTarget.ANDROID_SLEEP_V6)
            },
            rustPlanner = DailyAggregateRustPlanner {
                incumbentRequests += it
                rust.plan(it).also { result -> incumbentPlans += result.plan }
            },
            idSource = DailyAggregateExportIdSource {
                val plan = expected[incumbentRequests.size]
                DailyAggregateExportIds(plan.text("request_id"), plan.text("session_id"))
            },
            wakeDateV6PreviewShadowObserver = observer,
        )

        val pair = checkNotNull(QualifiedWakeDateV6PreviewShadow.freshRange(2, dates, 2, saved, captured))
        val previews = days.mapIndexed { index, data ->
            val selection = QualifiedWakeDateV6PreviewShadow.withFreshOwner(2, saved, captured, data, pair) {
                planner.plan(data, captured)
            } as LocalDailyAggregatePlanningResult.Planned
            assertEquals(ExportEngineMode.rust, selection.mode)
            assertEquals(listOf(ExportFormat.JSON), selection.formats)
            assertSame(incumbentPlans[index], selection.plan)
            assertEquals(expected[index].text("total_byte_count").toULong(), selection.plan.totalByteCount)
            val item = selection.plan.items.single()
            assertArtifact(expected[index].getValue("items").jsonArray.single().jsonObject, item)
            assertEquals(0, hosts)
            ExportPreviewDay(data.date, files = listOf(ExportPreviewFile(
                ExportFormat.JSON, item.relativePath, item.byteCount.toInt(), item.content.decodeToString(),
            )))
        }
        pair.compareCompleted(ExportPreview(2, 2, isTruncated = false, days = previews))
        assertEquals(listOf(2, 4, 2), listOf(hosts, exchanges, closes))
        assertEquals(2, evidence.size)
        evidence.forEach { assertTrue((it as TypeScriptDailyShadowEvidence.Compared).comparison.matches) }
    }

    private suspend fun verifyScheduledCapture(
        context: Context,
        captured: HealthData,
        savedSettings: ExportSettings,
        expected: JsonObject,
        capturedPin: ExportEnginePin,
        verifyExistingCapture: Boolean,
        verifyHistoricalPin: Boolean = false,
        legacyTranscript: JsonArray? = null,
        legacySample: JsonObject? = null,
        exactTranscript: List<JsonArray>? = null,
        capturedDataTypes: DataTypeSelection = DataTypeSelection().deselectAll().copy(activity = true),
    ) {
        require((legacyTranscript == null) != (exactTranscript == null))
        require((legacyTranscript == null) == (legacySample == null))
        require(!verifyHistoricalPin || verifyExistingCapture)
        val captureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = savedSettings.copy(
            dataTypes = capturedDataTypes,
            executionSleepCaptureContext = captureContext,
            executionEngineAuthorityIsFrozen = true,
        )
        val profile = AndroidExportProfile.android_frozen_v4
        val pin = requireNotNull(ExportEnginePinPlanner().forScheduledExport(
            settings, ExportTarget.DEVICE_FOLDER, captureContext.zoneId))
        val core = HealthMdCoreService()
        val readiness = core.checkReadiness()
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val runtimePin = ExportEnginePin.create(ExportEngineMode.shadow, profile, captureContext.zoneId.id,
            readiness, registry)
        assertEquals(runtimePin, pin)
        // This produces the live pin from packaged authority. The host witness contributes
        // only pinned expectations. Its core source label may differ across builds.
        assertEquals(capturedPin.copy(coreSourceRevision = readiness.buildInfo.coreSourceRevision), pin)
        val pinned = settings.copy(executionEnginePin = pin)
        val pinJson = ExportEnginePinCodec.encodeCanonical(pin)
        val operationId = "profile-folder-frozen-schedule-host-${captured.date}"
        val dates = listOf(captured.date)
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        val artifactCount = expected.getValue("items").jsonArray.size

        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val legacyHosts = mutableListOf<OwnerFrameWitness>()
        val exactHosts = mutableListOf<SubsetFrameWitness>()
        val expectedPlanCalls = if (verifyExistingCapture) 2 else 1
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        var candidateFactories = 0
        var registryReads = 0
        var candidatePlan: ExportArtifactPlan? = null
        var nativeRequest: FrozenDailyAggregateExportRequest? = null
        var nativePlan: ExportArtifactPlan? = null
        var rustPlan: DailyAggregateRustPlan? = null
        var nativeCalls = 0
        var rustCalls = 0
        val observer = checkNotNull(QualifiedScheduledFolderTypeScriptShadow.observer(
            enabled = true,
            candidate = { accepted ->
                candidateFactories++
                assertEquals(pin, accepted)
                val packaged = NativeTypeScriptDailyShadowPlanner(
                    TypeScriptDailyShadowRegistryProvider {
                        registryReads++
                        core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                    },
                    TypeScriptDailyShadowHostFactory {
                        if (legacyTranscript != null) OwnerFrameWitness(factory.create(), legacyTranscript).also(legacyHosts::add)
                        else SubsetFrameWitness(factory.create(), checkNotNull(exactTranscript)).also(exactHosts::add)
                    },
                )
                DailyAggregateTypeScriptCandidatePlanner { request ->
                    assertSame(captured, request.data)
                    assertEquals(ids, request.ids)
                    assertEquals(captureContext.copy(exportProfileID = profile.publicProfileId), request.captureContext)
                    assertNull(request.suppliedPin)
                    assertEquals(pin, checkNotNull(nativeRequest).suppliedPin)
                    assertEquals(pin, checkNotNull(rustPlan).pin)
                    assertEquals(expectedPlanCalls, nativeCalls)
                    assertEquals(expectedPlanCalls, rustCalls)
                    packaged.plan(request).also { candidatePlan = it }
                }
            },
            evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
        ))
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Accepted scheduled capture must supply its native clock") })
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { request ->
                nativeCalls++
                nativeRequest = request
                assertEquals(pin, request.suppliedPin)
                native.plan(request).also { nativePlan = it }
            },
            rustPlanner = DailyAggregateRustPlanner { request ->
                rustCalls++
                assertEquals(pin, request.suppliedPin)
                rust.plan(request).also { rustPlan = it }
            },
            idSource = DailyAggregateExportIdSource { ids },
            scheduledFolderTypeScriptShadowObserver = observer,
        )
        fun verifyIncumbent(planned: LocalDailyAggregatePlanningResult) {
            check(planned is LocalDailyAggregatePlanningResult.Planned)
            assertEquals(ExportEngineMode.shadow, planned.mode)
            assertSame(nativePlan, planned.plan)
            assertPlan(expected, planned.plan, artifactCount)
            assertPlan(expected, checkNotNull(rustPlan).plan, artifactCount)
        }
        fun assertNoCandidate() {
            assertEquals(0, candidateFactories)
            assertEquals(0, registryReads)
            assertTrue(legacyHosts.isEmpty())
            assertTrue(exactHosts.isEmpty())
            assertTrue(evidence.isEmpty())
            assertNull(candidatePlan)
        }

        if (verifyExistingCapture) {
            // A first worker marker alone cannot prove that the journal was just created.
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operationId, dates, pinned, true) {
                verifyIncumbent(planner.plan(captured, pinned))
            }
            assertNoCandidate()
        }

        if (verifyHistoricalPin) {
            // A structurally valid older registry/revision can be a native pin. This checks
            // its scheduled comparison admission without executing a store or re-pinning that job.
            val historicalPin = pin.copy(registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256,
                renderProfileRevision = 1u)
            assertTrue(ExportEnginePinCodec.isStructurallyValid(historicalPin))
            assertNotEquals(pin.registrySha256, historicalPin.registrySha256)
            assertNotEquals(pin.renderProfileRevision, historicalPin.renderProfileRevision)
            val historical = pinned.copy(executionEnginePin = historicalPin)
            val historicalRequest = FrozenDailyAggregateExportRequest.capture(
                captured, historical, profile, ExportEngineMode.shadow, ids)
            assertEquals(historicalPin, historicalRequest.suppliedPin)
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operationId, dates, historical, true) {
                QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(
                    operationId, dates, captured.date, ExportEnginePinCodec.encodeCanonical(historicalPin), historical,
                ) {
                    assertNull(historicalRequest.forFreshScheduledFolderShadow())
                    observer.observe(historicalRequest, checkNotNull(nativePlan))
                }
            }
            assertNoCandidate()
        }

        // JVM owner evidence proves actual creation. This isolated host joins only the already
        // proved begin and capture scopes to test the packaged planner and transport.
        QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operationId, dates, pinned, true) {
            QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(
                operationId, dates, captured.date, pinJson, pinned,
            ) {
                verifyIncumbent(planner.plan(captured, pinned))
            }
        }
        assertEquals(1, candidateFactories)
        assertEquals(1, registryReads)
        assertEquals(expectedPlanCalls, nativeCalls)
        assertEquals(expectedPlanCalls, rustCalls)
        val nativePinAfterComparison = checkNotNull(checkNotNull(nativeRequest).suppliedPin)
        assertEquals(pinJson, ExportEnginePinCodec.encodeCanonical(nativePinAfterComparison))
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        assertPlan(expected, checkNotNull(candidatePlan), artifactCount)
        if (legacyTranscript != null) {
            assertTrue(exactHosts.isEmpty())
            legacyHosts.single().assertComplete(checkNotNull(legacySample))
        } else {
            assertTrue(legacyHosts.isEmpty())
            exactHosts.single().assertComplete()
        }
    }

    private class OwnerFrameWitness(
        private val host: TypeScriptDailyShadowHostClient,
        private val trace: JsonArray,
    ) : TypeScriptDailyShadowHostClient {
        private val observed = ObservedHermesTransport(host)
        private val consumed = mutableSetOf<String>()
        private var position = 0
        private var active: String? = null
        private var appended = false
        private var openControl: String? = null

        override fun execute(controlJSON: String, chunkBase64: String): String {
            val frame = trace[position++].jsonArray
            assertEquals(2, frame.size)
            val template = frame[0].jsonPrimitive.content
            assertEquals(frame[1].jsonPrimitive.content, chunkBase64)
            val operation = Json.parseToJsonElement(controlJSON).jsonObject.getValue("op").jsonPrimitive.content
            val expected = if (operation == "appendInput" || operation == "commitInput") {
                val placeholder = "\"opened-upload-${consumed.size}\""
                check(template.indexOf(placeholder) >= 0 && template.indexOf(placeholder) == template.lastIndexOf(placeholder))
                template.replace(placeholder, "\"${checkNotNull(active)}\"")
            } else {
                template
            }
            assertEquals(expected, controlJSON)
            val response = observed.execute(controlJSON, chunkBase64)
            val envelope = Json.parseToJsonElement(response).jsonObject
            assertTrue(envelope.getValue("ok").jsonPrimitive.boolean)
            when (operation) {
                "open" -> {
                    assertNull(openControl)
                    openControl = controlJSON
                }
                "beginInput" -> {
                    assertNull(active)
                    assertFalse(appended)
                    val begun = envelope.getValue("result").jsonObject
                    assertEquals("0", begun.getValue("acceptedOffsetDecimal").jsonPrimitive.content)
                    val handle = begun.getValue("upload").jsonPrimitive.content
                    assertTrue(Regex("[0-9a-f]{64}").matches(handle))
                    assertFalse(handle in consumed)
                    active = handle
                }
                "appendInput" -> {
                    assertFalse(appended)
                    val appendedBytes = Base64.getDecoder().decode(chunkBase64).size
                    val result = envelope.getValue("result").jsonObject
                    assertEquals(appendedBytes.toString(), result.getValue("acceptedOffsetDecimal").jsonPrimitive.content)
                    appended = true
                }
                "commitInput" -> {
                    assertTrue(appended)
                    assertTrue(consumed.add(checkNotNull(active)))
                    active = null
                    appended = false
                }
                "disposeSession" -> {
                    assertNull(active)
                    assertEquals(4, consumed.size)
                }
            }
            return response
        }

        override fun cancel() = observed.cancel()

        override fun close() = observed.close()

        fun assertComplete(sample: JsonObject) {
            assertEquals(25, trace.size)
            assertEquals(trace.size, position)
            assertEquals(4, consumed.size)
            assertNull(active)
            assertFalse(appended)
            observed.assertExact(sample)
            try {
                host.execute(checkNotNull(openControl), "")
                fail("Closed owner Hermes host accepted another operation")
            } catch (error: HealthMdDailyShadowHost.HostException) {
                assertEquals("host_disposed", error.code)
            }
        }
    }

    @Test fun qualifiedBuildObservesSavedJournalFilenameThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val owner = readCorpus(context, "android-frozen-foreground-journal-filename-host-frames-v1.json",
            19058, "0d86942273e59bad68dadbb619b5c47ac42360e080fb5a31e47b563d8d3dec7b")
        assertEquals("healthmd.synthetic_foreground_journal_filename_frames", owner.text("schema"))
        assertEquals("1", owner.text("schema_version"))
        assertEquals("f8d3907d7783482039203fd6b155dd6efc6aa755", owner.text("source_checkpoint"))
        assertEquals("d8ce489beb0bb9c1865897400004acecac57f8f9611810a55e36f9531cd519de", owner.text("native_owner_sha256"))
        assertEquals("a52f3def647a6507dbe615f58edec3d9a4879b452593d31984a603180e1b1b40", owner.text("source_candidate_sha256"))
        assertEquals("244980d6a69a33c9af7031416047a52e61c1365814ec7a14f4a329fdfd817198", owner.text("scheduled_wire_fixture_sha256"))
        val sample = findCase(owner, "foreground-steps-journal-filename")
        val settings = frozenSettings(sample)
        assertEquals("journal-{date}", settings.filenameFormat)
        assertNull(settings.executionEnginePin)
        assertTrue(settings.includeMetadata && settings.groupByCategory)
        val text = sample.text("artifact_plan_utf8")
        assertEquals("cd5160db68faeee40dd45c8daa2f56e12da77f447af312b3e1af1b42086ef17f", sha256(text.encodeToByteArray()))
        val plan = Json.parseToJsonElement(text).jsonObject
        val items = plan.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals("378", plan.text("total_byte_count"))
        assertEquals(listOf("118", "55", "125", "80"), items.map { it.text("byte_count") })
        assertEquals(listOf("health/journal-2026-03-15.md", "health/journal-2026-03-15-bases.md",
            "health/journal-2026-03-15.json", "health/journal-2026-03-15.csv"),
            items.map { it.text("relative_path") })
        verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true,
            verifyTransport = true, ownerTranscript = owner.getValue("owner_transcript").jsonArray,
            freshJournalFourFormats = true)
    }

    @Test fun qualifiedFreshAlternateJournalAllFourFormatsMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-journal-alternate-four-formats-host-frames-v1.json",
            19230, "5bad0fd0b1f10136a6189470572b07c134f9729ca387f43e8631669de301166a")
        assertEquals("healthmd.synthetic_foreground_journal_alternate_four_formats_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("4d5e20bc543c6ea9d7cfb2801df97d187f039ab80b02fa36b583dbd86553a734", corpus.text("combined_host_receipt_sha256"))
        assertEquals("49d5690d755be07bc51b29025ec1a02153e7032b543964f0524d30991a36e161", corpus.text("shadow_receipt_sha256"))
        assertEquals("82b3611b758e552806415be5383ec0c2888a864c9129c974dd4eb482cc23fbf8", corpus.text("native_witness_sha256"))
        val sample = corpus.getValue("cases").jsonArray.single().jsonObject
        assertEquals("2026-03-16/mask-15", sample.text("id"))
        assertEquals("51d7c37fb2c4daf6dfc4565ddc4c0b2e53d2061db8d835a28a0433a585e42a24",
            sha256(sample.text("capture_utf8").encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        assertEquals(HealthData(LocalDate.of(2026, 3, 16),
            activity = com.healthmd.domain.model.ActivityData(steps = 2345)), data)
        val settings = frozenSettings(sample)
        assertEquals("journal-{date}", settings.filenameFormat)
        assertEquals(listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV),
            settings.selectedExportFormats.toList())
        assertTrue(settings.includeMetadata && settings.groupByCategory)
        assertNull(settings.executionEnginePin)
        val text = sample.text("artifact_plan_utf8")
        val plan = Json.parseToJsonElement(text).jsonObject
        val rawRust = sample.text("standalone_rust_plan_utf8")
        assertEquals("a3c9a61bd1892614ffa0ecc88b784444c7f578a7580e2e3f0cf39aca7355aa87",
            sha256(rawRust.encodeToByteArray()))
        assertEquals(plan, Json.parseToJsonElement(rawRust).jsonObject)
        assertEquals("378", plan.text("total_byte_count"))
        val items = plan.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(listOf("118", "55", "125", "80"), items.map { it.text("byte_count") })
        assertEquals(listOf("health/journal-2026-03-16.md", "health/journal-2026-03-16-bases.md",
            "health/journal-2026-03-16.json", "health/journal-2026-03-16.csv"),
            items.map { it.text("relative_path") })
        val frames = sample.getValue("frames").jsonArray.map { it.jsonArray }
        assertEquals(25, frames.size)
        verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true,
            verifyTransport = true, subsetTranscript = frames, freshJournalFourFormats = true)
    }

    @Test fun qualifiedBuildObservesFreshGroupedDetailThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-foreground-grouped-detail-host-frames-v1.json",
            110932, "df99f75de089153dcf64f84e272a3142e6e763a450f3dfde5b1ceef72fd22465")
        assertEquals("healthmd.synthetic_foreground_grouped_detail_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("31221bbf92af72a7a97a9bf8139d66cabaf3201f", corpus.text("source_checkpoint"))
        assertEquals("a7af6e5fd367776f99ae7d3e3b579babbc7c3fb60d9c97a1cb9c7ffe34f7966a", corpus.text("canonical_sha256"))
        assertEquals("d0eb709926eb835fa801caf27ef87fe2aa3d79c166b458ee620dba4d8245dac3", corpus.text("marked_owner_sha256"))
        assertEquals("9256d4b9a9b149003ab24ceeddb4413641b73b2688de222d74ab675c13aece94", corpus.text("unmarked_owner_sha256"))
        val sample = findCase(corpus, "full-day-granular")
        assertEquals("758afa588a91266c4f1730c07126483c5aef99aba16ae408c8ce436ee4e63684",
            sha256(sample.text("capture_utf8").encodeToByteArray()))
        val settings = frozenSettings(sample)
        assertTrue(settings.includeMetadata && settings.groupByCategory && settings.includeGranularData)
        assertEquals(ExportTarget.DEVICE_FOLDER, settings.exportTarget)
        assertNull(settings.executionEnginePin)
        assertFalse(settings.executionEngineAuthorityIsFrozen)
        val planText = sample.text("artifact_plan_utf8")
        assertEquals("e14da22ed10eda51ea03471d0651c43117f0e158658d987d8d7ed925c52022d5", sha256(planText.encodeToByteArray()))
        val plan = Json.parseToJsonElement(planText).jsonObject
        val items = plan.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals("12292", plan.text("total_byte_count"))
        assertEquals(listOf("2739", "1022", "5176", "3355"), items.map { it.text("byte_count") })
        assertEquals(listOf("health/2026-03-15.md", "health/2026-03-15-bases.md",
            "health/2026-03-15.json", "health/2026-03-15.csv"), items.map { it.text("relative_path") })
        verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true, verifyTransport = true)
    }

    @Test fun qualifiedBuildObservesAllForegroundFormatSubsetsThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val traces = readCorpus(context, "android-frozen-foreground-format-subsets-host-frames-v1.json",
            80798, "86c3c686e6af19559e3cd7a20606b2cafc8b0f16c0ec89afb8ec87b8346cacf7")
        assertEquals("healthmd.synthetic_foreground_format_subset_frames", traces.text("schema"))
        assertEquals("1", traces.text("schema_version"))
        assertEquals("a79cf3a44e7169a969c5292c8171520f9ec62d43", traces.text("source_checkpoint"))
        assertEquals("cba7c1f10239c98a4abe932724908e11751299d735cf8c825ea3344b99ea7dd4",
            traces.text("stable_trace_receipt_sha256"))
        assertEquals("9ee384b8c8d9b49cb3ceebdbd868b284335e89feaa5b4a2de19b9ccf7559aaa8",
            traces.text("unmarked_owner_sha256"))
        val oracle = readCorpus(context, "android-frozen-foreground-format-subsets-v1.json", 23923,
            "5f4ecf42f2b829ef7997eb5732bf169fd263721cb03b673861cd24609c0a4af3")
        assertEquals("healthmd.migration.android-v4-foreground-format-subsets", oracle.text("schema"))
        assertEquals("1", oracle.text("schema_version"))
        assertEquals("5f4ecf42f2b829ef7997eb5732bf169fd263721cb03b673861cd24609c0a4af3",
            traces.text("canonical_sha256"))
        val donorSha = "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92"
        assertEquals(donorSha, traces.text("donor_sha256"))
        assertEquals(donorSha, oracle.text("donor_fixture_sha256"))
        assertEquals("steps-body-bmi", oracle.text("donor_id"))
        val donor = findCase(readCorpus(context, "android-frozen-native-capture-v1.json", 40022, donorSha),
            oracle.text("donor_id"))
        val capture = donor.text("capture_utf8")
        assertEquals("ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103", sha256(capture.encodeToByteArray()))
        val cases = traces.getValue("cases").jsonArray.map { it.jsonObject }
        val plans = oracle.getValue("cases").jsonArray.map { it.jsonObject }
        val table = traces.getValue("frames").jsonArray.map { it.jsonArray }
        assertEquals(93, table.size)
        assertEquals((1..15).toList(), cases.map { it.text("mask").toInt() })
        assertEquals((1..15).toList(), plans.map { it.text("mask").toInt() })
        assertEquals(listOf(19, 19, 21, 19, 21, 21, 23, 19, 21, 21, 23, 21, 23, 23, 25),
            cases.map { it.getValue("frame_indices").jsonArray.size })

        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        val wires = listOf("markdown", "obsidian_bases", "json", "csv")
        val suffixes = listOf(".md", "-bases.md", ".json", ".csv")
        for ((case, plan) in cases.zip(plans)) {
            val mask = case.text("mask").toInt()
            val bits = formats.indices.filter { (mask and (1 shl it)) != 0 }
            assertEquals(bits.map(wires::get), plan.getValue("formats").jsonArray.map { it.jsonPrimitive.content })
            val planText = plan.text("artifact_plan_utf8")
            val items = Json.parseToJsonElement(planText).jsonObject.getValue("items").jsonArray.map { it.jsonObject }
            val paths = bits.map { bit ->
                val suffix = if (bit == 1 && (mask and 1) == 0) ".md" else suffixes[bit]
                "health/2026-03-15$suffix"
            }
            assertEquals(paths, items.map { it.text("relative_path") })
            val sample = buildJsonObject {
                put("capture_utf8", capture)
                put("settings_utf8", case.text("settings_utf8"))
                put("artifact_plan_utf8", planText)
            }
            val settings = frozenSettings(sample)
            assertEquals(bits.map(formats::get), settings.selectedExportFormats.sortedBy(ExportFormat::ordinal))
            assertTrue(settings.includeMetadata && settings.groupByCategory && !settings.includeGranularData)
            assertNull(settings.executionEnginePin)
            assertFalse(settings.executionEngineAuthorityIsFrozen)
            val frames = case.getValue("frame_indices").jsonArray.map { table[it.jsonPrimitive.int] }
            verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true, verifyTransport = true,
                expectedArtifactCount = bits.size, subsetTranscript = frames, verifyUnmarked = mask == 2)
        }
    }

    @Test fun qualifiedBuildObservesFreshRichAliasesThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-foreground-rich-aliases-host-frames-v1.json",
            76459, "27d955c93dd304c28af2137c199ea2523d5329c5e774363304fff692a51dd870")
        assertEquals("healthmd.synthetic_foreground_rich_alias_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("a2c594108c65821b4d9e4d310d85eb9317f31ea6", corpus.text("source_checkpoint"))
        assertEquals("57dc0037757bb4edb18f79069aad0fa5275e1cbb6b931a777b17d88999967d7b", corpus.text("stable_owner_receipt_sha256"))
        assertEquals("9eb66f60df9826c594ae2db2565abd920366a66c81226af9086b27f8501560d1",
            corpus.text("canonical_sha256"))
        val capture = corpus.text("capture_utf8")
        assertEquals("a480a0987d2cfdc6d22ed2f28a8faf6492f90aafe1acd1ead3200ca6712d9c7b",
            sha256(capture.encodeToByteArray()))

        val rows = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("fidelity-default", "fidelity-android-aliases"), rows.map { it.text("id") })
        val lengths = listOf(listOf("490", "97", "2853", "378"), listOf("531", "97", "3368", "422"))
        val totalLengths = listOf("3818", "4418")
        val planHashes = listOf("299e38c2f43bbfa25642cd3fa22540d43dc65a982fd8d5262cd12169e70f5f51",
            "a3f79ba279f2aee1af34dd0560750099b7fb1d7d519701be7da49c52d5dc4eda")
        val paths = listOf("health/2026-03-15.md", "health/2026-03-15-bases.md",
            "health/2026-03-15.json", "health/2026-03-15.csv")
        for ((index, row) in rows.withIndex()) {
            val planText = row.text("artifact_plan_utf8")
            assertEquals(planHashes[index], sha256(planText.encodeToByteArray()))
            val plan = Json.parseToJsonElement(planText).jsonObject
            assertEquals(totalLengths[index], plan.text("total_byte_count"))
            val items = plan.getValue("items").jsonArray.map { it.jsonObject }
            assertEquals(lengths[index], items.map { it.text("byte_count") })
            assertEquals(paths, items.map { it.text("relative_path") })
            val sample = buildJsonObject {
                put("capture_utf8", capture)
                put("settings_utf8", row.text("settings_utf8"))
                put("artifact_plan_utf8", planText)
            }
            val settings = frozenSettings(sample)
            assertTrue(settings.includeMetadata && settings.groupByCategory && settings.includeGranularData)
            assertEquals(ExportTarget.DEVICE_FOLDER, settings.exportTarget)
            assertNull(settings.executionEnginePin)
            assertFalse(settings.executionEngineAuthorityIsFrozen)
            val aliases = index == 1
            assertEquals(aliases, settings.formatCustomization.includeLegacyAndroidAliases)
            assertEquals(aliases, settings.formatCustomization.includeAndroidNativeFields)
            val frames = row.getValue("frames").jsonArray.map { it.jsonArray }
            assertEquals(25, frames.size)
            verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true, verifyTransport = true,
                subsetTranscript = frames, verifyUnmarked = true)
        }
    }

    @Test fun qualifiedBuildObservesFreshUnlabeledHistoricalCapture() = runBlocking {
        val context = isolatedContext()
        val original = readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
        verifyQualifiedCapture(context, findCase(original, "steps-only"), jsonOnly = false, freshCapture = true)
    }

    @Test fun qualifiedBuildObservesFreshLosAngelesUntimedOwnerDay() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-nonautc-local-native-capture-v1.json", 18957,
            "11190b0c18dde231e9b57eb1f2c032c6a906588ec62cdcd3b993650e1b338381")
        val sample = findCase(corpus, "native-local-timezone-los-angeles")
        val nativeContext = Json.decodeFromString(AndroidCaptureContext.serializer(), sample.text("capture_context_utf8"))
        assertEquals("America/Los_Angeles", sample.text("calendar_time_zone"))
        assertEquals(ZoneId.of("America/Los_Angeles"), nativeContext.zoneId)
        assertEquals(SleepDayAttribution.NIGHT_BEGINS, nativeContext.sleepDayAttribution)
        assertEquals(AndroidExportProfile.android_frozen_v4.publicProfileId, nativeContext.exportProfileID)
        val date = java.time.LocalDate.of(2026, 3, 8)
        assertEquals(HealthData(date, activity = com.healthmd.domain.model.ActivityData(steps = 1234)),
            Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8")))
        verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true,
            captureZone = nativeContext.zoneId, verifyTransport = true)
    }

    @Test fun qualifiedBuildObservesFreshPersistedWorkoutOwnerDay() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-persisted-workout-owner-host-frames-v1.json", 16552,
            "e9c556d875485ae7a3b59f70aae562525599bfea2c4febd03f21588e313a2ded")
        val sample = findCase(corpus, "historical-stored-provider-workout")
        assertEquals("UTC", sample.text("calendar_time_zone"))
        assertEquals("NIGHT_BEGINS", sample.text("sleep_day_attribution"))
        val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        val source = Json.parseToJsonElement(sample.text("platform_read_provenance_utf8")).jsonObject
        val workout = data.workouts.single()
        val identity = requireNotNull(workout.identity)
        assertEquals(WorkoutType.RUNNING, workout.workoutType)
        assertEquals(source.text("source_start"), workout.exactStartTime?.instant().toString())
        assertEquals(source.text("source_end"), workout.exactEndTime?.instant().toString())
        assertEquals(source.text("source_start_offset"), workout.exactStartTime?.offset)
        assertEquals(source.text("source_end_offset"), workout.exactEndTime?.offset)
        assertEquals(source.text("store_id"), workout.id)
        assertEquals(workout.id, identity.nativeId)
        assertEquals(source.text("origin"), identity.origin)
        assertEquals(source.text("last_modified"), identity.lastModified?.instant().toString())
        assertEquals(source.text("client_record_id"), identity.clientRecordId)
        assertEquals(source.text("client_record_version").toLong(), identity.clientRecordVersion)
        assertFalse(identity.isSynthetic)
        assertNull(identity.syntheticId)
        assertEquals(WorkoutRouteAccess.NO_DATA, workout.routeAccess)
        assertTrue(workout.route.isEmpty())
        assertNull(workout.distance)
        assertNull(workout.calories)
        verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true, verifyTransport = true)
    }

    @Test fun qualifiedBuildObservesFreshMixedBodyOwnerDay() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
        val sample = findCase(corpus, "steps-body-bmi")
        val model = sample.text("capture_utf8")
        assertEquals("ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            sha256(model.encodeToByteArray()))
        assertEquals("8886f0e5a0a6d7e53107e88fbcf85445d8985fc530bf212ecc508fb3dd176f99",
            sha256(sample.text("artifact_plan_utf8").encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), model)
        assertEquals("2026-03-15", data.date.toString())
        assertEquals(1234, data.activity.steps)
        assertEquals(81.0.toRawBits(), requireNotNull(data.body.weight).toRawBits())
        assertEquals(1.8.toRawBits(), requireNotNull(data.body.height).toRawBits())
        assertEquals(25.0.toRawBits(), requireNotNull(data.body.bmi).toRawBits())
        verifyQualifiedCapture(context, sample, jsonOnly = false, freshCapture = true, verifyTransport = true)
    }

    @Test fun qualifiedBuildObservesFreshDirectAppendThroughPackagedHermes() = runBlocking {
        verifyDirectLocalWrite(DirectLocalShadowWriteMode.APPEND,
            "android-frozen-direct-append-native-capture-v1.json", 48433, "e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f")
    }

    @Test fun qualifiedBuildObservesFreshDirectUpdateThroughPackagedHermes() = runBlocking {
        verifyDirectLocalWrite(DirectLocalShadowWriteMode.DIRECT_UPDATE,
            "android-frozen-direct-update-native-capture-v1.json", 48613, "c6cf17252a5e92df301e11c1ccbda251b7c73c321630e08b3a4c9fa44faf9588")
    }

    @Test fun qualifiedBuildObservesFreshDirectOverwriteThroughPackagedHermes() = runBlocking {
        verifyDirectLocalWrite(DirectLocalShadowWriteMode.OVERWRITE, "android-frozen-native-capture-v1.json",
            40022, "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
    }

    @Test fun qualifiedBuildObservesFreshDirectMixedBodyAppendThroughPackagedHermes() = runBlocking {
        verifyDirectLocalWrite(DirectLocalShadowWriteMode.APPEND, "android-frozen-direct-append-native-capture-v1.json",
            48433, "e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f",
            captureCase = "steps-body-bmi", expectedBytes = 713uL)
    }

    @Test fun qualifiedBuildObservesFreshDirectMixedBodyUpdateThroughPackagedHermes() = runBlocking {
        verifyDirectLocalWrite(DirectLocalShadowWriteMode.DIRECT_UPDATE, "android-frozen-direct-update-native-capture-v1.json",
            48613, "c6cf17252a5e92df301e11c1ccbda251b7c73c321630e08b3a4c9fa44faf9588",
            captureCase = "steps-body-bmi", expectedBytes = 713uL)
    }

    @Test fun qualifiedBuildObservesFreshDirectMixedBodyOverwriteThroughPackagedHermes() = runBlocking {
        verifyDirectLocalWrite(DirectLocalShadowWriteMode.OVERWRITE, "android-frozen-native-capture-v1.json",
            40022, "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92",
            captureCase = "steps-body-bmi", expectedBytes = 713uL)
    }

    @Test fun qualifiedBuildObservesFreshDirectIsoWeekOverwriteThroughPackagedHermes() = runBlocking {
        verifyDirectLocalWrite(DirectLocalShadowWriteMode.OVERWRITE, "android-frozen-iso-week-native-capture-v1.json",
            9268, "41b3a3263a0bf2a747cd35d4c3011a9159cb940b3138b293cf9d8d836831c67d",
            captureCase = "steps-iso-week", expectedBytes = 378uL)
    }

    private suspend fun verifyDirectLocalWrite(
        mode: DirectLocalShadowWriteMode,
        fixtureName: String,
        fixtureSize: Int,
        fixtureSha: String,
        captureCase: String = "steps-only",
        expectedBytes: ULong = 378uL,
    ) {
        val context = isolatedContext()
        val corpus = readCorpus(context, fixtureName, fixtureSize, fixtureSha)
        val sample = findCase(corpus, captureCase)
        val captured = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        val settings = Json.decodeFromString(ExportSettings.serializer(), sample.text("settings_utf8"))
            .copy(writeMode = mode.settingsWriteMode)
        val nativeContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val capturedSettings = settings.copy(executionEngineAuthorityIsFrozen = true,
            executionSleepCaptureContext = nativeContext, executionSleepCaptureAuthorityIsFrozen = true)
        val rendererPin = if (mode == DirectLocalShadowWriteMode.OVERWRITE) {
            requireNotNull(ExportEnginePinPlanner().forDirectGeneratedFiles(capturedSettings, nativeContext.zoneId))
        } else {
            null
        }
        val frozen = capturedSettings.copy(executionEnginePin = rendererPin)
        val expected = Json.parseToJsonElement(sample.text("artifact_plan_utf8")).jsonObject
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        val request = FrozenDailyAggregateExportRequest.capture(captured, frozen,
            AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids)
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter()).plan(request)
        val comparisonRequest = if (rendererPin != null) {
            assertEquals(ExportEngineMode.shadow, rendererPin.engine)
            assertEquals(rendererPin, request.suppliedPin)
            val wrongPin = rendererPin.copy(engine = ExportEngineMode.rust)
            QualifiedDirectLocalWriteTypeScriptShadow.withFreshPreparation(
                true, listOf(captured.date), settings, nativeContext, wrongPin,
            ) {
                assertFalse(QualifiedDirectLocalWriteTypeScriptShadow.admitsCurrentOwner(captured, frozen))
            }
            FrozenDailyAggregateExportRequest.capture(captured, capturedSettings,
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids)
        } else {
            request
        }
        val incumbent = native.items.zip(request.formats).map { (item, format) ->
            val protocolFormat = ArtifactFormat.valueOf(format.name)
            DirectLocalWriteShadowArtifact(item.relativePath, protocolFormat, mode.protocolMode(protocolFormat), item.content)
        }
        assertEquals(expectedBytes, native.totalByteCount)
        assertNull(request.captureContext?.exportProfileID)
        val nativePaths = incumbent.map { it.format to it.relativePath }
        assertFalse(QualifiedDirectLocalWriteTypeScriptShadow.admitsNativePaths(captured.date, nativePaths))
        assertFalse(QualifiedDirectLocalWriteTypeScriptShadow.admitsCurrentOwner(captured, frozen))
        QualifiedDirectLocalWriteTypeScriptShadow.withFreshPreparation(
            false, listOf(captured.date), settings, nativeContext, null,
        ) {
            assertFalse(QualifiedDirectLocalWriteTypeScriptShadow.admitsCurrentOwner(captured, frozen))
        }

        val isoWeek = settings.folderStructure == ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE
        val nestedMixed = if (isoWeek) {
            val literalSettings = settings.copy(folderStructure = "2026/Week 11")
            assertEquals(settings.aggregateSubfolderPath(captured.date), literalSettings.aggregateSubfolderPath(captured.date))
            QualifiedDirectLocalWriteTypeScriptShadow.withFreshPreparation(
                true, listOf(captured.date), literalSettings, nativeContext, rendererPin,
            ) {
                assertFalse(QualifiedDirectLocalWriteTypeScriptShadow.admitsCurrentOwner(captured, frozen.copy(
                    folderStructure = literalSettings.folderStructure)))
            }
            val mixedFixture = readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
                "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
            Json.decodeFromString(HealthData.serializer(), findCase(mixedFixture, "steps-body-bmi").text("capture_utf8"))
                .also { assertEquals(captured.date, it.date) }
        } else {
            null
        }

        val core = HealthMdCoreService()
        val realHost = nativeTypeScriptDailyShadowHostFactory(context)
        val transports = mutableListOf<ObservedHermesTransport>()
        val comparisons = mutableListOf<TypeScriptDailyShadowEvidence>()
        val results = mutableListOf<ExportArtifactPlan>()
        var registryReads = 0
        val planner = NativeTypeScriptDailyShadowPlanner(
            registryProvider = { supplied ->
                registryReads++
                core.getMetricRegistry(supplied.profile.coreProfile, supplied.profile.contractVersions.registry)
            },
            hostFactory = { ObservedHermesTransport(realHost.create()).also(transports::add) },
        )
        val config = requireNotNull(QualifiedDirectLocalWriteTypeScriptShadow.configuration(
            enabled = true,
            ids = DailyAggregateExportIdSource { ids },
            candidate = { DailyAggregateTypeScriptCandidatePlanner { supplied ->
                assertSame(captured, supplied.data)
                assertEquals(nativeContext.copy(exportProfileID = "android-frozen-v4"), supplied.captureContext)
                assertNull(supplied.suppliedPin)
                when (mode) {
                    DirectLocalShadowWriteMode.OVERWRITE -> planner.plan(supplied)
                    DirectLocalShadowWriteMode.APPEND -> planner.planAppend(supplied)
                    DirectLocalShadowWriteMode.DIRECT_UPDATE -> planner.planDirectUpdate(supplied)
                }.also(results::add)
            } },
            evidence = TypeScriptDailyShadowEvidenceSink(comparisons::add),
            mode = mode,
        ))
        QualifiedDirectLocalWriteTypeScriptShadow.withFreshPreparation(
            true, listOf(captured.date), settings, nativeContext, rendererPin,
        ) {
            assertTrue("The packaged debug build contains its actual Direct owner gate",
                QualifiedDirectLocalWriteTypeScriptShadow.admitsCurrentOwner(captured, frozen))
            assertTrue(QualifiedDirectLocalWriteTypeScriptShadow.admitsNativePaths(captured.date, nativePaths))
            if (nestedMixed != null) {
                assertFalse(QualifiedDirectLocalWriteTypeScriptShadow.admitsCurrentOwner(nestedMixed, frozen))
                val flatPaths = nativePaths.map { (format, path) -> format to "health/${path.substringAfterLast('/')}" }
                assertFalse(QualifiedDirectLocalWriteTypeScriptShadow.admitsNativePaths(captured.date, flatPaths))
            }
            config.observer.observe(comparisonRequest.forFreshForegroundShadow(), incumbent)
        }
        assertFalse(QualifiedDirectLocalWriteTypeScriptShadow.admitsCurrentOwner(captured, frozen))
        assertNull(nativeContext.exportProfileID)
        assertEquals(rendererPin, frozen.executionEnginePin)
        assertEquals(rendererPin, request.suppliedPin)
        assertEquals(1, registryReads)
        assertPlan(expected, results.single())
        assertTrue((comparisons.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        transports.single().assertExact(sample)
    }

    @Test fun isolatedFolderPreviewCandidateUsesPackagedHermesOnlyWithinPreviewScope() = runBlocking {
        val context = isolatedContext()
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-step-format-family-host-frames-v1.json",
            838178, "0c050af6d221df66209b1f4a836e69f394789cdc0c234e5e27d07345c1030171")
        val sample = findCase(corpus, "2026-03-15/mask-05")
        val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        val date = java.time.LocalDate.of(2026, 3, 15)
        assertEquals(HealthData(date, activity = com.healthmd.domain.model.ActivityData(steps = 1234)), data)
        val saved = Json.decodeFromString(ExportSettings.serializer(), sample.text("initial_settings_utf8"))
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
        assertEquals(ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet()), saved)
        assertEquals(formats, saved.exportFormats.toList())
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val expected = Json.parseToJsonElement(sample.text("standalone_rust_plan_utf8")).jsonObject
        assertEquals(expected, Json.parseToJsonElement(sample.text("native_plan_utf8")))
        val items = expected.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(listOf("health/$date.md", "health/$date.json"), items.map { it.text("relative_path") })
        assertEquals(listOf(118, 125), items.map { it.getValue("byte_count").jsonPrimitive.int })
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        val frames = appendOwnedHandleTemplates(sample.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
        assertEquals(21, frames.size)
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val core = HealthMdCoreService()
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val hosts = mutableListOf<SubsetFrameWitness>()
        var candidateCalls = 0
        var registryReads = 0
        var issuedIds = 0
        val renderer = NativeTypeScriptDailyShadowPlanner(
            registryProvider = {
                registryReads++
                core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
            },
            hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(hosts::add) },
        )
        val candidate = FolderPreviewPlanCandidate(renderer = DailyAggregateTypeScriptCandidatePlanner { request ->
            candidateCalls++
            assertSame(data, request.data)
            assertEquals(ids, request.ids)
            assertEquals(formats, request.formats)
            assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), request.captureContext)
            assertNull(request.suppliedPin)
            renderer.plan(request)
        }, ids = {
            issuedIds++
            ids
        })
        assertNull(candidate.select(data, settings))
        QualifiedForegroundTypeScriptShadow.withStepPreviewDay(date.minusDays(1)) {
            assertNull(candidate.select(data, settings))
        }
        assertEquals(0, issuedIds)
        assertEquals(0, candidateCalls)
        assertEquals(0, registryReads)
        assertTrue(hosts.isEmpty())
        val selected = QualifiedForegroundTypeScriptShadow.withStepPreviewDay(date) {
            checkNotNull(candidate.select(data, settings))
        }
        assertEquals(1, issuedIds)
        assertEquals(1, candidateCalls)
        assertEquals(1, registryReads)
        assertEquals(formats, selected.formats)
        assertPlan(expected, selected.plan, artifactCount = 2)
        hosts.single().assertComplete()
    }

    @Test fun qualifiedFreshStepFormatFamilyMatchesAllFortyFiveNativePlansThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val input = context.assets.open("android-frozen-foreground-step-format-family-host-frames-v1.json").use { stream ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                val count = stream.read(buffer)
                if (count < 0) break
                check(output.size() + count <= 838178)
                output.write(buffer, 0, count)
            }
            output.toByteArray()
        }
        assertEquals(838178, input.size)
        assertEquals("0c050af6d221df66209b1f4a836e69f394789cdc0c234e5e27d07345c1030171", sha256(input))
        val corpus = Json.parseToJsonElement(input.decodeToString(throwOnInvalidSequence = true)).jsonObject
        assertEquals("healthmd.synthetic_foreground_step_format_family_host_frames", corpus.text("schema"))
        assertEquals("e8e66ff5b169841183f5d78b11f9b90fa2d52c767250e79012dd96b897006d44", corpus.text("owner_receipt_sha256"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("67e94066c677885bff03cc634b0591b3a20f40bd", provenance.text("actual_source_base"))
        assertEquals("d2d04194e48f9ea311a998b19a35faf5fd31460a", provenance.text("integrated_checkpoint"))
        assertEquals("64752f3a77d05e8d80784627a3a28e02a7d9c41fa8072f0a5ebb15d29646995e", provenance.text("integration_receipt_sha256"))
        assertEquals(45, corpus.getValue("case_count").jsonPrimitive.int)
        assertEquals(96, corpus.getValue("artifact_count").jsonPrimitive.int)
        assertEquals(957, corpus.getValue("exchange_count").jsonPrimitive.int)
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(45, cases.size)
        verifyFreshStepFormatFamily(context, cases)
    }

    @Test fun qualifiedFreshMetadataDisabledStepFormatFamilyMatchesThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val fixture = readPinnedCorpus(context, "android-frozen-foreground-step-metadata-off-masks-host-frames-v1.json", 605799, "4e850f3f2573894475128cb491f18435a745aaa7ac4da17b21ba564a326e385a")
        assertEquals("healthmd.synthetic_foreground_step_metadata_off_masks_host_frames", fixture.text("schema"))
        assertEquals("1", fixture.text("schema_version"))
        assertEquals("d8b56065d68a77ddb41ad27d3fba5dd5621f2aa5", fixture.text("source_checkpoint"))
        assertEquals("5589b008ba8f5103bdeda2b5214648ef458bcd37d2ecab352d6bfe5710443f0e", fixture.text("formal_receipt_sha256"))
        assertEquals("823bdd7d64f8f4dbc39e2857a4ce13cb0a1477874c567b7527a2d8b33de46951",
            fixture.text("shadow_receipt_sha256"))
        val donor = readPinnedCorpus(context, "android-frozen-foreground-step-format-family-host-frames-v1.json",
            838178, fixture.text("reused_corpus_sha256"))
        assertEquals("0c050af6d221df66209b1f4a836e69f394789cdc0c234e5e27d07345c1030171",
            fixture.text("reused_corpus_sha256"))
        val cases = donor.getValue("cases").jsonArray.map { it.jsonObject }
        val metadataOff = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(cases.map { it.text("id") }, metadataOff.map { it.text("id") })
        verifyFreshStepFormatFamily(context, cases, metadataOff)
    }

    @Test fun qualifiedSavedIsoWeekStepFormatFamilyMatchesThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val fixture = readPinnedCorpus(context, "android-frozen-foreground-step-iso-week-masks-host-frames-v1.json", 203602, "9c292f66df1e9c27b5e0ae11a00bef1674993a1a3a6e3ee978eee27483b03483")
        assertEquals("healthmd.synthetic_foreground_step_iso_week_masks_host_frames", fixture.text("schema"))
        assertEquals("1", fixture.text("schema_version"))
        assertEquals("77c67a136f64df565213cd914c58237bd650e2a1", fixture.text("source_checkpoint"))
        assertEquals("fbc86123f42c1db4b2079d71b8c04d5584a541b17d83b2e4a1401e7ff4ed2224", fixture.text("formal_receipt_sha256"))
        assertEquals("227d212a5d44aed1f9e3e730b3f2a018d46c7a52e50e55531e5db81b50e6c25f",
            fixture.text("shadow_receipt_sha256"))
        val donor = readPinnedCorpus(context, "android-frozen-foreground-step-format-family-host-frames-v1.json",
            838178, "0c050af6d221df66209b1f4a836e69f394789cdc0c234e5e27d07345c1030171")
        val anchor = readPinnedCorpus(context, "android-frozen-iso-week-native-capture-v1.json",
            9268, "41b3a3263a0bf2a747cd35d4c3011a9159cb940b3138b293cf9d8d836831c67d")
            .getValue("cases").jsonArray.single().jsonObject
        assertEquals("steps-iso-week", anchor.text("id"))
        val cases = donor.getValue("cases").jsonArray.map { it.jsonObject }
            .filter { it.text("id").startsWith("2026-03-15/") }
        assertEquals((1..15).toList(), cases.map { it.getValue("mask").jsonPrimitive.int })
        assertTrue(cases.all { it.text("capture_utf8") == anchor.text("capture_utf8") })
        val observed = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(cases.map { it.text("id") }, observed.map { it.text("id") })
        assertEquals(Json.parseToJsonElement(anchor.text("artifact_plan_utf8")),
            Json.parseToJsonElement(observed.last().text("native_plan_utf8")))
        verifyFreshStepFormatFamily(context, cases, observed, isoWeek = true)
    }

    @Test fun qualifiedSavedIsoWeekRolloverSingleDaysMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val fixture = readPinnedCorpus(context, "android-frozen-foreground-step-iso-week-rollover-host-frames-v1.json", 53980, "bbb6981963dc2a396a5861c06d64714ecc03a19fc142f148d38baf9ef69233e9")
        assertEquals("healthmd.synthetic_foreground_step_iso_week_rollover_host_frames", fixture.text("schema"))
        assertEquals("1", fixture.text("schema_version"))
        assertEquals("9ded2b664aeb48ea9af199497cb1e612ec0e3c81", fixture.text("source_checkpoint"))
        assertEquals("0497adf859b7c3e02b610b537650f354de3356f05f27246c17d8c3bbd59f368a",
            fixture.text("formal_receipt_sha256"))
        assertEquals("0a95155326fec28facb767efd8e89d3de12b31b8262b81282b1839dd7eb262ae",
            fixture.text("shadow_receipt_sha256"))
        val cases = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("2026-12-31/mask-02", "2026-12-31/mask-05", "2027-01-01/mask-02", "2027-01-01/mask-05"),
            cases.map { it.text("id") })
        assertEquals(listOf(2, 5, 2, 5), cases.map { it.getValue("mask").jsonPrimitive.int })
        for (sample in cases) {
            val date = LocalDate.parse(sample.text("id").substringBefore('/'))
            val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
            assertEquals(HealthData(date, activity = com.healthmd.domain.model.ActivityData(steps = 1234)), data)
        }
        verifyFreshStepFormatFamily(context, cases, cases, isoWeek = true, isoWeekRollover = true)
    }

    @Test fun qualifiedSavedYearMonthStepFormatFamilyMatchesThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val fixture = readPinnedCorpus(context, "android-frozen-foreground-step-year-month-host-frames-v1.json", 26955, "4deb18288a81c484a357755d4c8534c3415a61c4d265a2282432e394ffcc6f14")
        assertEquals("healthmd.synthetic_foreground_step_year_month_host_frames", fixture.text("schema"))
        assertEquals("1", fixture.text("schema_version"))
        assertEquals("30b560cb73fa2b7afe40f05552c6fa58cb7af254", fixture.text("source_checkpoint"))
        assertEquals("8c191c1c78b999f5534214efd7ecea422da0676d21390f041d45c53bb5d98de1", fixture.text("formal_receipt_sha256"))
        assertEquals("8dcc05066457d888897b3de151a274bc32c54578ddf1380461bde04aacb6401e", fixture.text("shadow_receipt_sha256"))
        val cases = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("2026-03-15/mask-02", "2026-03-15/mask-05"), cases.map { it.text("id") })
        assertEquals(listOf(2, 5), cases.map { it.getValue("mask").jsonPrimitive.int })
        for (case in cases) {
            val data = Json.decodeFromString(HealthData.serializer(), case.text("capture_utf8"))
            val settings = Json.decodeFromString(ExportSettings.serializer(), case.text("initial_settings_utf8"))
            assertEquals(HealthData(LocalDate.of(2026, 3, 15),
                activity = com.healthmd.domain.model.ActivityData(steps = 1234)), data)
            assertEquals(com.healthmd.domain.model.FolderOrganization.BY_YEAR_MONTH, settings.folderOrganization)
            assertEquals("", settings.folderStructure)
        }
        verifyFreshStepFormatFamily(context, cases, cases, savedFolder = FolderOrganization.BY_YEAR_MONTH)
    }

    @Test fun qualifiedSavedYearAndMonthStepFormatFamiliesMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val fixture = readPinnedCorpus(context, "android-frozen-foreground-step-year-and-month-host-frames-v1.json", 53464, "ae7ba7cbe0cd01c5f0e465fb62e72162aaaa38288dcc4e9e71457ad9d3420068")
        assertEquals("healthmd.synthetic_foreground_step_year_and_month_host_frames", fixture.text("schema"))
        assertEquals("1", fixture.text("schema_version"))
        assertEquals("6d874f0f75e3e7c887b0c265f4cf320a2bf22d3d", fixture.text("source_checkpoint"))
        assertEquals("42f994f108c227829fda08d33b9ef114bad95394f370117574342b61ef0e6f3c", fixture.text("formal_receipt_sha256"))
        assertEquals("c736c1843e89b2d2abd783bff9735bb12d78ef2ec8fadbd7524a178ca070d869", fixture.text("shadow_receipt_sha256"))
        val scopes = fixture.getValue("scopes").jsonArray.map { it.jsonObject }
        val folders = listOf(FolderOrganization.BY_YEAR, FolderOrganization.BY_MONTH)
        assertEquals(folders.map { it.name }, scopes.map { it.text("saved_folder") })
        for ((folder, group) in folders.zip(scopes)) {
            val cases = group.getValue("cases").jsonArray.map { it.jsonObject }
            assertEquals(listOf("2026-03-15/mask-02", "2026-03-15/mask-05"), cases.map { it.text("id") })
            assertEquals(listOf(2, 5), cases.map { it.getValue("mask").jsonPrimitive.int })
            for (sample in cases) {
                val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
                val settings = Json.decodeFromString(ExportSettings.serializer(), sample.text("initial_settings_utf8"))
                assertEquals(HealthData(LocalDate.of(2026, 3, 15),
                    activity = com.healthmd.domain.model.ActivityData(steps = 1234)), data)
                assertEquals(folder, settings.folderOrganization)
                assertEquals("", settings.folderStructure)
            }
            verifyFreshStepFormatFamily(context, cases, cases, savedFolder = folder)
        }
    }

    @Test fun qualifiedSavedYearMonthAllFourStepFormatsMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val fixture = readPinnedCorpus(context,
            "android-frozen-foreground-step-year-month-four-formats-host-frames-v1.json",
            16736, "f37f8384887c8bfd89fa18cf7f8ecb06b4889ec41151d693c8ac9c5c8984f090")
        assertEquals("healthmd.synthetic_foreground_step_year_month_four_formats_host_frames", fixture.text("schema"))
        assertEquals("1", fixture.text("schema_version"))
        assertEquals("a5c3c165c3daa63bdecc6f6e0f3e0fa89360d416", fixture.text("source_checkpoint"))
        assertEquals("39da71c37e9eafd0214d748ade5183672dcf742912ebe0f72325e4db4cbc5c9f", fixture.text("combined_host_receipt_sha256"))
        assertEquals("039b551cc8b9f9d84f0bf16adb41324e398523a2fd67470c1a639c886e5ed9a5", fixture.text("shadow_receipt_sha256"))
        assertEquals("86195e7bd3f0b3afe078a7843dea413e79e0a65e3e37261ff2c228637cb6cff2", fixture.text("native_receipt_sha256"))
        val sample = fixture.getValue("cases").jsonArray.single().jsonObject
        assertEquals("2026-03-15/mask-15", sample.text("id"))
        assertEquals(15, sample.getValue("mask").jsonPrimitive.int)
        val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        val settings = Json.decodeFromString(ExportSettings.serializer(), sample.text("initial_settings_utf8"))
        assertEquals(HealthData(LocalDate.of(2026, 3, 15),
            activity = com.healthmd.domain.model.ActivityData(steps = 1234)), data)
        assertEquals(FolderOrganization.BY_YEAR_MONTH, settings.folderOrganization)
        assertEquals("", settings.folderStructure)
        val cases = listOf(sample)
        verifyFreshStepFormatFamily(context, cases, cases,
            savedFolder = FolderOrganization.BY_YEAR_MONTH, savedYearMonthAllFormats = true)
    }

    private suspend fun verifyFreshStepFormatFamily(
        context: Context,
        cases: List<JsonObject>,
        observed: List<JsonObject>? = null,
        isoWeek: Boolean = false,
        isoWeekRollover: Boolean = false,
        savedFolder: FolderOrganization? = null,
        savedYearMonthAllFormats: Boolean = false,
    ) {
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        require(!isoWeekRollover || isoWeek)
        require(savedFolder == null || (!isoWeek && savedFolder != FolderOrganization.FLAT))
        require(!savedYearMonthAllFormats || (savedFolder == FolderOrganization.BY_YEAR_MONTH &&
            observed == cases && cases.single().getValue("mask").jsonPrimitive.int == 15))
        val expectedCount = when {
            savedYearMonthAllFormats -> 1
            savedFolder != null -> 2
            isoWeekRollover -> 4
            isoWeek -> 15
            else -> 45
        }
        val nestedDirectory = when {
            savedFolder == FolderOrganization.BY_YEAR -> "health/2026"
            savedFolder == FolderOrganization.BY_MONTH -> "health/03"
            savedFolder == FolderOrganization.BY_YEAR_MONTH -> "health/2026/03"
            isoWeekRollover -> "health/2026/Week 53"
            isoWeek -> "health/2026/Week 11"
            else -> "health"
        }
        val nested = isoWeek || savedFolder != null
        val lookalikeTemplate = when (savedFolder) {
            FolderOrganization.BY_YEAR -> "{year}"
            FolderOrganization.BY_MONTH -> "{month}"
            FolderOrganization.BY_YEAR_MONTH -> "{year}/{month}"
            else -> nestedDirectory.removePrefix("health/")
        }
        assertEquals(expectedCount, cases.size)
        val core = HealthMdCoreService()
        val nativeBuilder = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rustBuilder = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        var totalHosts = 0
        var totalFrames = 0
        var totalArtifacts = 0
        val seen = mutableSetOf<String>()
        for ((index, row) in cases.withIndex()) {
            val observedCase = observed?.get(index)
            assertTrue(seen.add(row.text("id")))
            val data = Json.decodeFromString(HealthData.serializer(), row.text("capture_utf8"))
            val mask = row.getValue("mask").jsonPrimitive.int
            assertTrue(mask in 1..15)
            val donor = Json.decodeFromString(ExportSettings.serializer(), row.text("initial_settings_utf8"))
            assertTrue(donor.includeMetadata)
            val initial = when {
                savedFolder != null -> donor
                isoWeek -> donor.copy(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE)
                observedCase != null -> donor.copy(includeMetadata = false)
                else -> donor
            }
            assertNull(initial.executionSleepCaptureContext)
            assertFalse(initial.executionSleepCaptureAuthorityIsFrozen)
            val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
            val settings = initial.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val expected = Json.parseToJsonElement((observedCase ?: row).text("native_plan_utf8")).jsonObject
            if (observedCase == null) assertEquals(expected, Json.parseToJsonElement(row.text("standalone_rust_plan_utf8")))
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val request = FrozenDailyAggregateExportRequest.capture(data, settings,
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids)
            assertEquals(!nested, request.usesDefaultFlatStepFormats)
            assertEquals(isoWeek, request.usesDefaultIsoWeekStepFormats)
            assertEquals(savedFolder, request.defaultNestedStepFolder)
            assertEquals(savedFolder == FolderOrganization.BY_YEAR_MONTH, request.usesDefaultYearMonthStepFormats)
            assertEquals(initial.includeMetadata, request.includeMetadata)
            val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
                .filterIndexed { index, _ -> mask and (1 shl index) != 0 }
            assertEquals(formats, request.formats)
            if (observedCase != null && ExportFormat.OBSIDIAN_BASES in formats) {
                val mdSuffix = if (ExportFormat.MARKDOWN in formats) "-bases.md" else ".md"
                assertEquals("$nestedDirectory/${data.date}$mdSuffix", request.relativePath(ExportFormat.OBSIDIAN_BASES))
            }
            assertEquals(formats.first(), initial.exportFormat)
            assertEquals(formats, initial.exportFormats.toList())
            assertNull(request.captureContext?.exportProfileID)
            val native = nativeBuilder.plan(request)
            val rust = rustBuilder.plan(request).plan
            assertPlan(expected, native, artifactCount = formats.size)
            assertPlan(expected, rust, artifactCount = formats.size)
            assertTrue(ExportArtifactPlanComparator().compare(native, rust).matches)
            val frames = if (observedCase == null) {
                val raw = row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject }
                val semantic = row.text("semantic_result_utf8").encodeToByteArray()
                val semanticFrame = raw.single {
                    Json.parseToJsonElement(it.text("control_utf8")).jsonObject.text("op") == "readSemanticResult"
                }
                val read = Json.parseToJsonElement(semanticFrame.text("response_utf8")).jsonObject
                    .getValue("result").jsonObject
                assertArrayEquals(semantic, Base64.getDecoder().decode(read.text("chunkBase64")))
                appendOwnedHandleTemplates(raw)
            } else observedCase.getValue("frames").jsonArray.map { it.jsonArray }
            var candidates = 0
            var registryReads = 0
            var selected: ExportArtifactPlan? = null
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.observer(
                enabled = true,
                candidate = {
                    candidates++
                    val planner = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { supplied ->
                        assertEquals(!nested, supplied.usesDefaultFlatStepFormats)
                        assertEquals(isoWeek, supplied.usesDefaultIsoWeekStepFormats)
                        assertEquals(savedFolder, supplied.defaultNestedStepFolder)
                        assertEquals(savedFolder == FolderOrganization.BY_YEAR_MONTH, supplied.usesDefaultYearMonthStepFormats)
                        assertEquals(data, supplied.data)
                        assertEquals(clock.copy(exportProfileID = supplied.profile.publicProfileId), supplied.captureContext)
                        planner.plan(supplied).also { selected = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            // These candidates require the real fresh singleton mark and saved preset.
            if (mask == 2 || savedYearMonthAllFormats) {
                QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { observer.observe(request, native) }
                if (nested) {
                    QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date.minusDays(1), freshSingleDay = true) {
                        observer.observe(request, native)
                    }
                    val lookalike = FrozenDailyAggregateExportRequest.capture(data,
                        settings.copy(folderStructure = lookalikeTemplate), request.profile, request.mode, ids)
                    assertEquals(formats.map(request::relativePath), formats.map(lookalike::relativePath))
                    assertFalse(lookalike.usesDefaultIsoWeekStepFormats)
                    assertNull(lookalike.defaultNestedStepFolder)
                    QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                        observer.observe(lookalike, native)
                    }
                }
                if (savedFolder != null) {
                    val pin = ExportEnginePin.create(request.mode, request.profile, clock.zoneId.id, core.checkReadiness(),
                        core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry))
                    val pinned = FrozenDailyAggregateExportRequest.capture(data,
                        settings.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true),
                        request.profile, request.mode, ids)
                    assertEquals(pin, pinned.suppliedPin)
                    assertNull(pinned.defaultNestedStepFolder)
                    val pinnedNative = nativeBuilder.plan(pinned)
                    val pinnedRust = rustBuilder.plan(pinned)
                    assertEquals(pin, pinnedRust.pin)
                    assertPlan(expected, pinnedNative, artifactCount = formats.size)
                    assertPlan(expected, pinnedRust.plan, artifactCount = formats.size)
                    QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                        observer.observe(pinned, pinnedNative)
                    }
                }
                assertEquals(0, candidates); assertEquals(0, registryReads)
                assertTrue(transports.isEmpty()); assertTrue(evidence.isEmpty()); assertNull(selected)
            }
            observer.observe(request, native)
            if (savedYearMonthAllFormats || (isoWeekRollover && row.text("id") == "2027-01-01/mask-02") ||
                (savedFolder != null && mask == 2)) {
                var retainedAttempts = 0
                val diagnostics = mutableListOf<ShadowExportDiagnostic>()
                val fallback = AndroidDailyAggregateExportPlanner(
                    nativePlanner = nativeBuilder,
                    rustPlanner = DailyAggregateRustPlanner {
                        retainedAttempts++
                        error("Synthetic retained planner unavailable")
                    },
                    diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                    idSource = DailyAggregateExportIdSource { ids },
                    typeScriptShadowObserver = observer,
                )
                val selectedFallback = QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                    fallback.plan(data, settings)
                } as LocalDailyAggregatePlanningResult.Planned
                assertEquals(1, retainedAttempts)
                assertTrue(diagnostics.single() is ShadowRustFailureDiagnostic)
                assertEquals(ExportEngineMode.shadow, selectedFallback.mode)
                assertEquals(formats, selectedFallback.formats)
                assertPlan(expected, selectedFallback.plan, artifactCount = formats.size)
            }
            assertEquals(0, candidates); assertEquals(0, registryReads)
            assertTrue(transports.isEmpty()); assertTrue(evidence.isEmpty())
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                observer.observe(request, native)
            }
            assertEquals(1, candidates); assertEquals(1, registryReads)
            assertPlan(expected, checkNotNull(selected), artifactCount = formats.size)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            assertEquals(clock, request.captureContext)
            assertEquals(!nested, request.usesDefaultFlatStepFormats)
            assertEquals(isoWeek, request.usesDefaultIsoWeekStepFormats)
            assertEquals(savedFolder, request.defaultNestedStepFolder)
            assertEquals(savedFolder == FolderOrganization.BY_YEAR_MONTH, request.usesDefaultYearMonthStepFormats)
            assertPlan(expected, native, artifactCount = formats.size)
            totalHosts += transports.size
            totalFrames += frames.size
            totalArtifacts += native.items.size
        }
        assertEquals(expectedCount, totalHosts)
        assertEquals(when {
            savedYearMonthAllFormats -> 25
            savedFolder != null -> 40
            isoWeekRollover -> 80
            isoWeek -> 319
            else -> 957
        }, totalFrames)
        assertEquals(when {
            savedYearMonthAllFormats -> 4
            savedFolder != null -> 3
            isoWeekRollover -> 6
            isoWeek -> 32
            else -> 96
        }, totalArtifacts)
    }

    @Test fun qualifiedFreshMetadataDisabledMarkdownAndJsonMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-foreground-metadata-pair-host-frames-v1.json", 76201, "28d85ae5e5bd8dc094a28a2ad07453a74b14bf1e450352d9085627e5cd4273fb")
        assertEquals("healthmd.synthetic_foreground_metadata_pair_host_frames", corpus.text("schema"))
        assertEquals(1, corpus.getValue("schema_version").jsonPrimitive.int)
        assertEquals("4d99f76ab83b7c10eeb83fe4f709a5a141690b37059bf168b36eb4ca78f270b9", corpus.text("owner_receipt_sha256"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("afdfef16d156775210454cd6afb1cd0fabd40a86", provenance.text("actual_source_base"))
        assertEquals("ec677fb68a39118d64c963bf68b73528bcbbf8a038d96579be7a6b7559279461", provenance.text("combined_source_sha256"))
        assertEquals("94aa65d1ad35cfa417dc41f2b0956f3c974b011d", provenance.text("integrated_checkpoint"))
        assertEquals("06e775bb1a435afd35a494581060f2eab23bb12c0f81ff673ca19295491ba735", provenance.text("integration_receipt_sha256"))
        assertEquals(3, corpus.getValue("metadata_disabled_case_count").jsonPrimitive.int)
        assertEquals(1, corpus.getValue("metadata_enabled_control_count").jsonPrimitive.int)
        assertEquals(8, corpus.getValue("artifact_count").jsonPrimitive.int)
        assertEquals(84, corpus.getValue("exchange_count").jsonPrimitive.int)
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf(
            "2026-03-08", "2026-03-15", "2026-03-16", "controls/metadata_enabled_marked/2026-03-15",
        ), cases.map { it.text("id") })
        val core = HealthMdCoreService()
        val nativeBuilder = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rustBuilder = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
        var totalHosts = 0
        var totalFrames = 0
        var totalArtifacts = 0
        var march15WithoutMetadata: ExportArtifactPlan? = null
        for (row in cases) {
            val includeMetadata = row.getValue("include_metadata").jsonPrimitive.boolean
            assertEquals(row.text("id").startsWith("controls/"), includeMetadata)
            val data = Json.decodeFromString(HealthData.serializer(), row.text("capture_utf8"))
            assertEquals(row.text("id").substringAfterLast('/'), data.date.toString())
            val initial = Json.decodeFromString(ExportSettings.serializer(), row.text("initial_settings_utf8"))
            assertEquals(includeMetadata, initial.includeMetadata)
            assertEquals(ExportFormat.MARKDOWN, initial.exportFormat)
            assertEquals(formats, initial.exportFormats.toList())
            assertNull(initial.executionSleepCaptureContext)
            assertNull(initial.executionEnginePin)
            assertFalse(initial.executionSleepCaptureAuthorityIsFrozen)
            val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
            val settings = initial.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val expected = Json.parseToJsonElement(row.text("native_plan_utf8")).jsonObject
            assertEquals(expected, Json.parseToJsonElement(row.text("standalone_rust_plan_utf8")))
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val request = FrozenDailyAggregateExportRequest.capture(data, settings,
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids)
            assertTrue(request.usesDefaultFlatStepFormats)
            assertEquals(includeMetadata, request.includeMetadata)
            assertEquals(formats, request.formats)
            assertNull(request.captureContext?.exportProfileID)
            val native = nativeBuilder.plan(request)
            val rust = rustBuilder.plan(request).plan
            assertPlan(expected, native, artifactCount = 2)
            assertPlan(expected, rust, artifactCount = 2)
            assertTrue(ExportArtifactPlanComparator().compare(native, rust).matches)
            if (data.date.toString() == "2026-03-15") {
                if (includeMetadata) {
                    val withoutMetadata = checkNotNull(march15WithoutMetadata)
                    val withoutMarkdown = withoutMetadata.items.first().content
                    val withMarkdown = native.items.first().content
                    assertEquals(62, withoutMarkdown.size)
                    assertEquals(118, withMarkdown.size)
                    assertFalse(withoutMarkdown.contentEquals(withMarkdown))
                    assertArrayEquals(withoutMetadata.items.last().content, native.items.last().content)
                } else {
                    march15WithoutMetadata = native
                }
            }

            val rawFrames = row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject }
            val frames = appendOwnedHandleTemplates(rawFrames)
            assertEquals(21, frames.size)
            val semanticFrame = rawFrames.single {
                Json.parseToJsonElement(it.text("control_utf8")).jsonObject.text("op") == "readSemanticResult"
            }
            val semanticRead = Json.parseToJsonElement(semanticFrame.text("response_utf8")).jsonObject
                .getValue("result").jsonObject
            assertArrayEquals(row.text("semantic_result_utf8").encodeToByteArray(),
                Base64.getDecoder().decode(semanticRead.text("chunkBase64")))
            var candidates = 0
            var registryReads = 0
            var selected: ExportArtifactPlan? = null
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.observer(
                enabled = true,
                candidate = {
                    candidates++
                    val planner = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { supplied ->
                        assertTrue(supplied.usesDefaultFlatStepFormats)
                        assertEquals(includeMetadata, supplied.includeMetadata)
                        assertEquals(data, supplied.data)
                        assertEquals(clock.copy(exportProfileID = supplied.profile.publicProfileId), supplied.captureContext)
                        planner.plan(supplied).also { selected = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            observer.observe(request, native)
            if (!includeMetadata) {
                QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { observer.observe(request, native) }
            }
            assertEquals(0, candidates)
            assertEquals(0, registryReads)
            assertTrue(transports.isEmpty())
            assertTrue(evidence.isEmpty())
            assertNull(selected)
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                observer.observe(request, native)
            }
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertPlan(expected, checkNotNull(selected), artifactCount = 2)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            assertEquals(clock, request.captureContext)
            assertEquals(includeMetadata, request.includeMetadata)
            assertTrue(request.usesDefaultFlatStepFormats)
            assertPlan(expected, native, artifactCount = 2)
            totalHosts += transports.size
            totalFrames += frames.size
            totalArtifacts += native.items.size
        }
        assertEquals(4, totalHosts)
        assertEquals(84, totalFrames)
        assertEquals(8, totalArtifacts)
    }

    @Test fun qualifiedFreshLosAngelesMarkdownAndJsonMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-foreground-fresh-la-pair-host-frames-v1.json", 50751, "715abb9888113a2e6c18d49efbdd2ef7580ea52acad570c9e0f8443b87c55084")
        assertEquals("healthmd.synthetic_foreground_fresh_la_pair_host_frames", corpus.text("schema"))
        assertEquals(1, corpus.getValue("schema_version").jsonPrimitive.int)
        assertEquals("402e9884e1818af04ea6bfa6f0a629af423fbc0d", corpus.text("owner_checkpoint"))
        assertEquals("d257f6d18fa8e8359f32bb3f6415e8e9931c142242477c63d81429e040f0fb88", corpus.text("owner_receipt_sha256"))
        assertEquals("a471835570186fff2467af3b3ab64958f04e3bb4c12d997f057b34bbba27b397", corpus.text("stable_witness_sha256"))
        val dates = listOf("2026-03-08", "2026-03-15", "2026-03-16")
        val rows = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(dates, rows.map { it.text("id") })
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
        for ((index, row) in rows.withIndex()) {
            val day = dates[index]
            val data = Json.decodeFromString(HealthData.serializer(), row.text("capture_utf8"))
            assertEquals(HealthData(java.time.LocalDate.parse(day), activity =
                com.healthmd.domain.model.ActivityData(steps = listOf(1234, 1234, 2345)[index])), data)
            val saved = Json.decodeFromString(ExportSettings.serializer(), row.text("settings_utf8"))
            assertEquals(ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet()), saved)
            assertEquals(formats, saved.exportFormats.toList())
            val rawPlan = row.text("artifact_plan_utf8")
            assertEquals(row.text("standalone_plan_sha256"), sha256(rawPlan.encodeToByteArray()))
            val plan = Json.parseToJsonElement(rawPlan).jsonObject
            val items = plan.getValue("items").jsonArray.map { it.jsonObject }
            assertEquals(listOf("health/$day.md", "health/$day.json"), items.map { it.text("relative_path") })
            assertEquals(listOf("text/markdown; charset=utf-8", "application/json"), items.map { it.text("media_type") })
            assertTrue(items.all { it.text("write_mode") == "overwrite" })
            val frames = appendOwnedHandleTemplates(
                row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
            assertEquals(21, frames.size)
            verifyQualifiedCapture(context, row, jsonOnly = false, freshCapture = true,
                captureZone = ZoneId.of("America/Los_Angeles"), verifyTransport = true,
                expectedArtifactCount = 2, subsetTranscript = frames, freshLosAngelesPair = true)
        }
    }

    private enum class StepRangeMark { LEGACY_PAIR, FRESH_RANGE }

    @Test fun qualifiedManualThreeDayStepsMarkdownAndJsonMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-three-day-steps-host-frames-v1.json", 87389, "0c8eb5f7d08c6c0901fb70ff7a90faba51a8499af9ab2248af7a7c78f000a695")
        assertEquals("healthmd.synthetic_foreground_three_day_steps_host_frames", corpus.text("schema"))
        assertEquals(1, corpus.getValue("schema_version").jsonPrimitive.int)
        assertEquals("ae62140a47af330f299bc8a9eb5b27a2777492a5", corpus.text("owner_checkpoint"))
        assertEquals("4f4e05d66c4e9d064b6d8764f9b2b54940c53e6d003f566beb67a782d041ffba", corpus.text("owner_receipt_sha256"))
        assertEquals("e88534953aa143e1fb9f14aec0608fd7bf74e0ea343c2d04edca9f9b7a7ed82a", corpus.text("stable_witness_sha256"))
        val dates = (27..29).map { java.time.LocalDate.of(2026, 7, it) }
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("all-success", "interior-absent"), cases.map { it.text("id") })
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
        val canonical = ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet())
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val frozen = canonical.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        var days = 0
        var exchanges = 0
        for (row in cases) {
            val positive = row.text("id") == "all-success"
            val expectedDates = if (positive) dates else listOf(dates.first(), dates.last())
            val daily = row.getValue("days").jsonArray.map { it.jsonObject }
            val captures = daily.map { Json.decodeFromString(HealthData.serializer(), it.text("capture_utf8")) }
            assertEquals(expectedDates, captures.map { it.date })
            assertEquals(expectedDates.map { it.toString() }, daily.map { it.text("date") })
            assertEquals(expectedDates.map { it.toString() },
                row.getValue("supplied_dates").jsonArray.map { it.jsonPrimitive.content })
            val byDate = captures.associateBy { it.date }
            assertTrue(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates, byDate, frozen))
            if (positive) {
                val middle = dates[1]
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates, byDate - dates.first(), frozen))
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates, byDate - dates.last(), frozen))
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates,
                    byDate + (middle to HealthData(middle)), frozen))
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates, byDate,
                    frozen.copy(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON))))
            }
            for ((index, day) in daily.withIndex()) {
                val date = expectedDates[index]
                val count = listOf(11, 22, 33)[dates.indexOf(date)]
                assertEquals(HealthData(date, activity = com.healthmd.domain.model.ActivityData(steps = count)), captures[index])
                val settings = Json.decodeFromString(ExportSettings.serializer(), day.text("settings_utf8"))
                assertEquals(canonical, settings)
                assertEquals(formats, settings.exportFormats.toList())
                val digest = day.text("standalone_plan_sha256")
                val planText = day.text("artifact_plan_utf8")
                assertEquals(digest, sha256(planText.encodeToByteArray()))
                val plan = Json.parseToJsonElement(planText).jsonObject
                val items = plan.getValue("items").jsonArray.map { it.jsonObject }
                assertEquals(listOf("health/$date.md", "health/$date.json"), items.map { it.text("relative_path") })
                assertEquals(listOf("text/markdown; charset=utf-8", "application/json"), items.map { it.text("media_type") })
                assertEquals(listOf(113, 123), items.map { it.getValue("byte_count").jsonPrimitive.int })
                assertTrue(items.all { it.text("write_mode") == "overwrite" })
                val frames = appendOwnedHandleTemplates(day.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
                assertEquals(21, frames.size)
                verifyQualifiedCapture(context, day, jsonOnly = false, freshCapture = true, verifyTransport = true,
                    expectedArtifactCount = 2, subsetTranscript = frames, stepRangeMark = StepRangeMark.FRESH_RANGE)
                days++
                exchanges += frames.size
            }
        }
        assertEquals(5, days)
        assertEquals(105, exchanges)
    }

    @Test fun qualifiedManualTwoDayStepMasksAndNoDataEdgesMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readPinnedCorpus(context, "android-frozen-foreground-step-range-masks-host-frames-v1.json", 547754, "6de290a550403a8193ad5647c3e614267a95ec0d78a36e9668935d61a1ec8076")
        assertEquals("healthmd.synthetic_foreground_step_range_masks_host_frames", corpus.text("schema"))
        assertEquals(1, corpus.getValue("schema_version").jsonPrimitive.int)
        assertEquals("f964047626f95dc69ddb3b8779aad64da97a6357", corpus.text("owner_checkpoint"))
        assertEquals("a1ef93d40df058a5c335a10283ee2713d47fd4719a8227aec2b76fedd4df346f", corpus.text("owner_receipt_sha256"))
        assertEquals("3758689aa6095a44c3e1b367923c4955aa419438e7bc1233506637dd5b6374e9", corpus.text("stable_witness_sha256"))
        val dates = listOf(java.time.LocalDate.of(2026, 3, 15), java.time.LocalDate.of(2026, 3, 16))
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals((1..15).map { "mask-${it.toString().padStart(2, '0')}" } +
            listOf("first-missing", "last-empty"), cases.map { it.text("id") })
        val fixedFormats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        var artifactCount = 0
        var exchanges = 0
        var admitted = 0
        for ((index, row) in cases.withIndex()) {
            val mask = if (index < 15) index + 1 else 5
            val formats = fixedFormats.filterIndexed { bit, _ -> mask and (1 shl bit) != 0 }
            val expectedDates = when (row.text("id")) {
                "first-missing" -> listOf(dates.last())
                "last-empty" -> listOf(dates.first())
                else -> dates
            }
            val daily = row.getValue("days").jsonArray.map { it.jsonObject }
            val inputs = daily.map { Json.decodeFromString(HealthData.serializer(), it.text("capture_utf8")) }
            assertEquals(expectedDates, inputs.map { it.date })
            assertEquals(expectedDates, daily.map { java.time.LocalDate.parse(it.text("date")) })
            for (input in inputs) {
                val steps = if (input.date == dates.first()) 1234 else 2345
                assertEquals(HealthData(input.date, activity = com.healthmd.domain.model.ActivityData(steps = steps)), input)
            }
            val canonical = ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet())
            val saved = Json.decodeFromString(ExportSettings.serializer(), daily.first().text("settings_utf8"))
            assertEquals(canonical, saved)
            assertEquals(formats, saved.exportFormats.toList())
            val frozen = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val captured = inputs.associateBy { it.date }.toMutableMap()
            if (row.text("id") == "last-empty") captured[dates.last()] = HealthData(dates.last())
            val supplied = row.getValue("supplied_dates").jsonArray.map { it.jsonPrimitive.content }
            assertEquals(captured.keys.sorted().map { it.toString() }, supplied)
            assertTrue(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates, captured, frozen))
            if (row.text("id") == "mask-05") {
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates.reversed(), captured, frozen))
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates, emptyMap(), frozen))
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates, captured,
                    frozen.copy(includeMetadata = false)))
                val unsupportedPartial = frozen.copy(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON))
                assertFalse(QualifiedForegroundTypeScriptShadow.admitsFreshStepRange(dates,
                    mapOf(inputs.first().date to inputs.first()), unsupportedPartial))
            }

            val mark = if (row.text("id") == "mask-15") StepRangeMark.LEGACY_PAIR else StepRangeMark.FRESH_RANGE
            for (day in daily) {
                assertEquals(daily.first().text("settings_utf8"), day.text("settings_utf8"))
                val rawPlan = day.text("artifact_plan_utf8")
                assertEquals(day.text("standalone_plan_sha256"), sha256(rawPlan.encodeToByteArray()))
                val plan = Json.parseToJsonElement(rawPlan).jsonObject
                val items = plan.getValue("items").jsonArray.map { it.jsonObject }
                val paths = formats.map { canonical.aggregateRelativePath(java.time.LocalDate.parse(day.text("date")), it) }
                assertEquals(paths, items.map { it.text("relative_path") })
                assertTrue(items.all { it.text("write_mode") == "overwrite" })
                val frames = appendOwnedHandleTemplates(
                    day.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject })
                assertEquals(17 + 2 * formats.size, frames.size)
                verifyQualifiedCapture(context, day, jsonOnly = false, freshCapture = true, verifyTransport = true,
                    expectedArtifactCount = formats.size, subsetTranscript = frames, stepRangeMark = mark)
                artifactCount += items.size
                exchanges += frames.size
                admitted++
            }
        }
        assertEquals(32, admitted)
        assertEquals(68, artifactCount)
        assertEquals(680, exchanges)
    }

    @Test fun qualifiedFreshJournalMarkdownAndJsonMatchThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-foreground-journal-pair-host-frames-v1.json", 58994, "49fe92f9b202494929fb568514330477d5f6e75fba84e4c52f3d6bf1d953eedb")
        assertEquals("healthmd.synthetic_foreground_journal_pair_host_frames", corpus.text("schema"))
        assertEquals(1, corpus.getValue("schema_version").jsonPrimitive.int)
        assertEquals("25c198a3c0ce957632e9f1f4797459e7347fd608157030231ae7363ca371d976", corpus.text("owner_receipt_sha256"))
        val provenance = corpus.getValue("source_provenance").jsonObject
        assertEquals("6fb9c847468a81f7b42c72f32e352bad9fdb46f6", provenance.text("actual_source_base"))
        assertEquals("3fe3b5591d2be945229dc0df655e0e6375c8d217235f2e70570d1a3b52063009", provenance.text("combined_source_sha256"))
        assertEquals("0bec7c07e42b5e0bbf9f24249d38f06725357e41", provenance.text("integrated_checkpoint"))
        assertEquals("b477dc6c27ae0304492b21358ab786c96d6a92fbd19bd042f7c560830b30eeb3", provenance.text("integration_receipt_sha256"))
        assertEquals(3, corpus.getValue("case_count").jsonPrimitive.int)
        assertEquals(6, corpus.getValue("artifact_count").jsonPrimitive.int)
        assertEquals(63, corpus.getValue("exchange_count").jsonPrimitive.int)
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())

        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("2026-03-08", "2026-03-15", "2026-03-16"), cases.map { it.text("id") })
        val core = HealthMdCoreService()
        val nativeBuilder = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rustBuilder = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen request supplies its native clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
        var totalHosts = 0
        var totalFrames = 0
        var totalArtifacts = 0
        for (row in cases) {
            val data = Json.decodeFromString(HealthData.serializer(), row.text("capture_utf8"))
            assertEquals(row.text("id"), data.date.toString())
            val initial = Json.decodeFromString(ExportSettings.serializer(), row.text("initial_settings_utf8"))
            assertTrue(initial.includeMetadata)
            assertEquals("journal-{date}", initial.filenameFormat)
            assertEquals(ExportFormat.MARKDOWN, initial.exportFormat)
            assertEquals(formats, initial.exportFormats.toList())
            assertNull(initial.executionSleepCaptureContext)
            assertNull(initial.executionEnginePin)
            assertFalse(initial.executionSleepCaptureAuthorityIsFrozen)
            val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
            val settings = initial.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val expected = Json.parseToJsonElement(row.text("native_plan_utf8")).jsonObject
            assertEquals(expected, Json.parseToJsonElement(row.text("standalone_rust_plan_utf8")))
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val request = FrozenDailyAggregateExportRequest.capture(data, settings,
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids)
            assertFalse(request.usesDefaultFlatStepFormats)
            assertTrue(request.usesVerifiedJournalFilename)
            assertTrue(request.usesVerifiedJournalPair)
            assertTrue(request.includeMetadata)
            assertEquals(formats, request.formats)
            assertEquals(listOf("health/journal-${data.date}.md", "health/journal-${data.date}.json"),
                formats.map(request::relativePath))
            assertNull(request.captureContext?.exportProfileID)
            val native = nativeBuilder.plan(request)
            val rust = rustBuilder.plan(request).plan
            assertPlan(expected, native, artifactCount = 2)
            assertPlan(expected, rust, artifactCount = 2)
            assertTrue(ExportArtifactPlanComparator().compare(native, rust).matches)
            val rawFrames = row.getValue("accepted_candidate_frames").jsonArray.map { it.jsonObject }
            val frames = appendOwnedHandleTemplates(rawFrames)
            assertEquals(21, frames.size)
            val semanticFrame = rawFrames.single {
                Json.parseToJsonElement(it.text("control_utf8")).jsonObject.text("op") == "readSemanticResult"
            }
            val semanticRead = Json.parseToJsonElement(semanticFrame.text("response_utf8")).jsonObject
                .getValue("result").jsonObject
            assertArrayEquals(row.text("semantic_result_utf8").encodeToByteArray(),
                Base64.getDecoder().decode(semanticRead.text("chunkBase64")))
            var candidates = 0
            var registryReads = 0
            var selected: ExportArtifactPlan? = null
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.observer(
                enabled = true,
                candidate = {
                    candidates++
                    val planner = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { supplied ->
                        assertTrue(supplied.usesVerifiedJournalPair)
                        assertTrue(supplied.includeMetadata)
                        assertEquals(data, supplied.data)
                        assertEquals(clock.copy(exportProfileID = supplied.profile.publicProfileId), supplied.captureContext)
                        planner.plan(supplied).also { selected = it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            observer.observe(request, native)
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { observer.observe(request, native) }
            if (row.text("id") == "2026-03-16") {
                val lookalikeSettings = settings.copy(filenameFormat = "journal-${data.date}")
                val lookalike = FrozenDailyAggregateExportRequest.capture(data, lookalikeSettings,
                    request.profile, request.mode, ids)
                assertFalse(lookalike.usesVerifiedJournalFilename)
                assertFalse(lookalike.usesVerifiedJournalPair)
                assertEquals(formats.map(request::relativePath), formats.map(lookalike::relativePath))
                val pin = ExportEnginePin.create(request.mode, request.profile, clock.zoneId.id,
                    core.checkReadiness(), core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry))
                val pinnedSettings = settings.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
                val pinned = FrozenDailyAggregateExportRequest.capture(data, pinnedSettings,
                    request.profile, request.mode, ids)
                assertEquals(pin, pinned.suppliedPin)
                assertFalse(pinned.usesVerifiedJournalFilename)
                assertFalse(pinned.usesVerifiedJournalPair)
                for (refused in listOf(lookalike, pinned)) {
                    val refusedNative = nativeBuilder.plan(refused)
                    assertPlan(expected, refusedNative, artifactCount = 2)
                    assertPlan(expected, rustBuilder.plan(refused).plan, artifactCount = 2)
                    QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                        observer.observe(refused, refusedNative)
                    }
                }
            }
            assertEquals(0, candidates)
            assertEquals(0, registryReads)
            assertTrue(transports.isEmpty())
            assertTrue(evidence.isEmpty())
            assertNull(selected)
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                observer.observe(request, native)
            }
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertPlan(expected, checkNotNull(selected), artifactCount = 2)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete()
            assertEquals(clock, request.captureContext)
            assertTrue(request.includeMetadata)
            assertTrue(request.usesVerifiedJournalPair)
            assertPlan(expected, native, artifactCount = 2)
            totalHosts += transports.size
            totalFrames += frames.size
            totalArtifacts += native.items.size
        }
        assertEquals(3, totalHosts)
        assertEquals(63, totalFrames)
        assertEquals(6, totalArtifacts)
    }


    /** Raw generated payload comparison only; native UPDATE writer/custody is JVM-qualified separately. */
    @Test fun qualifiedFreshForegroundUpdateComparesOnlyGeneratedPayloadsThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readCorpus(context, "android-frozen-foreground-update-payload-host-frames-v1.json", 80575, "73550c1bee1aaa211fa58232fcf6a29c0332a96a7c981846052fa93a8acd279c")
        assertEquals("healthmd.synthetic_foreground_update_generated_payload_host_frames", corpus.text("schema"))
        assertEquals(1, corpus.getValue("schema_version").jsonPrimitive.int)
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val cases = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals(listOf("node24-first-native-update", "node26-first-native-update"), cases.map { it.text("id") })
        for (row in cases) {
            val traceUtf8 = row.text("accepted_trace_utf8")
            assertEquals(row.text("accepted_trace_sha256"), sha256(traceUtf8.encodeToByteArray()))
            val trace = Json.parseToJsonElement(traceUtf8).jsonObject
            assertEquals("new_generated_payloads_only", trace.text("role"))
            assertEquals("UPDATE", trace.text("native_destination_mode"))
            assertEquals(25, trace.getValue("packet_count").jsonPrimitive.int)
            val data = Json.decodeFromString(HealthData.serializer(), row.text("capture_utf8"))
            val initial = Json.decodeFromString(ExportSettings.serializer(), row.text("initial_settings_utf8"))
            assertNull(initial.executionSleepCaptureContext)
            assertFalse(initial.executionSleepCaptureAuthorityIsFrozen)
            assertNull(initial.executionEnginePin)
            assertEquals(com.healthmd.domain.model.WriteMode.UPDATE, initial.writeMode)
            val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
            assertEquals(formats, initial.exportFormats.toList())
            val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
            val accepted = initial.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
            val expected = trace.getValue("native_raw_plan").jsonObject
            assertEquals(expected, trace.getValue("candidate_plan"))
            val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            val request = FrozenDailyAggregateExportRequest.capture(data, accepted,
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids)
            // Exact same native exporter calls as the repository's raw contentForFormat.
            // No repository, destination, old content, URI, provider or journal is loaded.
            val payloads = listOf(
                MarkdownExporter().export(data, accepted.includeMetadata, accepted.groupByCategory,
                    accepted.formatCustomization, accepted.includeGranularData, accepted.exportDetailSelection()),
                ObsidianBasesExporter().export(data, accepted.formatCustomization),
                JsonExporter().export(data, customization = accepted.formatCustomization,
                    includeGranularData = accepted.includeGranularData, detail = accepted.exportDetailSelection()),
                CsvExporter().export(data, accepted.formatCustomization, accepted.includeGranularData,
                    accepted.exportDetailSelection()),
            ).map { it.encodeToByteArray() }
            assertEquals(listOf(231, 97, 213, 172), payloads.map { it.size })
            val media = listOf("text/markdown; charset=utf-8", "text/markdown; charset=utf-8", "application/json", "text/csv; charset=utf-8")
            val native = ExportArtifactPlan(ExportArtifactPlan.SCHEMA, ExportArtifactPlan.VERSION,
                ids.requestId, ids.sessionId, request.profile, payloads.mapIndexed { index, bytes ->
                    val path = request.relativePath(formats[index])
                    val digest = sha256Hex(bytes)
                    ExportArtifactPlanItem(artifactIdHex(ids.requestId, ids.sessionId, request.profile, path,
                        media[index], ExportArtifactWriteMode.overwrite, digest), path, media[index],
                        ExportArtifactWriteMode.overwrite, bytes, sha256 = digest)
                })
            assertPlan(expected, native, artifactCount = 4)
            val rawFrames = trace.getValue("frames").jsonArray.map { it.jsonObject }
            // The immutable raw trace stays verbatim; only the runtime-issued ownership field
            // is rebound locally by the existing witness. No cross-case handle normalization.
            val frames = appendOwnedHandleTemplates(rawFrames)
            assertEquals(25, frames.size)
            var candidates = 0
            var registryReads = 0
            var preparedCalls = 0
            var selected: ExportArtifactPlan? = null
            val transports = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val factory = nativeTypeScriptDailyShadowHostFactory(context)
            val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.updatePayloadObserver(
                enabled = QualifiedForegroundTypeScriptShadow.isQualifiedBuild(), candidate = {
                    candidates++
                    val core = HealthMdCoreService()
                    val planner = NativeTypeScriptDailyShadowPlanner(registryProvider = {
                        registryReads++
                        core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                    }, hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) })
                    DailyAggregateTypeScriptCandidatePlanner { supplied ->
                        assertEquals(data, supplied.data)
                        assertEquals(clock.copy(exportProfileID = supplied.profile.publicProfileId), supplied.captureContext)
                        planner.plan(supplied).also { selected = it }
                    }
                }, evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            ))
            fun assertNoAllocation() {
                assertEquals(0, candidates); assertEquals(0, registryReads); assertEquals(0, preparedCalls)
                assertTrue(transports.isEmpty()); assertTrue(evidence.isEmpty()); assertNull(selected)
            }
            observer.observe(request, native)
            QualifiedForegroundTypeScriptShadow.withGeneratedUpdatePayloads(data, accepted) { preparedCalls++ }
            assertNoAllocation()
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) {
                QualifiedForegroundTypeScriptShadow.withGeneratedUpdatePayloads(data, accepted) { preparedCalls++ }
                observer.observe(request, native)
            }
            assertNoAllocation()
            // A fresh owner mark alone must not fabricate the private prepared payload role.
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                observer.observe(request, native)
            }
            assertNoAllocation()
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                QualifiedForegroundTypeScriptShadow.withGeneratedUpdatePayloads(data, accepted) {
                    preparedCalls++
                    observer.observe(request, native)
                }
            }
            assertEquals(1, candidates); assertEquals(1, registryReads); assertEquals(1, preparedCalls)
            assertPlan(expected, checkNotNull(selected), artifactCount = 4)
            assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            transports.single().assertComplete() // every exact own semantic chunk, full header/item bytes, dispose/close1/cancel0
            assertEquals(clock, request.captureContext)
            assertPlan(expected, native, artifactCount = 4)
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                observer.observe(request, native)
            }
            assertEquals(1, candidates); assertEquals(1, transports.size); assertEquals(1, evidence.size)
        }
    }

    @Test fun qualifiedFreshForegroundAppendOwnerComparesOnlyPayloadThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val owner = readCorpus(context, "android-frozen-foreground-append-host-frames-v1.json", 22622, "06908696f652910733ef830db500369d16ba7df2eae544f9a58a6be3a129e101")
        assertEquals("healthmd.synthetic_foreground_append_host_frames", owner.text("schema"))
        assertEquals("1", owner.text("schema_version"))
        assertEquals("43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92", owner.text("canonical_fixture_sha256"))
        val rawTrace = owner.text("accepted_trace_utf8")
        assertEquals("eff40569606418bb097db84eb645c64c3435b1e3d54653c9aa8ace30704ab0a3", sha256(rawTrace.encodeToByteArray()))
        val trace = Json.parseToJsonElement(rawTrace).jsonObject
        assertEquals(19, trace.getValue("packet_count").jsonPrimitive.int)
        val data = Json.decodeFromString(HealthData.serializer(), owner.text("capture_utf8"))
        assertEquals(LocalDate.of(2026, 3, 15), data.date)
        assertEquals(1234, data.activity.steps)
        val initial = Json.decodeFromString(ExportSettings.serializer(), owner.text("initial_settings_utf8"))
        assertEquals(ExportFormat.JSON, initial.exportFormat)
        assertEquals(setOf(ExportFormat.JSON), initial.selectedExportFormats)
        assertEquals(com.healthmd.domain.model.WriteMode.APPEND, initial.writeMode)
        assertNull(initial.executionSleepCaptureContext)
        assertFalse(initial.executionSleepCaptureAuthorityIsFrozen)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val accepted = initial.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val expected = trace.getValue("plan").jsonObject
        val ids = DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
        val request = FrozenDailyAggregateExportRequest.capture(data, accepted, AndroidExportProfile.android_frozen_v4,
            ExportEngineMode.shadow, ids)
        // Actual native legacy exporter and the production diagnostic artifact constructor/hash rules.
        // Existing destination content and writer state are deliberately absent from this APK test.
        val payload = JsonExporter().export(
            data = data,
            customization = accepted.formatCustomization,
            includeGranularData = accepted.includeGranularData,
            detail = accepted.exportDetailSelection(),
        ).encodeToByteArray()
        assertEquals(125, payload.size)
        val digest = sha256Hex(payload)
        val path = request.relativePath(ExportFormat.JSON)
        val native = ExportArtifactPlan(ExportArtifactPlan.SCHEMA, ExportArtifactPlan.VERSION,
            ids.requestId, ids.sessionId, request.profile, listOf(ExportArtifactPlanItem(
                artifactId = artifactIdHex(ids.requestId, ids.sessionId, request.profile, path,
                    "application/json", ExportArtifactWriteMode.append, digest),
                relativePath = path, mediaType = "application/json", writeMode = ExportArtifactWriteMode.append,
                content = payload, sha256 = digest,
            )))
        assertPlan(expected, native, artifactCount = 1)
        val rawFrames = trace.getValue("frames").jsonArray.map { it.jsonObject }
        assertEquals(19, rawFrames.size)
        val semanticReply = Json.parseToJsonElement(rawFrames.single {
            Json.parseToJsonElement(it.text("control_utf8")).jsonObject.text("op") == "readSemanticResult"
        }.text("response_utf8")).jsonObject.getValue("result").jsonObject
        val semantic = Base64.getDecoder().decode(semanticReply.text("chunkBase64"))
        assertEquals(707, semantic.size)
        assertEquals("735edc3d739961658cf4840bde07c643b8322399e9bf3bfc35a36ccd614a3ca2", sha256(semantic))
        val frames = appendOwnedHandleTemplates(rawFrames)
        val transports = mutableListOf<SubsetFrameWitness>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        var candidates = 0
        var registryReads = 0
        var plan: ExportArtifactPlan? = null
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val observer = checkNotNull(QualifiedForegroundTypeScriptShadow.appendObserver(
            enabled = QualifiedForegroundTypeScriptShadow.isQualifiedBuild(),
            candidate = {
                candidates++
                val core = HealthMdCoreService()
                val planner = NativeTypeScriptDailyShadowPlanner(
                    registryProvider = {
                        registryReads++
                        core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                    },
                    hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 4).also(transports::add) },
                )
                DailyAggregateTypeScriptCandidatePlanner { supplied ->
                    assertEquals(data, supplied.data)
                    assertEquals(clock.copy(exportProfileID = supplied.profile.publicProfileId), supplied.captureContext)
                    planner.planAppend(supplied).also { plan = it }
                }
            },
            evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
        ))
        fun assertNoAllocation() {
            assertEquals(0, candidates); assertEquals(0, registryReads)
            assertTrue(transports.isEmpty()); assertTrue(evidence.isEmpty()); assertNull(plan)
        }
        // No UI/orchestrator is run here. These are the SAME trusted production owner marks;
        // real initial settings->fresh mark and resolver-once semantics are separately JVM-proved.
        observer.observe(request, native)
        assertNoAllocation()
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) {
            assertFalse(QualifiedForegroundTypeScriptShadow.admitsAppendOwner(data, accepted))
            observer.observe(request, native)
        }
        assertNoAllocation()
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
            assertTrue(QualifiedForegroundTypeScriptShadow.admitsAppendOwner(data, accepted))
            observer.observe(request, native)
        }
        assertEquals(1, candidates); assertEquals(1, registryReads)
        assertPlan(expected, checkNotNull(plan), artifactCount = 1)
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        transports.single().assertComplete()
        assertEquals(clock, request.captureContext)
        assertPlan(expected, native, artifactCount = 1)
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { observer.observe(request, native) }
        observer.observe(request, native)
        assertEquals(1, candidates); assertEquals(1, registryReads)
        assertEquals(1, transports.size); assertEquals(1, evidence.size)
    }

    /** Preserve every frozen raw byte except each session-owned random upload identity field. */
    private fun appendOwnedHandleTemplates(rawFrames: List<JsonObject>): List<JsonArray> {
        var active: String? = null
        var ordinal = 0
        val seen = mutableSetOf<String>()
        fun bind(text: String, token: String): String {
            val field = "\"upload\":\"$token\""
            check(text.indexOf(field) >= 0 && text.indexOf(field) == text.lastIndexOf(field))
            return text.replace(field, "\"upload\":\"opened-upload-$ordinal\"")
        }
        val frames = rawFrames.map { frame ->
            var control = frame.text("control_utf8")
            var response = frame.text("response_utf8")
            when (Json.parseToJsonElement(control).jsonObject.text("op")) {
                "beginInput" -> {
                    assertNull(active)
                    val token = Json.parseToJsonElement(response).jsonObject.getValue("result").jsonObject.text("upload")
                    assertTrue(Regex("[0-9a-f]{64}").matches(token))
                    assertTrue(seen.add(token)); active = token
                    response = bind(response, token)
                }
                "appendInput" -> {
                    val token = checkNotNull(active)
                    assertEquals(token, Json.parseToJsonElement(control).jsonObject.text("upload"))
                    control = bind(control, token)
                }
                "commitInput" -> {
                    val token = checkNotNull(active)
                    assertEquals(token, Json.parseToJsonElement(control).jsonObject.text("upload"))
                    control = bind(control, token); active = null; ordinal++
                }
            }
            JsonArray(listOf(JsonPrimitive(control), frame.getValue("chunk_base64"), JsonPrimitive(response)))
        }
        assertNull(active); assertEquals(4, ordinal); assertEquals(4, seen.size)
        return frames
    }

    @Test fun qualifiedApiPlannerComparesFreshManualArtifactThroughPackagedHermes() = runBlocking {
        verifyQualifiedApi("steps-only")
    }

    @Test fun qualifiedApiPlannerComparesFreshManualBerlinSummaryThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readCorpus(context, "android-frozen-berlin-api-native-capture-v1.json",
            58663, "f65f4e8f65b3b30d3c71174730102c4e42504de527fde04d5a6847611579c4a0")
        assertEquals("healthmd.migration_android_frozen_api_berlin_capture", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val sample = findCase(corpus, "berlin-sleep-summary")
        val archivedRender = sample.text("render_configuration_utf8")
        assertEquals("8989d937ab0958edec30de3c85a300c29221bcaba4531a91160ad1cc8e2ff945",
            sha256(archivedRender.encodeToByteArray()))
        val limitOne = "\"max_days_per_batch\":1,"
        assertEquals(2, archivedRender.split(limitOne).size)
        val ownerRender = archivedRender.replace(limitOne,
            "\"max_days_per_batch\":${FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS},")
        assertEquals("91938a5e26ac5321ea15dcf85784170ac0b01e0f3fe4ad0abac26fd987663531",
            sha256(ownerRender.encodeToByteArray()))

        val capture = sample.text("capture_utf8")
        assertEquals("e602ace5b868ee55b61a2c8629c2491e2c46ff4e8ea792f33d00d0dd3e268c44",
            sha256(capture.encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), capture)
        val date = LocalDate.of(2026, 10, 24)
        assertEquals(date, data.date)
        val clock = AndroidCaptureContext(ZoneId.of("Europe/Berlin"), SleepDayAttribution.NIGHT_BEGINS)
        val caller = Json.decodeFromString(ExportSettings.serializer(), sample.text("settings_utf8"))
            .copy(exportTarget = ExportTarget.API_ENDPOINT)
        assertNull(caller.executionSleepCaptureContext)
        assertFalse(caller.executionSleepCaptureAuthorityIsFrozen)
        assertEquals("", caller.apiEndpointUrl)
        val frozen = caller.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val expected = sample.getValue("native_api_plan").jsonObject
        val expectedItem = expected.getValue("items").jsonArray.single().jsonObject
        val archivedApi = Json.parseToJsonElement(archivedRender).jsonObject.getValue("api").jsonObject
        val policy = ProfileScopedAPIExportEnginePolicyResolver().resolve()
        assertEquals(ExportEngineMode.shadow, policy.mode)
        val ids = APIExportIds(expected.text("request_id"), expected.text("session_id"))
        val request = FrozenAPIExportRequest.capture(
            requestedDates = listOf(date), records = listOf(data), failedDateDetails = emptyList(),
            settings = frozen, mode = policy.mode, ids = ids, calendarTimeZone = clock.zoneId.id,
            exportedAt = Instant.parse(archivedApi.text("exported_at")),
        )
        assertEquals(7, request.maxDaysPerBatch)
        assertEquals(8_388_608uL, request.maxEncodedBytes)
        assertEquals(clock, request.captureContext)
        assertNull(request.suppliedPin)
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admits(request))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsFreshManualBerlinSummary(frozen, request))
        assertTrue(QualifiedForegroundApiTypeScriptShadow.admitsFreshManualBerlinSummary(caller, request))

        val native = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request)
        val rust = HealthMdRustAPIExportPlanner().plan(request).plan
        validateAPIPlan(native, request)
        validateAPIPlan(rust, request)
        assertPlan(expected, native, artifactCount = 1)
        val body = native.items.single()
        val rustBody = rust.items.single()
        assertEquals(1_827uL, native.totalByteCount)
        assertEquals(1_825uL, rust.totalByteCount)
        assertEquals(1_825uL, rustBody.byteCount)
        assertEquals("b8ec43945b33f63b62fed1862fd9cd901afc1ee6637004cb67da144e86db2b2f", rustBody.sha256)
        assertEquals(rustBody.sha256, sha256(rustBody.content))
        assertEquals("2317a0c4cc75eaca7de8519e666df4350926c7b8af11e1afeed043725369de3e", rustBody.artifactId)
        assertEquals(body.relativePath, rustBody.relativePath)
        assertEquals(body.mediaType, rustBody.mediaType)
        assertEquals(body.writeMode, rustBody.writeMode)
        val nativeComparison = ExportArtifactPlanComparator().compare(native, rust)
        assertFalse(nativeComparison.matches)
        assertEquals(setOf(ExportArtifactMismatchDimension.ARTIFACT_ID, ExportArtifactMismatchDimension.BYTES,
            ExportArtifactMismatchDimension.BYTE_LENGTH, ExportArtifactMismatchDimension.SHA256),
            nativeComparison.dimensions)
        // Establish the exact two differences while leaving both actual plans untouched.
        val legacyStart = "2026-10-24T14:54:00"
        val legacyEnd = "2026-10-25T07:15:00"
        val rustText = rustBody.content.decodeToString(throwOnInvalidSequence = true)
        assertEquals(2, rustText.split(legacyStart).size)
        assertEquals(2, rustText.split(legacyEnd).size)
        assertArrayEquals(body.content, rustText.replace(legacyStart, "2026-10-24T12:54:00Z")
            .replace(legacyEnd, "2026-10-25T06:15:00Z").encodeToByteArray())
        assertEquals("210acee46bab52c4aabab012697f30994c750baa19787b4c1c5cee2be91847eb",
            sha256(body.content))

        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        val core = HealthMdCoreService()
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val transports = mutableListOf<ObservedHermesTransport>()
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        var registryReads = 0
        val observer = checkNotNull(QualifiedForegroundApiTypeScriptShadow.observer(
            enabled = true,
            candidate = {
                val renderer = NativeTypeScriptApiShadowPlanner(
                    registryProvider = {
                        registryReads++
                        core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                    },
                    hostFactory = { ObservedHermesTransport(factory.create()).also(transports::add) },
                )
                APITypeScriptCandidatePlanner { supplied ->
                    assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), supplied.captureContext)
                    assertEquals(ids, supplied.ids)
                    assertSame(data, supplied.records.single())
                    assertEquals(7, supplied.maxDaysPerBatch)
                    assertEquals(8_388_608uL, supplied.maxEncodedBytes)
                    assertNull(supplied.suppliedPin)
                    assertEquals("", supplied.settings.apiEndpointUrl)
                    assertEquals("", supplied.settings.agentDataGatewayUrl)
                    renderer.plan(supplied).also { assertPlan(expected, it, artifactCount = 1) }
                }
            },
            evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
        ))
        observer.observe(request, native)
        assertEquals(1, registryReads)
        assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
        transports.single().assertExact(sample, ownerRender)
        assertArtifact(expectedItem, body)
    }

    @Test fun qualifiedApiPlannerComparesFreshManualBerlinDetailThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        assertEquals(android.content.pm.PackageManager.PERMISSION_DENIED,
            context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val corpus = readCorpus(context, "android-frozen-berlin-api-native-capture-v1.json",
            58663, "f65f4e8f65b3b30d3c71174730102c4e42504de527fde04d5a6847611579c4a0")
        assertEquals("healthmd.migration_android_frozen_api_berlin_capture", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val sample = findCase(corpus, "berlin-sleep-detail")
        val archivedRender = sample.text("render_configuration_utf8")
        assertEquals("98ccab9c04602c8edb3c8d609eee3c66c0582fb4918918f8ea3efa372aae6d12",
            sha256(archivedRender.encodeToByteArray()))
        val limitOne = "\"max_days_per_batch\":1,"
        assertEquals(2, archivedRender.split(limitOne).size)
        val ownerRender = archivedRender.replace(limitOne,
            "\"max_days_per_batch\":${FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS},")
        assertEquals("5d5a30b31a00bc7ef8f384f1957823501f2432ce9f5e7f436b9365016fb21a0f",
            sha256(ownerRender.encodeToByteArray()))

        val capture = sample.text("capture_utf8")
        assertEquals("e602ace5b868ee55b61a2c8629c2491e2c46ff4e8ea792f33d00d0dd3e268c44",
            sha256(capture.encodeToByteArray()))
        val data = Json.decodeFromString(HealthData.serializer(), capture)
        val date = LocalDate.of(2026, 10, 24)
        assertEquals(date, data.date)
        val clock = AndroidCaptureContext(ZoneId.of("Europe/Berlin"), SleepDayAttribution.NIGHT_BEGINS)
        val caller = Json.decodeFromString(ExportSettings.serializer(), sample.text("settings_utf8"))
            .copy(exportTarget = ExportTarget.API_ENDPOINT)
        assertNull(caller.executionSleepCaptureContext)
        assertFalse(caller.executionSleepCaptureAuthorityIsFrozen)
        assertEquals("", caller.apiEndpointUrl)
        assertEquals(mapOf("sleep" to "detailed"), caller.detailOverrides)
        assertFalse(caller.includeGranularData)
        val frozen = caller.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val expected = sample.getValue("native_api_plan").jsonObject
        val expectedItem = expected.getValue("items").jsonArray.single().jsonObject
        val archivedApi = Json.parseToJsonElement(archivedRender).jsonObject.getValue("api").jsonObject
        val policy = ProfileScopedAPIExportEnginePolicyResolver().resolve()
        assertEquals(ExportEngineMode.shadow, policy.mode)
        val ids = APIExportIds(expected.text("request_id"), expected.text("session_id"))
        val request = FrozenAPIExportRequest.capture(
            requestedDates = listOf(date), records = listOf(data), failedDateDetails = emptyList(),
            settings = frozen, mode = policy.mode, ids = ids, calendarTimeZone = clock.zoneId.id,
            exportedAt = Instant.parse(archivedApi.text("exported_at")),
        )
        assertEquals(7, request.maxDaysPerBatch)
        assertEquals(8_388_608uL, request.maxEncodedBytes)
        assertEquals(clock, request.captureContext)
        assertNull(request.suppliedPin)
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admits(request))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsFreshManualBerlinDetail(frozen, request))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admitsFreshManualBerlinSummary(caller, request))
        assertTrue(QualifiedForegroundApiTypeScriptShadow.admitsFreshManualBerlinDetail(caller, request))

        val native = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request)
        val rust = HealthMdRustAPIExportPlanner().plan(request).plan
        validateAPIPlan(native, request)
        validateAPIPlan(rust, request)
        assertPlan(expected, native, artifactCount = 1)
        val body = native.items.single()
        val rustBody = rust.items.single()
        assertEquals(2_679uL, native.totalByteCount)
        assertEquals(2_671uL, rust.totalByteCount)
        assertEquals(2_671uL, rustBody.byteCount)
        assertEquals("3dec825fab00db49b3ebe8917b9870c456dee0ee9b841f1b1d1c28db2eab445e", rustBody.sha256)
        assertEquals(rustBody.sha256, sha256(rustBody.content))
        assertEquals("4dc506cd3350014e60bdb9cd53415116bd3eaeb98e07f45463b6f9382e2f3168", rustBody.artifactId)
        assertEquals(body.relativePath, rustBody.relativePath)
        assertEquals(body.mediaType, rustBody.mediaType)
        assertEquals(body.writeMode, rustBody.writeMode)
        val nativeComparison = ExportArtifactPlanComparator().compare(native, rust)
        assertFalse(nativeComparison.matches)
        assertEquals(setOf(ExportArtifactMismatchDimension.ARTIFACT_ID, ExportArtifactMismatchDimension.BYTES,
            ExportArtifactMismatchDimension.BYTE_LENGTH, ExportArtifactMismatchDimension.SHA256),
            nativeComparison.dimensions)
        // Five distinct values account for all eight changed sleep endpoints.
        val timestamps = listOf(
            Triple("2026-10-24T14:54:00", "2026-10-24T12:54:00Z", 2),
            Triple("2026-10-25T07:15:00", "2026-10-25T06:15:00Z", 2),
            Triple("2026-10-24T23:30:00", "2026-10-24T21:30:00Z", 2),
            Triple("2026-10-25T00:30:00", "2026-10-24T22:30:00Z", 1),
            Triple("2026-10-24T15:40:00", "2026-10-24T13:40:00Z", 1),
        )
        var rustText = rustBody.content.decodeToString(throwOnInvalidSequence = true)
        for ((local, utc, count) in timestamps) {
            val quotedLocal = "\"$local\""
            assertEquals(count, rustText.split(quotedLocal).size - 1)
            rustText = rustText.replace(quotedLocal, "\"$utc\"")
        }
        assertArrayEquals(body.content, rustText.encodeToByteArray())
        assertEquals("c14edd45ed766acd9b3c857f4e258f15a1e17d083be8f8ef280d4710e90fd7c9",
            sha256(body.content))

        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        val core = HealthMdCoreService()
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val transports = mutableListOf<ObservedHermesTransport>()
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        var registryReads = 0
        val observer = checkNotNull(QualifiedForegroundApiTypeScriptShadow.observer(
            enabled = true,
            candidate = {
                val renderer = NativeTypeScriptApiShadowPlanner(
                    registryProvider = {
                        registryReads++
                        core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                    },
                    hostFactory = { ObservedHermesTransport(factory.create()).also(transports::add) },
                )
                APITypeScriptCandidatePlanner { supplied ->
                    assertEquals(clock.copy(exportProfileID = request.profile.publicProfileId), supplied.captureContext)
                    assertEquals(ids, supplied.ids)
                    assertSame(data, supplied.records.single())
                    assertEquals(7, supplied.maxDaysPerBatch)
                    assertEquals(8_388_608uL, supplied.maxEncodedBytes)
                    assertNull(supplied.suppliedPin)
                    assertEquals("", supplied.settings.apiEndpointUrl)
                    assertEquals("", supplied.settings.agentDataGatewayUrl)
                    renderer.plan(supplied).also { assertPlan(expected, it, artifactCount = 1) }
                }
            },
            evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
        ))
        observer.observe(request, native)
        assertEquals(1, registryReads)
        assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
        transports.single().assertExact(sample, ownerRender)
        assertArtifact(expectedItem, body)
    }

    @Test fun qualifiedApiPlannerComparesFreshMixedBodyManualArtifactThroughPackagedHermes() = runBlocking {
        verifyQualifiedApi("steps-body-bmi")
    }

    @Test fun qualifiedApiPlannerComparesFreshStepsNoDataManualRangeThroughPackagedHermes() = runBlocking {
        verifyQualifiedApiRange()
    }

    @Test fun qualifiedApiRangeCallerCancellationClosesOpenedPackagedHermes() = runBlocking {
        verifyQualifiedApiRange(cancelBeforeRenderBatch = true)
    }

    @Test fun qualifiedApiPlannerComparesFreshTwoSuccessManualRangeThroughPackagedHermes() = runBlocking {
        verifyQualifiedApiRange(twoSuccessfulDays = true)
    }

    @Test fun qualifiedApiPlannerComparesFreshThreeDayInteriorNoDataThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val owner = readCorpus(context, "android-frozen-manual-api-three-day-host-frames-v1.json",
            19079, "f4b9aace61a9a13dedbd62f365e2cfd0385a4236477bcda593fd1127b45c48c8")
        assertEquals("healthmd.synthetic_android_api_three_day_host_frames", owner.text("schema"))
        assertEquals("1", owner.text("schema_version"))
        assertEquals("ef2a0822f8655f71499f8da5d3727767a5760e01", owner.text("source_checkpoint"))
        assertEquals("1222bbde1744dd5c6ba3f8b2ab2390fe67658d32c229d199b834494d1c77c774",
            owner.text("owner_receipt_sha256"))
        assertEquals("b0ae852ae58c92889a0045366d86b963095eca487fd8af0855b2fb65cdd9c08f",
            owner.text("reversed_observation_sha256"))
        val canonicalHash = "0f96af3791b1f3f8be956a923ccd1c73ef18092f112afde137908892e59ebbd5"
        assertEquals(canonicalHash, owner.text("canonical_sha256"))
        val canonical = readCorpus(context, "android-frozen-manual-api-three-day-native-capture-v1.json", 26456, canonicalHash)
        assertEquals("healthmd.migration.android-v4-manual-api-three-day-native", canonical.text("schema"))
        assertEquals("1", canonical.text("schema_version"))
        assertEquals("665cb3c62b05421f42fd6e91077c0518f90ee5c5", canonical.text("source_checkpoint"))
        val row = canonical.getValue("case").jsonObject
        assertEquals("utc-three-days-interior-no-health-data", row.text("id"))
        val captured = row.getValue("captured_request").jsonObject
        val requestedDates = captured.getValue("requested_dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) }
        assertEquals(listOf("2026-07-10", "2026-07-11", "2026-07-12"), requestedDates.map(LocalDate::toString))
        val records = captured.getValue("records_utf8").jsonArray.map {
            Json.decodeFromString(HealthData.serializer(), it.jsonPrimitive.content)
        }
        assertEquals(listOf(requestedDates.first(), requestedDates.last()), records.map(HealthData::date))
        assertEquals(listOf(1, 3), records.map { it.activity.steps })
        val failed = captured.getValue("failed_date_details").jsonArray.single().jsonObject
        val failedDate = LocalDate.parse(failed.text("date"))
        assertEquals(requestedDates[1], failedDate)
        assertEquals("NO_HEALTH_DATA", failed.text("reason"))
        assertEquals(JsonNull, failed.getValue("error_details"))
        val failedDates = listOf(FailedDateDetail(failedDate, ExportFailureReason.NO_HEALTH_DATA))
        val capture = AndroidCaptureContext(ZoneId.of(captured.text("calendar_time_zone")), SleepDayAttribution.NIGHT_BEGINS)
        assertEquals(ZoneId.of("UTC"), capture.zoneId)
        val settings = Json.decodeFromString(ExportSettings.serializer(), captured.text("settings_utf8")).copy(
            executionSleepCaptureContext = capture,
            executionSleepCaptureAuthorityIsFrozen = true,
        )
        assertEquals(ExportTarget.API_ENDPOINT, settings.exportTarget)
        assertEquals(DataTypeSelection().deselectAll().copy(activity = true), settings.dataTypes)
        assertEquals("shadow", captured.text("mode"))
        assertEquals(JsonNull, captured.getValue("supplied_pin_json"))
        val policy = ProfileScopedAPIExportEnginePolicyResolver().resolve()
        assertEquals(ExportEngineMode.shadow, policy.mode)
        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        val ids = APIExportIds(captured.text("request_id"), captured.text("session_id"))
        val expected = Json.parseToJsonElement(row.text("native_api_plan_utf8")).jsonObject
        val full = Json.parseToJsonElement(row.text("artifact_plan_utf8")).jsonObject
        val items = full.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(listOf("122", "122", "1446"), items.map { it.text("byte_count") })
        assertEquals(listOf("overwrite", "overwrite", "api_post"), items.map { it.text("write_mode") })
        assertEquals("1690", full.text("total_byte_count"))
        assertEquals("1446", expected.text("total_byte_count"))
        assertEquals("9178a1b486b80d98b8112c848073f86df99eb2f5e6de09844120720c8b35bd26",
            sha256(row.text("native_api_body_utf8").encodeToByteArray()))
        val semantic = row.text("semantic_result_utf8").encodeToByteArray()
        assertEquals(988, semantic.size)
        assertEquals("37a8530843903a964f5a9b17d1da0c70ea1f9df3edc1474c11594b36fe440e2d", sha256(semantic))
        val frames = owner.getValue("frames").jsonArray.map { it.jsonArray }
        assertEquals(26, frames.size)

        val core = HealthMdCoreService()
        val native = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter()))
        val rust = HealthMdRustAPIExportPlanner(coreService = core)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val hosts = mutableListOf<SubsetFrameWitness>()
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        var candidateCreations = 0
        var registryReads = 0
        var candidatePlan: ExportArtifactPlan? = null
        val observer = checkNotNull(QualifiedForegroundApiTypeScriptShadow.observer(
            enabled = QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild(),
            candidate = {
                candidateCreations++
                val planner = NativeTypeScriptApiShadowPlanner(
                    TypeScriptApiShadowRegistryProvider { request ->
                        registryReads++
                        core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                    },
                    TypeScriptDailyShadowHostFactory {
                        SubsetFrameWitness(factory.create(), frames, expectedUploads = 5).also(hosts::add)
                    },
                )
                APITypeScriptCandidatePlanner { supplied ->
                    assertEquals(capture.copy(exportProfileID = supplied.profile.publicProfileId), supplied.captureContext)
                    assertEquals(records.size, supplied.records.size)
                    records.zip(supplied.records).forEach { (original, candidate) -> assertSame(original, candidate) }
                    assertEquals(requestedDates, supplied.requestedDates)
                    assertEquals(failedDates, supplied.failedDateDetails)
                    assertEquals(ids, supplied.ids)
                    assertNull(supplied.suppliedPin)
                    assertEquals("", supplied.settings.apiEndpointUrl)
                    assertEquals("", supplied.settings.agentDataGatewayUrl)
                    planner.plan(supplied).also { candidatePlan = it }
                }
            },
            evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
        ))

        suspend fun compare(callerDates: List<LocalDate>, admitted: Boolean) {
            // The runner checks the original order, then normalizes before freezing the native request.
            val callerEligible = QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(callerDates, settings)
            assertEquals(admitted, callerEligible)
            val request = FrozenAPIExportRequest.capture(
                requestedDates = callerDates.distinct().sorted(), records = records, failedDateDetails = failedDates,
                settings = settings, mode = policy.mode, ids = ids, calendarTimeZone = capture.zoneId.id,
                exportedAt = Instant.parse(captured.text("exported_at")),
            )
            assertEquals(requestedDates, request.requestedDates)
            assertTrue(QualifiedForegroundApiTypeScriptShadow.admits(request))
            assertEquals(capture, request.captureContext)
            assertEquals(captured.text("max_days_per_batch").toInt(), request.maxDaysPerBatch)
            assertEquals(captured.text("max_encoded_bytes_decimal").toULong(), request.maxEncodedBytes)
            val incumbent = native.plan(request)
            val retained = rust.plan(request).plan
            validateAPIPlan(incumbent, request)
            validateAPIPlan(retained, request)
            assertPlan(expected, incumbent, artifactCount = 1)
            assertPlan(expected, retained, artifactCount = 1)
            if (callerEligible) observer.observe(request, incumbent)
            assertPlan(expected, incumbent, artifactCount = 1)
        }

        compare(requestedDates.reversed(), admitted = false)
        assertEquals(0, candidateCreations)
        assertEquals(0, registryReads)
        assertTrue(hosts.isEmpty())
        assertTrue(evidence.isEmpty())
        assertNull(candidatePlan)
        compare(requestedDates, admitted = true)
        assertEquals(1, candidateCreations)
        assertEquals(1, registryReads)
        assertPlan(expected, checkNotNull(candidatePlan), artifactCount = 1)
        assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
        hosts.single().assertComplete()
    }

    @Test fun qualifiedApiPlannerComparesContiguousSuccessfulRangesThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val corpus = readPinnedCorpus(context, "android-frozen-manual-api-contiguous-success-host-frames-v1.json", 235306, "72a8e0220dd9427a0a00276d2e1433a44163ce29247ece8a6cd070cdde8b2397")
        assertEquals("healthmd.synthetic_android_api_contiguous_success_host_frames", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        assertEquals("40e3c5ace6df464d7f29871e31c10244282aa002", corpus.text("source_checkpoint"))
        assertEquals("9694a6de00cfcf89e2f5fed1c52cab6261c0d9d0227a63b0f4bd1e82484eb02e", corpus.text("owner_receipt_sha256"))
        val rows = corpus.getValue("cases").jsonArray.map { it.jsonObject }
        assertEquals((3..7).map(Int::toString), rows.map { it.text("day_count") })
        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        val mode = ProfileScopedAPIExportEnginePolicyResolver().resolve().mode
        assertEquals(ExportEngineMode.shadow, mode)
        val core = HealthMdCoreService()
        val native = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter()))
        val rust = HealthMdRustAPIExportPlanner(coreService = core)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)

        for ((index, row) in rows.withIndex()) {
            val count = index + 3
            val capture = row.getValue("request").jsonObject
            val dates = capture.getValue("dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) }
            val records = capture.getValue("records_utf8").jsonArray.map {
                Json.decodeFromString(HealthData.serializer(), it.jsonPrimitive.content)
            }
            assertEquals((0L until count.toLong()).map(LocalDate.of(2026, 7, 27)::plusDays), dates)
            assertEquals(dates, records.map(HealthData::date))
            assertEquals((1..count).map { it * 11 }, records.map { it.activity.steps })
            assertEquals("0", capture.text("failure_count"))
            assertEquals(JsonNull, capture.getValue("supplied_pin"))
            assertEquals(JsonNull, capture.getValue("capture_profile_id"))
            assertEquals("UTC", capture.text("clock_zone"))
            assertEquals("NIGHT_BEGINS", capture.text("capture_sleep_day_attribution"))
            val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
            val settings = Json.decodeFromString(ExportSettings.serializer(), capture.text("settings_utf8")).copy(
                executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true,
            )
            assertEquals(ExportTarget.API_ENDPOINT, settings.exportTarget)
            assertEquals(DataTypeSelection().deselectAll().copy(activity = true), settings.dataTypes)
            val ids = APIExportIds(capture.text("request_id"), capture.text("session_id"))
            val expected = Json.parseToJsonElement(row.text("native_plan_utf8")).jsonObject
            val full = Json.parseToJsonElement(row.text("full_rust_plan_utf8")).jsonObject
            val items = full.getValue("items").jsonArray.map { it.jsonObject }
            val post = items.last()
            assertEquals(List(count) { "overwrite" } + "api_post", items.map { it.text("write_mode") })
            assertEquals(dates.map { "health/$it.json" } + "api/${ids.requestId}-0000.json",
                items.map { it.text("relative_path") })
            assertEquals(listOf(post), expected.getValue("items").jsonArray)
            assertEquals(listOf("1818", "2296", "2774", "3252", "3730")[index], post.text("byte_count"))
            val expectedBody = row.text("native_post_utf8").encodeToByteArray()
            assertArrayEquals(expectedBody, Base64.getDecoder().decode(post.text("content_base64")))
            val frames = row.getValue("frames").jsonArray.map { it.jsonArray }
            assertEquals(5 * count + 16, frames.size)
            val hosts = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            var calls = 0
            var reads = 0
            var selected: ExportArtifactPlan? = null
            val observer = checkNotNull(QualifiedForegroundApiTypeScriptShadow.observer(
                enabled = true,
                candidate = {
                    val planner = NativeTypeScriptApiShadowPlanner(
                        TypeScriptApiShadowRegistryProvider { request ->
                            reads++
                            core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                        },
                        TypeScriptDailyShadowHostFactory {
                            SubsetFrameWitness(factory.create(), frames, expectedUploads = count + 3).also(hosts::add)
                        },
                    )
                    APITypeScriptCandidatePlanner { supplied ->
                        calls++
                        assertEquals(clock.copy(exportProfileID = supplied.profile.publicProfileId), supplied.captureContext)
                        assertEquals(ids, supplied.ids)
                        assertEquals(dates, supplied.requestedDates)
                        assertEquals(records.size, supplied.records.size)
                        records.zip(supplied.records).forEach { (original, actual) -> assertSame(original, actual) }
                        assertNull(supplied.suppliedPin)
                        assertTrue(supplied.failedDateDetails.isEmpty())
                        assertEquals("", supplied.settings.apiEndpointUrl)
                        assertEquals("", supplied.settings.agentDataGatewayUrl)
                        planner.plan(supplied).also { selected = it }
                    }
                },
                evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
            ))
            suspend fun compare(callerDates: List<LocalDate>, eligible: Boolean) {
                val admitted = QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(callerDates, settings)
                assertEquals(eligible, admitted)
                val request = FrozenAPIExportRequest.capture(
                    requestedDates = callerDates.distinct().sorted(), records = records, failedDateDetails = emptyList(),
                    settings = settings, mode = mode, ids = ids, calendarTimeZone = clock.zoneId.id,
                    exportedAt = Instant.parse(capture.text("exported_at")),
                )
                assertEquals(dates, request.requestedDates)
                assertEquals(clock, request.captureContext)
                assertEquals(capture.text("max_days_per_batch").toInt(), request.maxDaysPerBatch)
                assertEquals(capture.text("max_encoded_bytes_decimal").toULong(), request.maxEncodedBytes)
                assertTrue(QualifiedForegroundApiTypeScriptShadow.admits(request))
                val incumbent = native.plan(request)
                val retained = rust.plan(request).plan
                validateAPIPlan(incumbent, request)
                validateAPIPlan(retained, request)
                assertPlan(expected, incumbent, artifactCount = 1)
                assertPlan(expected, retained, artifactCount = 1)
                assertTrue(ExportArtifactPlanComparator().compare(incumbent, retained).matches)
                if (admitted) observer.observe(request, incumbent)
                assertArrayEquals(expectedBody, incumbent.items.single().content)
            }
            if (count == 5) {
                compare(dates.reversed(), eligible = false)
                assertEquals(0, calls)
                assertEquals(0, reads)
                assertTrue(hosts.isEmpty() && evidence.isEmpty())
                assertNull(selected)
            }
            compare(dates, eligible = true)
            assertEquals(1, calls)
            assertEquals(1, reads)
            val matched = checkNotNull(selected)
            assertPlan(expected, matched, artifactCount = 1)
            assertArrayEquals(expectedBody, matched.items.single().content)
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            hosts.single().assertComplete()
        }
    }

    @Test fun qualifiedApiPlannerComparesFreshEightDayDefaultSplitThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val owner = readCorpus(context, "android-frozen-manual-api-eight-day-host-frames-v1.json",
            47156, "6132790241682fa1ba8a84e55926023162b375c7245ad7d76eb70f805334e46f")
        assertEquals("healthmd.synthetic_android_api_eight_day_host_frames", owner.text("schema"))
        assertEquals("1", owner.text("schema_version"))
        assertEquals("c6ff3a477ccfd9dcc5e5cffcc3bb92d25a7e0931", owner.text("source_checkpoint"))
        assertEquals("c372a459834b112d6555c21326994d61718a7d1c7b94364457b4ab71e021e6d6",
            owner.text("owner_receipt_sha256"))
        assertEquals("b07849771d548114ee2dd84b298f77379c3fa92408b704afa6a6113bc99a470c",
            owner.text("reversed_observation_sha256"))
        val canonicalHash = "f0f2dea27360dce566ecdd2fe90e0f67579deafec922a39eaf6eb6d6f080f6c2"
        assertEquals(canonicalHash, owner.text("canonical_sha256"))
        val canonical = readCorpus(context, "android-frozen-manual-api-eight-day-native-capture-v1.json", 46371, canonicalHash)
        assertEquals("healthmd.migration.android-v4-manual-api-eight-day-native", canonical.text("schema"))
        assertEquals("1", canonical.text("schema_version"))
        assertEquals("e41dfa4b300c65ab72103d0299a71861e68456e8", canonical.text("source_checkpoint"))
        val row = canonical.getValue("case").jsonObject
        assertEquals("eight-utc-days-default-seven-plus-one", row.text("id"))
        val captured = row.getValue("captured_request").jsonObject
        val dates = captured.getValue("dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) }
        assertEquals((0L until 8L).map(LocalDate.of(2026, 7, 27)::plusDays), dates)
        val records = captured.getValue("records_utf8").jsonArray.map { Json.decodeFromString(HealthData.serializer(), it.jsonPrimitive.content) }
        assertEquals(dates, records.map(HealthData::date))
        assertEquals((1..8).map { it * 11 }, records.map { it.activity.steps })
        assertEquals("0", captured.text("failure_count"))
        assertEquals(JsonNull, captured.getValue("supplied_pin"))
        val capture = AndroidCaptureContext(ZoneId.of(captured.text("clock_zone")), SleepDayAttribution.NIGHT_BEGINS)
        assertEquals(ZoneId.of("UTC"), capture.zoneId)
        val settings = Json.decodeFromString(ExportSettings.serializer(), captured.text("settings_utf8")).copy(
            executionSleepCaptureContext = capture, executionSleepCaptureAuthorityIsFrozen = true,
        )
        assertEquals(ExportTarget.API_ENDPOINT, settings.exportTarget)
        assertEquals(DataTypeSelection().deselectAll().copy(activity = true), settings.dataTypes)
        val policy = ProfileScopedAPIExportEnginePolicyResolver().resolve()
        assertEquals(ExportEngineMode.shadow, policy.mode)
        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        val ids = APIExportIds(captured.text("request_id"), captured.text("session_id"))
        val expected = Json.parseToJsonElement(row.text("native_api_plan_utf8")).jsonObject
        val full = Json.parseToJsonElement(row.text("artifact_plan_utf8")).jsonObject
        val items = full.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(List(8) { "123" } + listOf("3730", "862"), items.map { it.text("byte_count") })
        assertEquals(List(8) { "overwrite" } + listOf("api_post", "api_post"), items.map { it.text("write_mode") })
        assertEquals("5576", full.text("total_byte_count"))
        assertEquals("4592", expected.text("total_byte_count"))
        assertEquals(items.drop(8), expected.getValue("items").jsonArray.map { it.jsonObject })
        val semantic = row.text("semantic_result_utf8").encodeToByteArray()
        assertEquals(2682, semantic.size)
        assertEquals("5398800d509e6e6e4b683293da0f8ceb4afd903ff16287d4d7fccaaee4249372", sha256(semantic))
        val frames = owner.getValue("frames").jsonArray.map { it.jsonArray }
        assertEquals(58, frames.size)

        val core = HealthMdCoreService()
        val native = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter()))
        val rust = HealthMdRustAPIExportPlanner(coreService = core)
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val hosts = mutableListOf<SubsetFrameWitness>()
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        var candidates = 0
        var registryReads = 0
        var candidatePlan: ExportArtifactPlan? = null
        val observer = checkNotNull(QualifiedForegroundApiTypeScriptShadow.observer(
            enabled = QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild(),
            candidate = {
                candidates++
                val planner = NativeTypeScriptApiShadowPlanner(
                    TypeScriptApiShadowRegistryProvider { request ->
                        registryReads++
                        core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                    },
                    TypeScriptDailyShadowHostFactory {
                        SubsetFrameWitness(factory.create(), frames, expectedUploads = 11).also(hosts::add)
                    },
                )
                APITypeScriptCandidatePlanner { supplied ->
                    assertEquals(capture.copy(exportProfileID = supplied.profile.publicProfileId), supplied.captureContext)
                    assertEquals(records.size, supplied.records.size)
                    records.zip(supplied.records).forEach { (sample, candidate) -> assertSame(sample, candidate) }
                    assertEquals(dates, supplied.requestedDates)
                    assertTrue(supplied.failedDateDetails.isEmpty())
                    assertEquals(ids, supplied.ids)
                    assertNull(supplied.suppliedPin)
                    assertEquals("", supplied.settings.apiEndpointUrl)
                    assertEquals("", supplied.settings.agentDataGatewayUrl)
                    planner.plan(supplied).also { candidatePlan = it }
                }
            },
            evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
        ))

        suspend fun compare(callerDates: List<LocalDate>, admitted: Boolean) {
            // The native runner checks original date admission before creating its sorted snapshot.
            val callerEligible = QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(callerDates, settings)
            assertEquals(admitted, callerEligible)
            val request = FrozenAPIExportRequest.capture(
                requestedDates = callerDates.distinct().sorted(), records = records, failedDateDetails = emptyList(),
                settings = settings, mode = policy.mode, ids = ids, calendarTimeZone = capture.zoneId.id,
                exportedAt = Instant.parse(captured.text("exported_at")),
            )
            assertEquals(dates, request.requestedDates)
            assertEquals(capture, request.captureContext)
            assertEquals(captured.text("max_days_per_batch").toInt(), request.maxDaysPerBatch)
            assertEquals(captured.text("max_encoded_bytes_decimal").toULong(), request.maxEncodedBytes)
            assertTrue(QualifiedForegroundApiTypeScriptShadow.admits(request))
            val incumbent = native.plan(request)
            val retained = rust.plan(request).plan
            validateAPIPlan(incumbent, request)
            validateAPIPlan(retained, request)
            assertPlan(expected, incumbent, artifactCount = 2)
            assertPlan(expected, retained, artifactCount = 2)
            assertTrue(ExportArtifactPlanComparator().compare(incumbent, retained).matches)
            if (callerEligible) observer.observe(request, incumbent)
            assertPlan(expected, incumbent, artifactCount = 2)
        }

        compare(dates.reversed(), admitted = false)
        assertEquals(0, candidates)
        assertEquals(0, registryReads)
        assertTrue(hosts.isEmpty())
        assertTrue(evidence.isEmpty())
        assertNull(candidatePlan)
        compare(dates, admitted = true)
        assertEquals(1, candidates)
        assertEquals(1, registryReads)
        val selected = checkNotNull(candidatePlan)
        assertPlan(expected, selected, artifactCount = 2)
        row.getValue("native_api_bodies_utf8").jsonArray.zip(selected.items).forEach { (body, artifact) ->
            assertArrayEquals(body.jsonPrimitive.content.encodeToByteArray(), artifact.content)
        }
        assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
        hosts.single().assertComplete()
    }

    @Test fun qualifiedScheduledMixedBodyComparesCreatedJournalThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val captures = readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
        val api = readCorpus(context, "android-frozen-api-native-capture-v1.json", 138816,
            "421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e")
        val sample = findCase(captures, "steps-body-bmi")
        val row = api.getValue("cases").jsonArray.map { it.jsonObject }.single { it.text("case_id") == "steps-body-bmi" }
        val variant = row.getValue("variants").jsonArray.map { it.jsonObject }.single {
            it.text("max_encoded_bytes") == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES.toString()
        }
        val expected = variant.getValue("native_api_plan").jsonObject
        val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        val dates = listOf(data.date)
        val capture = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val core = HealthMdCoreService()
        val profile = AndroidExportProfile.android_frozen_v4
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, "UTC", core.checkReadiness(), registry)
        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        val settings = ExportSettings(
            exportTarget = ExportTarget.API_ENDPOINT, scheduledExportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = "https://synthetic.invalid/scheduled-mixed-body",
            dataTypes = DataTypeSelection().deselectAll().copy(activity = true, body = true),
            includeMetadata = true, groupByCategory = true, includeGranularData = false,
        )
        val snapshot = AndroidExportSettingsSnapshot.capture(settings, pin, capture.zoneId, capture)
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(snapshot)
        val accepted = AndroidExportSettingsSnapshotCodec.decodeScheduled(snapshotJson).restoreOnto(settings)
            .copy(executionEnginePin = pin)
        val request = FrozenAPIExportRequest.capture(
            dates, listOf(data), emptyList(), accepted, ExportEngineMode.shadow,
            APIExportIds(expected.text("request_id"), expected.text("session_id")), "UTC",
            Instant.parse(row.text("exported_at")),
        )
        val id = "profile-api-synthetic-created-mixed-body"
        assertTrue(QualifiedScheduledMixedBodyApiComparison.admits(request, id, snapshotJson, settings.apiEndpointUrl))
        assertFalse(QualifiedScheduledMixedBodyApiComparison.admits(request, id, null, settings.apiEndpointUrl))
        assertFalse(QualifiedScheduledMixedBodyApiComparison.admits(request, "manual", snapshotJson, settings.apiEndpointUrl))
        assertNull(QualifiedScheduledApiTypeScriptShadow.freshWorker(id, dates, accepted, snapshotJson, true))

        val incumbent = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request)
        val rust = HealthMdRustAPIExportPlanner(coreService = core)
        val retained = rust.plan(request)
        assertPlan(expected, incumbent, artifactCount = 1)
        assertEquals(pin, retained.pin)
        assertEquals(1096uL, retained.plan.totalByteCount)
        assertEquals("1ec39a413caeed60bf2b2a9c9a72e770afeec3f15d795a02027f77aef549389a",
            sha256(retained.plan.items.single().content))
        assertEquals(setOf(ExportArtifactMismatchDimension.ARTIFACT_ID, ExportArtifactMismatchDimension.BYTE_LENGTH,
            ExportArtifactMismatchDimension.SHA256, ExportArtifactMismatchDimension.BYTES),
            ExportArtifactPlanComparator().compare(incumbent, retained.plan).dimensions)

        val root = java.nio.file.Files.createTempDirectory(context.noBackupFilesDir.toPath(), "synthetic-mixed-api-").toFile()
        try {
            val ownedContext = object : android.content.ContextWrapper(context) {
                override fun getNoBackupFilesDir(): java.io.File = root
            }
            val store = com.healthmd.data.export.FileAPIExportOperationStore(ownedContext)
            val item = incumbent.items.single()
            val journal = com.healthmd.data.export.DurableAPIExportOperation(
                operationId = id, destinationFingerprint = "a".repeat(64), mode = request.mode,
                enginePinJson = ExportEnginePinCodec.encodeCanonical(pin), settingsSnapshotJson = snapshotJson,
                requestedDates = dates, recordDates = dates.toSet(), captureFailures = emptyList(),
                batches = listOf(com.healthmd.data.export.DurableAPIExportBatch(0, item.relativePath, dates, item.content)),
            )
            assertNull(store.load(id))
            assertEquals(com.healthmd.data.export.APIExportCreationDisposition.CREATED, store.createWithDisposition(journal))
            val reopened = com.healthmd.data.export.FileAPIExportOperationStore(ownedContext)
            val afterCreate = checkNotNull(reopened.load(id))
            assertTrue(journal.immutableContentEquals(afterCreate))
            assertEquals(0, afterCreate.acknowledgedBatchCount)
            assertEquals(1061, afterCreate.batches.single().byteCount)
            assertEquals("46addd7fa084e9883506cada2c206329abdc355de764fbfb103e00162ea1e0d4",
                afterCreate.batches.single().sha256)
            val refusal = QualifiedScheduledMixedBodyApiComparison(project = { retained },
                candidate = { error("Crossed projection opened a candidate") },
                evidence = { error("Crossed projection emitted comparison evidence") })
            refusal.observe(request, incumbent)

            val factory = nativeTypeScriptDailyShadowHostFactory(context)
            val transports = mutableListOf<ObservedHermesTransport>()
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            var projections = 0
            val observer = QualifiedScheduledMixedBodyApiComparison(
                project = { supplied ->
                    assertSame(request, supplied)
                    assertTrue(journal.immutableContentEquals(checkNotNull(reopened.load(id))))
                    projections++
                    rust.compareNativeUnits(supplied).also { result ->
                        assertEquals(pin, result.pin)
                        assertPlan(expected, result.plan, artifactCount = 1)
                    }
                },
                candidate = { currentRegistry ->
                    assertEquals(registry, currentRegistry)
                    val planner = NativeTypeScriptApiShadowPlanner({ currentRegistry },
                        TypeScriptDailyShadowHostFactory { ObservedHermesTransport(factory.create()).also(transports::add) })
                    APITypeScriptCandidatePlanner { supplied ->
                        assertNull(supplied.suppliedPin)
                        assertEquals(request.ids, supplied.ids)
                        assertSame(data, supplied.records.single())
                        planner.plan(supplied).also { assertPlan(expected, it, artifactCount = 1) }
                    }
                },
                evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
            )
            observer.observe(request, incumbent)
            assertEquals(1, projections)
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            val render = variant.text("render_configuration_utf8").replace(
                "\"max_days_per_batch\":1,", "\"max_days_per_batch\":7,",
            )
            assertEquals("fc19d24d863ae8b133560f0518cc95195f74bb423c9c9be7e8b9c166299a4c9f",
                sha256(render.encodeToByteArray()))
            transports.single().assertExact(variant, render)
            assertEquals(com.healthmd.data.export.APIExportCreationDisposition.ALREADY_PRESENT,
                reopened.createWithDisposition(journal))
            val afterComparison = checkNotNull(reopened.load(id))
            assertTrue(afterCreate.immutableContentEquals(afterComparison))
            assertEquals(0, afterComparison.acknowledgedBatchCount)
        } finally {
            check(root.deleteRecursively())
        }
    }

    @Test fun qualifiedScheduledCreatedJournalComparesEightDayNativePlanThroughPackagedHermes() = runBlocking {
        val context = isolatedContext()
        val owner = readCorpus(context, "android-frozen-manual-api-eight-day-host-frames-v1.json",
            47156, "6132790241682fa1ba8a84e55926023162b375c7245ad7d76eb70f805334e46f")
        assertEquals("healthmd.synthetic_android_api_eight_day_host_frames", owner.text("schema"))
        assertEquals("1", owner.text("schema_version"))
        assertEquals("c6ff3a477ccfd9dcc5e5cffcc3bb92d25a7e0931", owner.text("source_checkpoint"))
        assertEquals("c372a459834b112d6555c21326994d61718a7d1c7b94364457b4ab71e021e6d6",
            owner.text("owner_receipt_sha256"))
        assertEquals("b07849771d548114ee2dd84b298f77379c3fa92408b704afa6a6113bc99a470c",
            owner.text("reversed_observation_sha256"))
        val canonicalHash = "f0f2dea27360dce566ecdd2fe90e0f67579deafec922a39eaf6eb6d6f080f6c2"
        assertEquals(canonicalHash, owner.text("canonical_sha256"))
        val canonical = readCorpus(context, "android-frozen-manual-api-eight-day-native-capture-v1.json", 46371, canonicalHash)
        assertEquals("healthmd.migration.android-v4-manual-api-eight-day-native", canonical.text("schema"))
        assertEquals("1", canonical.text("schema_version"))
        assertEquals("e41dfa4b300c65ab72103d0299a71861e68456e8", canonical.text("source_checkpoint"))
        val row = canonical.getValue("case").jsonObject
        assertEquals("eight-utc-days-default-seven-plus-one", row.text("id"))
        val captured = row.getValue("captured_request").jsonObject
        val dates = captured.getValue("dates").jsonArray.map { LocalDate.parse(it.jsonPrimitive.content) }
        assertEquals((0L until 8L).map(LocalDate.of(2026, 7, 27)::plusDays), dates)
        val records = captured.getValue("records_utf8").jsonArray.map { Json.decodeFromString(HealthData.serializer(), it.jsonPrimitive.content) }
        assertEquals(dates, records.map(HealthData::date))
        assertEquals((1..8).map { it * 11 }, records.map { it.activity.steps })
        assertEquals("0", captured.text("failure_count"))
        assertEquals(JsonNull, captured.getValue("supplied_pin"))
        val capture = AndroidCaptureContext(ZoneId.of(captured.text("clock_zone")), SleepDayAttribution.NIGHT_BEGINS)
        assertEquals(ZoneId.of("UTC"), capture.zoneId)
        val settings = Json.decodeFromString(ExportSettings.serializer(), captured.text("settings_utf8")).copy(
            executionSleepCaptureContext = capture, executionSleepCaptureAuthorityIsFrozen = true,
        )
        assertEquals(ExportTarget.API_ENDPOINT, settings.exportTarget)
        assertEquals(DataTypeSelection().deselectAll().copy(activity = true), settings.dataTypes)
        val policy = ProfileScopedAPIExportEnginePolicyResolver().resolve()
        assertEquals(ExportEngineMode.shadow, policy.mode)
        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        val ids = APIExportIds(captured.text("request_id"), captured.text("session_id"))
        val expected = Json.parseToJsonElement(row.text("native_api_plan_utf8")).jsonObject
        val full = Json.parseToJsonElement(row.text("artifact_plan_utf8")).jsonObject
        val items = full.getValue("items").jsonArray.map { it.jsonObject }
        assertEquals(List(8) { "123" } + listOf("3730", "862"), items.map { it.text("byte_count") })
        assertEquals(List(8) { "overwrite" } + listOf("api_post", "api_post"), items.map { it.text("write_mode") })
        assertEquals("5576", full.text("total_byte_count"))
        assertEquals("4592", expected.text("total_byte_count"))
        assertEquals(items.drop(8), expected.getValue("items").jsonArray.map { it.jsonObject })
        val semantic = row.text("semantic_result_utf8").encodeToByteArray()
        assertEquals(2682, semantic.size)
        assertEquals("5398800d509e6e6e4b683293da0f8ceb4afd903ff16287d4d7fccaaee4249372", sha256(semantic))
        val frames = owner.getValue("frames").jsonArray.map { it.jsonArray }
        assertEquals(58, frames.size)

        val core = HealthMdCoreService()
        val readiness = core.checkReadiness()
        assertTrue(readiness.isReady)
        val profile = AndroidExportProfile.android_frozen_v4
        val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
        val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, "UTC", readiness, registry)
        val endpoint = "https://synthetic.invalid/manual-eight-day"
        val nativeSettings = settings.copy(apiEndpointUrl = endpoint, scheduledExportTarget = ExportTarget.API_ENDPOINT)
        val snapshot = AndroidExportSettingsSnapshot.capture(nativeSettings, pin, capture.zoneId, capture)
        val snapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(snapshot)
        val accepted = AndroidExportSettingsSnapshotCodec.decodeScheduled(snapshotJson).restoreOnto(nativeSettings)
            .copy(executionEnginePin = pin)
        assertTrue(accepted.executionEngineAuthorityIsFrozen)
        assertEquals(pin, accepted.executionEnginePin)
        val pinJson = ExportEnginePinCodec.encodeCanonical(pin)
        val request = FrozenAPIExportRequest.capture(
            requestedDates = dates, records = records, failedDateDetails = emptyList(), settings = accepted,
            mode = policy.mode, ids = ids, calendarTimeZone = "UTC",
            exportedAt = Instant.parse(captured.text("exported_at")),
        )
        val native = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request)
        val retained = HealthMdRustAPIExportPlanner(coreService = core).plan(request).plan
        validateAPIPlan(native, request)
        validateAPIPlan(retained, request)
        assertPlan(expected, native, artifactCount = 2)
        assertPlan(expected, retained, artifactCount = 2)
        assertTrue(ExportArtifactPlanComparator().compare(native, retained).matches)

        // Only this owned child of the isolated package's noBackup directory may be removed.
        val root = java.io.File(context.noBackupFilesDir, "scheduled-created-hermes-${java.util.UUID.randomUUID()}")
        check(root.mkdir())
        try {
            val ownedContext = object : android.content.ContextWrapper(context) {
                override fun getNoBackupFilesDir(): java.io.File = root
            }
            val operationId = "profile-api-synthetic-created-eight-day"
            val ownerMarker = checkNotNull(QualifiedScheduledApiTypeScriptShadow.freshWorker(
                operationId, dates, accepted, snapshotJson, isFirstAttempt = true,
            ))
            val journal = com.healthmd.data.export.DurableAPIExportOperation(
                operationId = operationId,
                destinationFingerprint = checkNotNull(com.healthmd.domain.model.APIExportEndpoint.fingerprint(endpoint)),
                mode = request.mode, enginePinJson = pinJson, settingsSnapshotJson = snapshotJson,
                requestedDates = dates, recordDates = dates.toSet(), captureFailures = emptyList(),
                batches = native.items.mapIndexed { index, item ->
                    com.healthmd.data.export.DurableAPIExportBatch(index, item.relativePath,
                        if (index == 0) dates.take(7) else dates.takeLast(1), item.content)
                },
            )
            fun verifyJournal(actual: com.healthmd.data.export.DurableAPIExportOperation) {
                assertEquals(operationId, actual.operationId)
                assertEquals(0, actual.acknowledgedBatchCount)
                assertEquals(pinJson, actual.enginePinJson)
                assertEquals(snapshotJson, actual.settingsSnapshotJson)
                assertEquals(dates, actual.requestedDates)
                assertEquals(dates.toSet(), actual.recordDates)
                assertTrue(actual.captureFailures.isEmpty())
                assertTrue(journal.immutableContentEquals(actual))
                assertEquals(listOf(3730, 862), actual.batches.map { it.byteCount })
                native.items.zip(actual.batches).forEach { (item, batch) -> assertArrayEquals(item.content, batch.bytes) }
            }
            val factory = nativeTypeScriptDailyShadowHostFactory(context)
            val hosts = mutableListOf<SubsetFrameWitness>()
            val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
            var candidates = 0
            var registryReads = 0
            var candidatePlan: ExportArtifactPlan? = null
            val store = com.healthmd.data.export.FileAPIExportOperationStore(ownedContext)
            val observer = checkNotNull(QualifiedScheduledApiTypeScriptShadow.observer(
                enabled = true,
                candidate = { actualPin, nativeRegistry ->
                    candidates++
                    assertEquals(pin, actualPin)
                    assertEquals(registry, nativeRegistry)
                    verifyJournal(checkNotNull(com.healthmd.data.export.FileAPIExportOperationStore(ownedContext).load(operationId)))
                    val planner = NativeTypeScriptApiShadowPlanner(
                        registryProvider = { supplied ->
                            registryReads++
                            assertNull(supplied.suppliedPin)
                            nativeRegistry
                        },
                        hostFactory = { SubsetFrameWitness(factory.create(), frames, expectedUploads = 11).also(hosts::add) },
                    )
                    APITypeScriptCandidatePlanner { supplied ->
                        assertEquals(ids, supplied.ids)
                        assertEquals(dates, supplied.requestedDates)
                        assertEquals(records, supplied.records)
                        assertNull(supplied.suppliedPin)
                        assertFalse(supplied.settings.executionEngineAuthorityIsFrozen)
                        assertEquals("", supplied.settings.apiEndpointUrl)
                        assertEquals("", supplied.settings.agentDataGatewayUrl)
                        planner.plan(supplied).also { candidatePlan = it }
                    }
                },
                evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
            ))
            assertNull(store.load(operationId))
            // Unmarked calls have no candidate authority, even with a valid native pin and plan.
            observer.observe(request, native)
            assertEquals(0, candidates)
            val created = store.createWithDisposition(journal)
            assertEquals(com.healthmd.data.export.APIExportCreationDisposition.CREATED, created)
            verifyJournal(checkNotNull(com.healthmd.data.export.FileAPIExportOperationStore(ownedContext).load(operationId)))
            if (created == com.healthmd.data.export.APIExportCreationDisposition.CREATED) {
                QualifiedScheduledApiTypeScriptShadow.withCreatedJournal(ownerMarker, operationId, snapshotJson, pinJson) {
                    observer.observe(request, native)
                }
            }
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertPlan(expected, checkNotNull(candidatePlan), artifactCount = 2)
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
            hosts.single().assertComplete()
            assertEquals(pin, request.suppliedPin)
            assertEquals(endpoint, accepted.apiEndpointUrl)
            assertEquals(accepted.copy(apiEndpointUrl = ""), request.settings)
            assertPlan(expected, native, artifactCount = 2)
            verifyJournal(checkNotNull(store.load(operationId)))
            val duplicate = store.createWithDisposition(journal)
            assertEquals(com.healthmd.data.export.APIExportCreationDisposition.ALREADY_PRESENT, duplicate)
            if (duplicate == com.healthmd.data.export.APIExportCreationDisposition.CREATED) {
                error("Equivalent installed journal must not admit another comparison")
            }
            verifyJournal(checkNotNull(com.healthmd.data.export.FileAPIExportOperationStore(ownedContext).load(operationId)))
            observer.observe(request, native)
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertEquals(1, hosts.size)
            assertEquals(1, evidence.size)
        } finally {
            check(root.deleteRecursively())
            check(!root.exists())
        }
    }

    private suspend fun verifyQualifiedApiRange(
        cancelBeforeRenderBatch: Boolean = false,
        twoSuccessfulDays: Boolean = false,
    ) {
        val context = isolatedContext()
        val row = if (twoSuccessfulDays) {
            val donor = readCorpus(context, "android-frozen-manual-api-two-success-owner-v1.json", 15253,
                "84cb5c9365379c1a43f48f6a76be5b82d32146863ed9b9ad089896fe5f35d86c")
            assertEquals("packages/healthmd-typescript/tests/fixtures/android-frozen-two-success-api-native-capture-v1.json", donor.text("source_path"))
            assertEquals("fbdabbfb52d74bcbd37f21851c7b989a65398f1c15a92b4aca54ad2cda8275d6", donor.text("source_sha256"))
            donor.getValue("cases").jsonArray.single().jsonObject.also {
                assertEquals("steps-only-two-success-default", it.text("case_id"))
                assertEquals("synthetic copy(date=first+1), not a second SDK capture", it.text("second_day_provenance"))
            }
        } else {
            val donor = readCorpus(context, "android-frozen-manual-api-steps-no-data-owner-v1.json", 12000,
                "2908640144de91679d281e0946c81758249b8d2ff08afd7a88f6d65806ea839f")
            assertEquals("packages/healthmd-typescript/tests/fixtures/android-frozen-mixed-api-native-capture-v1.json",
                donor.text("source_path"))
            assertEquals("683b9c82a49a569c2b260b564faa0b656a6d7f102de1fc3d2e73403daa9df53b", donor.text("source_sha256"))
            donor.getValue("cases").jsonArray.single().jsonObject.also {
                assertEquals("steps-only-none-default", it.text("case_id"))
            }
        }
        assertEquals("steps-only", row.text("source_capture_id"))
        val captureSha = "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92"
        assertEquals(captureSha, row.text("source_capture_sha256"))
        val captures = readCorpus(context, "android-frozen-native-capture-v1.json", 40022, captureSha)
        val sample = findCase(captures, row.text("source_capture_id"))
        val record = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))

        val archivedRender = row.text("render_configuration_utf8")
        assertEquals(row.text("archived_render_sha256"), sha256(archivedRender.encodeToByteArray()))
        val archivedApi = Json.parseToJsonElement(archivedRender).jsonObject.getValue("api").jsonObject
        assertEquals(2, archivedApi.getValue("max_days_per_batch").jsonPrimitive.int)
        val secondDate = LocalDate.parse(archivedApi.text("date_range_end"))
        assertEquals(record.date.plusDays(1), secondDate)
        val dates = listOf(record.date, secondDate)
        val archivedFailures = archivedApi.getValue("failed_date_details").jsonArray
        val outcomes = if (twoSuccessfulDays) {
            assertTrue(archivedFailures.isEmpty())
            listOf(record, record.copy(date = secondDate))
        } else {
            listOf(record)
        }
        val failures = if (twoSuccessfulDays) {
            emptyList()
        } else {
            val archivedFailure = archivedFailures.single().jsonObject
            assertEquals(secondDate, LocalDate.parse(archivedFailure.text("owner_date")))
            assertEquals("no_health_data", archivedFailure.text("reason"))
            assertEquals(JsonNull, archivedFailure.getValue("error_details"))
            listOf(FailedDateDetail(secondDate, ExportFailureReason.NO_HEALTH_DATA))
        }
        val capture = AndroidCaptureContext(ZoneId.of(row.text("calendar_time_zone")), SleepDayAttribution.NIGHT_BEGINS)
        val settings = frozenSettings(sample).copy(
            exportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = "https://synthetic.invalid/fixed-endpoint",
            agentDataGatewayUrl = "https://synthetic.invalid/fixed-gateway",
            executionSleepCaptureContext = capture,
        )
        val expected = row.getValue("native_api_plan").jsonObject
        val policy = ProfileScopedAPIExportEnginePolicyResolver().resolve()
        assertEquals(ExportEngineMode.shadow, policy.mode)
        fun scopedRequest(
            inputs: List<HealthData> = outcomes,
            failed: List<FailedDateDetail> = failures,
            maxDays: Int = FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS,
        ) = FrozenAPIExportRequest.capture(
                requestedDates = dates, records = inputs, failedDateDetails = failed,
                settings = settings, mode = policy.mode,
                ids = APIExportIds(expected.text("request_id"), expected.text("session_id")),
                calendarTimeZone = capture.zoneId.id, exportedAt = Instant.parse(row.text("exported_at")),
                maxDaysPerBatch = maxDays,
            )
        val request = scopedRequest()
        assertEquals(7, request.maxDaysPerBatch)
        assertEquals(8_388_608uL, request.maxEncodedBytes)
        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        assertTrue(QualifiedForegroundApiTypeScriptShadow.admitsRequestedDates(dates))
        assertTrue(QualifiedForegroundApiTypeScriptShadow.admits(request))
        assertFalse(QualifiedForegroundApiTypeScriptShadow.admits(scopedRequest(maxDays = 2)))
        if (twoSuccessfulDays) {
            val second = outcomes.last()
            val extra = second.copy(body = second.body.copy(weight = 81.0))
            assertFalse(QualifiedForegroundApiTypeScriptShadow.admits(scopedRequest(inputs = listOf(record, extra))))
        } else {
            val detailedFailure = failures.single().copy(errorDetails = "synthetic detail")
            assertFalse(QualifiedForegroundApiTypeScriptShadow.admits(scopedRequest(failed = listOf(detailedFailure))))
        }
        assertNull(request.suppliedPin)
        assertEquals("", request.settings.apiEndpointUrl)
        assertEquals("", request.settings.agentDataGatewayUrl)

        val native = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request)
        val rust = HealthMdRustAPIExportPlanner().plan(request).plan
        validateAPIPlan(native, request)
        validateAPIPlan(rust, request)
        assertPlan(expected, native, artifactCount = 1)
        assertPlan(expected, rust, artifactCount = 1)
        assertPlan(row.getValue("rust_native_units_api_plan").jsonObject, rust, artifactCount = 1)
        assertEquals(if (twoSuccessfulDays) 1344uL else 972uL, native.totalByteCount)

        val reachedRenderBatch = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val beforeRenderBatch: (() -> Unit)? = if (cancelBeforeRenderBatch) {
            {
                reachedRenderBatch.complete(Unit)
                check(release.await(45, TimeUnit.SECONDS))
                error("Caller cancellation did not interrupt the pending planner exchange")
            }
        } else null
        var completedCandidates = 0
        val core = HealthMdCoreService()
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val transports = mutableListOf<ObservedHermesTransport>()
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        val observer = checkNotNull(QualifiedForegroundApiTypeScriptShadow.observer(
            enabled = true,
            candidate = {
                val planner = NativeTypeScriptApiShadowPlanner(
                    TypeScriptApiShadowRegistryProvider {
                        core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                    },
                    TypeScriptDailyShadowHostFactory {
                        ObservedHermesTransport(factory.create(), beforeRenderBatch).also(transports::add)
                    },
                )
                APITypeScriptCandidatePlanner { supplied ->
                    assertEquals(capture.copy(exportProfileID = request.profile.publicProfileId), supplied.captureContext)
                    assertEquals(outcomes.size, supplied.records.size)
                    outcomes.zip(supplied.records).forEach { (original, candidate) -> assertSame(original, candidate) }
                    assertEquals(dates, supplied.requestedDates)
                    assertEquals(failures, supplied.failedDateDetails)
                    assertEquals(request.ids, supplied.ids)
                    assertNull(supplied.suppliedPin)
                    assertEquals("", supplied.settings.apiEndpointUrl)
                    assertEquals("", supplied.settings.agentDataGatewayUrl)
                    planner.plan(supplied).also {
                        assertPlan(expected, it, artifactCount = 1)
                        completedCandidates++
                    }
                }
            },
            evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
        ))
        if (cancelBeforeRenderBatch) {
            coroutineScope {
                val caller = launch {
                    observer.observe(request, native)
                    error("Cancelled planner caller unexpectedly returned")
                }
                try {
                    withTimeout(35_000) { reachedRenderBatch.await() }
                    withTimeout(10_000) { caller.cancelAndJoin() }
                    assertTrue(caller.isCancelled)
                } finally {
                    caller.cancel()
                    release.countDown()
                }
            }
        } else {
            observer.observe(request, native)
        }
        val ownerRender = archivedRender.replace(
            "\"max_days_per_batch\":2,",
            "\"max_days_per_batch\":${FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS},",
        )
        // These owner values come from two actual JVM processes at the shipped limits.
        assertEquals(row.text("owner_render_byte_count").toInt(), ownerRender.encodeToByteArray().size)
        assertEquals(row.text("owner_render_sha256"), sha256(ownerRender.encodeToByteArray()))
        transports.single().assertExact(row, ownerRender, cancelledBeforeRenderBatch = cancelBeforeRenderBatch)
        assertEquals(capture, request.captureContext)
        if (cancelBeforeRenderBatch) {
            assertEquals(0, completedCandidates)
            assertTrue(evidence.isEmpty())
        } else {
            assertEquals(1, completedCandidates)
            assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
        }
    }

    private suspend fun verifyQualifiedApi(captureId: String) {
        val context = isolatedContext()
        val captures = readCorpus(context, "android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92")
        val api = readCorpus(context, "android-frozen-api-native-capture-v1.json", 138816,
            "421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e")
        val sample = findCase(captures, captureId)
        val row = api.getValue("cases").jsonArray.map { it.jsonObject }.single { it.text("case_id") == captureId }
        val variant = row.getValue("variants").jsonArray.map { it.jsonObject }.single {
            it.text("max_encoded_bytes") == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES.toString()
        }
        val expected = variant.getValue("native_api_plan").jsonObject
        val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        val capture = AndroidCaptureContext(ZoneId.of(row.text("calendar_time_zone")), SleepDayAttribution.NIGHT_BEGINS)
        assertNull(capture.exportProfileID)
        val settings = frozenSettings(sample).copy(
            exportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = "https://synthetic.invalid/fixed-endpoint",
            agentDataGatewayUrl = "https://synthetic.invalid/fixed-gateway",
            executionSleepCaptureContext = capture,
        )
        val policy = ProfileScopedAPIExportEnginePolicyResolver().resolve()
        assertEquals(ExportEngineMode.shadow, policy.mode)
        val request = FrozenAPIExportRequest.capture(
            requestedDates = listOf(data.date), records = listOf(data), failedDateDetails = emptyList(),
            settings = settings, mode = policy.mode, ids = APIExportIds(expected.text("request_id"), expected.text("session_id")),
            calendarTimeZone = capture.zoneId.id, exportedAt = Instant.parse(row.text("exported_at")),
        )
        assertEquals(7, request.maxDaysPerBatch)
        assertEquals(8_388_608uL, request.maxEncodedBytes)
        assertTrue(QualifiedForegroundApiTypeScriptShadow.admits(request))
        assertEquals("", request.settings.apiEndpointUrl)
        assertEquals("", request.settings.agentDataGatewayUrl)
        val native = ProductionAPIExportNativePlanBuilder(APIExportEnvelopeBuilder(JsonExporter())).plan(request)
        val rust = HealthMdRustAPIExportPlanner().plan(request).plan
        validateAPIPlan(native, request)
        validateAPIPlan(rust, request)
        assertPlan(expected, native, artifactCount = 1)
        val isMixedBody = captureId == "steps-body-bmi"
        if (isMixedBody) {
            val legacy = Json.parseToJsonElement(variant.text("original_default_false_rust_plan_utf8")).jsonObject
            val historicalPost = legacy.getValue("items").jsonArray.single { it.jsonObject.text("write_mode") == "api_post" }
            val historicalApiPlan = JsonObject(legacy + mapOf("items" to JsonArray(listOf(historicalPost)),
                "total_byte_count" to historicalPost.jsonObject.getValue("byte_count")))
            assertPlan(historicalApiPlan, rust, artifactCount = 1)
            assertEquals(1061uL, native.totalByteCount)
            assertEquals(1096uL, rust.totalByteCount)

            fun rejects(record: HealthData, refusedSettings: ExportSettings) {
                val refused = FrozenAPIExportRequest.capture(
                    requestedDates = listOf(data.date), records = listOf(record), failedDateDetails = emptyList(),
                    settings = refusedSettings, mode = request.mode, ids = request.ids,
                    calendarTimeZone = request.calendarTimeZone, exportedAt = request.exportedAt,
                )
                assertFalse(QualifiedForegroundApiTypeScriptShadow.admits(refused))
            }
            rejects(data, settings.copy(metricSelection = settings.metricSelection.copy(enabledMetrics = setOf("steps"))))
            rejects(data.copy(body = data.body.copy(weight = 81.5)), settings)
        } else {
            assertPlan(expected, rust, artifactCount = 1)
        }
        val evidence = mutableListOf<TypeScriptApiShadowEvidence>()
        assertTrue(QualifiedForegroundApiTypeScriptShadow.isQualifiedBuild())
        val transports = mutableListOf<ObservedHermesTransport>()
        val observer = if (isMixedBody) {
            val core = HealthMdCoreService()
            val factory = nativeTypeScriptDailyShadowHostFactory(context)
            checkNotNull(QualifiedForegroundApiTypeScriptShadow.observer(
                enabled = true,
                candidate = {
                    val planner = NativeTypeScriptApiShadowPlanner(
                        TypeScriptApiShadowRegistryProvider {
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        TypeScriptDailyShadowHostFactory {
                            ObservedHermesTransport(factory.create()).also(transports::add)
                        },
                    )
                    APITypeScriptCandidatePlanner { supplied ->
                        assertEquals(capture.copy(exportProfileID = request.profile.publicProfileId), supplied.captureContext)
                        assertSame(data, supplied.records.single())
                        assertNull(supplied.suppliedPin)
                        assertEquals("", supplied.settings.apiEndpointUrl)
                        assertEquals("", supplied.settings.agentDataGatewayUrl)
                        planner.plan(supplied).also { assertPlan(expected, it, artifactCount = 1) }
                    }
                },
                evidence = TypeScriptApiShadowEvidenceSink(evidence::add),
            ))
        } else {
            checkNotNull(QualifiedForegroundApiTypeScriptShadow.productionObserver(context) { evidence += it })
        }
        observer.observe(request, native)
        if (isMixedBody) {
            val archivedRender = variant.text("render_configuration_utf8")
            assertEquals("2c57c7660e76c75e884e6f08b6c1737a7709434cb657259242260152d93c9795",
                sha256(archivedRender.encodeToByteArray()))
            // The archived probe used one day. The foreground owner sends the shipped batch cap.
            val ownerRender = archivedRender.replace(
                "\"max_days_per_batch\":1,",
                "\"max_days_per_batch\":${FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS},",
            )
            assertEquals("fc19d24d863ae8b133560f0518cc95195f74bb423c9c9be7e8b9c166299a4c9f",
                sha256(ownerRender.encodeToByteArray()))
            transports.single().assertExact(variant, ownerRender)
        }
        assertEquals(capture, request.captureContext)
        assertPlan(expected, native, artifactCount = 1)
        assertTrue((evidence.single() as TypeScriptApiShadowEvidence.Compared).comparison.matches)
    }

    private suspend fun verifyQualifiedCapture(
        context: Context,
        sample: JsonObject,
        jsonOnly: Boolean,
        freshCapture: Boolean = false,
        captureZone: ZoneId = ZoneId.of("UTC"),
        verifyTransport: Boolean = false,
        expectedArtifactCount: Int = 4,
        ownerTranscript: JsonArray? = null,
        subsetTranscript: List<JsonArray>? = null,
        verifyUnmarked: Boolean = true,
        freshLosAngelesPair: Boolean = false,
        stepRangeMark: StepRangeMark? = null,
        freshJournalFourFormats: Boolean = false,
    ) {
        require(verifyTransport || (ownerTranscript == null && subsetTranscript == null))
        require(ownerTranscript == null || subsetTranscript == null)
        require(verifyUnmarked || subsetTranscript != null)
        require(!freshLosAngelesPair || (freshCapture && verifyUnmarked && !jsonOnly &&
            subsetTranscript != null && expectedArtifactCount == 2 && captureZone.id == "America/Los_Angeles"))
        require(stepRangeMark == null || (freshCapture && verifyUnmarked && !jsonOnly && !freshLosAngelesPair &&
            subsetTranscript != null && captureZone.id == "UTC"))
        require(!freshJournalFourFormats || (freshCapture && verifyUnmarked && !jsonOnly &&
            expectedArtifactCount == 4 && captureZone.id == "UTC" && stepRangeMark == null &&
            (ownerTranscript != null || subsetTranscript != null)))
        val freshSingleOwner = freshLosAngelesPair || freshJournalFourFormats
        val data = Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        val capturedSettings = frozenSettings(sample)
        val expectedCapture = if (freshCapture) AndroidCaptureContext(captureZone, SleepDayAttribution.NIGHT_BEGINS)
            else requireNotNull(capturedSettings.executionSleepCaptureContext)
        val settings = capturedSettings.copy(
            exportFormats = if (jsonOnly) setOf(ExportFormat.JSON) else capturedSettings.exportFormats,
            executionSleepCaptureContext = expectedCapture,
        )
        if (freshCapture) assertNull(expectedCapture.exportProfileID)
        val expected = Json.parseToJsonElement(sample.text("artifact_plan_utf8")).jsonObject
        fun verifyPlan(plan: ExportArtifactPlan) {
            if (jsonOnly) {
                val json = expected.getValue("items").jsonArray.map { it.jsonObject }
                    .single { it.text("media_type") == "application/json" }
                assertEquals(expected.text("request_id"), plan.requestId)
                assertEquals(expected.text("session_id"), plan.sessionId)
                assertEquals(json.text("byte_count").toULong(), plan.totalByteCount)
                assertArtifact(json, plan.items.single())
            } else {
                assertPlan(expected, plan, expectedArtifactCount)
            }
        }
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        assertTrue("The existing profile build switch must select debug shadow",
            QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val candidateRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
        val candidatePlans = mutableListOf<ExportArtifactPlan>()
        val transports = mutableListOf<ObservedHermesTransport>()
        val ownerWires = mutableListOf<OwnerFrameWitness>()
        val subsetWires = mutableListOf<SubsetFrameWitness>()
        var registryReads = 0
        var nativePlan: ExportArtifactPlan? = null
        var rustPlan: ExportArtifactPlan? = null
        val observer = if (verifyTransport) {
            val core = HealthMdCoreService()
            val factory = nativeTypeScriptDailyShadowHostFactory(context)
            checkNotNull(QualifiedForegroundTypeScriptShadow.observer(
                enabled = QualifiedForegroundTypeScriptShadow.isQualifiedBuild(),
                candidate = {
                    if (freshSingleOwner || stepRangeMark != null) {
                        val native = checkNotNull(nativePlan)
                        val rust = checkNotNull(rustPlan)
                        verifyPlan(native)
                        verifyPlan(rust)
                        assertTrue(ExportArtifactPlanComparator().compare(native, rust).matches)
                    }
                    val candidate = NativeTypeScriptDailyShadowPlanner(
                        TypeScriptDailyShadowRegistryProvider {
                            registryReads++
                            core.getMetricRegistry(it.profile.coreProfile, it.profile.contractVersions.registry)
                        },
                        TypeScriptDailyShadowHostFactory {
                            val host = factory.create()
                            when {
                                ownerTranscript != null -> OwnerFrameWitness(host, ownerTranscript).also(ownerWires::add)
                                subsetTranscript != null -> SubsetFrameWitness(host, subsetTranscript).also(subsetWires::add)
                                else -> ObservedHermesTransport(host).also(transports::add)
                            }
                        },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        candidateRequests += request
                        candidate.plan(request).also { candidatePlans += it }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink { evidence += it },
            ))
        } else {
            checkNotNull(QualifiedForegroundTypeScriptShadow.productionObserver(context) { evidence += it })
        }
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val retained = HealthMdRustDailyAggregatePlanner()
        val nativeCaptures = mutableListOf<AndroidCaptureContext?>()
        val rustCaptures = mutableListOf<AndroidCaptureContext?>()
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder {
                nativeCaptures += it.captureContext
                native.plan(it).also { plan -> nativePlan = plan }
            },
            rustPlanner = DailyAggregateRustPlanner {
                rustCaptures += it.captureContext
                retained.plan(it).also { plan -> rustPlan = plan.plan }
            },
            idSource = DailyAggregateExportIdSource {
                DailyAggregateExportIds(expected.text("request_id"), expected.text("session_id"))
            },
            typeScriptShadowObserver = observer,
        )
        if (verifyUnmarked) {
            val withoutScope = planner.plan(data, settings)
            check(withoutScope is LocalDailyAggregatePlanningResult.Planned)
            assertTrue(evidence.isEmpty())
            assertTrue(transports.isEmpty())
            assertTrue(ownerWires.isEmpty())
            assertTrue(subsetWires.isEmpty())
            assertEquals(0, registryReads)
            assertTrue(candidateRequests.isEmpty())
            assertTrue(candidatePlans.isEmpty())
            if (verifyTransport) assertEquals(ExportEngineMode.shadow, withoutScope.mode)
            assertSame(nativePlan, withoutScope.plan)
            verifyPlan(withoutScope.plan)
            verifyPlan(checkNotNull(rustPlan))
        }
        if (freshSingleOwner) {
            val nonFreshScope = QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) {
                planner.plan(data, settings)
            }
            check(nonFreshScope is LocalDailyAggregatePlanningResult.Planned)
            assertSame(nativePlan, nonFreshScope.plan)
            verifyPlan(nonFreshScope.plan)
            verifyPlan(checkNotNull(rustPlan))
            assertTrue(candidateRequests.isEmpty())
            assertTrue(candidatePlans.isEmpty())
            assertTrue(subsetWires.isEmpty())
            assertTrue(ownerWires.isEmpty())
            assertTrue(evidence.isEmpty())
            assertEquals(0, registryReads)
        }
        val insideScope = if (stepRangeMark == StepRangeMark.FRESH_RANGE) {
            QualifiedForegroundTypeScriptShadow.withStepRangeDay(data.date) {
                planner.plan(data, settings)
            }
        } else {
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = freshSingleOwner) {
                planner.plan(data, settings)
            }
        }
        check(insideScope is LocalDailyAggregatePlanningResult.Planned)
        assertSame(nativePlan, insideScope.plan)
        verifyPlan(insideScope.plan)
        verifyPlan(checkNotNull(rustPlan))
        val expectedCaptures = List(if (freshSingleOwner) 3 else if (verifyUnmarked) 2 else 1) { expectedCapture }
        assertEquals(expectedCaptures, nativeCaptures)
        assertEquals(expectedCaptures, rustCaptures)
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        if (verifyTransport) {
            assertEquals(1, registryReads)
            assertEquals(ExportEngineMode.shadow, insideScope.mode)
            val candidate = candidateRequests.single()
            assertSame(data, candidate.data)
            if (freshLosAngelesPair) assertTrue(candidate.usesFreshLosAngelesStepPair)
            if (freshJournalFourFormats) {
                assertTrue(candidate.usesVerifiedJournalFilename)
                assertFalse(candidate.usesVerifiedJournalPair)
            }
            if (stepRangeMark != null) assertTrue(candidate.usesDefaultFlatStepFormats)
            assertEquals(expectedCapture.copy(exportProfileID = AndroidExportProfile.android_frozen_v4.publicProfileId),
                candidate.captureContext)
            verifyPlan(candidatePlans.single())
            when {
                subsetTranscript != null -> {
                    assertNull(candidate.suppliedPin)
                    assertTrue(transports.isEmpty())
                    assertTrue(ownerWires.isEmpty())
                    subsetWires.single().assertComplete()
                }
                ownerTranscript != null -> {
                    assertTrue(candidate.usesVerifiedJournalFilename)
                    assertNull(candidate.suppliedPin)
                    assertTrue(transports.isEmpty())
                    ownerWires.single().assertComplete(sample)
                }
                else -> transports.single().assertExact(sample)
            }
        }
    }

    private class SubsetFrameWitness(
        private val host: TypeScriptDailyShadowHostClient,
        private val frames: List<JsonArray>,
        private val expectedUploads: Int = 4,
    ) : TypeScriptDailyShadowHostClient by host {
        private val issued = mutableSetOf<String>()
        private var position = 0
        private var committed = 0
        private var active: String? = null
        private var appended = false
        private var openControl: String? = null
        private var disposals = 0
        private var closes = 0
        private var cancels = 0

        override fun execute(controlJSON: String, chunkBase64: String): String {
            val frame = frames[position++]
            assertEquals(3, frame.size)
            val expectedControl = frame[0].jsonPrimitive.content
            val op = Json.parseToJsonElement(expectedControl).jsonObject.text("op")
            val control = when (op) {
                "appendInput", "commitInput" -> bindUpload(expectedControl, checkNotNull(active))
                else -> expectedControl
            }
            assertEquals(control, controlJSON)
            assertEquals(frame[1].jsonPrimitive.content, chunkBase64)

            val rawResponse = host.execute(controlJSON, chunkBase64)
            val expectedResponse = frame[2].jsonPrimitive.content
            when (op) {
                "beginInput" -> {
                    assertNull(active)
                    assertFalse(appended)
                    val result = Json.parseToJsonElement(rawResponse).jsonObject.getValue("result").jsonObject
                    val upload = result.text("upload")
                    assertTrue(Regex("[a-f0-9]{64}").matches(upload))
                    assertTrue(issued.add(upload))
                    assertEquals(bindUpload(expectedResponse, upload), rawResponse)
                    active = upload
                }
                else -> assertEquals(expectedResponse, rawResponse)
            }
            when (op) {
                "open" -> {
                    assertNull(openControl)
                    openControl = controlJSON
                }
                "appendInput" -> {
                    assertFalse(appended)
                    appended = true
                }
                "commitInput" -> {
                    assertTrue(appended)
                    active = null
                    appended = false
                    committed++
                }
                "disposeSession" -> {
                    assertNull(active)
                    assertEquals(expectedUploads, committed)
                    disposals++
                }
            }
            return rawResponse
        }

        private fun bindUpload(frame: String, upload: String): String {
            val field = "\"upload\":\"opened-upload-$committed\""
            check(frame.indexOf(field) >= 0 && frame.indexOf(field) == frame.lastIndexOf(field))
            return frame.replace(field, "\"upload\":\"$upload\"")
        }

        override fun close() {
            closes++
            host.close()
        }

        override fun cancel() {
            cancels++
            host.cancel()
        }

        fun assertComplete() {
            assertEquals(frames.size, position)
            assertEquals(expectedUploads, issued.size)
            assertEquals(expectedUploads, committed)
            assertNull(active)
            assertFalse(appended)
            assertEquals(1, disposals)
            assertEquals(1, closes)
            assertEquals(0, cancels)
            try {
                host.execute(checkNotNull(openControl), "")
                fail("Closed subset Hermes host accepted another operation")
            } catch (error: HealthMdDailyShadowHost.HostException) {
                assertEquals("host_disposed", error.code)
            }
        }

        private fun JsonObject.text(field: String) = getValue(field).jsonPrimitive.content
    }

    private class ObservedHermesTransport(
        private val host: TypeScriptDailyShadowHostClient,
        private val beforeRenderBatch: (() -> Unit)? = null,
    ) : TypeScriptDailyShadowHostClient by host {
        private var kind: String? = null
        private val buffer = ByteArrayOutputStream()
        private val uploads = mutableListOf<Pair<String, ByteArray>>()
        private val semantic = ByteArrayOutputStream()
        private var closes = 0
        private var cancels = 0
        private var disposals = 0
        private var successfulOpenControl: String? = null

        override fun execute(controlJSON: String, chunkBase64: String): String {
            val control = Json.parseToJsonElement(controlJSON).jsonObject
            val operation = control.getValue("op").jsonPrimitive.content
            if (beforeRenderBatch != null && operation == "beginInput" &&
                control.getValue("kind").jsonPrimitive.content == "render_batch") {
                beforeRenderBatch()
            }
            val response = host.execute(controlJSON, chunkBase64)
            val envelope = Json.parseToJsonElement(response).jsonObject
            if (envelope.getValue("ok").jsonPrimitive.boolean) {
                when (operation) {
                    "open" -> successfulOpenControl = controlJSON
                    "beginInput" -> {
                        assertNull(kind)
                        kind = control.getValue("kind").jsonPrimitive.content
                        buffer.reset()
                    }
                    "appendInput" -> buffer.write(Base64.getDecoder().decode(chunkBase64))
                    "commitInput" -> {
                        uploads += checkNotNull(kind) to buffer.toByteArray()
                        kind = null
                    }
                    "readSemanticResult" -> {
                        val result = envelope.getValue("result").jsonObject
                        assertEquals(semantic.size(), result.getValue("offsetDecimal").jsonPrimitive.content.toInt())
                        semantic.write(Base64.getDecoder().decode(result.getValue("chunkBase64").jsonPrimitive.content))
                    }
                    "disposeSession" -> disposals++
                }
            }
            return response
        }

        override fun close() {
            closes++
            host.close()
        }

        override fun cancel() {
            cancels++
            host.cancel()
        }

        fun assertExact(
            sample: JsonObject,
            renderConfiguration: String = sample.getValue("render_configuration_utf8").jsonPrimitive.content,
            cancelledBeforeRenderBatch: Boolean = false,
        ) {
            val prefix = listOf("semantic_configuration" to sample.getValue("semantic_configuration_utf8").jsonPrimitive.content) +
                sample.getValue("semantic_batches_utf8").jsonArray.map { "semantic_batch" to it.jsonPrimitive.content } +
                listOf("render_configuration" to renderConfiguration)
            val expected = if (cancelledBeforeRenderBatch) prefix else
                prefix + sample.getValue("render_batches_utf8").jsonArray.map { "render_batch" to it.jsonPrimitive.content }
            assertEquals(expected.map { it.first }, uploads.map { it.first })
            for ((index, frame) in expected.withIndex()) {
                assertArrayEquals("Exact Kotlin adapter input at position $index",
                    frame.second.encodeToByteArray(), uploads[index].second)
            }
            assertArrayEquals(sample.getValue("semantic_result_utf8").jsonPrimitive.content.encodeToByteArray(),
                semantic.toByteArray())
            assertNull(kind)
            assertEquals(1, closes)
            if (cancelledBeforeRenderBatch) {
                assertEquals(0, disposals)
                assertEquals(1, cancels)
                val open = checkNotNull(successfulOpenControl)
                try {
                    host.execute(open, "")
                    fail("Retired Hermes transport accepted another session")
                } catch (error: HealthMdDailyShadowHost.HostException) {
                    assertEquals("host_disposed", error.code)
                }
            } else {
                assertEquals(1, disposals)
                assertEquals(0, cancels)
            }
        }
    }

    private fun isolatedContext(): Context {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.PACKAGE, context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        return context
    }

    private fun readCorpus(context: Context, fixtureName: String, fixtureSize: Int, fixtureSha: String): JsonObject {
        check(fixtureSize in 1..138816)
        return readPinnedCorpus(context, fixtureName, fixtureSize, fixtureSha)
    }

    private fun readPinnedCorpus(context: Context, fixtureName: String, fixtureSize: Int, fixtureSha: String): JsonObject {
        val fixture = context.assets.open(fixtureName).use { input ->
            val output = ByteArrayOutputStream()
            val chunk = ByteArray(8192)
            while (true) {
                val count = input.read(chunk)
                if (count < 0) break
                check(output.size() + count <= fixtureSize)
                output.write(chunk, 0, count)
            }
            output.toByteArray().also { assertEquals(fixtureSize, it.size) }
        }
        assertEquals(fixtureSha, sha256(fixture))
        return Json.parseToJsonElement(fixture.decodeToString()).jsonObject
    }

    private fun frozenSettings(sample: JsonObject): ExportSettings =
        Json.decodeFromString(ExportSettings.serializer(), sample.text("settings_utf8")).copy(
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"),
                SleepDayAttribution.NIGHT_BEGINS, "android-frozen-v4"),
            executionSleepCaptureAuthorityIsFrozen = true,
        )

    private fun findCase(corpus: JsonObject, id: String): JsonObject =
        corpus.getValue("cases").jsonArray.map { it.jsonObject }.single { it.text("id") == id }

    private suspend fun verifyFrozenCapture(fixtureName: String, fixtureSize: Int, fixtureSha: String,
        fixtureCase: String, folderStructure: String, includeMetadata: Boolean = true) {
        val context = isolatedContext()
        val corpus = readCorpus(context, fixtureName, fixtureSize, fixtureSha)
        val sample = findCase(corpus, fixtureCase)
        var captureCount = 0
        val captured = run {
            captureCount++
            Json.decodeFromString(HealthData.serializer(), sample.text("capture_utf8"))
        }
        val semanticConfig = Json.parseToJsonElement(sample.text("semantic_configuration_utf8")).jsonObject
        assertEquals("UTC", semanticConfig.text("calendar_time_zone"))
        val settings = frozenSettings(sample)
        assertEquals(folderStructure, settings.folderStructure)
        assertEquals(includeMetadata, settings.includeMetadata)
        val ids = DailyAggregateExportIds(
            Json.parseToJsonElement(sample.text("render_configuration_utf8")).jsonObject.text("request_id"),
            semanticConfig.text("session_id"),
        )
        val expected = Json.parseToJsonElement(sample.text("artifact_plan_utf8")).jsonObject
        val service = HealthMdCoreService()
        assertTrue("Packaged incumbent native authority must be ready", service.checkReadiness().isReady)
        val registry = service.getMetricRegistry(CoreMetricRegistryProfile.ANDROID_FROZEN_V4)
        assertEquals(corpus.text("registry_sha256"), registry.registrySha256)
        var registryReads = 0
        var hostCreates = 0
        var hostCloses = 0
        var hostCancels = 0
        var controls = 0
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        val candidate = NativeTypeScriptDailyShadowPlanner(
            TypeScriptDailyShadowRegistryProvider { registryReads++; registry },
            TypeScriptDailyShadowHostFactory {
                hostCreates++
                val real = factory.create()
                object : TypeScriptDailyShadowHostClient {
                    override fun execute(controlJSON: String, chunkBase64: String): String {
                        controls++
                        return real.execute(controlJSON, chunkBase64)
                    }
                    override fun cancel() { hostCancels++; real.cancel() }
                    override fun close() { hostCloses++; real.close() }
                }
            },
        )
        var candidatePlan: ExportArtifactPlan? = null
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observer = ComparingTypeScriptDailyShadowObserver(
            DailyAggregateTypeScriptCandidatePlanner { request ->
                candidate.plan(request).also { candidatePlan = it }
            }, TypeScriptDailyShadowEvidenceSink(evidence::add))
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        var nativePlan: ExportArtifactPlan? = null
        var incumbentRustPlan: ExportArtifactPlan? = null
        var nativeCalls = 0
        var rustCalls = 0
        val phaseFailures = mutableListOf<String>()
        val rust = HealthMdRustDailyAggregatePlanner(coreService = service,
            zoneIdProvider = { error("No fallback clock in synthetic operation") })
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { request ->
                nativeCalls++
                try {
                    assertSame(captured, request.data)
                    native.plan(request).also { nativePlan = it }
                } catch (error: Throwable) {
                    phaseFailures += fixedFailure("native", error)
                    throw error
                }
            },
            policyResolver = LocalExportEnginePolicyResolver { profile ->
                assertEquals(AndroidExportProfile.android_frozen_v4, profile)
                ResolvedExportEnginePolicy(ExportEngineMode.shadow, profile,
                    ExportEnginePolicyTarget.ANDROID_FROZEN_V4)
            },
            rustPlanner = DailyAggregateRustPlanner { request ->
                rustCalls++
                try {
                    rust.plan(request).also { incumbentRustPlan = it.plan }
                } catch (error: Throwable) {
                    phaseFailures += fixedFailure("rust", error)
                    throw error
                }
            },
            idSource = DailyAggregateExportIdSource { ids },
            typeScriptShadowObserver = observer,
        )
        val observedResult = planner.plan(captured, settings)
        if (observedResult !is LocalDailyAggregatePlanningResult.Planned) {
            if (nativeCalls == 0) {
                // Reconstruct only the immutable request after the actual failed production call.
                // This repeats no SDK/HealthData capture and changes no planner route or fixture.
                try {
                    FrozenDailyAggregateExportRequest.capture(captured, settings,
                        AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, ids)
                    phaseFailures += "capture_recheck=passed"
                } catch (error: Throwable) {
                    phaseFailures += fixedFailure("capture_recheck", error)
                }
            }
            val kind = when (observedResult) {
                is LocalDailyAggregatePlanningResult.Failed -> "Failed:${observedResult.mode.name}"
                LocalDailyAggregatePlanningResult.Legacy -> "Legacy"
                is LocalDailyAggregatePlanningResult.Planned -> error("unreachable")
            }
            fail("typed_result=$kind;capture=$captureCount;native=$nativeCalls;rust=$rustCalls;" +
                "registry=$registryReads;host_create=$hostCreates;host_controls=$controls;" +
                "host_close=$hostCloses;host_cancel=$hostCancels;" + phaseFailures.joinToString("|"))
        }
        val result = observedResult as LocalDailyAggregatePlanningResult.Planned
        assertTrue("Incumbent planners completed: ${phaseFailures.joinToString("|")}", phaseFailures.isEmpty())
        assertSame("Candidate cannot replace incumbent plan identity", nativePlan, result.plan)
        assertPlan(expected, result.plan)
        assertPlan(expected, checkNotNull(incumbentRustPlan))
        assertPlan(expected, checkNotNull(candidatePlan))
        assertEquals(1, captureCount)
        assertEquals(1, nativeCalls)
        assertEquals(1, rustCalls)
        assertEquals(1, registryReads)
        assertEquals(1, hostCreates)
        assertEquals(1, hostCloses)
        assertEquals(0, hostCancels)
        assertTrue(controls > 0)
        assertEquals(1, evidence.size)
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
    }

    /** Class and source frames only: never exception messages, inputs, or arbitrary cause rendering. */
    private fun fixedFailure(phase: String, error: Throwable): String {
        val chain = generateSequence(error) { it.cause }.take(4).map { cause ->
            cause.javaClass.name + ":" + cause.stackTrace.take(16).joinToString(",") { frame ->
                "${frame.className}.${frame.methodName}:${frame.lineNumber}"
            }
        }.joinToString("<-")
        return "$phase=$chain"
    }

    private fun assertPlan(expected: JsonObject, actual: ExportArtifactPlan, artifactCount: Int = 4) {
        assertEquals(expected.text("schema"), actual.schema)
        assertEquals(expected.text("artifact_plan_version").toUInt(), actual.artifactPlanVersion)
        assertEquals(expected.text("request_id"), actual.requestId)
        assertEquals(expected.text("session_id"), actual.sessionId)
        assertEquals(AndroidExportProfile.android_frozen_v4, actual.profile)
        assertEquals(expected.text("total_byte_count").toULong(), actual.totalByteCount)
        val rows = expected.getValue("items").jsonArray
        assertEquals(artifactCount, rows.size)
        assertEquals(rows.size, actual.items.size)
        rows.zip(actual.items).forEach { (row, item) ->
            assertArtifact(row.jsonObject, item)
        }
    }

    private fun assertArtifact(expected: JsonObject, item: ExportArtifactPlanItem) {
        assertEquals(expected.text("artifact_id"), item.artifactId)
        assertEquals(expected.text("relative_path"), item.relativePath)
        assertEquals(expected.text("media_type"), item.mediaType)
        assertEquals(expected.text("write_mode"), item.writeMode.name)
        assertEquals(expected.text("byte_count").toULong(), item.byteCount)
        assertEquals(expected.text("sha256"), item.sha256)
        assertArrayEquals(Base64.getDecoder().decode(expected.text("content_base64")), item.content)
    }
    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
    private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it.toInt() and 255) }
}
