package com.healthmd.domain.exportengine

import com.google.common.truth.Truth.assertThat
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.mockk
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.Assume.assumeTrue
import org.junit.Test

/** A restored shipped Rust authority reaches the real incumbent with the candidate injected. */
class HistoricalRustPinCoexistenceHostTest {
    @Test
    fun restoredHistoricalRustAndShadowPinsKeepTheIncumbentAndSkipTypeScript() = runTest {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue("Explicit native host library required", !library.isNullOrBlank())
        require(File(checkNotNull(library)).isFile)
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library)

        val root = TypeScriptDailyShadowTestSupport.root()
        val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val profile = AndroidExportProfile.android_frozen_v4
        val data = sample.data()
        val settings = sample.settings().copy(exportFormats = setOf(ExportFormat.JSON), writeMode = WriteMode.OVERWRITE)
        val context = requireNotNull(settings.executionSleepCaptureContext)
        val service = HealthMdCoreService()
        val readiness = service.checkReadiness()
        val liveRegistry = service.getMetricRegistry(profile.coreProfile)
        val snapshots = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), mockk<SettingsRepository>())
        val native = TypeScriptDailyShadowTestSupport.nativePlanner()
        val rust = HealthMdRustDailyAggregatePlanner(coreService = service)
        var registryReads = 0
        var hostCreates = 0
        val candidate = NativeTypeScriptDailyShadowPlanner(
            registryProvider = TypeScriptDailyShadowRegistryProvider {
                registryReads++
                error("Historical Rust pin must not query candidate registry")
            },
            hostFactory = TypeScriptDailyShadowHostFactory {
                hostCreates++
                error("Historical Rust pin must not create candidate host")
            },
        )
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = native,
            rustPlanner = rust,
            idSource = DailyAggregateExportIdSource { sample.ids() },
            typeScriptShadowObserver = ComparingTypeScriptDailyShadowObserver(candidate, TypeScriptDailyShadowEvidenceSink(evidence::add)),
        )

        for (mode in listOf(ExportEngineMode.rust, ExportEngineMode.shadow)) {
            val pin = ExportEnginePin.create(mode, profile, context.zoneId.id, readiness, liveRegistry).copy(
                registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256,
                renderProfileRevision = 1u,
            )
            val encoded = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                AndroidExportSettingsSnapshot.capture(settings, pin, context.zoneId, context),
            )
            val decoded = AndroidExportSettingsSnapshotCodec.decode(encoded)
            assertThat(AndroidExportSettingsSnapshotCodec.encodeCanonical(decoded)).isEqualTo(encoded)
            val restored = requireNotNull(snapshots.restoreForRun(
                ExportProfile(
                    id = "historical-pin-proof", name = "Synthetic historical job", settingsSnapshotJson = encoded,
                    target = settings.exportTarget, createdAtEpochMillis = 0L, updatedAtEpochMillis = 0L,
                ),
                current = ExportSettings(), lookbackDays = 1,
            ))
            assertThat(restored.executionEnginePin).isEqualTo(pin)
            assertThat(restored.executionSleepCaptureContext).isEqualTo(context)

            val request = FrozenDailyAggregateExportRequest.capture(data, restored, profile, mode, sample.ids())
            val legacyRust = rust.plan(request)
            assertThat(legacyRust.pin).isEqualTo(pin)
            val expected = native.plan(request)
            val comparator = ExportArtifactPlanComparator()
            assertThat(comparator.compare(expected, legacyRust.plan).matches).isTrue()
            val resumed = planner.plan(data, restored) as LocalDailyAggregatePlanningResult.Planned
            assertThat(resumed.mode).isEqualTo(mode)
            assertThat(comparator.compare(expected, resumed.plan).matches).isTrue()
            assertThat(evidence.last()).isInstanceOf(TypeScriptDailyShadowEvidence.Skipped::class.java)

            val rejection = runCatching { candidate.plan(request) }.exceptionOrNull()
            assertThat((rejection as TypeScriptDailyShadowException).reason)
                .isEqualTo(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
        }
        assertThat(evidence).hasSize(2)
        assertThat(registryReads).isEqualTo(0)
        assertThat(hostCreates).isEqualTo(0)
    }
}
