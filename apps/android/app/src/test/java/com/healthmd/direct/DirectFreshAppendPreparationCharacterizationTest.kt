package com.healthmd.direct

import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.direct.protocol.ArtifactKind
import com.healthmd.direct.protocol.ArtifactSchema
import com.healthmd.direct.protocol.DestinationBinding
import com.healthmd.direct.protocol.DirectJson
import com.healthmd.direct.protocol.DirectPacketSendAuthorization
import com.healthmd.direct.protocol.DirectSecureChannel
import com.healthmd.direct.protocol.ExportAccepted
import com.healthmd.direct.protocol.ExportProgress
import com.healthmd.direct.protocol.ExportRequest
import com.healthmd.direct.protocol.FileWriteMode
import com.healthmd.direct.protocol.ProductId
import com.healthmd.direct.protocol.TransferCapabilities
import com.healthmd.direct.protocol.TransferSession
import com.healthmd.direct.protocol.TrustedListener
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.DailyAggregateTypeScriptCandidatePlanner
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePinCodec
import com.healthmd.domain.exportengine.ExportEnginePinPlanner
import com.healthmd.domain.exportengine.ShadowComparisonDiagnostic
import com.healthmd.domain.exportengine.ShadowExportDiagnostic
import com.healthmd.domain.exportengine.ShadowExportDiagnosticSink
import com.healthmd.domain.exportengine.NativeTypeScriptDailyShadowPlanner
import com.healthmd.domain.exportengine.TypeScriptDailyShadowCapturedCase
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidence
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowFailureReason
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport.string
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.io.ByteArrayOutputStream
import java.io.File
import java.lang.reflect.InvocationTargetException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Base64
import java.util.TimeZone
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import kotlin.reflect.full.callSuspend
import kotlin.reflect.full.declaredMemberFunctions
import kotlin.reflect.full.primaryConstructor
import kotlin.reflect.jvm.isAccessible

/** Exercises the real fresh and retained dispatcher up to authorized transfer-session publication. */
class DirectFreshAppendPreparationCharacterizationTest {
    @get:Rule val privateStorage = TemporaryFolder()

    @Test
    fun freshSavedDeviceAppendStagesAndReopensWithoutRecapture(): Unit = runBlocking {
        characterizePreparation(resumeLegacyInShadow = false)
    }

    @Test
    fun retainedLegacyAppendReopensUnderShadowWithoutConsultingRust(): Unit = runBlocking {
        characterizePreparation(resumeLegacyInShadow = true)
    }

    @Test
    fun freshOwnerAppendRunsActualCandidateBeforeStagingAndReplaysWithoutNewStartup(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.SUCCESS)
    }

    @Test
    fun freshOwnerOpenedHostFailureKeepsNativeAppendAndRetainedReplay(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.FAIL_FIRST_EXECUTE)
    }

    @Test
    fun freshOwnerExecuteFailureAfterOpenKeepsNativeAppendAndRetainedReplay(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.FAIL_AFTER_OPEN)
    }

    @Test
    fun disabledFreshOwnerKeepsNativeAppendWithoutCandidateAllocation(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.DISABLED)
    }

    @Test
    fun freshSavedDeviceUpdatePreservesNativeModesAndReopensWithoutAppendObservation(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.REFUSED_UPDATE, PreparationCorpus.UPDATE)
    }

    @Test
    fun freshOwnerUpdateComparesExactModesAndReplaysWithoutNewStartup(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.SUCCESS, PreparationCorpus.UPDATE)
    }

    @Test
    fun freshOwnerUpdateHostFailureKeepsNativeMergeAndOverwrites(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.FAIL_AFTER_OPEN, PreparationCorpus.UPDATE)
    }

    @Test
    fun freshSavedDeviceOverwriteRetainsTheNativeRendererPinThroughReplay(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.REFUSED_OVERWRITE, PreparationCorpus.OVERWRITE)
    }

    @Test
    fun freshOwnerOverwriteComparesWithoutReinterpretingTheNativePin(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.SUCCESS, PreparationCorpus.OVERWRITE)
    }

    @Test
    fun freshOwnerOverwriteHostFailurePreservesTheNativePinAndFiles(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.FAIL_AFTER_OPEN, PreparationCorpus.OVERWRITE)
    }

    @Test
    fun freshSavedDeviceMixedBodyAppendUsesNativeScopeAndRetainsAllFiles(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.REFUSED_BODY, captureCase = CaptureCase.APPEND_BODY)
    }

    @Test
    fun freshOwnerMixedBodyAppendComparesAllFourFormatsAndReplays(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.SUCCESS, captureCase = CaptureCase.APPEND_BODY)
    }

    @Test
    fun freshOwnerMixedBodyAppendHostFailurePreservesTheNativeStage(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.FAIL_AFTER_OPEN, captureCase = CaptureCase.APPEND_BODY)
    }

    @Test
    fun freshOwnerMixedBodyUpdateComparesExactModesAndReplays(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.SUCCESS, PreparationCorpus.UPDATE, CaptureCase.UPDATE_BODY)
    }

    @Test
    fun freshOwnerMixedBodyUpdateHostFailureKeepsNativeStage(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.FAIL_AFTER_OPEN, PreparationCorpus.UPDATE, CaptureCase.UPDATE_BODY)
    }

    @Test
    fun freshSavedDeviceMixedBodyUpdateRejectsAppendObservation(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.REFUSED_UPDATE, PreparationCorpus.UPDATE, CaptureCase.UPDATE_BODY)
    }

    @Test
    fun freshSavedDeviceMixedBodyUpdateRejectsOverwriteObservation(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.REFUSED_UPDATE_OVERWRITE, PreparationCorpus.UPDATE, CaptureCase.UPDATE_BODY)
    }

    @Test
    fun freshOwnerMixedBodyOverwriteComparesWithoutReinterpretingTheNativePin(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.SUCCESS, PreparationCorpus.OVERWRITE, CaptureCase.OVERWRITE_BODY)
    }

    @Test
    fun freshOwnerMixedBodyOverwriteHostFailurePreservesTheNativePinAndFiles(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.FAIL_AFTER_OPEN, PreparationCorpus.OVERWRITE, CaptureCase.OVERWRITE_BODY)
    }

    @Test
    fun freshSavedDeviceMixedBodyOverwriteRetainsNativePinAndRejectsAppendObservation(): Unit = runBlocking {
        characterizePreparation(
            false, FreshOwnerCase.REFUSED_OVERWRITE_BODY, PreparationCorpus.OVERWRITE, CaptureCase.OVERWRITE_BODY,
        )
    }

    @Test
    fun freshOwnerIsoWeekOverwriteComparesAndRetainsNativePin(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.SUCCESS, PreparationCorpus.ISO_WEEK, CaptureCase.ISO_WEEK)
    }

    @Test
    fun freshOwnerIsoWeekOverwriteHostFailurePreservesNativePinAndFiles(): Unit = runBlocking {
        characterizePreparation(false, FreshOwnerCase.FAIL_AFTER_OPEN, PreparationCorpus.ISO_WEEK, CaptureCase.ISO_WEEK)
    }

    @Test
    fun freshSavedDeviceLiteralIsoWeekOverwriteRetainsNativePinAndRefusesTypeScript(): Unit = runBlocking {
        characterizePreparation(
            false, FreshOwnerCase.REFUSED_ISO_WEEK_LITERAL, PreparationCorpus.ISO_WEEK, CaptureCase.ISO_WEEK,
        )
    }

    private enum class FreshOwnerCase {
        SUCCESS, FAIL_FIRST_EXECUTE, FAIL_AFTER_OPEN, DISABLED, REFUSED_UPDATE,
        REFUSED_UPDATE_OVERWRITE, REFUSED_OVERWRITE, REFUSED_BODY, REFUSED_OVERWRITE_BODY,
        REFUSED_ISO_WEEK_LITERAL,
    }

    private enum class PreparationCorpus(
        val fixture: String,
        val length: Int,
        val sha256: String,
        val planSha256: String,
        val writeMode: WriteMode,
    ) {
        APPEND("android-frozen-direct-append-native-capture-v1.json", 48433,
            "e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f",
            "3febd12ea58e94629635e7cca9cfeb423745bda840d8e262e23753b6b7a5f43e", WriteMode.APPEND),
        UPDATE("android-frozen-direct-update-native-capture-v1.json", 48613,
            "c6cf17252a5e92df301e11c1ccbda251b7c73c321630e08b3a4c9fa44faf9588",
            "dea168c82f94ee3ee4893efed628d7358d75b0d81227894c90b47280e4287e94", WriteMode.UPDATE),
        OVERWRITE("android-frozen-native-capture-v1.json", 40022,
            "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92",
            "28e19ad2595abefa5cf5d36a551f24d79303127048d3c7172913ff2a04b2d5e9", WriteMode.OVERWRITE),
        ISO_WEEK("android-frozen-iso-week-native-capture-v1.json", 9268,
            "41b3a3263a0bf2a747cd35d4c3011a9159cb940b3138b293cf9d8d836831c67d",
            "0a8f4a84da71dacb7dddcbf6d1475f2729072c4a1554aada5bf5d8ac5ef9bc42", WriteMode.OVERWRITE),
    }

    private enum class CaptureCase(
        val id: String,
        val sha256: String,
        val mixedPlan: Pair<PreparationCorpus, String>? = null,
    ) {
        STEPS("steps-only", "7900943629748b2566700ae694aaac0a8662fcb5855016b96a5a530da0d4dda6"),
        APPEND_BODY("steps-body-bmi", "ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            PreparationCorpus.APPEND to "de010ac00b2578364c2f014f362600389adac9b42537c31a7e79b00819bc3b91"),
        UPDATE_BODY("steps-body-bmi", "ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            PreparationCorpus.UPDATE to "8013a4ede933c9b1c3472bb0bea3a55059e116252feac7e3ac08ad29954fd174"),
        OVERWRITE_BODY("steps-body-bmi", "ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            PreparationCorpus.OVERWRITE to "8886f0e5a0a6d7e53107e88fbcf85445d8985fc530bf212ecc508fb3dd176f99"),
        ISO_WEEK("steps-iso-week", "7900943629748b2566700ae694aaac0a8662fcb5855016b96a5a530da0d4dda6"),
    }

    private suspend fun characterizePreparation(
        resumeLegacyInShadow: Boolean,
        ownerCase: FreshOwnerCase? = null,
        corpus: PreparationCorpus = PreparationCorpus.APPEND,
        captureCase: CaptureCase = CaptureCase.STEPS,
    ) {
        assumeTrue("Explicit synthetic Direct preparation characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_DIRECT_APPEND_PREPARATION") == "1")
        if (!resumeLegacyInShadow) {
            val library = requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY"))
            require(Files.isRegularFile(Path.of(library))) { "Pinned host core library required" }
            System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library)
        }
        val root = TypeScriptDailyShadowTestSupport.root()
        val run = requireNotNull(System.getenv("HEALTHMD_DIRECT_APPEND_PREPARATION_RUN"))
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}")))
        val runParent = root.resolve(".pi/rn-migration/M2/v4-direct-owner-next/native-prep-stage/raw-runs")
        Files.createDirectories(runParent)
        val output = Files.createDirectory(runParent.resolve(
            if (ownerCase == null) run else "$run-${ownerCase.name.lowercase()}"))

        val mixedPlan = captureCase.mixedPlan
        require(mixedPlan == null || corpus == mixedPlan.first)
        val file = root.resolve("packages/healthmd-typescript/tests/fixtures").resolve(corpus.fixture)
        val fixture = Files.readAllBytes(file)
        assertEquals(corpus.length, fixture.size)
        assertEquals(corpus.sha256, sha256Hex(fixture))
        val sample = TypeScriptDailyShadowCapturedCase(
            Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixture)).jsonObject
                .getValue("cases").jsonArray.map { it.jsonObject }.single { it.string("id") == captureCase.id })
        assertEquals(captureCase.sha256, sha256Hex(sample.text("capture_utf8").encodeToByteArray()))
        assertEquals(mixedPlan?.second ?: corpus.planSha256, sha256Hex(sample.text("artifact_plan_utf8").encodeToByteArray()))
        val data = sample.data()
        val zone = ZoneId.of("UTC")
        val capture = AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS)
        val savedSettings = sample.settings().copy(
            writeMode = corpus.writeMode, executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
        val settings = if (ownerCase == FreshOwnerCase.REFUSED_ISO_WEEK_LITERAL) {
            savedSettings.copy(folderStructure = "2026/Week 11")
        } else {
            savedSettings
        }
        assertNull(settings.executionEnginePin)
        assertFalse(settings.executionEngineAuthorityIsFrozen)
        val engine = ExportEnginePinPlanner()
        val expectedRendererPin = if (corpus.writeMode == WriteMode.OVERWRITE) requireNotNull(
            engine.forDirectGeneratedFiles(settings.copy(executionSleepCaptureContext = capture,
                executionSleepCaptureAuthorityIsFrozen = true), zone),
        ) else null
        val expectedRenderer = expectedRendererPin?.let {
            Json.parseToJsonElement(ExportEnginePinCodec.encodeCanonical(it))
        } ?: JsonNull
        val settingsCodec = Json { encodeDefaults = true; explicitNulls = false }
        val settingsHash = DirectJson.sha256Hex(settingsCodec.encodeToString(settings).encodeToByteArray())
        if (corpus == PreparationCorpus.ISO_WEEK) {
            assertEquals("241e7ccaaa53ae32597f6d5ceef961458951ece68a4c564e77218ffb6befc71a", sha256Hex(sample.text("settings_utf8").encodeToByteArray()))
            assertEquals(ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE, savedSettings.folderStructure)
            assertEquals(FolderOrganization.FLAT, settings.folderOrganization)
            assertEquals(ExportSettings.DEFAULT_FILENAME_FORMAT, settings.filenameFormat)
            assertEquals("health", settings.subfolder)
            assertTrue(settings.includeMetadata)
            val presetHash = DirectJson.sha256Hex(settingsCodec.encodeToString(savedSettings).encodeToByteArray())
            if (ownerCase == FreshOwnerCase.REFUSED_ISO_WEEK_LITERAL) {
                assertEquals("2026/Week 11", settings.folderStructure)
                assertNotEquals(presetHash, settingsHash)
            } else {
                assertEquals(presetHash, settingsHash)
            }
            assertEquals("health/2026/Week 11", settings.aggregateSubfolderPath(data.date))
            assertEquals(savedSettings.aggregateSubfolderPath(data.date), settings.aggregateSubfolderPath(data.date))
            save(output.resolve("settings-layout.json"), buildJsonObject {
                put("folder_structure", settings.folderStructure)
                put("settings_snapshot_sha256", settingsHash)
                put("preset_settings_snapshot_sha256", presetHash)
            }.toString().encodeToByteArray())
        }

        val ownerId = "f0000000-0000-4000-8000-000000000001"
        val peerId = "f0000000-0000-4000-8000-000000000002"
        val jobId = "f0000000-0000-4000-8000-000000000003"
        val now = Instant.now().truncatedTo(ChronoUnit.SECONDS)
        val request = ExportRequest(
            jobId = jobId, createdAt = now.toString(), expiresAt = now.plusSeconds(600).toString(),
            sourceInstallationId = ownerId,
            dateSelection = buildJsonObject {
                put("type", "exact")
                put("start_date", data.date.toString())
                put("end_date", data.date.toString())
            },
            product = buildJsonObject {
                put("product_id", "generated_files_v1")
                put("settings_policy", "saved_device_settings")
            },
            destination = DestinationBinding("0".repeat(64), "synthetic-binding"),
        )
        val owned = privateStorage.newFolder("synthetic-direct")
        val directory = File(owned, "jobs/$jobId")
        val pending = File(directory, "pending.json")
        val journalFile = File(directory, "job.json")
        val trustedListener = mockk<TrustedListener> { every { installationId } returns peerId }
        val trust = mockk<DirectCliTrustStore> {
            every { rootDirectory() } returns owned
            every { installationId() } returns ownerId
            every { load() } returns trustedListener
        }
        fun reopen() = DirectCliJobStore(trust, Unit) {
            check(it.canonicalFile.toPath().startsWith(privateStorage.root.canonicalFile.toPath()))
            true
        }

        val health = mockk<HealthRepository>()
        coEvery { health.isAvailable() } returns true
        coEvery { health.hasPermissions() } returns true
        every { health.isBeforeFirstUnlock() } returns false
        coEvery { health.hasHistoricalReadPermission() } returns true
        coEvery { health.resolveCaptureContext(any(), any()) } coAnswers {
            assertEquals(zone, firstArg<ZoneId>())
            capture
        }
        coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
            assertEquals(listOf(data.date), arg<List<LocalDate>>(0))
            assertFalse(arg<Boolean>(2))
            assertEquals(zone, arg<ZoneId>(3))
            assertFalse(arg<ExportDetailSelection>(6).any)
            assertTrue("Pending renderer authority must exist before provider access", pending.isFile)
            if (expectedRendererPin != null) {
                val admitted = Json.parseToJsonElement(pending.readText()).jsonObject
                assertEquals(expectedRenderer, admitted.getValue("enginePin"))
            }
            assertFalse(journalFile.exists())
            listOf(data)
        }
        val preferences = mockk<SettingsRepository>()
        coEvery { preferences.getExportSettings() } returns settings
        coEvery { preferences.getFreeExportsUsed() } returns 0
        coEvery { preferences.getFirstHealthPermissionGrantDate() } returns null
        val entitlement = mockk<EntitlementRepository>()
        every { entitlement.refresh() } returns Unit
        coEvery { entitlement.verifyAccess() } returns true
        val ownerProbe = ownerCase?.let {
            FreshOwnerProbe(it, sample, capture, directory, pending, journalFile, output, corpus, expectedRenderer)
        }
        val freshConfiguration = ownerProbe?.configuration()
        if (captureCase == CaptureCase.OVERWRITE_BODY || corpus == PreparationCorpus.ISO_WEEK) {
            val expectedMode = if (ownerCase == FreshOwnerCase.REFUSED_OVERWRITE_BODY) {
                DirectLocalShadowWriteMode.APPEND
            } else {
                DirectLocalShadowWriteMode.OVERWRITE
            }
            assertEquals(ExportEngineMode.shadow, requireNotNull(expectedRendererPin).engine)
            assertEquals(expectedMode, requireNotNull(freshConfiguration).localWriteMode)
        }
        val diagnostics = mutableListOf<ShadowExportDiagnostic>()
        val producer = if (ownerProbe == null) DirectGeneratedFilesProducer(health, MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter()) else DirectGeneratedFilesProducer(health, MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter(), dailyAggregatePlanner = AndroidDailyAggregateExportPlanner(
                nativePlanner = TypeScriptDailyShadowTestSupport.nativePlanner(),
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add)),
            freshLocalWriteShadows = listOfNotNull(freshConfiguration))
        fun coordinator(store: DirectCliJobStore, protocol: AndroidDirectProtocolAuthority) =
            DirectCliCoordinator(trust, store, mockk(), producer, mockk(), health, preferences, entitlement,
                DistributionPolicy.play(), mockk(), engine, protocol, mockk(), mockk())

        var freshAccepted: ExportAccepted? = null
        var resumedAccepted: ExportAccepted? = null
        var freshSession: TransferSession? = null
        var resumedSession: TransferSession? = null
        val freshEvents = mutableListOf<String>()
        val resumedEvents = mutableListOf<String>()
        val fresh = channel(freshEvents) { type, payload ->
            when (type) {
                "export_accepted" -> {
                    freshAccepted = payload as ExportAccepted
                    assertTrue(pending.isFile)
                    assertFalse(journalFile.exists())
                    assertTrue(requireNotNull(directory.listFiles()).none { it.name.startsWith("capture-") })
                    save(output.resolve("pending.json"), pending.readBytes())
                }
                "export_progress" -> {
                    val progress = payload as ExportProgress
                    assertEquals(jobId, progress.jobId)
                }
                "transfer_session" -> freshSession = payload as TransferSession
            }
        }
        val resumed = channel(resumedEvents) { type, payload ->
            when (type) {
                "export_accepted" -> {
                    resumedAccepted = payload as ExportAccepted
                    assertTrue(journalFile.isFile)
                    assertFalse(pending.exists())
                }
                "transfer_session" -> resumedSession = payload as TransferSession
                else -> error("Retained operation unexpectedly regenerated artifacts")
            }
        }

        val originalZone = TimeZone.getDefault()
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        try {
            val protocol = if (resumeLegacyInShadow) AndroidDirectProtocolAuthority(
                AndroidDirectProtocolEngineMode.legacy, lazy { error("Legacy preparation must not request Rust") },
            ) else AndroidDirectProtocolAuthority().also {
                assertEquals(AndroidDirectProtocolEngineMode.shadow, it.mode)
                val core = HealthMdCoreService()
                save(output.resolve("native-compatibility.json"), buildJsonObject {
                    put("build", core.getBuildInfo().toString())
                    put("protocol", core.getDirectProtocolInfo().toString())
                }.toString().encodeToByteArray())
            }
            protocol.beginBootstrap()
            val fingerprint = protocol.requestFingerprint(request)
            val expectedProtocolPin = protocol.pinForNewOperation()
            if (resumeLegacyInShadow) assertNull(expectedProtocolPin) else requireNotNull(expectedProtocolPin)
            val negotiate = requireNotNull(protocol.negotiateTransfer(TransferCapabilities()))
            val store = reopen()
            assertNull(store.load(jobId, fingerprint))
            assertFalse(store.hasIncompletePreparation(jobId, fingerprint))
            handleUntilSession(coordinator(store, protocol), fresh, request, negotiate)

            val journal = requireNotNull(store.load(jobId, fingerprint))
            save(output.resolve("fresh-journal.json"), journalFile.readBytes())
            val actual = recordArtifacts(journal, directory)
            save(output.resolve("staged-artifacts.json"), actual.toString().encodeToByteArray())

            val storedPending = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(
                Files.readAllBytes(output.resolve("pending.json")))).jsonObject
            assertEquals(expectedRenderer, storedPending.getValue("enginePin"))
            val storedProtocolPin = storedPending.getValue("protocolPin")
            if (expectedProtocolPin == null) assertEquals(JsonNull, storedProtocolPin)
            else assertEquals(expectedProtocolPin,
                Json.decodeFromJsonElement(AndroidDirectProtocolPin.serializer(), storedProtocolPin))
            assertEquals(fingerprint, storedPending.string("requestFingerprint"))
            assertEquals(request.expiresAt, storedPending.string("expiresAt"))
            assertEquals(freshAccepted, journal.transfer.accepted)
            assertEquals(freshSession, journal.transfer.session)
            assertEquals(ProductId.GENERATED_FILES_V1, journal.transfer.accepted.productId)
            assertEquals(settingsHash, journal.transfer.accepted.settingsSnapshotSha256)
            assertEquals(fingerprint, journal.requestFingerprint)
            assertEquals(zone.id, journal.transfer.accepted.resolvedRange.timeZoneId)
            assertEquals(expectedProtocolPin, journal.protocolPin)
            assertEquals(expectedRendererPin, journal.enginePin)
            if (expectedRendererPin != null) {
                assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertFalse(journal.accounted)
            assertFalse(journal.completed)
            assertEquals(listOf("export_accepted", "export_progress", "export_progress", "transfer_session"), freshEvents)

            ownerProbe?.assertFinished()
            val ownerFiles = ownerProbe?.let { jobContents(directory) }
            val authorityFiles = if (resumeLegacyInShadow) jobContents(directory) else emptyMap()
            val reopened = reopen()
            var rustLoads = 0
            val resumedProtocol = if (resumeLegacyInShadow) AndroidDirectProtocolAuthority(
                AndroidDirectProtocolEngineMode.shadow,
                lazy {
                    rustLoads++
                    error("Retained legacy authority must not consult Rust after bootstrap")
                },
            ) else AndroidDirectProtocolAuthority()
            resumedProtocol.beginBootstrap()
            try {
                handleUntilSession(coordinator(reopened, resumedProtocol), resumed, request, negotiate)
            } finally {
                if (resumeLegacyInShadow) {
                    save(output.resolve("retained-dispatch.json"), buildJsonObject {
                        put("rust_loads", rustLoads)
                        put("events", JsonArray(resumedEvents.map(::JsonPrimitive)))
                    }.toString().encodeToByteArray())
                    assertEquals("The retained legacy job must not consult the new build's policy", 0, rustLoads)
                }
            }
            if (resumeLegacyInShadow) {
                assertEquals(authorityFiles, jobContents(directory))
                assertFalse(reopened.hasIncompletePreparation(jobId, fingerprint))
                coVerify(exactly = 1) { health.isAvailable() }
                coVerify(exactly = 1) { health.hasPermissions() }
                coVerify(exactly = 1) { health.hasHistoricalReadPermission() }
                coVerify(exactly = 1) { preferences.getFirstHealthPermissionGrantDate() }
                coVerify(exactly = 1) { preferences.getFreeExportsUsed() }
            }
            if (ownerProbe != null) {
                assertEquals(ownerFiles, jobContents(directory))
                assertFalse(pending.exists())
                assertFalse(reopened.hasIncompletePreparation(jobId, fingerprint))
                ownerProbe.assertFinished()
                if (expectedRendererPin != null) {
                    assertEquals(1, diagnostics.size)
                    assertEquals(expectedRendererPin, reopened.load(jobId, fingerprint)?.enginePin)
                }
                ownerProbe.saveEvidence()
            }
            assertEquals(listOf("export_accepted", "transfer_session"), resumedEvents)
            assertEquals(freshAccepted, resumedAccepted)
            assertEquals(freshSession, resumedSession)
            val retained = requireNotNull(reopened.load(jobId, fingerprint))
            save(output.resolve("retained-journal.json"), journalFile.readBytes())
            assertArrayEquals(Files.readAllBytes(output.resolve("fresh-journal.json")), journalFile.readBytes())
            assertEquals(journal, retained)
            assertEquals(actual, recordArtifacts(retained, directory))
            coVerify(exactly = 1) { health.resolveCaptureContext(any(), any()) }
            coVerify(exactly = 1) { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            coVerify(exactly = 1) { preferences.getExportSettings() }
            coVerify(exactly = 0) { preferences.recordFreeExportUseOnce(any()) }
            coVerify(exactly = 0) { preferences.recordSuccessfulExportOnce(any()) }
            verify(exactly = 0) { trustedListener.reconnectSecret }

            save(output.resolve("boundary.json"), buildJsonObject {
                put("fresh", JsonArray(freshEvents.map(::JsonPrimitive)))
                put("retained", JsonArray(resumedEvents.map(::JsonPrimitive)))
                put("scope", "stopped_before_destination_or_acknowledgement")
            }.toString().encodeToByteArray())
            assertFixture(sample.plan(), actual)
        } finally {
            TimeZone.setDefault(originalZone)
        }
    }

    /** Delegates every successful byte to the actual controller and native registry. */
    private inner class FreshOwnerProbe(
        private val scenario: FreshOwnerCase,
        private val sample: TypeScriptDailyShadowCapturedCase,
        private val originalCapture: AndroidCaptureContext,
        private val directory: File,
        private val pending: File,
        private val journal: File,
        private val output: Path,
        private val corpus: PreparationCorpus,
        private val renderer: JsonElement,
    ) {
        private val configuredMode = when {
            scenario == FreshOwnerCase.REFUSED_UPDATE_OVERWRITE -> DirectLocalShadowWriteMode.OVERWRITE
            scenario == FreshOwnerCase.REFUSED_OVERWRITE_BODY -> DirectLocalShadowWriteMode.APPEND
            corpus.writeMode == WriteMode.OVERWRITE && scenario != FreshOwnerCase.REFUSED_OVERWRITE ->
                DirectLocalShadowWriteMode.OVERWRITE
            corpus == PreparationCorpus.UPDATE && scenario != FreshOwnerCase.REFUSED_UPDATE ->
                DirectLocalShadowWriteMode.DIRECT_UPDATE
            scenario == FreshOwnerCase.REFUSED_BODY -> DirectLocalShadowWriteMode.DIRECT_UPDATE
            else -> DirectLocalShadowWriteMode.APPEND
        }
        private var ids = 0
        private var observations = 0
        private var candidates = 0
        private var registryReads = 0
        private var hostStarts = 0
        private var pendingBytes: ByteArray? = null
        private val clients = mutableListOf<TypeScriptDailyShadowProcessHost>()
        private val hostOperations = mutableListOf<String>()
        private val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()

        private fun beforeStage() {
            assertNull("Native captured context remains unlabelled", originalCapture.exportProfileID)
            assertEquals("UTC", originalCapture.zoneId.id)
            assertTrue("Native pending authority precedes comparison", pending.isFile)
            assertFalse("Comparison precedes accepted journal publication", journal.exists())
            assertEquals(1, directory.listFiles().orEmpty().count { it.name == "pending.json" })
            val bytes = pending.readBytes()
            pendingBytes?.let { assertArrayEquals(it, bytes) } ?: run { pendingBytes = bytes }
            assertArrayEquals(Files.readAllBytes(output.resolve("pending.json")), bytes)
            val value = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
            assertEquals(renderer, value.getValue("enginePin"))
            assertTrue("Fresh native protocol pin remains canonical and independent", value.getValue("protocolPin") is JsonObject)
            val captures = directory.listFiles().orEmpty().filter { it.name.startsWith("capture-") }
            assertEquals(1, captures.size)
            val generated = File(captures.single(), "generated")
            assertTrue(generated.isDirectory)
            assertTrue("No generated bytes exist before observation", generated.listFiles().orEmpty().isEmpty())
        }

        fun configuration(): DirectLocalWriteShadowConfiguration? {
            val selected = QualifiedDirectLocalWriteTypeScriptShadow.configuration(
                enabled = scenario != FreshOwnerCase.DISABLED,
                ids = DailyAggregateExportIdSource { beforeStage(); ids++; sample.ids() },
                candidate = {
                    beforeStage()
                    candidates++
                    val native = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = { request ->
                            beforeStage()
                            registryReads++
                            assertEquals(sample.data(), request.data)
                            assertEquals("UTC", request.captureContext?.zoneId?.id)
                            assertEquals("android-frozen-v4", request.captureContext?.exportProfileID)
                            assertNull(request.suppliedPin)
                            val registry = HealthMdCoreService().getMetricRegistry(request.profile.coreProfile,
                                request.profile.contractVersions.registry)
                            assertEquals(Json.parseToJsonElement(sample.text("render_configuration_utf8")).jsonObject
                                .string("registry_sha256"), registry.registrySha256)
                            registry
                        },
                        hostFactory = {
                            beforeStage()
                            hostStarts++
                            val client = TypeScriptDailyShadowProcessHost().also(clients::add)
                            object : TypeScriptDailyShadowHostClient {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    val op = Json.parseToJsonElement(controlJSON).jsonObject.string("op")
                                    hostOperations += op
                                    if (scenario == FreshOwnerCase.FAIL_FIRST_EXECUTE ||
                                        (scenario == FreshOwnerCase.FAIL_AFTER_OPEN && op == "beginInput")) {
                                        throw IllegalStateException("Synthetic opened host exchange unavailable")
                                    }
                                    return client.execute(controlJSON, chunkBase64)
                                }
                                override fun cancel() = client.cancel()
                                override fun close() = client.close()
                            }
                        },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        val plan = when (configuredMode) {
                            DirectLocalShadowWriteMode.OVERWRITE -> native.plan(request)
                            DirectLocalShadowWriteMode.APPEND -> native.planAppend(request)
                            DirectLocalShadowWriteMode.DIRECT_UPDATE -> native.planDirectUpdate(request)
                        }
                        TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), plan)
                        plan
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
                mode = configuredMode,
            ) ?: return null
            return selected.copy(observer = DirectLocalWriteShadowObserver { request, incumbent ->
                beforeStage()
                observations++
                assertEquals(corpus.writeMode, selected.localWriteMode.settingsWriteMode)
                assertEquals(sample.data(), request.data)
                assertEquals(sample.ids(), request.ids)
                assertEquals("Private observer label is explicit", "android-frozen-v4", request.captureContext?.exportProfileID)
                val items = sample.plan().getValue("items").jsonArray
                assertEquals(4, incumbent.size)
                assertEquals(listOf(com.healthmd.direct.protocol.ArtifactFormat.MARKDOWN,
                    com.healthmd.direct.protocol.ArtifactFormat.OBSIDIAN_BASES,
                    com.healthmd.direct.protocol.ArtifactFormat.JSON,
                    com.healthmd.direct.protocol.ArtifactFormat.CSV), incumbent.map { it.format })
                items.zip(incumbent).forEach { (element, native) ->
                    val expected = element.jsonObject
                    assertEquals(expected.string("relative_path"), native.relativePath)
                    assertEquals(frozenProtocolMode(expected.string("write_mode")), native.writeMode)
                    assertArrayEquals(Base64.getDecoder().decode(expected.string("content_base64")), native.bytes)
                    assertEquals(expected.string("sha256"), native.sha256)
                    assertEquals(expected.string("byte_count").toULong(), native.byteCount)
                }
                selected.observer.observe(request, incumbent)
            })
        }

        fun assertFinished() {
            if (scenario == FreshOwnerCase.DISABLED || scenario == FreshOwnerCase.REFUSED_UPDATE ||
                scenario == FreshOwnerCase.REFUSED_UPDATE_OVERWRITE ||
                scenario == FreshOwnerCase.REFUSED_OVERWRITE || scenario == FreshOwnerCase.REFUSED_BODY ||
                scenario == FreshOwnerCase.REFUSED_OVERWRITE_BODY ||
                scenario == FreshOwnerCase.REFUSED_ISO_WEEK_LITERAL) {
                assertEquals(0, ids)
                assertEquals(0, observations)
                assertEquals(0, candidates)
                assertEquals(0, registryReads)
                assertEquals(0, hostStarts)
                assertTrue(clients.isEmpty())
                assertTrue(evidence.isEmpty())
                return
            }
            assertEquals(1, ids)
            assertEquals(1, observations)
            assertEquals(1, candidates)
            assertEquals(1, registryReads)
            assertEquals(1, hostStarts)
            val client = clients.single()
            assertEquals(1, client.closeCalls)
            assertFalse(client.isProcessAlive)
            assertEquals(0L, client.diagnosticBytes)
            if (scenario == FreshOwnerCase.SUCCESS) {
                assertEquals(0, client.cancelCalls)
                val comparison = evidence.single() as TypeScriptDailyShadowEvidence.Compared
                assertTrue(comparison.comparison.matches)
                assertEquals(0, comparison.comparison.mismatches.size)
                val uploads = listOf("semantic_configuration" to sample.text("semantic_configuration_utf8")) +
                    sample.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
                    listOf("render_configuration" to sample.text("render_configuration_utf8")) +
                    sample.texts("render_batches_utf8").map { "render_batch" to it }
                assertEquals(uploads.size, client.uploads.size)
                uploads.zip(client.uploads).forEach { (expected, actual) ->
                    assertEquals(expected.first, actual.first)
                    assertArrayEquals(expected.second.encodeToByteArray(), actual.second)
                }
                val semantic = ByteArrayOutputStream()
                client.semanticReads.forEach { (offset, bytes) -> assertEquals(semantic.size(), offset); semantic.write(bytes) }
                assertArrayEquals(sample.text("semantic_result_utf8").encodeToByteArray(), semantic.toByteArray())
                assertEquals("disposeSession", hostOperations.last())
            } else {
                assertEquals(1, client.cancelCalls)
                val failure = evidence.single() as TypeScriptDailyShadowEvidence.Failed
                assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE, failure.reason)
                assertTrue(client.uploads.isEmpty())
                assertTrue(client.semanticReads.isEmpty())
                assertEquals(if (scenario == FreshOwnerCase.FAIL_FIRST_EXECUTE) listOf("open")
                    else listOf("open", "beginInput"), hostOperations)
            }
        }

        fun saveEvidence() {
            save(output.resolve("fresh-owner.json"), buildJsonObject {
                put("scenario", scenario.name)
                put("ids", ids)
                put("observations", observations)
                put("candidate_dispatches", candidates)
                put("registry_reads", registryReads)
                put("host_starts", hostStarts)
                put("host_close", clients.sumOf { it.closeCalls })
                put("host_cancel", clients.sumOf { it.cancelCalls })
                put("operations", JsonArray(hostOperations.map(::JsonPrimitive)))
                put("scope", "synthetic_fresh_preparation_and_actual_retained_replay_only")
            }.toString().encodeToByteArray())
        }
    }

    private fun jobContents(directory: File): Map<String, String> =
        directory.walkTopDown().associate { file ->
            file.relativeTo(directory).invariantSeparatorsPath to
                if (file.isDirectory) "directory" else sha256Hex(file.readBytes())
        }

    private class EndOfPreparation : CancellationException("Synthetic test stops before artifact transfer")

    private fun channel(events: MutableList<String>, inspect: (String, Any) -> Unit): DirectSecureChannel =
        mockk<DirectSecureChannel>().also { channel ->
            every { channel.pollV2(any(), any()) } answers {
                secondArg<() -> Unit>()()
                Thread.sleep(2)
                null
            }
            every { channel.sendV2<Any>(any(), any(), any(), any()) } answers {
                val type = firstArg<String>()
                val payload = thirdArg<Any>()
                arg<DirectPacketSendAuthorization>(3).authorizeEnqueue {
                    require(type in setOf("export_accepted", "export_progress", "transfer_session"))
                    events += type
                    inspect(type, payload)
                }
                if (type == "transfer_session") throw EndOfPreparation()
            }
        }

    private suspend fun handleUntilSession(
        coordinator: DirectCliCoordinator,
        channel: DirectSecureChannel,
        request: ExportRequest,
        negotiation: com.healthmd.direct.protocol.TransferNegotiation,
    ) {
        // Test-only access drives the actual production dispatcher, without opening its socket.
        val scope = DirectCliCoordinator::class.nestedClasses.single { it.simpleName == "NegotiatedTransfer" }
        val negotiated = requireNotNull(scope.primaryConstructor).apply { isAccessible = true }.call(negotiation, null)
        val handler = DirectCliCoordinator::class.declaredMemberFunctions.single { it.name == "handleExport" }
        handler.isAccessible = true
        try {
            handler.callSuspend(coordinator, channel, request, negotiated)
            throw AssertionError("Dispatcher returned before the transfer-session test boundary")
        } catch (_: EndOfPreparation) {
            // A retainable interruption. No packets or receiver acknowledgements are invented.
        } catch (error: InvocationTargetException) {
            if (error.targetException !is EndOfPreparation) throw error.targetException
        }
    }

    private fun recordArtifacts(journal: DirectJobJournal, directory: File): JsonArray {
        val capture = requireNotNull(directory.listFiles()).single { it.name.startsWith("capture-") }
        assertEquals(4, UUID.fromString(capture.name.removePrefix("capture-")).version())
        assertEquals(directory.canonicalFile, capture.canonicalFile.parentFile)
        val generated = File(capture, "generated").canonicalFile
        assertEquals(capture.canonicalFile, generated.parentFile)
        return JsonArray(journal.transfer.manifests.map { item ->
            assertEquals(journal.transfer.accepted.jobId, item.jobId)
            assertEquals(ArtifactKind.GENERATED_FILE, item.kind)
            assertEquals(ArtifactSchema("healthmd.generated-files", 1), item.schema)
            assertNull(item.scopedNotePolicy)
            val file = File(journal.transfer.artifactPaths.getValue(item.artifactId)).canonicalFile
            assertEquals(generated, file.parentFile)
            val bytes = file.readBytes()
            assertEquals(bytes.size.toLong(), item.byteCount)
            assertEquals(sha256Hex(bytes), item.sha256)
            buildJsonObject {
                put("transport_id", item.artifactId)
                put("relative_path", item.relativePath)
                put("media_type", item.mediaType)
                put("write_mode", item.writeMode?.name)
                put("byte_count", bytes.size)
                put("sha256", sha256Hex(bytes))
                put("content_base64", Base64.getEncoder().encodeToString(bytes))
            }
        })
    }

    private fun assertFixture(expected: JsonObject, staged: JsonArray) {
        val items = expected.getValue("items").jsonArray
        assertEquals(4, staged.size)
        assertEquals(items.size, staged.size)
        val ids = staged.map { it.jsonObject.string("transport_id") }
        assertEquals(ids.size, ids.toSet().size)
        items.zip(staged).forEach { (frozen, actual) ->
            val oracle = frozen.jsonObject
            val file = actual.jsonObject
            for (key in listOf("relative_path", "byte_count", "sha256", "content_base64")) {
                assertEquals(oracle.getValue(key), file.getValue(key))
            }
            val expectedTransportType = if (oracle.string("relative_path").endsWith("-bases.md")) {
                // The Direct manifest keeps its historical Bases type for these exact bytes.
                "application/yaml; charset=utf-8"
            } else oracle.string("media_type")
            assertEquals(expectedTransportType, file.string("media_type"))
            val nativeMode = frozenProtocolMode(oracle.string("write_mode"))
            assertEquals(nativeMode.name, file.string("write_mode"))
            val transportId = file.string("transport_id")
            assertEquals(4, UUID.fromString(transportId).version())
            assertNotEquals(oracle.string("artifact_id"), transportId)
        }
    }

    private fun frozenProtocolMode(mode: String): FileWriteMode = when (mode) {
        "append" -> FileWriteMode.APPEND
        "markdown_merge" -> FileWriteMode.MERGE_MARKDOWN
        "overwrite" -> FileWriteMode.OVERWRITE
        else -> error("Unexpected frozen fixture write mode")
    }

    private fun save(path: Path, bytes: ByteArray) {
        Files.write(path, bytes, CREATE_NEW)
    }
}
