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

/** Read-only comparison against the selected Kotlin plan and its retained Rust counterpart. */
fun interface V5BoundShadowObserver {
    suspend fun observe(
        request: FrozenDailyAggregateExportRequest,
        incumbent: ExportArtifactPlan,
        rust: DailyAggregateRustPlan,
        comparison: ExportArtifactPlanComparison,
    )
}

internal object QualifiedForegroundV5BoundShadow {
    private val qualifiedCalendarZones = setOf("UTC", "America/Los_Angeles", "Europe/Berlin")
    private val settingsByScope = V5BoundComparison.entries.associateWith { scope ->
        ExportSettings(
            exportFormat = scope.formats.first(),
            exportFormats = scope.formats.toSet(),
            formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL),
        )
    }
    private val knownDimensions = setOf(
        ExportArtifactMismatchDimension.ARTIFACT_ID,
        ExportArtifactMismatchDimension.SHA256,
        ExportArtifactMismatchDimension.BYTES,
    )

    private class Owner(val data: HealthData?, val scope: V5BoundComparison?, val settings: ExportSettings? = null) :
        AbstractCoroutineContextElement(Key) {
        val claimed = AtomicBoolean(false)
        companion object Key : CoroutineContext.Key<Owner>
    }

    suspend fun <T> withFreshOwner(data: HealthData, saved: ExportSettings, block: suspend () -> T): T {
        val context = currentCoroutineContext()
        if (context[Owner] != null) return withContext(Owner(null, null)) { block() }
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled() ||
            !context.allowsInteractiveRouteConsent() || !supportsCapture(data, saved)
        ) return block()
        // Explicit selections own the output formats. The legacy primary may differ in persisted settings.
        val scope = settingsByScope.entries.singleOrNull { (_, expected) ->
            expected.copy(
                exportFormat = saved.exportFormat,
                includeMetadata = saved.includeMetadata,
                groupByCategory = saved.groupByCategory,
                formatCustomization = expected.formatCustomization.copy(unitPreference = saved.formatCustomization.unitPreference),
            ) == saved
        }?.key ?: return block()
        return withContext(Owner(data, scope, saved)) { block() }
    }

    private fun isRichCapture(data: HealthData) =
        data.workouts.isNotEmpty() && data.plannedWorkouts.isNotEmpty() && data.medicalResources.resources.isNotEmpty()

    private fun supportsCapture(data: HealthData, saved: ExportSettings): Boolean {
        if (isRichCapture(data) || V5ShadowRenderDecimalCompatibility.supportsStepsAndBodyCapture(data)) return true
        // The narrow steps observer owns these two existing saved settings.
        return NativeTypeScriptSparseV5FramedPlanner.acceptsData(data) &&
            !NativeTypeScriptSparseV5FramedPlanner.acceptsSettings(saved) &&
            !NativeTypeScriptSparseV5FramedPlanner.acceptsJsonCsvSettings(saved)
    }

    suspend fun owns(request: FrozenDailyAggregateExportRequest): Boolean {
        val owner = currentCoroutineContext()[Owner] ?: return false
        val data = owner.data ?: return false
        val scope = owner.scope ?: return false
        val settings = owner.settings ?: return false
        val clock = request.captureContext ?: return false
        return request.data == data &&
            request.profile == AndroidExportProfile.android_analytical_v5 && request.mode == ExportEngineMode.shadow &&
            request.suppliedPin == null && clock.zoneId.id in qualifiedCalendarZones &&
            (clock.zoneId.id == "UTC" || isRichCapture(data)) &&
            clock.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            clock.exportProfileID in setOf(null, request.profile.publicProfileId) &&
            request.formats == scope.formats && request.customization == settings.formatCustomization &&
            request.metricSelection == settings.metricSelection && request.detail == settings.exportDetailSelection() &&
            request.includeMetadata == settings.includeMetadata && request.groupByCategory == settings.groupByCategory &&
            !request.includeGranularData &&
            request.aggregateSubfolder == "health" && request.baseName == data.date.toString()
    }

    fun productionObserver(context: Context): V5BoundShadowObserver? =
        observer(TypeScriptDailyShadowEvidenceSink { }) { scope, request, input ->
            val host = nativeTypeScriptV5BoundHostFactory(context, scope, captured = input.v5CapturedSemanticInput != null)
            NativeTypeScriptV5BoundPlanner(scope, host).plan(request, input)
        }

    fun observer(
        evidence: TypeScriptDailyShadowEvidenceSink,
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest, ExportRenderInput) -> ExportArtifactPlan,
    ): V5BoundShadowObserver? {
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled()) return null
        return V5BoundShadowObserver { request, incumbent, rust, comparison ->
            val input = rust.v5BoundComparisonInput ?: return@V5BoundShadowObserver
            val owner = currentCoroutineContext()[Owner] ?: return@V5BoundShadowObserver
            val scope = owner.scope ?: return@V5BoundShadowObserver
            if (!owns(request) || rust.recoveredPresentationMismatch || input.pin != rust.pin ||
                rust.pin.renderProfileRevision != 2u || rust.pin.registrySha256 != HEALTHMD_CORE_REGISTRY_SHA256 ||
                input.requestId != request.ids.requestId || input.sessionId != request.ids.sessionId
            ) return@V5BoundShadowObserver
            val admitted = comparison.matches ||
                isKnownOrderDifference(scope, request.includeMetadata, incumbent, rust.plan, comparison)
            if (!admitted || !owner.claimed.compareAndSet(false, true)) return@V5BoundShadowObserver
            ComparingTypeScriptDailyShadowObserver({ candidate(scope, it, input) }, evidence)
                .observeAdmitted(request, incumbent)
        }
    }

    private fun isKnownOrderDifference(
        scope: V5BoundComparison, includeMetadata: Boolean, kotlin: ExportArtifactPlan, rust: ExportArtifactPlan,
        comparison: ExportArtifactPlanComparison,
    ): Boolean {
        val formatCount = scope.formats.size
        val changed = scope.formats.indices.filter { index ->
            val format = scope.formats[index]
            format == ExportFormat.OBSIDIAN_BASES || (includeMetadata && format == ExportFormat.MARKDOWN)
        }
        if (changed.isEmpty() || kotlin.items.size != formatCount || rust.items.size != formatCount ||
            comparison.mismatches.size != changed.size * knownDimensions.size ||
            comparison.mismatches.map { it.artifactIndex to it.dimension }.toSet() !=
                changed.flatMap { index -> knownDimensions.map { index to it } }.toSet()
        ) return false
        return changed.all { index ->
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
