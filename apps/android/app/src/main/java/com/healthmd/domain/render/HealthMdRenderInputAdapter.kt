package com.healthmd.domain.render

import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.WakeDateJsonDocument
import com.healthmd.core.HEALTHMD_SLEEP_REGISTRY_SHA256
import com.healthmd.domain.exportengine.ExportEnginePin
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HealthDataFields
import com.healthmd.domain.model.UnitPreference
import java.time.ZoneId
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** Builds strict M5 render batches from one completed M4 result without repeating provider capture. */
object HealthMdRenderInputAdapter {
    class AdapterException(message: String) : IllegalArgumentException(message)

    data class ApiFailureOptions(
        val ownerDate: String,
        val timestamp: String,
        val reason: String,
        val errorDetails: String? = null,
    )

    data class ApiExternalRecordOptions(
        val ownerDate: String,
        val value: JsonObject,
    )

    data class ApiOptions(
        val envelopeVersion: Int,
        val exportedAt: String,
        val source: String,
        val dateRangeStart: String,
        val dateRangeEnd: String,
        val failedDateDetails: List<ApiFailureOptions> = emptyList(),
        val externalRecordSchema: String? = null,
        val externalRecordSchemaVersion: Int? = null,
        val externalRecords: List<ApiExternalRecordOptions> = emptyList(),
        val maxDaysPerBatch: Int = 7,
        val maxEncodedBytes: ULong = 8uL * 1024uL * 1024uL,
    )

    data class Options(
        val requestId: String,
        val formats: List<String>,
        val renderProfileRevision: UInt = 2u,
        val unitSystem: String = "metric",
        val includeMetadata: Boolean = true,
        val groupByCategory: Boolean = true,
        val includePlatformExtensions: Boolean = false,
        val includeGranularData: Boolean = false,
        /** Per-group detail; defaults to the exact projection of [includeGranularData]. */
        val detail: ExportDetailSelection = ExportDetailSelection.uniform(includeGranularData),
        val composeSleepRecordsNatively: Boolean = false,
        val composeWorkoutRecordsNatively: Boolean = false,
        val rawCaptureStatus: String = "not_requested",
        val writeMode: String = "overwrite",
        val useEmoji: Boolean = true,
        val sectionHeaderLevel: Int = 2,
        val bullet: String = "-",
        val includeSummary: Boolean = false,
        val customTemplate: String? = null,
        val includeDate: Boolean = true,
        val dateKey: String = "date",
        val includeType: Boolean = true,
        val typeKey: String = "type",
        val typeValue: String = "health-data",
        val customFrontmatter: Map<String, String> = emptyMap(),
        val placeholderFrontmatter: List<String> = emptyList(),
        val disabledFrontmatterKeys: List<String> = emptyList(),
        val baseDirectory: String = "health",
        val filenameTemplate: String = "{date}",
        val folderTemplate: String = "",
        val markdownFolder: String = "",
        val basesFolder: String = "",
        val jsonFolder: String = "",
        val csvFolder: String = "",
        val rollupDirectory: String = "rollups",
        val basesSuffix: String = "-bases",
        val api: ApiOptions? = null,
    )

    data class EncodedInput(
        val configuration: ByteArray,
        val batches: List<ByteArray>,
    )

    private val json = Json { explicitNulls = true }
    private const val MAX_BATCH_BYTES = 2 * 1024 * 1024
    private const val MAX_FACTS_PER_BATCH = 4_096
    private const val MAX_SESSION_BYTES = 32 * 1024 * 1024

    fun encode(
        semanticResult: ByteArray,
        registry: CoreMetricRegistrySnapshot,
        calendarTimeZone: String,
        options: Options,
        presentationByOwnerDate: Map<String, HealthData> = emptyMap(),
        presentationCustomization: FormatCustomization = FormatCustomization(),
        extensionPayloadsByOwnerDate: Map<String, List<JsonObject>> = emptyMap(),
        individualEntriesByOwnerDate: Map<String, List<JsonObject>> = emptyMap(),
        dailyNotesByOwnerDate: Map<String, JsonObject> = emptyMap(),
        captureContext: AndroidCaptureContext? = null,
    ): EncodedInput {
        runCatching { ZoneId.of(calendarTimeZone) }
            .getOrElse { throw AdapterException("calendar timezone is invalid") }
        val root = runCatching { json.parseToJsonElement(semanticResult.decodeToString()).jsonObject }
            .getOrElse { throw AdapterException("semantic result is invalid") }
        requireValue(root, "schema", "healthmd.semantic_result")
        requireValue(root, "state", "completed")
        requireValue(root, "registry_sha256", registry.registrySha256)
        requireValue(root, "profile", registry.profileId)
        val handoffVersion = requireContractAuthority(root, registry, calendarTimeZone)
        if (captureContext != null && (captureContext.zoneId.id != calendarTimeZone ||
            (handoffVersion == 2 && (captureContext.sleepDayAttribution != SleepDayAttribution.MORNING_ENDS ||
                captureContext.exportProfileID != "android-sleep-v6")) ||
            (handoffVersion == 1 && (captureContext.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
                (captureContext.exportProfileID != null && captureContext.exportProfileID != registry.publicProfileId))))) {
            throw AdapterException("capture and completed semantic authority are incompatible")
        }
        if ((options.composeSleepRecordsNatively || options.composeWorkoutRecordsNatively) && handoffVersion != 2) {
            throw AdapterException("native record composition requires successor authority")
        }
        val nativeWakeDateContext = if (handoffVersion == 2 && presentationByOwnerDate.isNotEmpty()) {
            if (captureContext?.sleepDayAttribution != SleepDayAttribution.MORNING_ENDS ||
                captureContext.exportProfileID != "android-sleep-v6" || captureContext.zoneId.id != calendarTimeZone) {
                throw AdapterException("wake-date native capture authority is incompatible")
            }
            if (options.detail.any) {
                for (data in presentationByOwnerDate.values) {
                    val payload = json.parseToJsonElement(JsonExporter().export(data,
                        presentationCustomization, captureContext = captureContext, detail = options.detail))
                    if (hasUnqualifiedDetailArrays(payload, emptyList())) {
                        throw AdapterException("wake-date non-sleep details are not qualified")
                    }
                }
            }
            captureContext
        } else null
        val revision = root["profile_revision"]?.jsonPrimitive?.content?.toUIntOrNull()
        if (revision != registry.profileRevision) throw AdapterException("semantic result is invalid")
        val sessionId = root["session_id"]?.jsonPrimitive?.contentOrNull
            ?: throw AdapterException("semantic result is invalid")
        val days = root["days"]?.jsonArray ?: throw AdapterException("semantic result is invalid")
        if (handoffVersion == 2 && captureContext != null &&
            ("json" in options.formats || presentationByOwnerDate.isNotEmpty())) {
            val owners = days.map { day ->
                day.jsonObject["owner_date"]?.jsonPrimitive?.content
                    ?: throw AdapterException("semantic day is invalid")
            }
            if (owners.size != owners.toSet().size || presentationByOwnerDate.keys != owners.toSet() ||
                presentationByOwnerDate.any { (owner, data) -> data.date.toString() != owner }) {
                throw AdapterException("wake-date native days are incompatible")
            }
        }
        val effectiveOptions = if (presentationByOwnerDate.isEmpty()) options else options.copy(
            includeDate = presentationCustomization.frontmatterConfig.includeDate,
            dateKey = presentationCustomization.frontmatterConfig.customDateKey,
            includeType = presentationCustomization.frontmatterConfig.includeType,
            typeKey = presentationCustomization.frontmatterConfig.customTypeKey,
            typeValue = presentationCustomization.frontmatterConfig.customTypeValue,
            customFrontmatter = presentationCustomization.frontmatterConfig.customFields,
            placeholderFrontmatter = presentationCustomization.frontmatterConfig.placeholderFields,
            disabledFrontmatterKeys = registry.outputs.mapNotNull { output ->
                output.key.takeIf { presentationCustomization.frontmatterConfig.outputKey(it) == null }
            },
        )
        val configuration = configuration(registry, sessionId, calendarTimeZone, effectiveOptions, handoffVersion)
        val renderDays = days.map { value ->
            val day = value.jsonObject
            val ownerDate = day["owner_date"]?.jsonPrimitive?.content
                ?: throw AdapterException("semantic day is invalid")
            renderDay(
                day,
                registry,
                presentationByOwnerDate[ownerDate],
                presentationCustomization,
                effectiveOptions,
                extensionPayloadsByOwnerDate[ownerDate].orEmpty(),
                individualEntriesByOwnerDate[ownerDate].orEmpty(),
                dailyNotesByOwnerDate[ownerDate],
                nativeWakeDateContext,
                root["selected_output_keys"]?.jsonArray?.map { it.jsonPrimitive.content },
            )
        }
        return EncodedInput(configuration, boundedBatches(renderDays, sessionId, handoffVersion))
    }

    private fun requireContractAuthority(
        root: JsonObject,
        registry: CoreMetricRegistrySnapshot,
        timeZone: String,
    ): Int {
        val version = when (registry.profileId) {
            "android_frozen_v4", "android_analytical_v5" -> 1
            "android_sleep_v6" -> 2
            else -> throw AdapterException("registry profile is incompatible")
        }
        val registryHashMatches = if (version == 2) registry.registrySha256 == HEALTHMD_SLEEP_REGISTRY_SHA256
            else ExportEnginePin.supportsRegistryHash(registry.registrySha256)
        val expectedPublicProfile = when (registry.profileId) {
            "android_frozen_v4" -> "android-frozen-v4"
            "android_analytical_v5" -> "android-analytical-v5"
            else -> "android-sleep-v6"
        }
        val expectedPublicVersion = when (registry.profileId) {
            "android_frozen_v4" -> 4u
            "android_analytical_v5" -> 5u
            else -> 6u
        }
        if (registry.registryVersion != version.toUInt() || !registryHashMatches ||
            registry.publicSchema != "healthmd.health_data" || registry.publicProfileId != expectedPublicProfile ||
            registry.publicSchemaVersion != expectedPublicVersion || registry.profileRevision != 1u
        ) {
            throw AdapterException("registry authority is incompatible")
        }
        requireValue(root, "semantic_input_version", version.toString())
        requireValue(root, "canonical_model_version", version.toString())
        requireValue(root, "core_api_version", if (version == 2) "4" else "3")
        if (version == 2) {
            val context = root["sleep_capture_context"] as? JsonObject
                ?: throw AdapterException("wake-date completed capture authority is missing")
            requireValue(context, "schema_profile", "android-sleep-v6")
            requireValue(context, "calendar_timezone", timeZone)
            requireValue(context, "sleep_day_attribution", "morning_ends")
            requireValue(context, "sleep_owner_day_rule", "session_end_date")
            requireValue(context, "sleep_interval_clipping", "none")
        } else if (root["sleep_capture_context"] != null && root["sleep_capture_context"] != JsonNull) {
            throw AdapterException("historical completed capture authority is incompatible")
        }
        return version
    }

    private fun configuration(
        registry: CoreMetricRegistrySnapshot,
        sessionId: String,
        timeZone: String,
        options: Options,
        handoffVersion: Int,
    ): ByteArray = encodeJson(buildJsonObject {
        put("schema", "healthmd.render_session_config")
        put("render_input_version", handoffVersion)
        put("artifact_plan_version", handoffVersion)
        put("canonical_model_version", handoffVersion)
        put("registry_version", registry.registryVersion.toInt())
        put("registry_sha256", registry.registrySha256)
        put("profile_revision", registry.profileRevision.toInt())
        put("render_profile_revision", options.renderProfileRevision.toLong())
        put("request_id", options.requestId)
        put("session_id", sessionId)
        put("profile", registry.profileId)
        put("calendar_time_zone", timeZone)
        put("locale", "en-US")
        put("formats", JsonArray(options.formats.map(::JsonPrimitive)))
        put("unit_system", options.unitSystem)
        put("include_metadata", options.includeMetadata)
        put("group_by_category", options.groupByCategory)
        put("include_platform_extensions", options.includePlatformExtensions)
        put("raw_capture_status", options.rawCaptureStatus)
        put("write_mode", options.writeMode)
        put("markdown", buildJsonObject {
            put("use_emoji", options.useEmoji)
            put("section_header_level", options.sectionHeaderLevel)
            put("bullet", options.bullet)
            put("include_summary", options.includeSummary)
            put("custom_template", options.customTemplate?.let(::JsonPrimitive) ?: JsonNull)
        })
        put("frontmatter", buildJsonObject {
            put("include_date", options.includeDate)
            put("date_key", options.dateKey)
            put("include_type", options.includeType)
            put("type_key", options.typeKey)
            put("type_value", options.typeValue)
        })
        put("custom_frontmatter", JsonObject(options.customFrontmatter.toSortedMap().mapValues { JsonPrimitive(it.value) }))
        put("placeholder_frontmatter", JsonArray(options.placeholderFrontmatter.sorted().map(::JsonPrimitive)))
        put("disabled_frontmatter_keys", JsonArray(options.disabledFrontmatterKeys.sorted().map(::JsonPrimitive)))
        put("paths", buildJsonObject {
            put("base_directory", options.baseDirectory)
            put("filename_template", options.filenameTemplate)
            put("folder_template", options.folderTemplate)
            put("format_folders", buildJsonObject {
                put("markdown", options.markdownFolder)
                put("obsidian_bases", options.basesFolder)
                put("json", options.jsonFolder)
                put("csv", options.csvFolder)
            })
            put("rollup_directory", options.rollupDirectory)
            put("bases_suffix", options.basesSuffix)
        })
        put("rollups", JsonNull)
        put("api", options.api?.let { api ->
            buildJsonObject {
                put("enabled", true)
                put("envelope_version", api.envelopeVersion)
                put("exported_at", api.exportedAt)
                put("source", api.source)
                put("date_range_start", api.dateRangeStart)
                put("date_range_end", api.dateRangeEnd)
                put("failed_date_details", buildJsonArray {
                    api.failedDateDetails.forEach { failure ->
                        add(buildJsonObject {
                            put("owner_date", failure.ownerDate)
                            put("timestamp", failure.timestamp)
                            put("reason", failure.reason)
                            put("error_details", failure.errorDetails?.let(::JsonPrimitive) ?: JsonNull)
                        })
                    }
                })
                put("external_record_schema", api.externalRecordSchema?.let(::JsonPrimitive) ?: JsonNull)
                put("external_record_schema_version", api.externalRecordSchemaVersion?.let(::JsonPrimitive) ?: JsonNull)
                put("external_records", buildJsonArray {
                    api.externalRecords.forEach { record ->
                        add(buildJsonObject {
                            put("owner_date", record.ownerDate)
                            put("value", record.value)
                        })
                    }
                })
                put("max_days_per_batch", api.maxDaysPerBatch)
                put("max_encoded_bytes", Json.parseToJsonElement(api.maxEncodedBytes.toString()))
            }
        } ?: JsonNull)
    })

    private fun renderDay(
        day: JsonObject,
        registry: CoreMetricRegistrySnapshot,
        presentationData: HealthData?,
        presentationCustomization: FormatCustomization,
        options: Options,
        extensionPayloads: List<JsonObject>,
        individualEntries: List<JsonObject>,
        dailyNote: JsonObject?,
        nativeWakeDateContext: AndroidCaptureContext?,
        frozenSelectedOutputKeys: List<String>?,
    ): JsonObject {
        val ownerDate = day.getValue("owner_date").jsonPrimitive.content
        val outputs = registry.outputs.associateBy { it.key }
        val metricsBySelection = registry.metrics.associateBy { it.selectionId }
        val selectedOutputKeys = day.getValue("values").jsonArray
            .map { it.jsonObject.getValue("output_key").jsonPrimitive.content }
        // Machine units come from the pinned profile, independently of rounded
        // display values and the user's requested presentation units.
        val canonicalSummaryUnits = if (nativeWakeDateContext != null) {
            // Bedtime/wake are source-clock facts, not quantities in the sleep
            // selection's fallback hours unit. Match the prepared native dictionary.
            selectedOutputKeys.filterNot { it == "sleep_bedtime" || it == "sleep_wake" }.associateWith { key ->
                val output = outputs[key] ?: throw AdapterException("registry output is invalid")
                output.unit.ifEmpty {
                    if (options.api != null) {
                        // Match the core API's canonical public unit only when the pinned
                        // selection proves exact equivalence; derived outputs retain their own unit.
                        val semanticUnit = day.getValue("values").jsonArray.first { it.jsonObject["output_key"]?.jsonPrimitive?.content == key }
                            .jsonObject.getValue("value").jsonObject["unit"]?.jsonObject?.get("id")?.jsonPrimitive?.content.orEmpty()
                        output.selectionIds.mapNotNull { metricsBySelection[it]?.unit }.distinct().singleOrNull()
                            ?.takeIf { com.healthmd.domain.semantic.HealthMdSemanticInputAdapter.internalUnitId(it) == semanticUnit }
                            ?: semanticUnit
                    } else {
                        val units = output.selectionIds.map { selection ->
                            metricsBySelection[selection]?.unit ?: throw AdapterException("registry unit is invalid")
                        }.distinct()
                        units.singleOrNull() ?: throw AdapterException("registry unit is ambiguous")
                    }
                }
            }
        } else emptyMap()
        val presentationFields = presentationData?.let { data ->
            val fields = if (nativeWakeDateContext != null) {
                HealthDataFields.extractForWakeDate(data, presentationCustomization.unitConverter,
                    presentationCustomization.timeFormat,
                    includeAndroidNativeFields = options.api != null || presentationCustomization.includeAndroidNativeFields)
            } else HealthDataFields.extract(
                data,
                presentationCustomization.unitConverter,
                presentationCustomization.timeFormat,
                presentationCustomization.includeLegacyAndroidAliases,
                presentationCustomization.includeAndroidNativeFields,
            )
            fields.associateBy { it.key }
        }.orEmpty()
        val sleepClocks = if (nativeWakeDateContext != null && presentationData != null) {
            WakeDateJsonDocument(nativeWakeDateContext).sleepClocks(presentationData)
        } else null
        val metrics = day.getValue("values").jsonArray.mapIndexed { ordinal, element ->
            val value = element.jsonObject
            val outputKey = value.getValue("output_key").jsonPrimitive.content
            val output = outputs[outputKey] ?: throw AdapterException("registry output is invalid")
            val metric = output.selectionIds.firstNotNullOfOrNull(metricsBySelection::get)
                ?: throw AdapterException("registry output is invalid")
            val semanticValue = value.getValue("value").jsonObject
            val public = publicValue(semanticValue)
            val presentationField = presentationFields[outputKey]
            val isClock = outputKey == "sleep_bedtime" || outputKey == "sleep_wake"
            val unit = if (nativeWakeDateContext != null && public is JsonPrimitive && !public.isString && !isClock) {
                canonicalSummaryUnits.getValue(outputKey).ifEmpty {
                    semanticValue["unit"]?.jsonObject?.get("id")?.jsonPrimitive?.content ?: "unitless"
                }
            } else presentationField?.unit?.takeIf(String::isNotEmpty) ?: output.unit.ifEmpty {
                semanticValue["unit"]?.jsonObject?.get("id")?.jsonPrimitive?.content ?: "unitless"
            }
            val frontmatterKey = presentationCustomization.frontmatterConfig.outputKey(outputKey) ?: outputKey
            buildJsonObject {
                put("output_key", outputKey)
                put("category_id", categoryIdentifier(metric.categoryId))
                put("category_label", metric.categoryId)
                put("label", if (nativeWakeDateContext != null) when (outputKey) {
                    "sleep_bedtime" -> "Bedtime"
                    "sleep_wake" -> "Wake Time"
                    else -> if (outputKey.startsWith("workout_")) outputKey.split('_').joinToString(" ") {
                        word -> word.replaceFirstChar { it.uppercase() }
                    } else metric.referenceName
                } else metric.referenceName)
                put("frontmatter_key", frontmatterKey)
                put("json_path", buildJsonArray {
                    if (nativeWakeDateContext != null && options.api != null) add(JsonPrimitive("summary"))
                    add(JsonPrimitive(categoryIdentifier(metric.categoryId))); add(JsonPrimitive(outputKey))
                })
                put("public_value", public)
                // Human clocks follow the selected time format; quantities keep the
                // completed semantic precision rather than native display rounding.
                val clock = when (outputKey) {
                    "sleep_bedtime" -> sleepClocks?.first
                    "sleep_wake" -> sleepClocks?.second
                    else -> null
                }
                val display = if (nativeWakeDateContext != null && public is JsonPrimitive && !public.isString && clock == null) {
                    displayValue(public)
                } else presentationField?.value?.toString() ?: displayValue(public)
                put("display_value", display)
                put("unit", unit)
                if (nativeWakeDateContext != null && public is JsonPrimitive && !public.isString && !isClock && presentationField?.value != null) {
                    val human = humanPresentation(public, outputKey, unit, presentationCustomization,
                        presentationField.value.toString(), presentationField.unit)
                    put("human_presentation", buildJsonObject {
                        put("display_value", human.first)
                        put("unit", human.second)
                    })
                }
                put("timestamp", clock?.toString()?.let(::JsonPrimitive) ?: JsonNull)
                put("ordinal", ordinal)
            }
        }
        val basesFrontmatterFields = presentationData?.compatibilityProvenance?.let(::provenanceFrontmatterFields).orEmpty()
        // The chosen date format is for people. JSON, paths and validation keep the ISO owner date,
        // and the field is left out when the format is ISO so those bytes do not change.
        val dateDisplay = if (nativeWakeDateContext != null && presentationData != null && options.api == null) {
            presentationCustomization.formatDate(presentationData.date).takeIf { it != ownerDate }
        } else null
        return buildJsonObject {
            put("owner_date", ownerDate)
            dateDisplay?.let { put("date_display", it) }
            put("title", dateDisplay ?: ownerDate)
            put("archive_diagnostics", JsonNull)
            put("bases_frontmatter_fields", JsonArray(basesFrontmatterFields))
            put("bases_frontmatter_blocks", buildJsonArray {})
            put("metrics", JsonArray(metrics))
            if (nativeWakeDateContext != null && presentationData != null) {
                val native = json.parseToJsonElement(nativePresentation(presentationData,
                    presentationCustomization, options, nativeWakeDateContext)).jsonObject
                val sleep = native["sleep"]?.jsonObject ?: buildJsonObject {}
                val stages = sleep["sleepStages"]?.jsonArray ?: JsonArray(emptyList())
                val sessions = sleep["sleepSessions"]?.jsonArray ?: JsonArray(emptyList())
                if (!options.composeSleepRecordsNatively &&
                    ((options.detail.sleepStages && stages.size != presentationData.sleep.stages.size) ||
                        (options.detail.sleepSessions && sessions.size != presentationData.sleep.sessions.size))) {
                    throw AdapterException("wake-date native sleep details are incompatible")
                }
                val selected = frozenSelectedOutputKeys ?: selectedOutputKeys
                // Native records stay in every body format; their Bases frontmatter blocks follow
                // the Format → Custom switches of the fields that own them (#353).
                val frontmatter = presentationCustomization.frontmatterConfig::isFieldEnabled
                val quantities = mergeDetails(mergeDetails(
                    mergeDetails(quantityDetails(native, ownerDate, selected, frontmatter),
                        bloodPressureDetails(native, ownerDate, selected, frontmatter)),
                    activityDetails(native, ownerDate, selected, frontmatter)),
                    mergeDetails(workoutDetails(native, ownerDate, selected, frontmatter),
                        mindfulnessDetails(native, ownerDate, selected, frontmatter)))
                val details = if (stages.isNotEmpty() || sessions.isNotEmpty()) {
                    mergeDetails(sleepDetails(stages, sessions, ownerDate, selected, frontmatter), quantities)
                } else quantities
                if (details.getValue("output_keys").jsonArray.isNotEmpty()) put("native_details", details)
            }
            put("extensions", JsonArray(extensionPayloads))
            put("individual_entries", JsonArray(individualEntries))
            put("daily_note", dailyNote ?: JsonNull)
            put(
                "profile_documents",
                profileDocuments(
                    presentationData,
                    presentationCustomization,
                    options,
                    selectedOutputKeys,
                    nativeWakeDateContext,
                    canonicalSummaryUnits,
                    metrics,
                ),
            )
        }
    }

    private fun hasUnqualifiedDetailArrays(value: JsonElement, path: List<String>): Boolean = when (value) {
        is JsonArray -> value.isNotEmpty() && path !in qualifiedDetailPaths
        is JsonObject -> value.any { (key, child) -> hasUnqualifiedDetailArrays(child, path + key) }
        else -> false
    }

    private val qualifiedDetailPaths = setOf(listOf("workouts"), listOf("sleep", "sleepStages"), listOf("sleep", "sleepSessions"),
        listOf("heart", "heartRateSamples"), listOf("heart", "hrvSamples"),
        listOf("vitals", "bloodOxygenSamples"), listOf("vitals", "bloodGlucoseSamples"), listOf("vitals", "respiratoryRateSamples"), listOf("vitals", "bloodPressureSamples"),
        listOf("activity", "stepSamples"), listOf("activity", "activityIntensity"), listOf("mindfulness", "sessions"))

    private fun nativeJsonCodeCell(encoded: String): String = "`" +
        encoded.replace("|", "\\u007c").replace("`", "\\u0060")
            .replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026") + "`"

    /** Native-only records keep their own identities and opaque FHIR, without shared-metric aliases. */
    internal fun plannedAndMedicalDetails(root: JsonObject, ownerDate: String, selected: List<String>,
        frontmatter: (String) -> Boolean = { true }): JsonObject {
        val planned = root["plannedWorkouts"]?.jsonArray.orEmpty()
        val medical = root["medicalResources"]?.jsonObject
        val rows = mutableListOf<JsonObject>()
        val markdown = mutableListOf<JsonObject>()
        val bases = mutableListOf<JsonObject>()
        val owners = mutableListOf<JsonPrimitive>()
        fun add(records: List<JsonElement>, outputKey: String, label: String, key: String) {
            if (records.isEmpty()) return
            if (outputKey !in selected) throw AdapterException("wake-date native record selection is incompatible")
            owners += JsonPrimitive(outputKey)
            for (record in records) rows += buildJsonObject {
                put("date", ownerDate); put("category", "Native Detail"); put("metric", label)
                put("value", record.toString()); put("unit", "json")
                put("timestamp", if (outputKey == "planned_workout_count")
                    record.jsonObject.getValue("startTimeISO").jsonPrimitive.content else "")
                put("ordinal", rows.size)
            }
            markdown += buildJsonObject {
                put("heading", "$label Details")
                put("lines", JsonArray((listOf("| Native Record (JSON) |", "|---|") + records.map {
                    "| ${nativeJsonCodeCell(it.toString())} |"
                }).map(::JsonPrimitive)))
                put("ordinal", markdown.size)
            }
            val owners = if (outputKey == "planned_workout_count") NativeFrontmatterOwners.plannedWorkouts
                else NativeFrontmatterOwners.medicalResources
            if (owners.any(frontmatter)) bases += buildJsonObject {
                put("key", key); put("lines", JsonArray(records.map { JsonPrimitive("  - $it") }))
                put("ordinal", bases.size)
            }
        }
        add(planned, "planned_workout_count", "Planned Workout", "native_planned_workout_details")
        add(listOfNotNull(medical), "medical_resource_count", "Medical Resource", "native_medical_resource_details")
        return buildJsonObject {
            put("output_keys", JsonArray(owners)); put("csv_rows", JsonArray(rows))
            put("markdown_blocks", JsonArray(markdown)); put("bases_frontmatter_blocks", JsonArray(bases))
        }
    }

    internal fun mindfulnessDetails(root: JsonObject, ownerDate: String, selected: List<String>,
        frontmatter: (String) -> Boolean = { true }): JsonObject {
        val samples = root["mindfulness"]?.jsonObject?.get("sessions")?.jsonArray ?: JsonArray(emptyList())
        val owner = listOf("mindful_minutes", "mindful_sessions").firstOrNull(selected::contains)
        val inFrontmatter = NativeFrontmatterOwners.mindfulness.any { it in selected && frontmatter(it) }
        val rows = mutableListOf<JsonObject>()
        val records = mutableListOf<String>()
        for (element in samples) {
            val sample = element as? JsonObject ?: throw AdapterException("wake-date mindfulness record is incompatible")
            val start = sample["startTimeISO"]?.jsonPrimitive?.contentOrNull
            val end = sample["endTimeISO"]?.jsonPrimitive?.contentOrNull
            val startInstant = runCatching { java.time.Instant.parse(start) }.getOrNull()
            val endInstant = runCatching { java.time.Instant.parse(end) }.getOrNull()
            if (owner == null || start?.endsWith("Z") != true || end?.endsWith("Z") != true ||
                startInstant == null || endInstant == null || endInstant <= startInstant) {
                throw AdapterException("wake-date mindfulness record is incompatible")
            }
            val record = buildJsonObject { put("metric", "mindfulness_session"); put("sample", sample) }.toString()
            records += record
            rows += buildJsonObject {
                put("date", ownerDate); put("category", "Native Detail"); put("metric", "Mindfulness Record")
                put("value", record); put("unit", "json"); put("timestamp", start); put("ordinal", rows.size)
            }
        }
        return buildJsonObject {
            put("output_keys", JsonArray(if (samples.isEmpty()) emptyList() else listOf(JsonPrimitive(owner))))
            put("csv_rows", JsonArray(rows))
            put("markdown_blocks", buildJsonArray {
                if (records.isNotEmpty()) add(buildJsonObject {
                    put("heading", "Mindfulness Session Details")
                    val lines = listOf("| Native Record (JSON) |", "|---|") + records.map { record ->
                        "| ${nativeJsonCodeCell(record)} |"
                    }
                    put("lines", JsonArray(lines.map(::JsonPrimitive))); put("ordinal", 0)
                })
            })
            put("bases_frontmatter_blocks", buildJsonArray {
                if (records.isNotEmpty() && inFrontmatter) add(buildJsonObject {
                    put("key", "native_mindfulness_details"); put("lines", JsonArray(records.map { JsonPrimitive("  - $it") })); put("ordinal", 0)
                })
            })
        }
    }

    internal fun mergeDetails(first: JsonObject, second: JsonObject): JsonObject = buildJsonObject {
        put("output_keys", JsonArray((first.getValue("output_keys").jsonArray + second.getValue("output_keys").jsonArray)
            .distinct().sortedBy { it.jsonPrimitive.content }))
        for (field in listOf("csv_rows", "markdown_blocks", "bases_frontmatter_blocks")) {
            put(field, JsonArray((first.getValue(field).jsonArray + second.getValue(field).jsonArray).mapIndexed { index, item ->
                JsonObject(item.jsonObject.toMutableMap().apply { put("ordinal", JsonPrimitive(index)) })
            }))
        }
    }

    internal fun workoutDetails(root: JsonObject, ownerDate: String, selected: List<String>,
        frontmatter: (String) -> Boolean = { true }): JsonObject {
        val workouts = root["workouts"]?.jsonArray ?: JsonArray(emptyList())
        val owner = listOf("workout_count", "workouts", "workout_minutes").firstOrNull(selected::contains)
            ?: selected.sorted().firstOrNull { it.startsWith("workout_") }
        // The Bases block shows with any workout field still on in Format → Custom (#353); each record
        // in it keeps only the properties whose Workouts field is on (#465).
        val inFrontmatter = NativeFrontmatterOwners.showsWorkouts(selected, frontmatter)
        val gate = WorkoutRecordFrontmatterProjection.gate(frontmatter)
        if (workouts.isNotEmpty() && owner == null) throw AdapterException("wake-date native workout selection is incompatible")
        val rows = mutableListOf<JsonObject>()
        val lines = mutableListOf("| Native Record (JSON) |", "|---|")
        val yaml = mutableListOf<String>()
        for (workout in workouts) {
            val sample = workout.jsonObject
            val start = sample["startTimeISO"]?.jsonPrimitive?.content ?: throw AdapterException("wake-date workout clock is missing")
            val end = sample["endTimeISO"]?.jsonPrimitive?.content ?: throw AdapterException("wake-date workout clock is missing")
            if (!start.endsWith("Z") || !end.endsWith("Z")) throw AdapterException("wake-date workout clock is incompatible")
            val record = buildJsonObject { put("metric", "workout"); put("sample", sample) }
            val encoded = record.toString()
            rows += buildJsonObject {
                put("date", ownerDate); put("category", "Native Detail"); put("metric", "Workout")
                put("value", encoded); put("unit", "json"); put("timestamp", start); put("ordinal", rows.size)
            }
            yaml += if (gate.keepsEverything) "  - $encoded" else "  - " + buildJsonObject {
                put("metric", "workout"); put("sample", WorkoutRecordFrontmatterProjection.project(sample, gate))
            }.toString()
            lines += "| ${nativeJsonCodeCell(encoded)} |"
        }
        return buildJsonObject {
            put("output_keys", JsonArray(if (workouts.isEmpty()) emptyList() else listOf(JsonPrimitive(owner))))
            put("csv_rows", JsonArray(rows))
            put("markdown_blocks", JsonArray(if (workouts.isEmpty()) emptyList() else listOf(buildJsonObject {
                put("heading", "Workout Details"); put("lines", JsonArray(lines.map(::JsonPrimitive))); put("ordinal", 0)
            })))
            put("bases_frontmatter_blocks", JsonArray(if (yaml.isEmpty() || !inFrontmatter) emptyList() else listOf(buildJsonObject {
                put("key", "native_workout_details"); put("lines", JsonArray(yaml.map(::JsonPrimitive))); put("ordinal", 0)
            })))
        }
    }

    private data class QuantityDetail(val category: String, val field: String, val identity: String,
        val unit: String, val owners: List<String>, val label: String)

    internal fun quantityDetails(root: JsonObject, ownerDate: String, selected: List<String>,
        frontmatter: (String) -> Boolean = { true }): JsonObject {
        val definitions = listOf(
            QuantityDetail("heart", "heartRateSamples", "heart_rate", "bpm", listOf("average_heart_rate", "heart_rate_min", "heart_rate_max"), "Heart Rate"),
            QuantityDetail("heart", "hrvSamples", "hrv_rmssd", "ms", listOf("hrv_ms"), "HRV RMSSD"),
            QuantityDetail("vitals", "bloodOxygenSamples", "blood_oxygen", "ratio_0_1", listOf("blood_oxygen", "blood_oxygen_avg", "blood_oxygen_min", "blood_oxygen_max"), "Blood Oxygen"),
            QuantityDetail("vitals", "bloodGlucoseSamples", "blood_glucose", "mg/dL", listOf("blood_glucose", "blood_glucose_avg", "blood_glucose_min", "blood_glucose_max"), "Blood Glucose"),
            QuantityDetail("vitals", "respiratoryRateSamples", "respiratory_rate", "breaths/min", listOf("respiratory_rate", "respiratory_rate_avg", "respiratory_rate_min", "respiratory_rate_max"), "Respiratory Rate"),
        )
        val keys = mutableSetOf<String>()
        val rows = mutableListOf<JsonObject>()
        val blocks = mutableListOf<JsonObject>()
        val yaml = mutableListOf<String>()
        for (definition in definitions) {
            val samples = root[definition.category]?.jsonObject?.get(definition.field)?.jsonArray ?: continue
            if (samples.isEmpty()) continue
            val owner = definition.owners.firstOrNull { it in selected }
                ?: throw AdapterException("wake-date native quantity selection is incompatible")
            keys += owner
            val inFrontmatter = NativeFrontmatterOwners.quantity.getValue(definition.field).any { it in selected && frontmatter(it) }
            val lines = mutableListOf("| Timestamp (UTC) | Value | Unit |", "|---|---|---|")
            for (element in samples) {
                val sample = element.jsonObject
                val timestamp = sample.getValue("timestamp").jsonPrimitive.content
                val value = sample.getValue("value").jsonPrimitive.content
                if (!timestamp.endsWith("Z") || runCatching { java.time.Instant.parse(timestamp) }.isFailure ||
                    value.toDoubleOrNull()?.isFinite() != true ||
                    (definition.unit == "ratio_0_1" && value.toDouble() !in 0.0..1.0)) throw AdapterException("wake-date native quantity is incompatible")
                val record = buildJsonObject { put("metric", definition.identity); put("unit", definition.unit); put("sample", sample) }.toString()
                rows += buildJsonObject {
                    put("date", ownerDate); put("category", "Native Detail"); put("metric", "Quantity Sample")
                    put("value", record); put("unit", "json"); put("timestamp", timestamp); put("ordinal", rows.size)
                }
                lines += "| $timestamp | $value | ${definition.unit} |"
                if (inFrontmatter) yaml += "  - $record"
            }
            blocks += buildJsonObject {
                put("heading", "${definition.label} Sample Details"); put("lines", JsonArray(lines.map(::JsonPrimitive))); put("ordinal", blocks.size)
            }
        }
        return buildJsonObject {
            put("output_keys", JsonArray(keys.sorted().map(::JsonPrimitive))); put("csv_rows", JsonArray(rows)); put("markdown_blocks", JsonArray(blocks))
            put("bases_frontmatter_blocks", buildJsonArray {
                if (yaml.isNotEmpty()) add(buildJsonObject { put("key", "native_quantity_details"); put("lines", JsonArray(yaml.map(::JsonPrimitive))); put("ordinal", 0) })
            })
        }
    }

    /** Existing Android-native interval records; never reinterpret intensity as Apple exercise time. */
    internal fun activityDetails(root: JsonObject, ownerDate: String, selected: List<String>,
        frontmatter: (String) -> Boolean = { true }): JsonObject {
        val activity = root["activity"]?.jsonObject
        val rows = mutableListOf<JsonObject>()
        val records = mutableListOf<String>()
        val basesRecords = mutableListOf<String>()
        val keys = mutableSetOf<String>()
        fun incompatible(): Nothing = throw AdapterException("wake-date native activity interval is incompatible")
        fun exactInstant(value: JsonElement?): java.time.Instant {
            val clock = value as? JsonObject ?: incompatible()
            val seconds = clock["epochSecond"]?.jsonPrimitive?.longOrNull ?: incompatible()
            val nano = clock["nano"]?.jsonPrimitive?.intOrNull ?: incompatible()
            if (nano !in 0..999_999_999) incompatible()
            val instant = runCatching { java.time.Instant.ofEpochSecond(seconds, nano.toLong()) }.getOrElse { incompatible() }
            val encoded = clock["iso8601"]?.jsonPrimitive?.contentOrNull ?: incompatible()
            if (runCatching { java.time.Instant.parse(encoded) }.getOrNull() != instant) incompatible()
            return instant
        }
        for ((field, metric, unit, output) in listOf(
            listOf("stepSamples", "steps_interval", "steps", "steps"),
            listOf("activityIntensity", "activity_intensity_interval", "seconds", "activity_intensity_minutes"))) {
            val samples = activity?.get(field)?.jsonArray ?: continue
            if (samples.isEmpty()) continue
            if (output !in selected) incompatible()
            keys += output
            for (element in samples) {
                val sample = element as? JsonObject ?: incompatible()
                val isSteps = field == "stepSamples"
                val timestamp = sample[if (isSteps) "timestamp" else "startTimeISO"]?.jsonPrimitive?.contentOrNull ?: incompatible()
                val start = exactInstant(sample[if (isSteps) "exactTime" else "exactStartTime"])
                val end = exactInstant(sample["exactEndTime"])
                if (!timestamp.endsWith("Z") || runCatching { java.time.Instant.parse(timestamp) }.getOrNull() != start || end < start) incompatible()
                if (isSteps) {
                    val count = sample["value"]?.jsonPrimitive?.longOrNull ?: incompatible()
                    if (count < 0) incompatible()
                } else {
                    val endLabel = sample["endTimeISO"]?.jsonPrimitive?.contentOrNull ?: incompatible()
                    val duration = sample["duration"]?.jsonPrimitive?.doubleOrNull ?: incompatible()
                    val elapsed = java.time.Duration.between(start, end)
                    val exactSeconds = elapsed.seconds.toDouble() + elapsed.nano / 1_000_000_000.0
                    if (!endLabel.endsWith("Z") || runCatching { java.time.Instant.parse(endLabel) }.getOrNull() != end ||
                        sample["intensity"]?.jsonPrimitive?.contentOrNull.isNullOrBlank() ||
                        !duration.isFinite() || duration <= 0 || duration != exactSeconds) incompatible()
                }
                val record = buildJsonObject { put("metric", metric); put("unit", unit); put("sample", sample) }.toString()
                records += record
                if (frontmatter(NativeFrontmatterOwners.activity.getValue(field))) basesRecords += record
                rows += buildJsonObject {
                    put("date", ownerDate); put("category", "Native Detail"); put("metric", "Activity Record")
                    put("value", record); put("unit", "json"); put("timestamp", timestamp); put("ordinal", rows.size)
                }
            }
        }
        return buildJsonObject {
            put("output_keys", JsonArray(keys.sorted().map(::JsonPrimitive)))
            put("csv_rows", JsonArray(rows))
            put("markdown_blocks", buildJsonArray {
                if (records.isNotEmpty()) add(buildJsonObject {
                    put("heading", "Activity Record Details")
                    // Keep source JSON readable and reversible inside a Markdown cell.
                    val lines = listOf("| Native Record (JSON) |", "|---|") + records.map { record ->
                        "| ${nativeJsonCodeCell(record)} |"
                    }
                    put("lines", JsonArray(lines.map(::JsonPrimitive))); put("ordinal", 0)
                })
            })
            put("bases_frontmatter_blocks", buildJsonArray {
                if (basesRecords.isNotEmpty()) add(buildJsonObject {
                    put("key", "native_activity_details"); put("lines", JsonArray(basesRecords.map { JsonPrimitive("  - $it") })); put("ordinal", 0)
                })
            })
        }
    }

    internal fun bloodPressureDetails(root: JsonObject, ownerDate: String, selected: List<String>,
        frontmatter: (String) -> Boolean = { true }): JsonObject {
        val samples = root["vitals"]?.jsonObject?.get("bloodPressureSamples")?.jsonArray ?: JsonArray(emptyList())
        val keys = listOf("blood_pressure_systolic", "blood_pressure_diastolic")
        val rows = mutableListOf<JsonObject>()
        val yaml = mutableListOf<String>()
        val lines = mutableListOf("| Timestamp (UTC) | End (UTC) | Systolic | Diastolic | Unit |", "|---|---|---|---|---|")
        for (element in samples) {
            val sample = element.jsonObject
            val timestamp = sample.getValue("timestamp").jsonPrimitive.content
            val systolic = sample.getValue("systolic").jsonPrimitive.content
            val diastolic = sample.getValue("diastolic").jsonPrimitive.content
            if (!selected.containsAll(keys) || !timestamp.endsWith("Z") ||
                runCatching { java.time.Instant.parse(timestamp) }.isFailure ||
                systolic.toDoubleOrNull()?.isFinite() != true || diastolic.toDoubleOrNull()?.isFinite() != true) {
                throw AdapterException("wake-date native blood pressure pairing is incompatible")
            }
            val record = buildJsonObject { put("metric", "blood_pressure"); put("unit", "mmHg"); put("sample", sample) }.toString()
            rows += buildJsonObject {
                put("date", ownerDate); put("category", "Native Detail"); put("metric", "Blood Pressure Correlation")
                put("value", record); put("unit", "json"); put("timestamp", timestamp); put("ordinal", rows.size)
            }
            yaml += "  - $record"
            lines += "| $timestamp | | $systolic | $diastolic | mmHg |"
        }
        return buildJsonObject {
            put("output_keys", JsonArray((if (samples.isEmpty()) emptyList() else keys.sorted()).map(::JsonPrimitive)))
            put("csv_rows", JsonArray(rows))
            put("markdown_blocks", buildJsonArray {
                if (samples.isNotEmpty()) add(buildJsonObject { put("heading", "Blood Pressure Correlation Details"); put("lines", JsonArray(lines.map(::JsonPrimitive))); put("ordinal", 0) })
            })
            put("bases_frontmatter_blocks", buildJsonArray {
                // A paired record shows only while both of its fields are on in Format → Custom.
                if (samples.isNotEmpty() && NativeFrontmatterOwners.correlation.all(frontmatter)) add(buildJsonObject { put("key", "native_correlation_details"); put("lines", JsonArray(yaml.map(::JsonPrimitive))); put("ordinal", 0) })
            })
        }
    }

    internal fun sleepDetails(stages: JsonArray, sessions: JsonArray, ownerDate: String, selectedOutputKeys: List<String>,
        frontmatter: (String) -> Boolean = { true }): JsonObject {
        val keysByStage = mapOf("deep" to "sleep_deep_hours", "rem" to "sleep_rem_hours",
            "light" to "sleep_light_hours", "awake" to "sleep_awake_hours",
            "wake" to "sleep_awake_hours", "sleeping" to "sleep_total_hours",
            "unknown" to "sleep_total_hours")
        val keys = mutableSetOf<String>()
        val rows = mutableListOf<JsonObject>()
        val lines = mutableListOf("| Start (UTC) | End (UTC) | Stage | Native Record (JSON) |", "|---|---|---|---|")
        val yaml = mutableListOf<String>()
        stages.forEachIndexed { ordinal, element ->
            val stage = element.jsonObject
            val name = stage["stage"]?.jsonPrimitive?.content
                ?: throw AdapterException("wake-date native stages are incompatible")
            val key = keysByStage[name] ?: throw AdapterException("wake-date native stage identity is incompatible")
            if (key !in selectedOutputKeys) throw AdapterException("wake-date native stage selection is incompatible")
            val start = stage.getValue("startDate").jsonPrimitive.content
            val end = stage.getValue("endDate").jsonPrimitive.content
            val value = stage.toString()
            keys += key
            rows += buildJsonObject {
                put("date", ownerDate); put("category", "Sleep Detail"); put("metric", "Sleep Stage")
                put("value", value); put("unit", "seconds"); put("timestamp", start); put("ordinal", ordinal)
            }
            lines += "| $start | $end | $name | ${nativeJsonCodeCell(value)} |"
            if (frontmatter(NativeFrontmatterOwners.sleepStage.getValue(name))) yaml += "  - $value"
        }
        val markdownBlocks = mutableListOf<JsonObject>()
        val basesBlocks = mutableListOf<JsonObject>()
        fun addBlocks(heading: String, key: String, text: List<String>, records: List<String>, ordinal: Int) {
            markdownBlocks += buildJsonObject {
                put("heading", heading)
                put("lines", JsonArray(text.map(::JsonPrimitive)))
                put("ordinal", ordinal)
            }
            if (records.isNotEmpty()) basesBlocks += buildJsonObject {
                put("key", key)
                put("lines", JsonArray(records.map(::JsonPrimitive)))
                put("ordinal", ordinal)
            }
        }
        if (stages.isNotEmpty()) addBlocks("Sleep Stage Details", "sleep_stage_details", lines, yaml, 0)
        if (sessions.isNotEmpty()) {
            val key = listOf("sleep_total_hours", "sleep_in_bed_hours").firstOrNull { it in selectedOutputKeys }
                ?: throw AdapterException("wake-date native session selection is incompatible")
            keys += key
            val sessionsInFrontmatter = NativeFrontmatterOwners.sleepSession
                .any { it in selectedOutputKeys && frontmatter(it) }
            val sessionLines = mutableListOf("| Start (UTC) | End (UTC) | Native Record (JSON) |", "|---|---|---|")
            val sessionYaml = mutableListOf<String>()
            for (element in sessions) {
                val session = element.jsonObject
                val start = session.getValue("startTimeISO").jsonPrimitive.content
                val end = session.getValue("endTimeISO").jsonPrimitive.content
                val value = session.toString()
                val ordinal = rows.size
                rows += buildJsonObject {
                    put("date", ownerDate)
                    put("category", "Sleep Detail")
                    put("metric", "Sleep Session")
                    put("value", value)
                    // A parent object carries source facts, not an invented
                    // quantity or a duration inferred from its display clocks.
                    put("unit", "json")
                    put("timestamp", start)
                    put("ordinal", ordinal)
                }
                sessionLines += "| $start | $end | ${nativeJsonCodeCell(value)} |"
                if (sessionsInFrontmatter) sessionYaml += "  - $value"
            }
            addBlocks("Sleep Session Details", "sleep_session_details", sessionLines, sessionYaml, 1)
        }
        return buildJsonObject {
            put("output_keys", JsonArray(keys.sorted().map(::JsonPrimitive)))
            put("csv_rows", JsonArray(rows))
            put("markdown_blocks", JsonArray(markdownBlocks))
            put("bases_frontmatter_blocks", JsonArray(basesBlocks))
        }
    }

    private fun nativePresentation(data: HealthData, customization: FormatCustomization,
        options: Options, context: AndroidCaptureContext?): String = if (options.composeSleepRecordsNatively || options.composeWorkoutRecordsNatively) {
        JsonExporter().exportForNativeComposition(data, customization, options.includeGranularData, requireNotNull(context),
            options.composeSleepRecordsNatively, options.composeWorkoutRecordsNatively, options.detail)
    } else JsonExporter().export(data, customization, captureContext = context, detail = options.detail)

    private fun profileDocuments(
        data: HealthData?,
        customization: FormatCustomization,
        options: Options,
        semanticOutputKeys: List<String>,
        nativeWakeDateContext: AndroidCaptureContext?,
        canonicalSummaryUnits: Map<String, String>,
        metrics: List<JsonObject>,
    ): JsonObject {
        if (data == null) {
            return buildJsonObject {
                put("semantic_output_keys", buildJsonArray {})
                put("markdown_body", JsonNull)
                put("csv_rows", JsonNull)
                put("json_root", JsonNull)
            }
        }
        // A successor JSON document does not authorize historical Markdown/CSV bodies.
        // Completed semantic projections still own those surfaces; full native adoption is gated.
        val markdown = if (nativeWakeDateContext == null && "markdown" in options.formats) {
            val rendered = MarkdownExporter().export(
                data = data,
                includeMetadata = options.includeMetadata,
                groupByCategory = options.groupByCategory,
                customization = customization,
                detail = options.detail,
            )
            val body = if (options.includeMetadata && rendered.startsWith("---\n")) {
                val delimiter = rendered.indexOf("\n---\n\n", startIndex = 4)
                if (delimiter < 0) throw AdapterException("markdown presentation is invalid")
                rendered.substring(delimiter + 6)
            } else {
                rendered
            }
            lineDocument(body)
        } else {
            JsonNull
        }
        val rows = if (nativeWakeDateContext == null && "csv" in options.formats) {
            val parsed = parseCsv(CsvExporter().export(data, customization, detail = options.detail))
            if (parsed.firstOrNull() != listOf("Date", "Category", "Metric", "Value", "Unit", "Timestamp")) {
                throw AdapterException("CSV presentation is invalid")
            }
            buildJsonArray {
                parsed.drop(1).forEach { row ->
                    add(buildJsonObject {
                        put("cells", JsonArray(row.map(::JsonPrimitive)))
                    })
                }
            }
        } else {
            JsonNull
        }
        val jsonRoot = if ("json" in options.formats || options.api != null) {
            val rendered = nativePresentation(data, customization, options, nativeWakeDateContext)
            val payload = json.parseToJsonElement(rendered)
            val prepared = if (nativeWakeDateContext != null) {
                val root = payload as? JsonObject ?: throw AdapterException("native JSON units are invalid")
                if (root["units"] !is JsonObject) throw AdapterException("native JSON units are invalid")
                // Standalone preparation supplies v2 defaults. A completed semantic
                // result owns the selected dictionary and its exact frozen registry;
                // unselected presentation fields cannot widen that authority.
                val units = canonicalSummaryUnits.filterValues { it.isNotEmpty() }.toSortedMap().mapValues { JsonPrimitive(it.value) }
                JsonObject(root.toMutableMap().apply {
                    put("units", JsonObject(units))
                    if (options.api != null) {
                        // Canonical API summaries use the completed semantic paths/values.
                        // Keep the complete native document alongside them, including all
                        // exact source intervals; never infer facts from rounded local text.
                        require(!containsKey("summary")) { "API native summary namespace is reserved" }
                        val summary = mutableMapOf<String, JsonElement>()
                        for (metric in metrics) {
                            val path = metric.getValue("json_path").jsonArray.map { it.jsonPrimitive.content }
                            require(path.size == 3 && path[0] == "summary") { "API summary path is incompatible" }
                            val category = (summary[path[1]] as? JsonObject)?.toMutableMap() ?: mutableMapOf()
                            category[path[2]] = metric.getValue("public_value")
                            summary[path[1]] = JsonObject(category)
                        }
                        put("summary", JsonObject(summary))
                    }
                })
            } else payload
            orderedJson(prepared)
        } else {
            JsonNull
        }
        return buildJsonObject {
            val documentOutputKeys = if (nativeWakeDateContext != null && jsonRoot == JsonNull) {
                emptyList()
            } else semanticOutputKeys
            put("semantic_output_keys", JsonArray(documentOutputKeys.sorted().map(::JsonPrimitive)))
            put("markdown_body", markdown)
            put("csv_rows", rows)
            put("json_root", jsonRoot)
        }
    }

    private fun lineDocument(value: String): JsonObject {
        val trailing = value.endsWith('\n')
        val body = if (trailing) value.dropLast(1) else value
        val lines = if (body.isEmpty()) emptyList() else body.split('\n')
        return buildJsonObject {
            put("lines", JsonArray(lines.map(::JsonPrimitive)))
            put("trailing_newline", trailing)
        }
    }

    private fun parseCsv(value: String): List<List<String>> {
        val rows = mutableListOf<List<String>>()
        val row = mutableListOf<String>()
        val cell = StringBuilder()
        var quoted = false
        var index = 0
        while (index < value.length) {
            val character = value[index]
            when {
                character == '"' && quoted && index + 1 < value.length && value[index + 1] == '"' -> {
                    cell.append('"')
                    index += 1
                }
                character == '"' -> quoted = !quoted
                character == ',' && !quoted -> {
                    row += cell.toString()
                    cell.clear()
                }
                character == '\n' && !quoted -> {
                    row += cell.toString()
                    cell.clear()
                    rows += row.toList()
                    row.clear()
                }
                character != '\r' || quoted -> cell.append(character)
            }
            index += 1
        }
        if (quoted) throw AdapterException("CSV presentation is invalid")
        if (cell.isNotEmpty() || row.isNotEmpty()) {
            row += cell.toString()
            rows += row.toList()
        }
        if (rows.any { it.size != 6 }) throw AdapterException("CSV presentation is invalid")
        return rows
    }

    private fun orderedJson(value: JsonElement): JsonObject = when (value) {
        JsonNull -> buildJsonObject { put("value_type", "null") }
        is JsonArray -> buildJsonObject {
            put("value_type", "array")
            put("items", JsonArray(value.map(::orderedJson)))
        }
        is JsonObject -> buildJsonObject {
            put("value_type", "object")
            put("entries", buildJsonArray {
                value.forEach { (key, child) ->
                    add(buildJsonObject {
                        put("key", key)
                        put("value", orderedJson(child))
                    })
                }
            })
        }
        is JsonPrimitive -> when {
            value.isString -> buildJsonObject {
                put("value_type", "string")
                put("value", value.content)
            }
            value.booleanOrNull != null -> buildJsonObject {
                put("value_type", "boolean")
                put("value", value.booleanOrNull!!)
            }
            else -> buildJsonObject {
                put("value_type", "number")
                put("decimal", value.content)
            }
        }
        else -> throw AdapterException("JSON presentation is invalid")
    }

    internal fun provenanceFrontmatterFields(
        provenance: com.healthmd.domain.model.CompatibilityProvenance,
    ): List<JsonObject> {
        fun yamlList(values: List<String>): String = values.joinToString(prefix = "[", postfix = "]") {
            "\"${it.replace("\\", "\\\\").replace("\"", "\\\"")}\""
        }
        val values = listOf(
            "healthmd_all_connected_merge_policy" to provenance.mergePolicyId,
            "healthmd_all_connected_providers_attempted" to yamlList(provenance.providerIdsAttempted),
            "healthmd_all_connected_providers_succeeded" to yamlList(provenance.providerIdsSucceeded),
            "healthmd_all_connected_providers_failed" to yamlList(provenance.providerFailures.map { "${it.providerId}:${it.errorType}" }),
            "healthmd_all_connected_category_selections" to yamlList(provenance.categorySelections.map {
                "${it.category}=${it.chosenProviderId ?: "none"};omitted=${it.omittedOverlappingProviderIds.joinToString("|")}"
            }),
            "healthmd_all_connected_workout_sources" to yamlList(provenance.workoutSources.map {
                "${it.workoutId}=${it.providerId}:${it.providerWorkoutId}"
            }),
            "healthmd_all_connected_workout_detail_sources" to yamlList(provenance.workoutDetailSources.flatMap { workout ->
                workout.sourceIdsByDetail.toSortedMap().map { (detail, ids) ->
                    "${workout.workoutId}:$detail=${ids.joinToString("|")}"
                }
            }),
            "healthmd_all_connected_workout_dedupe_decisions" to yamlList(provenance.workoutDedupeDecisions.map {
                "keep=${it.keptProviderId}:${it.keptWorkoutId};omit=${it.omittedProviderId}:${it.omittedWorkoutId};reason=${it.reason}"
            }),
        )
        return values.mapIndexed { ordinal, (key, value) ->
            buildJsonObject {
                put("key", key)
                put("value", value)
                put("ordinal", ordinal)
            }
        }
    }

    private fun publicValue(value: JsonObject): JsonElement = when (value.getValue("value_type").jsonPrimitive.content) {
        "number" -> {
            val number = value.getValue("number").jsonObject
            when (number.getValue("representation").jsonPrimitive.content) {
                "binary64" -> {
                    val bits = number.getValue("bits").jsonPrimitive.content.toULong(16).toLong()
                    val result = Double.fromBits(bits)
                    if (!result.isFinite()) throw AdapterException("semantic value is invalid")
                    JsonPrimitive(result)
                }
                "signed_integer", "unsigned_integer" -> Json.parseToJsonElement(number.getValue("decimal").jsonPrimitive.content)
                else -> throw AdapterException("semantic value is invalid")
            }
        }
        "text" -> value.getValue("text")
        "boolean" -> value.getValue("boolean")
        "text_list" -> value.getValue("items")
        else -> throw AdapterException("semantic value is invalid")
    }

    /** Native human prose uses requested units; machine projections remain canonical. */
    private fun humanPresentation(
        public: JsonPrimitive,
        key: String,
        unit: String,
        customization: FormatCustomization,
        fallbackValue: String,
        fallbackUnit: String,
    ): Pair<String, String> {
        val value = public.content.toDoubleOrNull()?.takeIf(Double::isFinite)
            ?: throw AdapterException("human quantity is invalid")
        val converter = customization.unitConverter
        val formatted = when (unit) {
            "kg" -> converter.formatWeight(value)
            "km" -> converter.formatDistance(value * 1_000)
            "m" -> if (key == "height_m") converter.formatHeight(value) else converter.formatDistance(value)
            "cm" -> converter.formatLength(value / 100)
            "°", "°C" -> if (key == "skin_temperature_delta") {
                // A temperature difference scales without an absolute-temperature offset.
                val imperial = customization.unitPreference == UnitPreference.IMPERIAL
                String.format(java.util.Locale.US, "%.2f%s", if (imperial) value * 9.0 / 5.0 else value,
                    if (imperial) "°F" else "°C")
            } else converter.formatTemperature(value)
            "m/s" -> converter.formatSpeed(value)
            "L" -> converter.formatVolume(value)
            else -> return fallbackValue to fallbackUnit
        }
        return formatted to ""
    }

    private fun displayValue(value: JsonElement): String = when (value) {
        is JsonPrimitive -> value.content
        is JsonArray -> value.joinToString(", ") { it.jsonPrimitive.content }
        else -> value.toString()
    }

    private fun factCount(day: JsonObject): Int {
        var count = day.getValue("metrics").jsonArray.size + day.getValue("extensions").jsonArray.size
        val details = day["native_details"] as? JsonObject ?: return count
        count += details.getValue("csv_rows").jsonArray.size
        for (key in listOf("markdown_blocks", "bases_frontmatter_blocks")) {
            for (block in details.getValue(key).jsonArray) count += 1 + block.jsonObject.getValue("lines").jsonArray.size
        }
        return count
    }

    private fun boundedBatches(days: List<JsonObject>, sessionId: String, handoffVersion: Int): List<ByteArray> {
        val partitions = mutableListOf<List<JsonObject>>()
        var current = mutableListOf<JsonObject>()
        for (day in days) {
            val facts = factCount(day)
            if (facts > MAX_FACTS_PER_BATCH) throw AdapterException("render input exceeds a limit")
            val candidate = current + day
            val candidateFacts = candidate.sumOf(::factCount)
            if (current.isNotEmpty() && (candidateFacts > MAX_FACTS_PER_BATCH || batch(candidate, sessionId, partitions.size, false, handoffVersion).size > MAX_BATCH_BYTES)) {
                partitions += current.toList()
                current = mutableListOf(day)
            } else {
                current = candidate.toMutableList()
            }
            if (batch(current, sessionId, partitions.size, false, handoffVersion).size > MAX_BATCH_BYTES) throw AdapterException("render input exceeds a limit")
        }
        if (current.isNotEmpty() || days.isEmpty()) partitions += current.toList()
        var totalBytes = 0
        return partitions.mapIndexed { index, partition ->
            val bytes = batch(partition, sessionId, index, index == partitions.lastIndex, handoffVersion)
            totalBytes += bytes.size
            if (totalBytes > MAX_SESSION_BYTES) throw AdapterException("render input exceeds a limit")
            bytes
        }
    }

    private fun batch(days: List<JsonObject>, sessionId: String, index: Int, final: Boolean, handoffVersion: Int): ByteArray = encodeJson(buildJsonObject {
        put("schema", "healthmd.render_input")
        put("render_input_version", handoffVersion)
        put("session_id", sessionId)
        put("batch_index", index)
        put("final_batch", final)
        put("days", JsonArray(days))
    })

    private fun encodeJson(value: JsonObject): ByteArray = json.encodeToString(JsonObject.serializer(), value).encodeToByteArray()

    private fun requireValue(root: JsonObject, key: String, expected: String) {
        if ((root[key] as? JsonPrimitive)?.contentOrNull != expected) throw AdapterException("semantic result is invalid")
    }

    private fun categoryIdentifier(value: String): String = when (value) {
        "Body Measurements" -> "body"
        "Reproductive", "Reproductive Health" -> "reproductive_health"
        else -> value.lowercase().replace(Regex("[^a-z0-9]+"), "_").trim('_')
    }
}
