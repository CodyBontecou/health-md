package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.core.HealthMdCoreService
import com.healthmd.core.HealthMdRenderErrorCode
import com.healthmd.core.HealthMdRenderServiceException
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.CompatibilitySchemaProfile
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticSessionRunner
import com.healthmd.rawexport.ExportMode
import java.time.ZoneId
import java.util.Collections
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Request/session IDs are injectable so orchestration and artifact identity are deterministic in tests. */
data class DailyAggregateExportIds(
    val requestId: String,
    val sessionId: String,
)

fun interface DailyAggregateExportIdSource {
    fun next(): DailyAggregateExportIds
}

/** Small testable boundary over the existing profile-scoped policy resolver. */
fun interface LocalExportEnginePolicyResolver {
    fun resolve(profile: AndroidExportProfile): ResolvedExportEnginePolicy
}

class ProfileScopedLocalExportEnginePolicyResolver(
    private val resolver: ExportEnginePolicyResolver = ExportEnginePolicyResolver(),
) : LocalExportEnginePolicyResolver {
    override fun resolve(profile: AndroidExportProfile): ResolvedExportEnginePolicy =
        resolver.resolveLocal(profile)
}

/**
 * Immutable application snapshot of the settings used by one simple daily aggregate attempt.
 * It contains no destination handle and [data] is the one already-captured provider result.
 */
class FrozenDailyAggregateExportRequest private constructor(
    val data: HealthData,
    val profile: AndroidExportProfile,
    val mode: ExportEngineMode,
    val ids: DailyAggregateExportIds,
    formats: List<ExportFormat>,
    relativePaths: Map<ExportFormat, String>,
    val aggregateSubfolder: String?,
    val baseName: String,
    val includeMetadata: Boolean,
    val groupByCategory: Boolean,
    val customization: FormatCustomization,
    val metricSelection: MetricSelectionState,
    val includeGranularData: Boolean,
    val suppliedPin: ExportEnginePin?,
    val captureContext: AndroidCaptureContext?,
    /** Per-group detail written by this operation; defaults to the historical Boolean projection. */
    val detail: ExportDetailSelection = ExportDetailSelection.uniform(includeGranularData),
    /** Private foreground comparison proof from the accepted native settings. */
    internal val usesCanonicalIsoWeekFolder: Boolean = false,
    /** Native proof of the saved literal, independent of another template resolving to the same path. */
    internal val usesVerifiedJournalFilename: Boolean = false,
    /** Native proof of the saved flat defaults and both persisted format selectors. */
    internal val usesDefaultFlatStepFormats: Boolean = false,
    /** Native proof of the saved ISO Week preset and otherwise default canonical format settings. */
    internal val usesDefaultIsoWeekStepFormats: Boolean = false,
    /** Native proof of an exact saved folder enum and defaults for the qualified format selections. */
    internal val defaultNestedStepFolder: FolderOrganization? = null,
    /** Native settings and capture proof for the exact canonical Los Angeles Markdown/JSON pair. */
    internal val usesFreshLosAngelesStepPair: Boolean = false,
    /** Separate saved-settings proof for the matched rich summary; not a step-format allowance. */
    internal val usesDefaultFlatRichSummaryWithoutMetadata: Boolean = false,
    /** Exact saved foreground defaults with the historical uniform detail switch enabled. */
    internal val usesDefaultFlatGroupedGranular: Boolean = false,
    /** Exact default flat grouped granular settings for all four formats, with metadata disabled. */
    internal val usesDefaultFlatGroupedGranularWithoutMetadata: Boolean = false,
    /** Exact saved default grouped granular Bases-only settings with metadata disabled. */
    internal val usesDefaultFlatGroupedGranularBasesWithoutMetadata: Boolean = false,
    /** Exact default metadata-off grouped granular settings for the remaining strict format subsets. */
    internal val usesDefaultFlatGroupedGranularSubsetWithoutMetadata: Boolean = false,
    internal val usesDefaultFlatBerlinDetail: Boolean = false,
    /** Exact saved Markdown/JSON journal pair settings proof, independent of resolved filename. */
    internal val usesVerifiedJournalPair: Boolean = false,
    /** Set only by the matched fresh foreground owner for the private bounded subset comparison. */
    internal val groupedGranularFormatSubsetForegroundCandidate: Boolean = false,
) {
    internal val usesDefaultYearMonthStepFormats: Boolean
        get() = defaultNestedStepFolder == FolderOrganization.BY_YEAR_MONTH

    val formats: List<ExportFormat> = Collections.unmodifiableList(formats.toList())
    private val storedRelativePaths: Map<ExportFormat, String> =
        Collections.unmodifiableMap(relativePaths.toMap())

    internal val groupedGranularJsonForegroundCandidate: Boolean
        get() = groupedGranularFormatSubsetForegroundCandidate && formats.singleOrNull() == ExportFormat.JSON

    fun relativePath(format: ExportFormat): String =
        storedRelativePaths.getValue(format)

    internal fun forFreshForegroundShadow(): FrozenDailyAggregateExportRequest =
        forFreshForegroundShadow(groupedGranularFormatSubset = false)

    internal fun forFreshForegroundShadow(groupedGranularFormatSubset: Boolean): FrozenDailyAggregateExportRequest {
        val context = checkNotNull(captureContext)
        if (context.exportProfileID != null) return this
        check(profile == AndroidExportProfile.android_frozen_v4 && mode == ExportEngineMode.shadow &&
            suppliedPin == null && context.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS)
        // The planner already selected the historical profile. Only its private candidate needs
        // an explicit label for the otherwise unchanged captured clock.
        return copyForShadow(context, groupedGranularFormatSubset)
    }

    internal suspend fun forFreshScheduledFolderShadow(): FrozenDailyAggregateExportRequest? {
        if (!QualifiedScheduledFolderTypeScriptShadow.admitsPinnedRequest(this)) return null
        return copyForShadow(checkNotNull(captureContext))
    }

    internal suspend fun forFreshScheduledDriveShadow(): FrozenDailyAggregateExportRequest? {
        if (!QualifiedScheduledDriveTypeScriptShadow.admitsPinnedRequest(this)) return null
        return copyForShadow(checkNotNull(captureContext))
    }

    private fun copyForShadow(
        context: AndroidCaptureContext,
        groupedGranularFormatSubset: Boolean = false,
    ): FrozenDailyAggregateExportRequest =
        FrozenDailyAggregateExportRequest(
            data = data,
            profile = profile,
            mode = mode,
            ids = ids,
            formats = formats,
            relativePaths = storedRelativePaths,
            aggregateSubfolder = aggregateSubfolder,
            baseName = baseName,
            includeMetadata = includeMetadata,
            groupByCategory = groupByCategory,
            customization = customization,
            metricSelection = metricSelection,
            includeGranularData = includeGranularData,
            suppliedPin = null,
            captureContext = context.copy(exportProfileID = profile.publicProfileId),
            detail = detail,
            usesCanonicalIsoWeekFolder = usesCanonicalIsoWeekFolder,
            usesVerifiedJournalFilename = usesVerifiedJournalFilename,
            usesDefaultFlatStepFormats = usesDefaultFlatStepFormats,
            usesDefaultIsoWeekStepFormats = usesDefaultIsoWeekStepFormats,
            defaultNestedStepFolder = defaultNestedStepFolder,
            usesFreshLosAngelesStepPair = usesFreshLosAngelesStepPair,
            usesDefaultFlatRichSummaryWithoutMetadata = usesDefaultFlatRichSummaryWithoutMetadata,
            usesDefaultFlatGroupedGranular = usesDefaultFlatGroupedGranular,
            usesDefaultFlatGroupedGranularWithoutMetadata = usesDefaultFlatGroupedGranularWithoutMetadata,
            usesDefaultFlatGroupedGranularBasesWithoutMetadata = usesDefaultFlatGroupedGranularBasesWithoutMetadata,
            usesDefaultFlatGroupedGranularSubsetWithoutMetadata = usesDefaultFlatGroupedGranularSubsetWithoutMetadata,
            usesDefaultFlatBerlinDetail = usesDefaultFlatBerlinDetail,
            usesVerifiedJournalPair = usesVerifiedJournalPair,
            groupedGranularFormatSubsetForegroundCandidate = groupedGranularFormatSubset,
        )

    companion object {
        fun capture(
            data: HealthData,
            settings: ExportSettings,
            profile: AndroidExportProfile,
            mode: ExportEngineMode,
            ids: DailyAggregateExportIds,
        ): FrozenDailyAggregateExportRequest {
            val context = settings.executionSleepCaptureContext?.copy()
            val formats = settings.selectedExportFormats.sortedBy(ExportFormat::ordinal)
            require(!settings.executionSleepCaptureAuthorityIsFrozen || context != null) {
                "immutable capture authority is missing"
            }
            if (profile == AndroidExportProfile.android_sleep_v6) {
                require(mode == ExportEngineMode.rust) { "wake-date export requires the Rust engine" }
                require(context?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS &&
                    context.exportProfileID == profile.publicProfileId) { "wake-date capture authority is incompatible" }
            } else if (context != null) {
                require(context.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS &&
                    (context.exportProfileID == null || context.exportProfileID == profile.publicProfileId)) {
                    "historical capture authority is incompatible"
                }
            }
            require(context == null || settings.executionEnginePin == null ||
                context.zoneId.id == settings.executionEnginePin.ianaTimeZone) {
                "capture and engine clock authority disagree"
            }
            val customization = settings.formatCustomization.frozenCopy()
            val qualifiedForeground = profile == AndroidExportProfile.android_frozen_v4 &&
                mode == ExportEngineMode.shadow && QualifiedForegroundTypeScriptShadow.isQualifiedBuild()
            return FrozenDailyAggregateExportRequest(
                data = if (profile == AndroidExportProfile.android_sleep_v6) data.immutableWakeDateSource() else data,
                profile = profile,
                mode = mode,
                ids = ids.copy(),
                formats = formats,
                relativePaths = formats.associateWith { settings.aggregateRelativePath(data.date, it) },
                aggregateSubfolder = settings.aggregateSubfolderPath(data.date),
                baseName = settings.formatFilename(data.date),
                includeMetadata = settings.includeMetadata,
                groupByCategory = settings.groupByCategory,
                customization = customization,
                metricSelection = settings.metricSelection.copy(
                    enabledMetrics = Collections.unmodifiableSet(
                        settings.metricSelection.enabledMetrics.toSet(),
                    ),
                    nativeDetailMetricIds = Collections.unmodifiableSet(
                        settings.metricSelection.nativeDetailMetricIds.toSet(),
                    ),
                ),
                includeGranularData = settings.includeGranularData,
                suppliedPin = settings.executionEnginePin,
                captureContext = context,
                detail = settings.exportDetailSelection(),
                usesCanonicalIsoWeekFolder = settings.folderStructure == ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE &&
                    settings.folderOrganization == FolderOrganization.FLAT && settings.subfolder == "health" &&
                    settings.filenameFormat == ExportSettings.DEFAULT_FILENAME_FORMAT,
                usesVerifiedJournalFilename = QualifiedForegroundTypeScriptShadow.usesVerifiedJournalFilename(settings),
                usesDefaultFlatStepFormats = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesDefaultFlatStepFormats(settings),
                usesDefaultIsoWeekStepFormats = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesDefaultIsoWeekStepFormats(settings),
                defaultNestedStepFolder = if (qualifiedForeground) {
                    QualifiedForegroundTypeScriptShadow.defaultNestedStepFolder(settings)
                } else null,
                usesFreshLosAngelesStepPair = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesFreshLosAngelesStepPair(settings),
                usesDefaultFlatRichSummaryWithoutMetadata = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesDefaultFlatRichSummaryWithoutMetadata(settings),
                usesDefaultFlatGroupedGranular = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesDefaultFlatGroupedGranular(settings),
                usesDefaultFlatGroupedGranularWithoutMetadata = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesDefaultFlatGroupedGranularWithoutMetadata(settings),
                usesDefaultFlatGroupedGranularBasesWithoutMetadata = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesDefaultFlatGroupedGranularBasesWithoutMetadata(settings),
                usesDefaultFlatGroupedGranularSubsetWithoutMetadata = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesDefaultFlatGroupedGranularSubsetWithoutMetadata(settings),
                usesDefaultFlatBerlinDetail = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesDefaultFlatBerlinDetail(settings),
                usesVerifiedJournalPair = qualifiedForeground &&
                    QualifiedForegroundTypeScriptShadow.usesVerifiedJournalPair(settings),
            )
        }
    }
}

fun interface DailyAggregateNativePlanBuilder {
    fun plan(request: FrozenDailyAggregateExportRequest): ExportArtifactPlan
}

/** Handwritten destination-neutral adapter around the existing production Kotlin exporters. */
class ProductionDailyAggregateNativePlanBuilder(
    private val markdownExporter: MarkdownExporter,
    private val jsonExporter: JsonExporter,
    private val csvExporter: CsvExporter,
    private val obsidianBasesExporter: ObsidianBasesExporter,
) : DailyAggregateNativePlanBuilder {
    override fun plan(request: FrozenDailyAggregateExportRequest): ExportArtifactPlan {
        require(request.profile != AndroidExportProfile.android_sleep_v6) {
            "wake-date profile cannot invoke historical native exporters"
        }
        val contents = request.formats.map { format ->
            when (format) {
                ExportFormat.MARKDOWN -> markdownExporter.export(
                    data = request.data,
                    includeMetadata = request.includeMetadata,
                    groupByCategory = request.groupByCategory,
                    customization = request.customization,
                    includeGranularData = request.includeGranularData,
                    detail = request.detail,
                )
                ExportFormat.OBSIDIAN_BASES -> obsidianBasesExporter.export(
                    data = request.data,
                    customization = request.customization,
                )
                ExportFormat.JSON -> jsonExporter.export(
                    data = request.data,
                    customization = request.customization,
                    includeGranularData = request.includeGranularData,
                    detail = request.detail,
                )
                ExportFormat.CSV -> csvExporter.export(
                    data = request.data,
                    customization = request.customization,
                    includeGranularData = request.includeGranularData,
                    detail = request.detail,
                )
            }.encodeToByteArray()
        }
        return dailyAggregatePlanFromContents(request, contents)
    }
}

internal fun dailyAggregatePlanFromContents(
    request: FrozenDailyAggregateExportRequest,
    contents: List<ByteArray>,
): ExportArtifactPlan {
    require(request.formats.size == contents.size)
    val items = request.formats.zip(contents).map { (format, content) ->
        val relativePath = request.relativePath(format)
        val mediaType = format.artifactMediaType()
        val contentSha256 = sha256Hex(content)
        ExportArtifactPlanItem(
            artifactId = artifactIdHex(
                requestId = request.ids.requestId,
                sessionId = request.ids.sessionId,
                profile = request.profile,
                relativePath = relativePath,
                mediaType = mediaType,
                writeMode = ExportArtifactWriteMode.overwrite,
                contentSha256 = contentSha256,
            ),
            relativePath = relativePath,
            mediaType = mediaType,
            writeMode = ExportArtifactWriteMode.overwrite,
            content = content,
            sha256 = contentSha256,
        )
    }
    return ExportArtifactPlan(
        schema = ExportArtifactPlan.SCHEMA,
        artifactPlanVersion = ExportArtifactPlan.VERSION,
        requestId = request.ids.requestId,
        sessionId = request.ids.sessionId,
        profile = request.profile,
        items = items,
    )
}

data class DailyAggregateRustPlan(
    val pin: ExportEnginePin,
    val plan: ExportArtifactPlan,
    /** The original retained shadow attempt failed presentation before a bit-equivalent replay. */
    internal val recoveredPresentationMismatch: Boolean = false,
    internal val v5BoundComparisonInput: ExportRenderInput? = null,
    internal val v6BoundSemanticResult: ByteArray? = null,
    internal val v6BoundRenderInput: ExportRenderInput? = null,
)

/** Concrete Rust work is behind this boundary so JVM orchestration tests need no native library. */
fun interface DailyAggregateRustPlanner {
    suspend fun plan(request: FrozenDailyAggregateExportRequest): DailyAggregateRustPlan
}

/**
 * Concrete M4/M5-to-UniFFI adapter. Every core snapshot, semantic call, and render call runs on
 * [Dispatchers.Default], and the already-captured [HealthData] is its only health input.
 */
class HealthMdRustDailyAggregatePlanner(
    private val coreService: HealthMdCoreService = HealthMdCoreService(),
    private val rustEngine: RustExportEngine = RustExportEngine(coreService),
    private val defaultDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val zoneIdProvider: () -> ZoneId = ZoneId::systemDefault,
) : DailyAggregateRustPlanner {
    override suspend fun plan(
        request: FrozenDailyAggregateExportRequest,
    ): DailyAggregateRustPlan = withContext(defaultDispatcher) {
        val timeZone = request.captureContext?.zoneId?.id ?: request.suppliedPin?.ianaTimeZone ?: zoneIdProvider().id
        val readiness = coreService.checkReadiness()
        val registry = request.suppliedPin?.let {
            coreService.getMetricRegistryAtAuthority(request.profile.coreProfile, it.registryVersion, it.registrySha256)
        } ?: coreService.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
        val pin = request.suppliedPin?.also { persisted ->
            val compatibility = ExportEnginePinValidator().validate(persisted, readiness, registry)
            if (!compatibility.isCompatible || persisted.engine != request.mode || persisted.profile != request.profile) {
                throw ExportEnginePinCompatibilityException(compatibility)
            }
        } ?: ExportEnginePin.create(
            engine = request.mode,
            profile = request.profile,
            ianaTimeZone = timeZone,
            readiness = readiness,
            registry = registry,
        )
        val (semanticConfiguration, semanticBatches) = dailyAggregateSemanticFrames(request, registry, timeZone)
        val semanticResult = HealthMdSemanticSessionRunner.process(
            configurationBytes = semanticConfiguration,
            batches = semanticBatches,
            service = coreService,
        )
        val composeNativeSources = request.profile == AndroidExportProfile.android_sleep_v6
        val renderInput = dailyAggregateRenderFrames(request, registry, timeZone, semanticResult, pin.renderProfileRevision)
        val boundOwner = QualifiedForegroundV5BoundShadow.owns(request)
        val semanticBatch = semanticBatches.singleOrNull()
        val capturedSemantic = if (boundOwner && semanticConfiguration.size in 1..4_096 &&
            semanticBatch != null && semanticBatch.size in 1..131_072 && semanticResult.size in 1..65_536
        ) V5CapturedSemanticInput(semanticConfiguration, semanticBatch) else null
        val capturedV6Semantic = if (composeNativeSources &&
            semanticConfiguration.size in 1..WAKE_DATE_V6_AGGREGATE_SEMANTIC_CONFIGURATION_BYTES &&
            semanticBatch != null && semanticBatch.size in 1..WAKE_DATE_V6_AGGREGATE_SEMANTIC_BYTES &&
            semanticResult.size in 1..WAKE_DATE_V6_AGGREGATE_SEMANTIC_BYTES &&
            renderInput.configuration.size in 1..262_144 &&
            renderInput.batches.singleOrNull()?.size?.let { it in 1..65_536 } == true &&
            QualifiedWakeDateV6PreviewShadow.ownsAggregateFacts(request)
        ) CapturedSemanticInput(semanticConfiguration, semanticBatch) else null
        val input = ExportRenderInput(
            pin = pin,
            requestId = request.ids.requestId,
            sessionId = request.ids.sessionId,
            configurationBytes = renderInput.configuration,
            semanticResultBytes = semanticResult,
            renderBatches = renderInput.batches,
            v5CapturedSemanticInput = capturedSemantic,
            v6CapturedSemanticInput = capturedV6Semantic,
        )
        var recoveredPresentationMismatch = false
        val aggregatePlan = try {
            rustEngine.render(input, readiness, registry)
        } catch (original: HealthMdRenderServiceException) {
            if (original.code != HealthMdRenderErrorCode.PRESENTATION_MISMATCH) throw original
            currentCoroutineContext().ensureActive()
            val equivalent = try {
                V5ShadowRenderDecimalCompatibility.equivalentInput(request, input)
            } catch (_: IllegalArgumentException) {
                null
            } ?: throw original
            currentCoroutineContext().ensureActive()
            // render always opens a fresh native session and closes it on both acceptance and failure.
            try {
                rustEngine.render(equivalent, readiness, registry).also { recoveredPresentationMismatch = true }
            } catch (replay: HealthMdRenderServiceException) {
                if (replay.code == HealthMdRenderErrorCode.PRESENTATION_MISMATCH) throw original
                throw replay
            }
        }
        val boundAggregateV6 = capturedV6Semantic != null && !recoveredPresentationMismatch
        DailyAggregateRustPlan(
            pin = pin,
            recoveredPresentationMismatch = recoveredPresentationMismatch,
            plan = if (composeNativeSources) AndroidWakeDateSourceProjection.compose(request, aggregatePlan, semanticResult) else aggregatePlan,
            v5BoundComparisonInput = input.takeIf {
                !recoveredPresentationMismatch && boundOwner
            },
            v6BoundSemanticResult = if (composeNativeSources && !recoveredPresentationMismatch &&
                (boundAggregateV6 || QualifiedWakeDateV6PreviewShadow.ownsExactFacts(request))) semanticResult else null,
            v6BoundRenderInput = input.takeIf { boundAggregateV6 },
        )
    }
}

/** Coarse native capture frames shared by the incumbent and the isolated TypeScript planner. */
internal fun dailyAggregateSemanticFrames(
    request: FrozenDailyAggregateExportRequest,
    registry: CoreMetricRegistrySnapshot,
    timeZone: String,
): Pair<ByteArray, List<ByteArray>> {
    val semanticProfile = when (request.profile) {
        AndroidExportProfile.android_frozen_v4 -> HealthMdSemanticInputAdapter.Profile.FROZEN_V4
        AndroidExportProfile.android_analytical_v5 -> HealthMdSemanticInputAdapter.Profile.ANALYTICAL_V5
        AndroidExportProfile.android_sleep_v6 -> HealthMdSemanticInputAdapter.Profile.SLEEP_V6
    }
    val semanticConfiguration = HealthMdSemanticInputAdapter.sessionConfiguration(
        sessionId = request.ids.sessionId,
        profile = semanticProfile,
        selection = request.metricSelection,
        registry = registry,
        calendarTimeZone = timeZone,
        retainPlatformExtensions = false,
        captureContext = request.captureContext,
    )
    val semanticBatches = HealthMdSemanticInputAdapter.boundedBatches(
        sessionId = request.ids.sessionId,
        profile = semanticProfile,
        healthData = listOf(request.data),
        registry = registry,
        converter = request.customization.unitConverter,
        calendarTimeZone = timeZone,
        timeFormat = request.customization.timeFormat,
        // Aliases decorate native presentation; successor semantic IDs remain canonical.
        includeLegacyAndroidAliases = request.profile != AndroidExportProfile.android_sleep_v6 &&
            request.customization.includeLegacyAndroidAliases,
        includeAndroidNativeFields = request.customization.includeAndroidNativeFields,
        captureContext = request.captureContext,
    ).map { it.bytes }
    return semanticConfiguration to semanticBatches
}

internal fun dailyAggregateRenderFrames(
    request: FrozenDailyAggregateExportRequest,
    registry: CoreMetricRegistrySnapshot,
    timeZone: String,
    semanticResult: ByteArray,
    renderProfileRevision: UInt,
): HealthMdRenderInputAdapter.EncodedInput {
    val composeNativeSources = request.profile == AndroidExportProfile.android_sleep_v6
    val presentationData = if (composeNativeSources) AndroidWakeDateSourceProjection.aggregate(request.data) else request.data
    val markdown = request.customization.markdownTemplate
    return HealthMdRenderInputAdapter.encode(
        semanticResult = semanticResult,
        registry = registry,
        calendarTimeZone = timeZone,
        options = HealthMdRenderInputAdapter.Options(
            requestId = request.ids.requestId,
            composeSleepRecordsNatively = composeNativeSources,
            composeWorkoutRecordsNatively = composeNativeSources,
            formats = request.formats.map(ExportFormat::renderWireValue),
            renderProfileRevision = renderProfileRevision,
            unitSystem = when (request.customization.unitPreference) {
                UnitPreference.METRIC -> "metric"
                UnitPreference.IMPERIAL -> "imperial"
            },
            includeMetadata = request.includeMetadata,
            groupByCategory = request.groupByCategory,
            includePlatformExtensions = false,
            includeGranularData = request.includeGranularData,
            detail = request.detail,
            rawCaptureStatus = "not_requested",
            writeMode = "overwrite",
            useEmoji = markdown.useEmoji,
            sectionHeaderLevel = markdown.sectionHeaderLevel,
            bullet = markdown.bulletStyle.symbol,
            includeSummary = markdown.includeSummary,
            customTemplate = markdown.customTemplate.takeIf {
                markdown.style == MarkdownTemplateStyle.CUSTOM
            },
            includeDate = request.customization.frontmatterConfig.includeDate,
            dateKey = request.customization.frontmatterConfig.customDateKey,
            includeType = request.customization.frontmatterConfig.includeType,
            typeKey = request.customization.frontmatterConfig.customTypeKey,
            typeValue = request.customization.frontmatterConfig.customTypeValue,
            customFrontmatter = request.customization.frontmatterConfig.customFields,
            placeholderFrontmatter = request.customization.frontmatterConfig.placeholderFields,
            disabledFrontmatterKeys = if (request.profile == AndroidExportProfile.android_sleep_v6) {
                registry.outputs.mapNotNull { output ->
                    output.key.takeIf { request.customization.frontmatterConfig.outputKey(it) == null }
                }
            } else emptyList(),
            baseDirectory = request.aggregateSubfolder.orEmpty(),
            filenameTemplate = request.baseName,
            folderTemplate = "",
            markdownFolder = "",
            basesFolder = "",
            jsonFolder = "",
            csvFolder = "",
            rollupDirectory = "rollups",
            basesSuffix = "-bases",
            api = null,
        ),
        presentationByOwnerDate = mapOf(request.data.date.toString() to presentationData),
        presentationCustomization = request.customization,
        captureContext = request.captureContext,
    )
}

sealed interface LocalDailyAggregatePlanningResult {
    data object Legacy : LocalDailyAggregatePlanningResult

    data class Planned(
        val mode: ExportEngineMode,
        val plan: ExportArtifactPlan,
        val formats: List<ExportFormat>,
        val compareAfterPublication: (suspend () -> Unit)? = null,
    ) : LocalDailyAggregatePlanningResult {
        init {
            require(mode != ExportEngineMode.legacy) { "planned local export requires a nonlegacy engine" }
        }
    }

    data class Failed(val mode: ExportEngineMode) : LocalDailyAggregatePlanningResult {
        init {
            require(mode != ExportEngineMode.legacy) { "legacy planning cannot fail closed here" }
        }
    }
}

fun interface LocalDailyAggregateExportPlanner {
    suspend fun plan(
        data: HealthData,
        settings: ExportSettings,
    ): LocalDailyAggregatePlanningResult

    /** Prepare the native write and defer publication diagnostics to its owner. */
    suspend fun planForPublication(data: HealthData, settings: ExportSettings): LocalDailyAggregatePlanningResult =
        plan(data, settings)
}

/**
 * The first production M6 seam: one simple local daily aggregate operation chooses one engine and
 * one authoritative plan before any destination owner is invoked.
 */
class AndroidDailyAggregateExportPlanner(
    private val nativePlanner: DailyAggregateNativePlanBuilder,
    private val policyResolver: LocalExportEnginePolicyResolver =
        ProfileScopedLocalExportEnginePolicyResolver(),
    private val rustPlanner: DailyAggregateRustPlanner = HealthMdRustDailyAggregatePlanner(),
    private val diagnosticSink: ShadowExportDiagnosticSink = ShadowExportDiagnosticSink { },
    private val comparator: ExportArtifactPlanComparator = ExportArtifactPlanComparator(),
    private val idSource: DailyAggregateExportIdSource = DailyAggregateExportIdSource {
        DailyAggregateExportIds(
            requestId = UUID.randomUUID().toString(),
            sessionId = UUID.randomUUID().toString(),
        )
    },
    private val typeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val scheduledFolderTypeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val scheduledDriveTypeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val foregroundGatewayTypeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val foregroundRichSummaryTypeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val foregroundSparseV5TypeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val foregroundV5BoundShadowObserver: V5BoundShadowObserver? = null,
    private val wakeDateV6PreviewShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val foregroundCapturedV5ShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
) : LocalDailyAggregateExportPlanner {
    override suspend fun plan(
        data: HealthData,
        settings: ExportSettings,
    ): LocalDailyAggregatePlanningResult = plan(data, settings, deferCapturedV5 = false)

    override suspend fun planForPublication(data: HealthData, settings: ExportSettings): LocalDailyAggregatePlanningResult =
        plan(data, settings, deferCapturedV5 = true)

    private suspend fun plan(
        data: HealthData,
        settings: ExportSettings,
        deferCapturedV5: Boolean,
    ): LocalDailyAggregatePlanningResult {
        val suppliedPin = settings.executionEnginePin
        val context = settings.executionSleepCaptureContext
        val isWakeDate = context?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS ||
            suppliedPin?.profile == AndroidExportProfile.android_sleep_v6
        val selectedProfile = if (isWakeDate) {
            if (context?.sleepDayAttribution != SleepDayAttribution.MORNING_ENDS ||
                context.exportProfileID != AndroidExportProfile.android_sleep_v6.publicProfileId) {
                return LocalDailyAggregatePlanningResult.Failed(ExportEngineMode.rust)
            }
            AndroidExportProfile.android_sleep_v6
        } else settings.formatCustomization.compatibilitySchemaProfile.toExportProfile()
        if (suppliedPin != null && suppliedPin.profile != selectedProfile) {
            return LocalDailyAggregatePlanningResult.Failed(suppliedPin.engine)
        }
        if (!isWakeDate && settings.dailyRecordSchemaProfile().requiresLegacyEngine) {
            // android-analytical-v7 has no Rust registry/render profile. Only the native writers
            // may render it; a durable Rust or shadow pin is refused rather than relabeled.
            return if (suppliedPin != null) LocalDailyAggregatePlanningResult.Failed(suppliedPin.engine)
            else LocalDailyAggregatePlanningResult.Legacy
        }
        val expectedTarget = when (selectedProfile) {
            AndroidExportProfile.android_frozen_v4 -> ExportEnginePolicyTarget.ANDROID_FROZEN_V4
            AndroidExportProfile.android_analytical_v5 -> ExportEnginePolicyTarget.ANDROID_ANALYTICAL_V5
            AndroidExportProfile.android_sleep_v6 -> ExportEnginePolicyTarget.ANDROID_SLEEP_V6
        }
        val policy = if (suppliedPin != null) {
            ResolvedExportEnginePolicy(suppliedPin.engine, suppliedPin.profile, expectedTarget)
        } else if (settings.executionEngineAuthorityIsFrozen) {
            if (isWakeDate) return LocalDailyAggregatePlanningResult.Failed(ExportEngineMode.rust)
            ResolvedExportEnginePolicy(ExportEngineMode.legacy, selectedProfile, expectedTarget)
        } else {
            try {
                policyResolver.resolve(selectedProfile)
            } catch (error: Throwable) {
                rethrowCancellationOrFatal(error)
                return if (isWakeDate) LocalDailyAggregatePlanningResult.Failed(ExportEngineMode.rust)
                else LocalDailyAggregatePlanningResult.Legacy
            }
        }
        if (isWakeDate && policy.mode != ExportEngineMode.rust) {
            return LocalDailyAggregatePlanningResult.Failed(ExportEngineMode.rust)
        }
        if (policy.profile != selectedProfile || policy.target != expectedTarget) {
            return if (suppliedPin == null && !isWakeDate) LocalDailyAggregatePlanningResult.Legacy
            else LocalDailyAggregatePlanningResult.Failed(policy.mode)
        }
        if (policy.mode == ExportEngineMode.legacy) return LocalDailyAggregatePlanningResult.Legacy
        if (!(if (isWakeDate) supportsWakeDateFiles(settings) else supportsNonLegacy(settings))) {
            return if (suppliedPin == null && !isWakeDate) LocalDailyAggregatePlanningResult.Legacy
            else LocalDailyAggregatePlanningResult.Failed(policy.mode)
        }

        val request = try {
            FrozenDailyAggregateExportRequest.capture(
                data = data,
                settings = settings,
                profile = selectedProfile,
                mode = policy.mode,
                ids = idSource.next(),
            )
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return LocalDailyAggregatePlanningResult.Failed(policy.mode)
        }
        val nativePlan = if (policy.mode == ExportEngineMode.shadow) {
            try {
                nativePlanner.plan(request).also { validatePlanShape(it, request) }
            } catch (error: Throwable) {
                rethrowCancellationOrFatal(error)
                return LocalDailyAggregatePlanningResult.Failed(policy.mode)
            }
        } else {
            null
        }

        val rust = try {
            rustPlanner.plan(request).also { result ->
                if (result.pin.engine != policy.mode || result.pin.profile != selectedProfile ||
                    (request.captureContext != null && result.pin.ianaTimeZone != request.captureContext.zoneId.id)) {
                    throw ExportArtifactPlanValidationException(
                        ExportArtifactPlanValidationIssue.PROFILE,
                    )
                }
                validatePlanShape(result.plan, request)
            }
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            if (policy.mode == ExportEngineMode.shadow) {
                emitSafely(
                    ShadowRustFailureDiagnostic(
                        profile = selectedProfile,
                        semanticProfileRevision = ExportEnginePin.EXPECTED_SEMANTIC_PROFILE_REVISION,
                        renderProfileRevision = HealthMdCoreService.EXPECTED_RENDER_PROFILE_REVISION,
                        code = error.toShadowFailureCode(),
                    ),
                )
                return observedPlan(
                    request,
                    checkNotNull(nativePlan) { "shadow native plan was not captured" },
                    deferCapturedV5 = deferCapturedV5,
                )
            }
            return LocalDailyAggregatePlanningResult.Failed(policy.mode)
        }

        return when (policy.mode) {
            ExportEngineMode.legacy -> LocalDailyAggregatePlanningResult.Legacy
            ExportEngineMode.rust -> {
                wakeDateV6PreviewShadowObserver?.let { observer ->
                    QualifiedWakeDateV6PreviewShadow.withNativeComposition(
                        rust.v6BoundSemanticResult, rust.v6BoundRenderInput,
                    ) {
                        observeSafely(observer, request, rust.plan)
                    }
                }
                observedPlan(request, rust.plan)
            }
            ExportEngineMode.shadow -> {
                val shadowNativePlan = checkNotNull(nativePlan) {
                    "shadow native plan was not captured"
                }
                val comparison = comparator.compare(shadowNativePlan, rust.plan)
                if (rust.recoveredPresentationMismatch) {
                    emitSafely(
                        ShadowRustFailureDiagnostic(
                            profile = selectedProfile,
                            semanticProfileRevision = rust.pin.semanticProfileRevision,
                            renderProfileRevision = rust.pin.renderProfileRevision,
                            code = ShadowRustFailureCode.RENDER_FAILED,
                        ),
                    )
                }
                emitSafely(
                    ShadowComparisonDiagnostic(
                        profile = selectedProfile,
                        semanticProfileRevision = rust.pin.semanticProfileRevision,
                        renderProfileRevision = rust.pin.renderProfileRevision,
                        comparison = comparison,
                    ),
                )
                if (rust.v5BoundComparisonInput != null) foregroundV5BoundShadowObserver?.let { observer ->
                    observeSafely(
                        DailyAggregateTypeScriptShadowObserver { owner, incumbent ->
                            observer.observe(owner, incumbent, rust, comparison)
                        },
                        request, shadowNativePlan,
                    )
                }
                observedPlan(
                    request, shadowNativePlan,
                    incumbentsMatch = comparison.matches && !rust.recoveredPresentationMismatch,
                    deferCapturedV5 = deferCapturedV5,
                )
            }
        }
    }

    private suspend fun observedPlan(
        request: FrozenDailyAggregateExportRequest,
        incumbentPlan: ExportArtifactPlan,
        incumbentsMatch: Boolean = false,
        deferCapturedV5: Boolean = false,
    ): LocalDailyAggregatePlanningResult.Planned {
        var afterPublication: (suspend () -> Unit)? = null
        if (request.profile == AndroidExportProfile.android_analytical_v5 && request.mode == ExportEngineMode.shadow) {
            foregroundCapturedV5ShadowObserver?.let { observer ->
                if (deferCapturedV5) {
                    afterPublication = { observeSafely(observer, request, incumbentPlan) }
                } else {
                    observeSafely(observer, request, incumbentPlan)
                }
            }
        }
        if (incumbentsMatch || (!request.usesFreshLosAngelesStepPair &&
                !QualifiedForegroundTypeScriptShadow.requiresMatchedStepIncumbents(request))) {
            typeScriptShadowObserver?.let { observeSafely(it, request, incumbentPlan) }
        }
        if (incumbentsMatch) {
            scheduledFolderTypeScriptShadowObserver?.let { observeSafely(it, request, incumbentPlan) }
            scheduledDriveTypeScriptShadowObserver?.let { observeSafely(it, request, incumbentPlan) }
            foregroundGatewayTypeScriptShadowObserver?.let { observeSafely(it, request, incumbentPlan) }
            foregroundRichSummaryTypeScriptShadowObserver?.let { observeSafely(it, request, incumbentPlan) }
            foregroundSparseV5TypeScriptShadowObserver?.let { observeSafely(it, request, incumbentPlan) }
        }
        return LocalDailyAggregatePlanningResult.Planned(
            mode = request.mode,
            plan = incumbentPlan,
            formats = Collections.unmodifiableList(request.formats.toList()),
            compareAfterPublication = afterPublication,
        )
    }

    private suspend fun observeSafely(
        observer: DailyAggregateTypeScriptShadowObserver,
        request: FrozenDailyAggregateExportRequest,
        incumbentPlan: ExportArtifactPlan,
    ) {
        currentCoroutineContext().ensureActive()
        try {
            observer.observe(request, incumbentPlan)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            // A candidate's own CancellationException is diagnostic while this job is active.
            currentCoroutineContext().ensureActive()
        }
        currentCoroutineContext().ensureActive()
    }

    private fun emitSafely(diagnostic: ShadowExportDiagnostic) {
        try {
            diagnosticSink.emit(diagnostic)
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            // Diagnostics are health-free and strictly non-authoritative.
        }
    }

    companion object {
        fun supportsNonLegacy(settings: ExportSettings): Boolean =
            settings.writeMode == WriteMode.OVERWRITE &&
                !settings.dailyNoteInjection.enabled &&
                !settings.individualTracking.globalEnabled &&
                settings.exportMode == ExportMode.COMPATIBILITY &&
                settings.exportTarget == ExportTarget.DEVICE_FOLDER &&
                settings.selectedExportFormats.isNotEmpty() &&
                settings.selectedExportFormats.all { it in M5_FORMATS }

        /** Side effects and destination write modes are applied by the existing native writer. */
        fun supportsWakeDateFiles(settings: ExportSettings): Boolean =
            settings.executionSleepCaptureContext?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS &&
                supportsNonLegacy(settings.copy(writeMode = WriteMode.OVERWRITE,
                    dailyNoteInjection = settings.dailyNoteInjection.copy(enabled = false),
                    individualTracking = settings.individualTracking.copy(globalEnabled = false)))

        private val M5_FORMATS: Set<ExportFormat> = setOf(
            ExportFormat.MARKDOWN,
            ExportFormat.OBSIDIAN_BASES,
            ExportFormat.JSON,
            ExportFormat.CSV,
        )
    }
}

internal fun validatePlanShape(
    plan: ExportArtifactPlan,
    request: FrozenDailyAggregateExportRequest,
) {
    if (plan.requestId != request.ids.requestId) {
        throw ExportArtifactPlanValidationException(ExportArtifactPlanValidationIssue.REQUEST_ID)
    }
    if (plan.sessionId != request.ids.sessionId) {
        throw ExportArtifactPlanValidationException(ExportArtifactPlanValidationIssue.SESSION_ID)
    }
    if (plan.profile != request.profile) {
        throw ExportArtifactPlanValidationException(ExportArtifactPlanValidationIssue.PROFILE)
    }
    if (plan.items.size != request.formats.size) {
        throw ExportArtifactPlanValidationException(ExportArtifactPlanValidationIssue.ARTIFACT_COUNT)
    }
    plan.items.zip(request.formats).forEach { (item, format) ->
        if (item.relativePath != request.relativePath(format)) {
            throw ExportArtifactPlanValidationException(ExportArtifactPlanValidationIssue.RELATIVE_PATH)
        }
        if (item.mediaType != format.artifactMediaType()) {
            throw ExportArtifactPlanValidationException(ExportArtifactPlanValidationIssue.MEDIA_TYPE)
        }
        if (item.writeMode != ExportArtifactWriteMode.overwrite) {
            throw ExportArtifactPlanValidationException(ExportArtifactPlanValidationIssue.WRITE_MODE)
        }
    }
}

private fun CompatibilitySchemaProfile.toExportProfile(): AndroidExportProfile = when (this) {
    CompatibilitySchemaProfile.IOS_V4_FROZEN -> AndroidExportProfile.android_frozen_v4
    CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5 -> AndroidExportProfile.android_analytical_v5
}

internal fun ExportFormat.renderWireValue(): String = when (this) {
    ExportFormat.MARKDOWN -> "markdown"
    ExportFormat.OBSIDIAN_BASES -> "obsidian_bases"
    ExportFormat.JSON -> "json"
    ExportFormat.CSV -> "csv"
}

internal fun ExportFormat.artifactMediaType(): String = when (this) {
    ExportFormat.MARKDOWN,
    ExportFormat.OBSIDIAN_BASES -> "text/markdown; charset=utf-8"
    ExportFormat.JSON -> "application/json"
    ExportFormat.CSV -> "text/csv; charset=utf-8"
}

internal fun FormatCustomization.frozenCopy(): FormatCustomization = copy(
    frontmatterConfig = frontmatterConfig.frozenCopy(),
    markdownTemplate = markdownTemplate.copy(),
)

private fun FrontmatterConfiguration.frozenCopy(): FrontmatterConfiguration = copy(
    fields = Collections.unmodifiableList(fields.map { it.copy() }),
    customFields = Collections.unmodifiableMap(customFields.toMap()),
    placeholderFields = Collections.unmodifiableList(placeholderFields.toList()),
)

private fun Throwable.toShadowFailureCode(): ShadowRustFailureCode = when (this) {
    is ExportEnginePinCompatibilityException -> ShadowRustFailureCode.PIN_INCOMPATIBLE
    is ExportArtifactPlanValidationException -> ShadowRustFailureCode.INVALID_PLAN
    is LinkageError -> ShadowRustFailureCode.CORE_UNAVAILABLE
    else -> ShadowRustFailureCode.RENDER_FAILED
}

private fun rethrowCancellationOrFatal(error: Throwable) {
    if (error is CancellationException || error.isFatalExportEngineFailure()) throw error
}

private fun freezeQuantitySamples(samples: List<com.healthmd.domain.model.TimestampedSample>) =
    Collections.unmodifiableList(samples.map { sample ->
        sample.copy(metadata = Collections.unmodifiableMap(sample.metadata.toMap()),
            context = Collections.unmodifiableMap(sample.context.toMap()))
    })

private fun freezeWorkouts(workouts: List<com.healthmd.domain.model.WorkoutData>) =
    Collections.unmodifiableList(workouts.map { workout ->
        workout.copy(
            metadata = Collections.unmodifiableMap(workout.metadata.toMap()),
            laps = Collections.unmodifiableList(workout.laps.toList()),
            segments = Collections.unmodifiableList(workout.segments.toList()),
            splits = Collections.unmodifiableList(workout.splits.toList()),
            route = Collections.unmodifiableList(workout.route.toList()),
            heartRateSamples = freezeQuantitySamples(workout.heartRateSamples),
            speedSamples = freezeQuantitySamples(workout.speedSamples),
            cyclingCadenceSamples = freezeQuantitySamples(workout.cyclingCadenceSamples),
            stepsCadenceSamples = freezeQuantitySamples(workout.stepsCadenceSamples),
            powerSamples = freezeQuantitySamples(workout.powerSamples),
            elevationSamples = freezeQuantitySamples(workout.elevationSamples),
            correlatedSourceIds = Collections.unmodifiableMap(workout.correlatedSourceIds.mapValues { (_, ids) ->
                Collections.unmodifiableList(ids.toList())
            }),
        )
    })

/** Freeze admitted native facts before any asynchronous local/API planning. */
internal fun HealthData.immutableWakeDateSource(): HealthData = copy(
    activity = this.activity.copy(
        stepSamples = freezeQuantitySamples(this.activity.stepSamples),
        activityIntensityEntries = Collections.unmodifiableList(this.activity.activityIntensityEntries.map { entry ->
            entry.copy(metadata = Collections.unmodifiableMap(entry.metadata.toMap()))
        }),
    ),
    heart = this.heart.copy(
        samples = freezeQuantitySamples(this.heart.samples),
        hrvSamples = freezeQuantitySamples(this.heart.hrvSamples),
    ),
    vitals = this.vitals.copy(
        bloodOxygenSamples = freezeQuantitySamples(this.vitals.bloodOxygenSamples),
        bloodGlucoseSamples = freezeQuantitySamples(this.vitals.bloodGlucoseSamples),
        respiratoryRateSamples = freezeQuantitySamples(this.vitals.respiratoryRateSamples),
        bodyTemperatureSamples = freezeQuantitySamples(this.vitals.bodyTemperatureSamples),
        basalBodyTemperatureSamples = freezeQuantitySamples(this.vitals.basalBodyTemperatureSamples),
        skinTemperatureDeltas = freezeQuantitySamples(this.vitals.skinTemperatureDeltas),
        bloodPressureSamples = Collections.unmodifiableList(this.vitals.bloodPressureSamples.map { sample ->
            sample.copy(metadata = Collections.unmodifiableMap(sample.metadata.toMap()))
        }),
    ),
    sleep = this.sleep.copy(
        stages = Collections.unmodifiableList(this.sleep.stages.toList()),
        sessions = Collections.unmodifiableList(this.sleep.sessions.map { session ->
            session.copy(metadata = Collections.unmodifiableMap(session.metadata.toMap()))
        }),
    ),
    mindfulness = this.mindfulness.copy(
        sessions = Collections.unmodifiableList(this.mindfulness.sessions.map { session ->
            session.copy(metadata = Collections.unmodifiableMap(session.metadata.toMap()))
        }),
    ),
    nutrition = this.nutrition.copy(
        meals = Collections.unmodifiableList(this.nutrition.meals.map { meal ->
            meal.copy(metadata = Collections.unmodifiableMap(meal.metadata.toMap()))
        }),
    ),
    reproductiveHealth = this.reproductiveHealth.copy(
        menstruationPeriods = Collections.unmodifiableList(this.reproductiveHealth.menstruationPeriods.map { period ->
            period.copy(metadata = Collections.unmodifiableMap(period.metadata.toMap()))
        }),
    ),
    workouts = freezeWorkouts(this.workouts),
    plannedWorkouts = Collections.unmodifiableList(this.plannedWorkouts.map { plan ->
        plan.copy(blockDescriptions = Collections.unmodifiableList(plan.blockDescriptions.toList()),
            metadata = Collections.unmodifiableMap(plan.metadata.toMap()))
    }),
    medicalResources = this.medicalResources.copy(
        resources = Collections.unmodifiableList(this.medicalResources.resources.toList()),
        countsByType = Collections.unmodifiableMap(this.medicalResources.countsByType.toMap()),
    ),
    compatibilityProvenance = this.compatibilityProvenance?.let { provenance ->
        provenance.copy(
            providerIdsAttempted = Collections.unmodifiableList(provenance.providerIdsAttempted.toList()),
            providerIdsSucceeded = Collections.unmodifiableList(provenance.providerIdsSucceeded.toList()),
            providerFailures = Collections.unmodifiableList(provenance.providerFailures.toList()),
            categorySelections = Collections.unmodifiableList(provenance.categorySelections.map { selection ->
                selection.copy(omittedOverlappingProviderIds = Collections.unmodifiableList(selection.omittedOverlappingProviderIds.toList()))
            }),
            workoutDetailSources = Collections.unmodifiableList(provenance.workoutDetailSources.map { source ->
                source.copy(sourceIdsByDetail = Collections.unmodifiableMap(source.sourceIdsByDetail.mapValues {
                    Collections.unmodifiableList(it.value.toList())
                }))
            }),
            workoutSources = Collections.unmodifiableList(provenance.workoutSources.toList()),
            workoutDedupeDecisions = Collections.unmodifiableList(provenance.workoutDedupeDecisions.toList()),
        )
    },
)
