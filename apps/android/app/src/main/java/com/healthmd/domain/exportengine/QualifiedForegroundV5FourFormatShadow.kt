package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withContext

/** Evidence on a separately qualified Kotlin presentation. The ordinary match-only observers keep their gate. */
fun interface V5FourFormatShadowObserver {
    suspend fun observe(
        request: FrozenDailyAggregateExportRequest,
        incumbent: ExportArtifactPlan,
        rust: DailyAggregateRustPlan,
        comparison: ExportArtifactPlanComparison,
    )
}

internal object QualifiedForegroundV5FourFormatShadow {
    private val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
    private val settings = ExportSettings(
        exportFormat = ExportFormat.MARKDOWN,
        exportFormats = formats.toSet(),
        formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL),
    )
    private val knownDimensions = setOf(
        ExportArtifactMismatchDimension.ARTIFACT_ID,
        ExportArtifactMismatchDimension.SHA256,
        ExportArtifactMismatchDimension.BYTES,
    )

    private class Owner(val data: HealthData?) : AbstractCoroutineContextElement(Key) {
        val claimed = AtomicBoolean(false)
        companion object Key : CoroutineContext.Key<Owner>
    }

    suspend fun <T> withFreshOwner(data: HealthData, saved: ExportSettings, block: suspend () -> T): T {
        val context = currentCoroutineContext()
        if (context[Owner] != null) return withContext(Owner(null)) { block() }
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled() ||
            !context.allowsInteractiveRouteConsent() || saved != settings ||
            data.workouts.isEmpty() || data.plannedWorkouts.isEmpty() || data.medicalResources.resources.isEmpty()
        ) return block()
        return withContext(Owner(data)) { block() }
    }

    suspend fun owns(request: FrozenDailyAggregateExportRequest): Boolean {
        val data = currentCoroutineContext()[Owner]?.data ?: return false
        val clock = request.captureContext ?: return false
        return request.data == data &&
            request.profile == AndroidExportProfile.android_analytical_v5 && request.mode == ExportEngineMode.shadow &&
            request.suppliedPin == null && clock.zoneId.id == "UTC" &&
            clock.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            clock.exportProfileID in setOf(null, request.profile.publicProfileId) &&
            request.formats == formats && request.customization == settings.formatCustomization &&
            request.metricSelection == settings.metricSelection && request.detail == settings.exportDetailSelection() &&
            request.includeMetadata && request.groupByCategory && !request.includeGranularData &&
            request.aggregateSubfolder == "health" && request.baseName == data.date.toString()
    }

    fun productionObserver(context: Context): V5FourFormatShadowObserver? =
        observer(TypeScriptDailyShadowEvidenceSink { }) { request, input ->
            NativeTypeScriptV5FourFormatPlanner(nativeTypeScriptV5FourFormatHostFactory(context)).plan(request, input)
        }

    fun observer(
        evidence: TypeScriptDailyShadowEvidenceSink,
        candidate: suspend (FrozenDailyAggregateExportRequest, ExportRenderInput) -> ExportArtifactPlan,
    ): V5FourFormatShadowObserver? {
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled()) return null
        return V5FourFormatShadowObserver { request, incumbent, rust, comparison ->
            val input = rust.v5FourFormatComparisonInput ?: return@V5FourFormatShadowObserver
            val owner = currentCoroutineContext()[Owner] ?: return@V5FourFormatShadowObserver
            if (!owns(request) || rust.recoveredPresentationMismatch || input.pin != rust.pin ||
                rust.pin.renderProfileRevision != 2u || rust.pin.registrySha256 != HEALTHMD_CORE_REGISTRY_SHA256 ||
                input.requestId != request.ids.requestId || input.sessionId != request.ids.sessionId ||
                !isKnownOrderDifference(incumbent, rust.plan, comparison) || !owner.claimed.compareAndSet(false, true)
            ) return@V5FourFormatShadowObserver
            ComparingTypeScriptDailyShadowObserver({ candidate(it, input) }, evidence)
                .observeAdmitted(request, incumbent)
        }
    }

    private fun isKnownOrderDifference(
        kotlin: ExportArtifactPlan, rust: ExportArtifactPlan, comparison: ExportArtifactPlanComparison,
    ): Boolean {
        if (kotlin.items.size != formats.size || rust.items.size != formats.size ||
            comparison.mismatches.size != 2 * knownDimensions.size ||
            comparison.mismatches.any { (it.artifactIndex != 0 && it.artifactIndex != 1) || it.dimension !in knownDimensions }
        ) return false
        return (0..1).all { index ->
            val native = kotlin.items[index]
            val retained = rust.items[index]
            native.byteCount in 1uL..16_384uL &&
                kotlinOrder(retained.content)?.contentEquals(native.content) == true
        }
    }

    /** Reorder only the two unaliased count lines in the first frontmatter block. */
    private fun kotlinOrder(bytes: ByteArray): ByteArray? {
        val text = bytes.decodeToString(throwOnInvalidSequence = true)
        if (!text.startsWith("---\n")) return null
        val end = text.indexOf("\n---\n", startIndex = 4)
        if (end < 0) return null
        val fields = text.substring(4, end).split('\n')
        fun count(key: String): String? = fields.singleOrNull { it.startsWith("$key: ") }
            ?.takeIf { it.substringAfter(": ").toIntOrNull()?.let { n -> n > 0 } == true }
        val planned = count("planned_workout_count") ?: return null
        val resources = count("medical_resource_count") ?: return null
        val workout = count("workout_count") ?: return null
        val reordered = fields.filterNot { it == planned || it == resources }.toMutableList()
        reordered.addAll(reordered.indexOf(workout), listOf(planned, resources))
        return ("---\n" + reordered.joinToString("\n") + text.substring(end)).encodeToByteArray()
    }
}
