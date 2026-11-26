package com.healthmd.direct

import android.content.Context
import android.os.Bundle
import android.util.Base64
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.BuildConfig
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.direct.protocol.ScopedDailyNotePolicy
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.CompatibilitySchemaProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepDayAttributionOverride
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.DirectRawSourceFixture
import com.healthmd.rawexport.RawHealthRepositoryRegistry
import com.healthmd.testing.TestMode
import dagger.hilt.android.EntryPointAccessors
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.security.MessageDigest
import java.time.LocalDate
import java.time.ZoneId
import java.util.TimeZone
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Runs the native generated-file coordinator in two separate synthetic app processes. */
@RunWith(AndroidJUnit4::class)
class DirectGeneratedSenderInstalledTest {
    @Test
    fun prepareGeneratedFilesUntilReceiverDisconnects() = runBlocking {
        exercise(resume = false, completes = false)
    }

    @Test
    fun reopenGeneratedFilesAndConfirmWithoutRecapture() = runBlocking {
        exercise(resume = true, completes = true)
    }

    @Test
    fun reopenGeneratedFilesAndRetainJournalAfterDestinationConflict() = runBlocking {
        exercise(resume = true, completes = false)
    }

    @Test
    fun prepareScopedNoteUntilReceiverRefusesStage() = runBlocking {
        exercise(resume = false, completes = false, scoped = ScopedCase.FROZEN)
    }

    @Test
    fun reopenScopedNoteAndConfirmWithoutRecapture() = runBlocking {
        exercise(resume = true, completes = true, scoped = ScopedCase.FROZEN)
    }

    @Test
    fun prepareAnalyticalScopedNoteUntilReceiverRefusesStage() = runBlocking {
        exercise(resume = false, completes = false, scoped = ScopedCase.ANALYTICAL)
    }

    @Test
    fun reopenAnalyticalScopedNoteAndConfirmWithoutRecapture() = runBlocking {
        exercise(resume = true, completes = true, scoped = ScopedCase.ANALYTICAL)
    }

    @Test
    fun pairForInitialAnalyticalScopedNote() = runBlocking {
        exercise(resume = false, completes = false, scoped = ScopedCase.ANALYTICAL, launch = Launch.PairOnly)
    }

    @Test
    fun completeInitialAnalyticalScopedNoteAfterPairing() = runBlocking {
        exercise(resume = false, completes = true, scoped = ScopedCase.ANALYTICAL, launch = Launch.AlreadyPaired)
    }

    @Test
    fun prepareWakeDateScopedNoteUntilReceiverRefusesStage() = runBlocking {
        exercise(resume = false, completes = false, scoped = ScopedCase.WAKE_DATE)
    }

    @Test
    fun reopenWakeDateScopedNoteAndConfirmWithoutRecapture() = runBlocking {
        exercise(resume = true, completes = true, scoped = ScopedCase.WAKE_DATE)
    }

    private enum class Launch { PairAndServe, PairOnly, AlreadyPaired }

    private suspend fun exercise(
        resume: Boolean,
        completes: Boolean,
        scoped: ScopedCase? = null,
        launch: Launch = if (resume) Launch.AlreadyPaired else Launch.PairAndServe,
    ) {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the opted-in synthetic listener", args.getString("healthmdGeneratedSender") == "true")
        val context = ApplicationProvider.getApplicationContext<Context>()
        check(BuildConfig.TEST_MODE_AVAILABLE && context.packageName.endsWith(".e2e"))
        TestMode.configure(Bundle().apply {
            putBoolean(TestMode.EXTRA_ENABLED, true)
            putBoolean(TestMode.KEY_HEALTH_AUTHORIZED, true)
        })
        check(TestMode.isActive)
        val port = requireNotNull(args.getString("healthmdRawPort")?.toIntOrNull())
        require(port in 1024..65535)
        val deps = EntryPointAccessors.fromApplication(context, DirectRawSenderTestDependencies::class.java)
        val trust = deps.trustStore()
        val wakeDate = scoped == ScopedCase.WAKE_DATE
        val namespace = if (wakeDate) DirectJobNamespace.WAKE_DATE else DirectJobNamespace.HISTORICAL
        val journal = File(trust.rootDirectory(), "${namespace.directoryName}/$JOB_ID/job.json")
        val before = if (resume) checkJournal(journal, completed = false, scoped = scoped) else null
        if (launch == Launch.AlreadyPaired) {
            check(trust.installationId() == SOURCE_ID && trust.load()?.port == port)
            if (!resume) check(!journal.exists())
        } else {
            check(!journal.exists() && trust.load() == null)
            Files.write(File(trust.rootDirectory(), "installation-id").toPath(), SOURCE_ID.encodeToByteArray(), CREATE_NEW)
        }

        val data = if (wakeDate) DirectWakeDateScopedFixture.data() else decodeFixture<HealthData>(args, "healthmdGeneratedCapture",
            "7900943629748b2566700ae694aaac0a8662fcb5855016b96a5a530da0d4dda6")
        val savedSettings = decodeFixture<ExportSettings>(args, "healthmdGeneratedSettings",
            "e0e93a0c9601b908790d5d756aeb628e02b9a1a284d32314a11a13b0053eda01").copy(writeMode = WriteMode.APPEND)
        val settings = if (wakeDate) DirectWakeDateScopedFixture.settings() else if (scoped != null) savedSettings.copy(
            exportFormats = emptySet(),
            formatCustomization = savedSettings.formatCustomization.copy(compatibilitySchemaProfile = scoped.schema),
            dailyNoteInjection = savedSettings.dailyNoteInjection.copy(
                enabled = true,
                folderPath = "Daily",
                filenamePattern = "{date}",
                createIfMissing = true,
                injectMarkdownSections = true,
            ),
        ) else savedSettings
        val captureContext = if (wakeDate) DirectWakeDateScopedFixture.context
            else AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS, scoped?.profile)
        var captures = 0
        val health = object : HealthRepository {
            override suspend fun fetchHealthData(date: LocalDate): HealthData {
                check(!resume && date == data.date)
                captures++
                return data
            }

            override suspend fun resolveCaptureContext(
                zoneId: ZoneId,
                sleepDayAttributionOverride: SleepDayAttributionOverride,
            ): AndroidCaptureContext {
                check(!resume && zoneId == captureContext.zoneId)
                return captureContext
            }

            override suspend fun isAvailable() = true
            override suspend fun hasPermissions() = true
            override suspend fun hasHistoricalReadPermission() = true
            override suspend fun hasBackgroundReadPermission() = false
            override suspend fun getEarliestDataDate() = data.date
            override fun isBeforeFirstUnlock() = false
        }
        val prefs = object : SettingsRepository by deps.settingsRepository() {
            override suspend fun getExportSettings(): ExportSettings {
                check(!resume) { "Retained generated output must not reread settings." }
                return settings
            }
        }
        val registry = RawHealthRepositoryRegistry.healthConnectOnly(
            DirectRawSourceFixture.repository(onCapture = { error("Unexpected raw capture") }),
        )
        val coordinator = DirectCliCoordinator(
            trust, deps.jobStore(), DirectRawSnapshotProducer(registry),
            DirectGeneratedFilesProducer(health, MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter()),
            registry, health, prefs, deps.entitlementRepository(), deps.distributionPolicy(),
            deps.rawRequestPolicy(), deps.enginePinPlanner(), deps.protocolAuthority(),
            deps.exportProfileRepository(), deps.snapshotFactory(),
        )
        val successCount = prefs.getSuccessfulExportCount()
        val originalZone = TimeZone.getDefault()
        TimeZone.setDefault(TimeZone.getTimeZone(captureContext.zoneId))
        try {
            if (launch != Launch.AlreadyPaired) {
                val code = requireNotNull(args.getString("healthmdRawPairingCode"))
                check(code.length == 20 && code.all { it in '0'..'9' })
                withTimeout(30_000) { coordinator.pair("127.0.0.1", port, code) }
                assertTrue(coordinator.state.value is DirectCliConnectionState.Completed)
                if (launch == Launch.PairOnly) {
                    check(!journal.exists() && captures == 0)
                    assertEquals(successCount, prefs.getSuccessfulExportCount())
                    return
                }
            }
            withTimeout(60_000) { coordinator.connectAndServe() }
            val after = checkJournal(journal, completed = completes, scoped = scoped)
            if (wakeDate) {
                assertTrue(!File(trust.rootDirectory(), "${DirectJobNamespace.HISTORICAL.directoryName}/$JOB_ID").exists())
            }
            assertEquals(if (resume) 0 else 1, captures)
            if (!completes) {
                if (before != null) assertEquals(before, after)
                assertEquals(successCount, prefs.getSuccessfulExportCount())
                assertTrue(coordinator.state.value is DirectCliConnectionState.Failed)
            } else {
                if (before != null) assertEquals(before.copy(accounted = true, completed = true), after)
                assertEquals(successCount + 1, prefs.getSuccessfulExportCount())
                assertEquals(DirectCliConnectionState.Completed(DirectCliCompletion.ExportCompleted), coordinator.state.value)
            }
        } finally {
            coordinator.cancelActive()
            TimeZone.setDefault(originalZone)
        }
    }

    private fun checkJournal(file: File, completed: Boolean, scoped: ScopedCase?): DirectJobJournal {
        val journal = Json.decodeFromString<DirectJobJournal>(file.readText())
        assertEquals(JOB_ID, journal.transfer.session.jobId)
        assertEquals(SOURCE_ID, journal.transfer.session.peerBinding.sourceInstallationId)
        assertEquals(completed, journal.accounted)
        assertEquals(completed, journal.completed)
        val wakeDate = scoped == ScopedCase.WAKE_DATE
        val notePath = if (wakeDate) DirectWakeDateScopedFixture.notePath else SCOPED_PATH
        val pins = when {
            wakeDate -> mapOf(notePath to ScopedCase.WAKE_DATE.patch,
                DirectWakeDateScopedFixture.aggregatePath to WAKE_DATE_AGGREGATE_PIN)
            scoped != null -> mapOf(notePath to scoped.patch)
            else -> PINS
        }
        if (wakeDate) {
            val engine = requireNotNull(journal.enginePin)
            assertEquals(AndroidExportProfile.android_sleep_v6, engine.profile)
            assertEquals(ExportEngineMode.rust, engine.engine)
            assertEquals(DirectWakeDateScopedFixture.context.zoneId.id, engine.ianaTimeZone)
        }
        assertEquals(pins.keys, journal.transfer.manifests.map { it.relativePath }.toSet())
        assertEquals(pins.size, journal.transfer.partitions.size)
        for (manifest in journal.transfer.manifests) {
            val (length, hash) = pins.getValue(requireNotNull(manifest.relativePath))
            assertEquals(length, manifest.byteCount)
            assertEquals(hash, manifest.sha256)
            assertEquals(
                scoped?.takeIf { manifest.relativePath == notePath }?.let {
                    val date = if (wakeDate) DirectWakeDateScopedFixture.date.toString() else "2026-03-15"
                    val zone = if (wakeDate) DirectWakeDateScopedFixture.context.zoneId.id else "UTC"
                    ScopedDailyNotePolicy(1, it.profile, date, zone, true, true)
                },
                manifest.scopedNotePolicy,
            )
            val partition = journal.transfer.partitions.single { it.artifactId == manifest.artifactId }
            assertEquals(length, partition.byteCount)
            assertEquals(hash, partition.sha256)
            val source = File(journal.transfer.artifactPaths.getValue(manifest.artifactId))
            assertEquals(length, source.length())
            assertEquals(hash, digest(source.readBytes()))
        }
        return journal
    }

    private inline fun <reified T> decodeFixture(args: Bundle, key: String, pin: String): T {
        val bytes = Base64.decode(requireNotNull(args.getString(key)), Base64.NO_WRAP)
        check(digest(bytes) == pin)
        return Json.decodeFromString(bytes.decodeToString())
    }

    private fun digest(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256")
        .digest(bytes).joinToString("") { "%02x".format(it) }

    private enum class ScopedCase(val profile: String, val schema: CompatibilitySchemaProfile, val patch: Pair<Long, String>) {
        FROZEN("android-frozen-v4", CompatibilitySchemaProfile.IOS_V4_FROZEN,
            570L to "796abed729561ff9568ccd5b0b674836c0268e6b32e9cdb641dcea009408ce93"),
        ANALYTICAL("android-analytical-v5", CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5,
            666L to "ad1c9ff5dcec9b4840a2ecb4ad7c7bfcc32c13c3a20aa1b492f6f677fc4ae78a"),
        WAKE_DATE("android-sleep-v6", CompatibilitySchemaProfile.IOS_V4_FROZEN,
            4555L to "7277ca6d4815a05069e2799f38a38e3820bc3c79aafa54bdfe8d54ecb974bc69"),
    }

    private companion object {
        const val SOURCE_ID = "f0000000-0000-4000-8000-000000000001"
        const val JOB_ID = "f0000000-0000-4000-8000-000000000003"
        const val SCOPED_PATH = "Daily/2026-03-15.md"
        val WAKE_DATE_AGGREGATE_PIN = 2359L to "6b88a5b07f80052f5996897403f7b6298892f39f007e726215d6cf366e33d480"
        val PINS = mapOf(
            "health/2026-03-15.md" to (118L to "c73af937c466f2968fca8af6935105622839fdb6b640cbae18297024738ee031"),
            "health/2026-03-15-bases.md" to (55L to "e0705e23b7e81a6a8104c31415a96b5ff6652d490e759181adb07ceb4a8ba4f8"),
            "health/2026-03-15.json" to (125L to "c3d3839b4e1f3b95e437cb5858aa0ca14434a74cdd67c9ab7997ef0546eed69d"),
            "health/2026-03-15.csv" to (80L to "1226deef413fdf6d3b4eb730b2f41717e64924038b0c7c01290a26059ec3d1b7"),
        )
    }
}
