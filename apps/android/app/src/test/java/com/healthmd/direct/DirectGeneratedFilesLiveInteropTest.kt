package com.healthmd.direct

import android.app.Application
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.direct.protocol.AuthenticatedListener
import com.healthmd.direct.protocol.TrustedListener
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.DailyAggregateTypeScriptCandidatePlanner
import com.healthmd.domain.exportengine.ExportEnginePinPlanner
import com.healthmd.domain.exportengine.NativeTypeScriptDailyShadowPlanner
import com.healthmd.domain.exportengine.TypeScriptDailyShadowCapturedCase
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidence
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport.string
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.RawHealthRepositoryRegistry
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.LocalDate
import java.time.ZoneId
import java.util.TimeZone
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Manual host gate against the Rust android_live_listener, using a disposable synthetic vault. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class DirectGeneratedFilesLiveInteropTest {
    @get:Rule val storage = TemporaryFolder()

    @Test
    fun appPairsAndCompletesGeneratedAppendOnlyAfterDurableReceiverAck(): Unit = runBlocking {
        exchange(observeTypeScript = false)
    }

    @Test
    fun appPairsAndCompletesGeneratedAppendAfterMatchingTypeScriptShadow(): Unit = runBlocking {
        exchange(observeTypeScript = true)
    }

    @Test
    fun appReplaysGeneratedAppendAfterReceiverDropsTheFinalAck(): Unit = runBlocking {
        exchange(observeTypeScript = false, replayLostFinalAck = true)
    }

    private suspend fun exchange(observeTypeScript: Boolean, replayLostFinalAck: Boolean = false) {
        val rootArgument = System.getenv("HEALTHMD_LIVE_GENERATED_ROOT")
        assumeTrue("Requires the synthetic Rust generated-file listener", rootArgument != null)
        val listenerRoot = File(requireNotNull(rootArgument))
        require(listenerRoot.isAbsolute && listenerRoot == listenerRoot.canonicalFile)
        val port = File(listenerRoot, "port").readText().toInt()
        require(port in 1024..65535)
        val library = File(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(library.isFile)
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library.path)

        val fixture = TypeScriptDailyShadowTestSupport.root()
            .resolve("packages/healthmd-typescript/tests/fixtures/android-frozen-direct-append-native-capture-v1.json")
            .toFile().readBytes()
        assertEquals("e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f", sha256Hex(fixture))
        val sample = TypeScriptDailyShadowCapturedCase(
            Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(fixture)).jsonObject
                .getValue("cases").jsonArray.map { it.jsonObject }.single { it.string("id") == "steps-only" },
        )
        val data = sample.data()
        val zone = ZoneId.of("UTC")
        val capture = AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS)
        val settings = sample.settings().copy(writeMode = WriteMode.APPEND, executionSleepCaptureContext = null,
            executionSleepCaptureAuthorityIsFrozen = false)
        val owned = storage.newFolder("android-direct")
        val jobId = "f0000000-0000-4000-8000-000000000003"
        val ownerId = "f0000000-0000-4000-8000-000000000001"
        val peerId = "f0000000-0000-4000-8000-000000000002"
        val pending = File(owned, "jobs/$jobId/pending.json")
        val journalFile = File(owned, "jobs/$jobId/job.json")
        val readyForAck = File(listenerRoot, "receiver-ready-for-final-ack")
        val droppedAck = File(listenerRoot, "receiver-ack-dropped")
        var trusted: TrustedListener? = null
        val trust = mockk<DirectCliTrustStore> {
            every { rootDirectory() } returns owned
            every { installationId() } returns ownerId
            every { load() } answers { trusted }
            every { save(any(), "127.0.0.1", port) } answers {
                val peer = firstArg<AuthenticatedListener>()
                assertNull(trusted)
                assertEquals(peerId, peer.installationId)
                assertEquals(32, peer.reconnectSecret.size)
                trusted = TrustedListener(peer.installationId, peer.displayName, peer.reconnectSecret, "127.0.0.1", port)
            }
        }
        val store = DirectCliJobStore(trust, Unit) {
            check(it.canonicalFile.toPath().startsWith(storage.root.canonicalFile.toPath()))
            true
        }
        val health = mockk<HealthRepository> {
            coEvery { isAvailable() } returns true
            coEvery { hasPermissions() } returns true
            every { isBeforeFirstUnlock() } returns false
            coEvery { hasHistoricalReadPermission() } returns true
            coEvery { resolveCaptureContext(any(), any()) } coAnswers {
                assertEquals(zone, firstArg<ZoneId>())
                capture
            }
            coEvery { fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                assertEquals(listOf(data.date), arg<List<LocalDate>>(0))
                assertEquals(zone, arg<ZoneId>(3))
                assertFalse(arg<ExportDetailSelection>(6).any)
                assertTrue(pending.isFile)
                assertFalse(journalFile.exists())
                assertFalse(readyForAck.exists())
                listOf(data)
            }
        }
        val preferences = mockk<SettingsRepository> {
            coEvery { getConnectedHealthProviderIds() } returns emptySet()
            coEvery { getExportSettings() } returns settings
            coEvery { getFirstHealthPermissionGrantDate() } returns null
            coEvery { getFreeExportsUsed() } returns 0
            coEvery { recordSuccessfulExportOnce(any()) } coAnswers {
                assertEquals("four exact durable files\n", readyForAck.readText())
                val current = Json.decodeFromString(DirectJobJournal.serializer(), journalFile.readText())
                assertTrue(current.accounted)
                assertFalse(current.completed)
                true
            }
        }
        val entitlement = mockk<EntitlementRepository> {
            every { refresh() } returns Unit
            coEvery { verifyAccess() } returns true
        }
        val protocol = AndroidDirectProtocolAuthority()
        assertEquals(AndroidDirectProtocolEngineMode.shadow, protocol.mode)
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        val comparisons = mutableListOf<TypeScriptDailyShadowEvidence>()
        val shadow = QualifiedDirectLocalWriteTypeScriptShadow.configuration(
            enabled = observeTypeScript,
            ids = DailyAggregateExportIdSource { sample.ids() },
            candidate = {
                assertTrue(pending.isFile)
                assertFalse(journalFile.exists())
                assertFalse(readyForAck.exists())
                val planner = NativeTypeScriptDailyShadowPlanner(
                    registryProvider = { request ->
                        HealthMdCoreService().getMetricRegistry(request.profile.coreProfile,
                            request.profile.contractVersions.registry)
                    },
                    hostFactory = { TypeScriptDailyShadowProcessHost().also(hosts::add) },
                )
                DailyAggregateTypeScriptCandidatePlanner { request ->
                    assertNull(request.suppliedPin)
                    planner.planAppend(request).also { TypeScriptDailyShadowTestSupport.assertPlan(sample.plan(), it) }
                }
            },
            evidence = TypeScriptDailyShadowEvidenceSink(comparisons::add),
            mode = DirectLocalShadowWriteMode.APPEND,
        )
        val producer = if (shadow == null) {
            DirectGeneratedFilesProducer(health, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        } else {
            DirectGeneratedFilesProducer(health, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
                dailyAggregatePlanner = AndroidDailyAggregateExportPlanner(nativePlanner = TypeScriptDailyShadowTestSupport.nativePlanner()),
                freshLocalWriteShadows = listOf(shadow))
        }
        val coordinator = DirectCliCoordinator(trust, store, mockk(), producer,
            RawHealthRepositoryRegistry.healthConnectOnly(mockk()), health, preferences, entitlement,
            DistributionPolicy.play(), mockk(), ExportEnginePinPlanner(), protocol, mockk(), mockk())

        var beforeReplay: DirectJobJournal? = null
        val originalZone = TimeZone.getDefault()
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        try {
            withTimeout(85_000) {
                coordinator.pair("127.0.0.1", port, "12345678901234567890")
                assertEquals(DirectCliConnectionState.Completed(DirectCliCompletion.Paired("Synthetic Rust listener")),
                    coordinator.state.value)
                coordinator.connectAndServe()
                if (replayLostFinalAck) {
                    assertTrue(droppedAck.isFile)
                    assertFalse(readyForAck.exists())
                    assertEquals(DirectCliConnectionState.Failed(DirectCliFailure.EXPORT_FAILED), coordinator.state.value)
                    val originalJournal = journalFile.readBytes()
                    val admitted = Json.decodeFromString(DirectJobJournal.serializer(), originalJournal.decodeToString())
                    assertFalse(admitted.accounted)
                    assertFalse(admitted.completed)
                    assertFalse(pending.exists())
                    assertEquals(admitted, store.load(jobId, admitted.requestFingerprint))
                    coVerify(exactly = 0) { preferences.recordSuccessfulExportOnce(any()) }
                    coVerify(exactly = 0) { preferences.recordFreeExportUseOnce(any()) }
                    Files.write(File(listenerRoot, "android-before-replay.json").toPath(), originalJournal, CREATE_NEW)
                    beforeReplay = admitted
                    Files.write(File(listenerRoot, "android-replay-ready").toPath(), "retained\n".encodeToByteArray(), CREATE_NEW)
                    coordinator.connectAndServe()
                }
                assertEquals(DirectCliConnectionState.Completed(DirectCliCompletion.ExportCompleted),
                    coordinator.state.value)
            }
        } finally {
            coordinator.cancelActive()
            TimeZone.setDefault(originalZone)
        }

        if (observeTypeScript) {
            val comparison = comparisons.single() as TypeScriptDailyShadowEvidence.Compared
            assertTrue(comparison.comparison.matches)
            val host = hosts.single()
            assertEquals(1, host.closeCalls)
            assertEquals(0, host.cancelCalls)
            assertEquals(0L, host.diagnosticBytes)
            assertFalse(host.isProcessAlive)
            File(listenerRoot, "android-shadow-receipt").writeText("matched\n")
        }
        val journal = Json.decodeFromString(DirectJobJournal.serializer(), journalFile.readText())
        assertTrue(journal.accounted)
        assertTrue(journal.completed)
        beforeReplay?.let { assertEquals(it.copy(accounted = true, completed = true), journal) }
        assertFalse(pending.exists())
        assertNull(journal.enginePin)
        assertEquals(AndroidDirectProtocolEngineMode.shadow, journal.protocolPin?.engine)
        assertEquals(journal, store.load(jobId, journal.requestFingerprint))
        coVerify(exactly = 1) { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
        coVerify(exactly = 1) { preferences.recordSuccessfulExportOnce(any()) }
        coVerify(exactly = 0) { preferences.recordFreeExportUseOnce(any()) }
        File(listenerRoot, "android-receipt.json").writeText(
            Json.encodeToString(DirectJobJournal.serializer(), journal),
        )
    }
}
