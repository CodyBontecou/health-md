package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HealthDataFields
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WriteMode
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
    private val workoutFields = HealthDataFields.allKeys.filter { it == "workouts" || it.startsWith("workout_") }

    private class Owner(
        val data: HealthData?, val scope: V5BoundComparison?, val settings: ExportSettings? = null, val preview: Boolean = false,
        val previewCandidate: Boolean = false,
    ) : AbstractCoroutineContextElement(Key) {
        val claimed = AtomicBoolean(false)
        val candidateClaimed = AtomicBoolean(false)
        companion object Key : CoroutineContext.Key<Owner>
    }

    private class DestinationPayload(val request: FrozenDailyAggregateExportRequest) :
        AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<DestinationPayload>
    }

    suspend fun <T> withFreshOwner(data: HealthData, saved: ExportSettings, block: suspend () -> T): T =
        withOwner(data, saved, currentCoroutineContext().allowsInteractiveRouteConsent(), preview = false, block = block)

    suspend fun <T> withPreviewOwner(
        data: HealthData, saved: ExportSettings, previewCandidate: Boolean = false, block: suspend () -> T,
    ): T = withOwner(data, saved, allowed = true, preview = true, previewCandidate = previewCandidate, block = block)

    private suspend fun <T> withOwner(
        data: HealthData, saved: ExportSettings, allowed: Boolean, preview: Boolean,
        previewCandidate: Boolean = false, block: suspend () -> T,
    ): T {
        val context = currentCoroutineContext()
        if (context[Owner] != null) return withContext(Owner(null, null)) { block() }
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled() ||
            !allowed || !data.hasAnyData ||
            saved.metricSelection.effectiveNativeDetailMetricIds.isNotEmpty()
        ) return block()
        val frontmatter = saved.formatCustomization.frontmatterConfig
        if (frontmatter != FrontmatterConfiguration() && (frontmatter.keyConflicts.isNotEmpty() ||
                frontmatter.fields.map { it.originalKey }.toSet().size != frontmatter.fields.size)
        ) return block()
        // Explicit selections own the output formats. The legacy primary may differ in persisted settings.
        val scope = settingsByScope.entries.singleOrNull { (_, expected) ->
            expected.copy(
                dataTypes = saved.dataTypes,
                exportFormat = saved.exportFormat,
                includeMetadata = saved.includeMetadata,
                groupByCategory = saved.groupByCategory,
                metricSelection = saved.metricSelection,
                filenameFormat = saved.filenameFormat,
                folderOrganization = saved.folderOrganization,
                folderStructure = saved.folderStructure,
                subfolder = saved.subfolder,
                writeMode = saved.writeMode,
                formatCustomization = expected.formatCustomization.copy(
                    unitPreference = saved.formatCustomization.unitPreference,
                    dateFormat = saved.formatCustomization.dateFormat,
                    timeFormat = saved.formatCustomization.timeFormat,
                    frontmatterConfig = frontmatter,
                    markdownTemplate = saved.formatCustomization.markdownTemplate,
                ),
            ) == saved
        }?.key ?: return block()
        return withContext(Owner(data, scope, saved, preview, previewCandidate)) { block() }
    }

    internal suspend fun claimPreview(
        data: HealthData, captured: ExportSettings, ids: DailyAggregateExportIdSource,
    ): Pair<V5BoundComparison, FrozenDailyAggregateExportRequest>? {
        val owner = currentCoroutineContext()[Owner] ?: return null
        val scope = owner.scope ?: return null
        val saved = owner.settings ?: return null
        val clock = captured.executionSleepCaptureContext ?: return null
        if (!owner.preview || !owner.previewCandidate || owner.data !== data ||
            captured != saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)) return null
        if (clock.zoneId.id == "UTC" &&
            NativeTypeScriptSparseV5FramedPlanner.acceptsCapture(data, saved.copy(writeMode = WriteMode.OVERWRITE))) return null
        val request = FrozenDailyAggregateExportRequest.capture(data, captured, AndroidExportProfile.android_analytical_v5,
            ExportEngineMode.shadow, ids.next())
        if (!matchesOwner(owner, request) || !owner.candidateClaimed.compareAndSet(false, true)) return null
        return scope to request
    }

    suspend fun ownsDestination(data: HealthData, captured: ExportSettings, preview: Boolean): Boolean {
        val owner = currentCoroutineContext()[Owner] ?: return false
        val saved = owner.settings ?: return false
        val clock = captured.executionSleepCaptureContext ?: return false
        return owner.preview == preview && owner.data == data && saved.writeMode != WriteMode.OVERWRITE &&
            clock.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            clock.exportProfileID in setOf(null, AndroidExportProfile.android_analytical_v5.publicProfileId) &&
            captured == saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
    }

    suspend fun claimDestination(data: HealthData, captured: ExportSettings, preview: Boolean): Boolean =
        ownsDestination(data, captured, preview) && currentCoroutineContext()[Owner]?.claimed?.compareAndSet(false, true) == true

    suspend fun owns(request: FrozenDailyAggregateExportRequest): Boolean {
        val context = currentCoroutineContext()
        if (context[DestinationPayload]?.request === request) return true
        val owner = context[Owner] ?: return false
        val data = owner.data ?: return false
        val settings = owner.settings ?: return false
        if (settings.writeMode != WriteMode.OVERWRITE) return false
        val clock = request.captureContext ?: return false
        // Only the UTC steps observer can own these two saved selections.
        if (clock.zoneId.id == "UTC" && NativeTypeScriptSparseV5FramedPlanner.acceptsCapture(data, settings)) return false
        return matchesOwner(owner, request)
    }

    /** Opens the retained and TypeScript planners to one already-claimed, destination-free request. */
    suspend fun <T> withDestinationPayload(
        request: FrozenDailyAggregateExportRequest,
        mode: WriteMode,
        block: suspend (V5BoundComparison) -> T,
    ): T? {
        val context = currentCoroutineContext()
        val owner = context[Owner] ?: return null
        val scope = owner.scope ?: return null
        if (!owner.claimed.get() || owner.settings?.writeMode != mode || mode == WriteMode.OVERWRITE ||
            context[DestinationPayload] != null || !matchesOwner(owner, request)) return null
        return withContext(DestinationPayload(request)) { block(scope) }
    }

    private fun matchesOwner(owner: Owner, request: FrozenDailyAggregateExportRequest): Boolean {
        val data = owner.data ?: return false
        val scope = owner.scope ?: return false
        val settings = owner.settings ?: return false
        val clock = request.captureContext ?: return false
        return request.data == data &&
            request.profile == AndroidExportProfile.android_analytical_v5 && request.mode == ExportEngineMode.shadow &&
            request.suppliedPin == null &&
            clock.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
            clock.exportProfileID in setOf(null, request.profile.publicProfileId) &&
            request.formats == scope.formats && request.customization == settings.formatCustomization &&
            request.metricSelection == settings.metricSelection && request.detail == settings.exportDetailSelection() &&
            request.includeMetadata == settings.includeMetadata && request.groupByCategory == settings.groupByCategory &&
            !request.includeGranularData &&
            request.aggregateSubfolder == settings.aggregateSubfolderPath(data.date) &&
            request.baseName == settings.formatFilename(data.date) &&
            scope.formats.all { request.relativePath(it) == settings.aggregateRelativePath(data.date, it) }
    }

    fun productionCapturedObserver(
        context: Context, evidence: TypeScriptDailyShadowEvidenceSink,
    ): DailyAggregateTypeScriptShadowObserver? {
        val sparse = QualifiedForegroundSparseV5Shadow.productionObserver(context, evidence) ?: return null
        val bound = capturedObserver(evidence, CapturedV5PreviewCandidate(context)::plan) ?: return null
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            sparse.observe(request, incumbent)
            bound.observe(request, incumbent)
        }
    }

    fun capturedObserver(
        evidence: TypeScriptDailyShadowEvidenceSink,
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest) -> ExportArtifactPlan,
    ): DailyAggregateTypeScriptShadowObserver? {
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled()) return null
        return DailyAggregateTypeScriptShadowObserver { request, incumbent ->
            val owner = currentCoroutineContext()[Owner] ?: return@DailyAggregateTypeScriptShadowObserver
            val scope = owner.scope ?: return@DailyAggregateTypeScriptShadowObserver
            if (!owns(request) || !owner.claimed.compareAndSet(false, true)) return@DailyAggregateTypeScriptShadowObserver
            ComparingTypeScriptDailyShadowObserver({ candidate(scope, it) }, evidence).observeAdmitted(request, incumbent)
        }
    }

    fun observer(
        evidence: TypeScriptDailyShadowEvidenceSink,
        candidate: suspend (V5BoundComparison, FrozenDailyAggregateExportRequest, ExportRenderInput) -> ExportArtifactPlan,
    ): V5BoundShadowObserver? {
        if (!NativeTypeScriptSparseV5FramedPlanner.isEnabled()) return null
        return V5BoundShadowObserver { request, incumbent, rust, comparison ->
            val owner = currentCoroutineContext()[Owner] ?: return@V5BoundShadowObserver
            val scope = owner.scope ?: return@V5BoundShadowObserver
            if (!owns(request)) return@V5BoundShadowObserver
            val input = matchedRetainedInput(scope, request, incumbent, rust, comparison) ?: return@V5BoundShadowObserver
            if (!owner.claimed.compareAndSet(false, true)) return@V5BoundShadowObserver
            ComparingTypeScriptDailyShadowObserver({ candidate(scope, it, input) }, evidence)
                .observeAdmitted(request, incumbent)
        }
    }

    fun matchedRetainedInput(
        scope: V5BoundComparison,
        request: FrozenDailyAggregateExportRequest,
        incumbent: ExportArtifactPlan,
        rust: DailyAggregateRustPlan,
        comparison: ExportArtifactPlanComparison,
    ): ExportRenderInput? {
        val input = rust.v5BoundComparisonInput ?: return null
        if (rust.recoveredPresentationMismatch || input.pin != rust.pin ||
            rust.pin.renderProfileRevision != 2u || rust.pin.registrySha256 != HEALTHMD_CORE_REGISTRY_SHA256 ||
            input.requestId != request.ids.requestId || input.sessionId != request.ids.sessionId
        ) return null
        return input.takeIf { comparison.matches ||
            isKnownFrontmatterDifference(scope, request, incumbent, rust.plan, comparison) }
    }

    private fun isKnownFrontmatterDifference(
        scope: V5BoundComparison, request: FrozenDailyAggregateExportRequest,
        kotlin: ExportArtifactPlan, rust: ExportArtifactPlan,
        comparison: ExportArtifactPlanComparison,
    ): Boolean {
        val formatCount = scope.formats.size
        if (kotlin.items.size != formatCount || rust.items.size != formatCount) return false
        val eligible = scope.formats.indices.filter { index ->
            val format = scope.formats[index]
            format == ExportFormat.OBSIDIAN_BASES || (request.includeMetadata && format == ExportFormat.MARKDOWN)
        }
        val actualDimensions = comparison.mismatches.map { it.artifactIndex to it.dimension }
        val expectedDimensions = mutableSetOf<Pair<Int?, ExportArtifactMismatchDimension>>()
        if (kotlin.totalByteCount != rust.totalByteCount) expectedDimensions += null to ExportArtifactMismatchDimension.BYTE_LENGTH
        val ownerDate = request.data.date.toString()
        val displayDate = request.customization.dateFormat.format(request.data.date)
        val frontmatter = request.customization.frontmatterConfig
        for (index in eligible) {
            val native = kotlin.items[index]
            val retained = rust.items[index]
            if (native.content.contentEquals(retained.content)) continue
            if (native.byteCount !in 1uL..16_384uL ||
                kotlinFrontmatter(retained.content, frontmatter, ownerDate, displayDate)?.contentEquals(native.content) != true
            ) return false
            knownDimensions.forEach { expectedDimensions += index to it }
            if (native.byteCount != retained.byteCount) expectedDimensions += index to ExportArtifactMismatchDimension.BYTE_LENGTH
        }
        return expectedDimensions.isNotEmpty() && actualDimensions.size == expectedDimensions.size &&
            actualDimensions.toSet() == expectedDimensions
    }

    /** Apply the saved display date and move the two counts before the first visible workout field. */
    private fun kotlinFrontmatter(
        bytes: ByteArray, config: FrontmatterConfiguration, ownerDate: String, displayDate: String,
    ): ByteArray? {
        val text = bytes.decodeToString(throwOnInvalidSequence = true)
        val schema = "---\nhealthmd_schema_profile: android-analytical-v5\n"
        val ownerLine = if (config.includeDate) "${config.customDateKey}: $ownerDate\n" else ""
        val displayLine = if (config.includeDate) "${config.customDateKey}: $displayDate\n" else ""
        val staticFields = buildString {
            if (config.includeType) append("${config.customTypeKey}: ${config.customTypeValue}\n")
            for ((key, value) in config.customFields.toSortedMap()) append("$key: $value\n")
            for (key in config.placeholderFields.sorted()) append("$key: \n")
        }
        val prefix = schema + ownerLine + staticFields
        if (!text.startsWith(prefix)) return null
        val end = text.indexOf("\n---\n", startIndex = prefix.length - 1) + 1
        if (end == 0) return null
        val fields = text.substring(prefix.length, end).split('\n').toMutableList()
        fun count(key: String): String? = config.outputKey(key)?.let { output ->
            fields.singleOrNull { it.startsWith("$output: ") }
                ?.takeIf { it.substringAfter(": ").toIntOrNull()?.let { n -> n > 0 } == true }
        }
        val beforeWorkout = listOfNotNull(count("planned_workout_count"), count("medical_resource_count"))
        if (beforeWorkout.isNotEmpty()) {
            val workoutKeys = workoutFields.mapNotNull(config::outputKey).toSet()
            val firstWorkout = fields.firstOrNull { it.substringBefore(": ") in workoutKeys }
            if (firstWorkout != null) {
                fields.removeAll(beforeWorkout.toSet())
                fields.addAll(fields.indexOf(firstWorkout), beforeWorkout)
            }
        }
        return (schema + displayLine + staticFields + fields.joinToString("\n") + text.substring(end)).encodeToByteArray()
    }
}
