package com.healthmd.direct

import android.content.Context
import android.os.Bundle
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.BuildConfig
import com.healthmd.rawexport.DirectRawSourceFixture
import com.healthmd.rawexport.RawHealthRepositoryRegistry
import com.healthmd.testing.TestMode
import dagger.hilt.android.EntryPointAccessors
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.security.MessageDigest
import java.util.TimeZone
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Drives the real coordinator against a host listener reached only via the emulator's loopback. */
@RunWith(AndroidJUnit4::class)
class DirectRawSenderInstalledTest {
    @Test
    fun prepareAndSendUntilTheReceiverDropsTheConnection() = runBlocking {
        exercise(Transfer.Interrupted)
    }

    @Test
    fun reopenWithoutRecaptureAndConfirmNativePublication() = runBlocking {
        exercise(Transfer.Resume)
    }

    @Test
    fun pairForInitialRawExport() = runBlocking {
        exercise(Transfer.PairOnly)
    }

    @Test
    fun completeInitialRawExportAfterPairing() = runBlocking {
        exercise(Transfer.Initial)
    }

    private enum class Transfer { Interrupted, Resume, PairOnly, Initial }

    private suspend fun exercise(transfer: Transfer) {
        val arguments = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the opted-in synthetic host listener", arguments.getString("healthmdRawSender") == "true")
        val context = ApplicationProvider.getApplicationContext<Context>()
        check(BuildConfig.TEST_MODE_AVAILABLE && context.packageName.endsWith(".e2e"))
        TestMode.configure(Bundle().apply {
            putBoolean(TestMode.EXTRA_ENABLED, true)
            putBoolean(TestMode.KEY_HEALTH_AUTHORIZED, true)
        })
        check(TestMode.isActive)

        val port = requireNotNull(arguments.getString("healthmdRawPort")?.toIntOrNull())
        require(port in 1024..65535)
        val format = requireNotNull(arguments.getString("healthmdRawFormat")).also { require(it in PINS) }
        val dependencies = EntryPointAccessors.fromApplication(context, DirectRawSenderTestDependencies::class.java)
        val trust = dependencies.trustStore()
        val journalPath = File(trust.rootDirectory(), "jobs/$JOB_ID/job.json")
        val resume = transfer == Transfer.Resume
        val needsPairing = transfer == Transfer.Interrupted || transfer == Transfer.PairOnly
        val before = if (resume) journalPath.readBytes() else null
        val identity = File(trust.rootDirectory(), "installation-id")
        if (needsPairing) {
            check(!journalPath.exists() && trust.load() == null)
            Files.write(identity.toPath(), SOURCE_ID.toByteArray(Charsets.US_ASCII), CREATE_NEW)
        } else {
            require(trust.installationId() == SOURCE_ID && trust.load()?.port == port)
            if (before == null) {
                check(!journalPath.exists())
            } else {
                checkJournal(before, format, completed = false)
            }
        }
        var captures = 0
        val repository = DirectRawSourceFixture.repository(onCapture = {
            check(transfer == Transfer.Interrupted || transfer == Transfer.Initial)
            captures++
        })
        val registry = RawHealthRepositoryRegistry.healthConnectOnly(repository)
        val coordinator = DirectCliCoordinator(
            trust, dependencies.jobStore(),
            DirectRawSnapshotProducer(registry, clock = { DirectRawSourceFixture.created }),
            dependencies.generatedProducer(), registry, dependencies.healthRepository(),
            dependencies.settingsRepository(), dependencies.entitlementRepository(), dependencies.distributionPolicy(),
            dependencies.rawRequestPolicy(), dependencies.enginePinPlanner(), dependencies.protocolAuthority(),
            dependencies.exportProfileRepository(), dependencies.snapshotFactory(),
        )
        val originalZone = TimeZone.getDefault()
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        try {
            if (needsPairing) {
                val code = requireNotNull(arguments.getString("healthmdRawPairingCode"))
                require(code.length == 20 && code.all { it in '0'..'9' })
                withTimeout(30_000) { coordinator.pair("127.0.0.1", port, code) }
                assertTrue(coordinator.state.value is DirectCliConnectionState.Completed)
                if (transfer == Transfer.PairOnly) {
                    check(!journalPath.exists() && captures == 0)
                    return
                }
            }
            val completes = transfer == Transfer.Resume || transfer == Transfer.Initial
            if (!completes) {
                withTimeoutOrNull(35_000) { coordinator.connectAndServe() }
            } else {
                withTimeout(60_000) { coordinator.connectAndServe() }
                assertEquals(
                    DirectCliConnectionState.Completed(DirectCliCompletion.ExportCompleted),
                    coordinator.state.value,
                )
            }
            if (transfer == Transfer.Initial) assertEquals(1, captures)
            val journal = checkJournal(journalPath.readBytes(), format, completed = completes)
            if (before != null) {
                val original = checkJournal(before, format, completed = false)
                assertEquals(original.copy(accounted = true, completed = true), journal)
            }
        } finally {
            coordinator.cancelActive()
            TimeZone.setDefault(originalZone)
        }
    }

    private fun checkJournal(bytes: ByteArray, format: String, completed: Boolean): DirectJobJournal {
        val journal = Json.decodeFromString<DirectJobJournal>(bytes.decodeToString())
        assertEquals(JOB_ID, journal.transfer.session.jobId)
        assertEquals(SOURCE_ID, journal.transfer.session.peerBinding.sourceInstallationId)
        val manifest = journal.transfer.manifests.single()
        val (length, sha256) = PINS.getValue(format)
        assertEquals(length, manifest.byteCount)
        assertEquals(sha256, manifest.sha256)
        assertEquals("PARTIAL", manifest.snapshotStatus)
        assertEquals(LOGICAL_SHA256, manifest.logicalChecksumSha256)
        val partition = journal.transfer.partitions.single()
        assertEquals(length, partition.byteCount)
        assertEquals(sha256, partition.sha256)
        val file = File(journal.transfer.artifactPaths.getValue(manifest.artifactId))
        assertEquals(length, file.length())
        val actual = MessageDigest.getInstance("SHA-256").digest(file.readBytes())
        assertEquals(sha256, actual.joinToString("") { "%02x".format(it) })
        assertEquals(completed, journal.accounted)
        assertEquals(completed, journal.completed)
        assertFalse(File(file.parentFile, file.name + ".partial").exists())
        return journal
    }

    private companion object {
        const val SOURCE_ID = "01234567-89ab-4cde-8012-3456789abced"
        const val JOB_ID = "01234567-89ab-4cde-8012-3456789abcf4"
        const val LOGICAL_SHA256 = "3179e6a82aaed32a543e10c08e4f16144499a3bcdd3dc9e8276396a8a269ac47"
        val PINS = mapOf(
            "json" to (19_984L to "c31e5c89c607a572310cde42e0a302a858da513e217306c225353a5b1192a830"),
            "ndjson" to (20_077L to "c1a620646617af4bd2138064c257ebf07bc7cfc2a1f1eeb0f4e1b50bbd311a66"),
        )
    }
}
