import Foundation
import HealthMdCoreRust

/// Builds the internal M5 render boundary from one completed M4 result and frozen presentation facts.
/// It never queries HealthKit, opens a destination, or performs a write.
enum HealthMdRenderInputAdapter {
    enum AdapterError: Error, Equatable {
        case invalidSemanticResult
        case invalidRegistry
        case invalidPresentation
        case limitExceeded
        case serializationFailed
    }

    struct Options: Sendable, Equatable {
        var requestID: String
        var formats: [String]
        var renderProfileRevision: UInt32 = 2
        var unitSystem: String = "metric"
        var includeMetadata: Bool = true
        var groupByCategory: Bool = true
        var includePlatformExtensions: Bool = false
        // Native preparation composes this typed source family after aggregate attestation.
        var composeWorkoutRecordsNatively: Bool = false
        var composeStateOfMindRecordsNatively: Bool = false
        var rawCaptureStatus: String = "not_requested"
        var writeMode: String = "overwrite"
        var useEmoji: Bool = true
        var sectionHeaderLevel: Int = 2
        var bullet: String = "-"
        var includeSummary: Bool = false
        var customTemplate: String?
        var includeDate: Bool = true
        var dateKey: String = "date"
        var includeType: Bool = true
        var typeKey: String = "type"
        var typeValue: String = "health-data"
        var customFrontmatter: [String: String] = [:]
        var placeholderFrontmatter: [String] = []
        var disabledFrontmatterKeys: [String] = []
        var baseDirectory: String = "Health"
        var filenameTemplate: String = "{date}"
        var folderTemplate: String = ""
        var markdownFolder: String = ""
        var basesFolder: String = ""
        var jsonFolder: String = ""
        var csvFolder: String = ""
        var rollupDirectory: String = "Rollups"
        var basesSuffix: String = "-bases"
        /// Explicit ISO-8601 generation time required when the semantic result contains roll-ups.
        var rollupGeneratedAt: String?
        var api: APIOptions?
    }

    struct APIFailureOptions: Sendable, Equatable {
        var ownerDate: String
        var timestamp: String
        var reason: String
        var errorDetails: String?
    }

    struct APIExternalRecordOptions: Sendable, Equatable {
        var ownerDate: String
        var json: Data
    }

    struct APIOptions: Sendable, Equatable {
        var envelopeVersion: Int
        var exportedAt: String
        var source: String
        var dateRangeStart: String
        var dateRangeEnd: String
        var failedDateDetails: [APIFailureOptions] = []
        var externalRecordSchema: String?
        var externalRecordSchemaVersion: Int?
        var externalRecords: [APIExternalRecordOptions] = []
        var maxDaysPerBatch: Int = 7
        var maxEncodedBytes: UInt64 = 8 * 1024 * 1024
    }

    struct EncodedInput: Sendable, Equatable {
        let configuration: Data
        let batches: [Data]
    }

    /// Provider-free v7 and v8 use identical native presentation grammar except these schema
    /// metadata fields. Preserve every other byte; never replace arbitrary payload text.
    static func historicalNativeContent(_ content: String, format: ExportFormat, profile: String) throws -> String {
        guard profile == "apple_health_data_v7" else { return content }
        switch format {
        case .json:
            guard let root = try JSONSerialization.jsonObject(with: Data(content.utf8)) as? [String: Any],
                  root["providers"] == nil,
                  root["schema_version"] as? Int == 8,
                  root["schema"] as? String == HealthMdExportSchema.identifier
                    || root["schema"] as? String == "healthmd.rollup_summary" else {
                throw AdapterError.invalidPresentation
            }
            var lines = content.components(separatedBy: "\n")
            for key in ["schema_version", "source_schema_version", "rollup_rules_version"] {
                let old = "  \"\(key)\" : 8,"
                let last = "  \"\(key)\" : 8"
                lines = lines.map { $0 == old ? "  \"\(key)\" : 7," : ($0 == last ? "  \"\(key)\" : 7" : $0) }
            }
            return lines.joined(separator: "\n")
        case .csv:
            let calendarHeader = "Period,Period ID,Start Date,End Date,Days Expected,Days Counted,Coverage Percent,Category,Metric,Key,Canonical Key,Primary Value,Unit,Metric Days Counted,Rule,Statistic,Statistic Value,Notes\n"
            if content.hasPrefix(calendarHeader) {
                // Calendar CSV has no schema metadata, but its exact 18-column grammar
                // still needs validation. Daily CSV remains restricted to five/six columns.
                _ = try parseCSV(content, allowedColumnCounts: [18])
                return content
            }
            // CSV can contain quoted multiline source values. Only a parsed metadata row owns
            // this version, and the simple-operation gate excludes source archives/providers.
            let rows = try parseCSV(content)
            guard rows.count > 2, rows[2].count == 6,
                  rows[2][1] == "Metadata", rows[2][2] == "schema_version", rows[2][3] == "8" else {
                throw AdapterError.invalidPresentation
            }
            var lines = content.components(separatedBy: "\n")
            guard lines.count > 2, lines[2] == rows[2].joined(separator: ",") else {
                throw AdapterError.invalidPresentation
            }
            var versionRow = rows[2]
            versionRow[3] = "7"
            lines[2] = versionRow.joined(separator: ",")
            return lines.joined(separator: "\n")
        case .markdown, .obsidianBases:
            guard content.hasPrefix("---\n"), let end = content.range(of: "\n---", range: content.index(content.startIndex, offsetBy: 4)..<content.endIndex) else {
                // Markdown without metadata has no version field to project.
                if format == .markdown { return content }
                throw AdapterError.invalidPresentation
            }
            let front = String(content[..<end.lowerBound]).components(separatedBy: "\n").map { line in
                ["schema_version: 8", "source_schema_version: 8", "rollup_rules_version: 8"].contains(line)
                    ? String(line.dropLast()) + "7" : line
            }.joined(separator: "\n")
            var body = String(content[end.lowerBound...])
            if front.contains("schema: healthmd.rollup_summary\n") {
                body = body.components(separatedBy: "\n").map {
                    $0 == "- **Rule source:** `_healthmd_data_dictionary.json` schema v8"
                        ? "- **Rule source:** `_healthmd_data_dictionary.json` schema v7" : $0
                }.joined(separator: "\n")
            }
            return front + body
        }
    }

    private static let maxBatchBytes = 2 * 1024 * 1024
    private static let maxFactsPerBatch = 4_096
    private static let maxSessionBytes = 32 * 1024 * 1024

    static func encode(
        semanticResult: Data,
        registry: CoreMetricRegistrySnapshot,
        calendarTimeZoneIdentifier: String,
        options: Options,
        presentationByOwnerDate: [String: HealthData] = [:],
        allowNativeProfileDocuments: Bool = true,
        presentationCustomization: FormatCustomization = FormatCustomization(),
        extensionPayloadsByOwnerDate: [String: [[String: Any]]] = [:],
        individualEntriesByOwnerDate: [String: [[String: Any]]] = [:],
        dailyNotesByOwnerDate: [String: [String: Any]] = [:],
        captureContext: AppleSleepCaptureContext? = nil
    ) throws -> EncodedInput {
        guard let root = try JSONSerialization.jsonObject(with: semanticResult) as? [String: Any],
              root["schema"] as? String == "healthmd.semantic_result",
              root["state"] as? String == "completed",
              root["registry_sha256"] as? String == registry.registrySha256,
              let semanticProfileRevision = root["profile_revision"] as? Int,
              semanticProfileRevision == 1 || semanticProfileRevision == 2,
              let sessionID = root["session_id"] as? String,
              let profile = root["profile"] as? String,
              profile == registry.profileId,
              let days = root["days"] as? [[String: Any]],
              let semanticRollups = root["rollups"] as? [[String: Any]],
              TimeZone(identifier: calendarTimeZoneIdentifier) != nil
        else { throw AdapterError.invalidSemanticResult }
        guard allowNativeProfileDocuments || presentationByOwnerDate.isEmpty else {
            throw AdapterError.invalidPresentation
        }
        // Typed provider sections are deliberately not represented by generic
        // render extensions. Provider-bearing v8 days stay native-authoritative.
        guard presentationByOwnerDate.values.allSatisfy({ $0.providers?.isEmpty != false }) else {
            throw AdapterError.invalidPresentation
        }

        // API runners compose native source facts after bounded aggregate attestation.
        // Raw adapter callers must supply that aggregate projection explicitly.
        if registry.profileId == AppleExportEnginePin.wakeDateProfileID, options.api != nil,
           presentationByOwnerDate.values.contains(where: { $0.healthKitRecordArchive != nil || !$0.partialFailures.isEmpty }) {
            throw AdapterError.invalidPresentation
        }

        let wakeDate = registry.profileId == AppleExportEnginePin.wakeDateProfileID
        if wakeDate {
            guard registry.publicProfileId == "apple-v11", registry.publicSchemaVersion == 11,
                  AppleExportEnginePin.isSupportedWakeDateRegistry(
                    version: registry.registryVersion, sha256: registry.registrySha256),
                  (semanticProfileRevision == 1 && semanticRollups.isEmpty)
                    || (semanticProfileRevision == 2 && semanticRollups.allSatisfy { $0["period"] as? String == "range" }),
                  root["semantic_input_version"] as? Int == 2,
                  root["canonical_model_version"] as? Int == 2,
                  root["core_api_version"] as? Int == 4,
                  !options.formats.isEmpty,
                  Set(options.formats).isSubset(of: ["json", "markdown", "obsidian_bases", "csv"]),
                  let captureContext, captureContext.sleepDayAttribution == .morningEnds,
                  captureContext.exportProfileID == "apple-v11",
                  TimeZone(identifier: calendarTimeZoneIdentifier)?.identifier
                      == captureContext.calendarTimeZoneIdentifier,
                  root["sleep_capture_context"] as? [String: String] == [
                      "schema_profile": "apple-v11", "calendar_timezone": calendarTimeZoneIdentifier,
                      "sleep_day_attribution": "morning_ends", "sleep_owner_day_rule": "session_end_date",
                      "sleep_interval_clipping": "none",
                  ] else { throw AdapterError.invalidSemanticResult }
            let owners = days.compactMap { $0["owner_date"] as? String }
            guard owners.count == days.count, Set(owners).count == owners.count,
                  Set(presentationByOwnerDate.keys) == Set(owners),
                  presentationByOwnerDate.allSatisfy({ owner, data in
                      HealthKitDailyOwnershipMetadata.ownerDate(for: data.date,
                          calendarTimeZoneIdentifier: calendarTimeZoneIdentifier) == owner
                          && data.timeContext.sleepDayAttribution == .morningEnds
                          && data.timeContext.calendarTimeZoneIdentifier == calendarTimeZoneIdentifier
                  }) else { throw AdapterError.invalidPresentation }
        } else if captureContext?.sleepDayAttribution == .morningEnds
                    || presentationByOwnerDate.values.contains(where: { $0.timeContext.sleepDayAttribution == .morningEnds }) {
            throw AdapterError.invalidPresentation
        }
        var effectiveOptions = options
        if !presentationByOwnerDate.isEmpty {
            effectiveOptions.includeDate = presentationCustomization.frontmatterConfig.includeDate
            effectiveOptions.dateKey = presentationCustomization.frontmatterConfig.customDateKey
            effectiveOptions.includeType = presentationCustomization.frontmatterConfig.includeType
            effectiveOptions.typeKey = presentationCustomization.frontmatterConfig.customTypeKey
            effectiveOptions.typeValue = presentationCustomization.frontmatterConfig.customTypeValue
            effectiveOptions.customFrontmatter = presentationCustomization.frontmatterConfig.customFields
            effectiveOptions.placeholderFrontmatter = presentationCustomization.frontmatterConfig.placeholderFields
            effectiveOptions.disabledFrontmatterKeys = registry.outputs.compactMap { output in
                presentationCustomization.frontmatterConfig.outputKey(for: output.key) == nil ? output.key : nil
            }
            effectiveOptions.useEmoji = presentationCustomization.markdownTemplate.useEmoji
            effectiveOptions.sectionHeaderLevel = presentationCustomization.markdownTemplate.sectionHeaderLevel
            effectiveOptions.bullet = presentationCustomization.markdownTemplate.bulletStyle.rawValue
            effectiveOptions.includeSummary = presentationCustomization.markdownTemplate.includeSummary
            effectiveOptions.customTemplate = presentationCustomization.markdownTemplate.style == .custom
                ? presentationCustomization.markdownTemplate.customTemplate
                : nil
        }
        let configuration = try canonicalJSON(configurationObject(
            sessionID: sessionID,
            profile: profile,
            registry: registry,
            semanticProfileRevision: semanticProfileRevision,
            calendarTimeZoneIdentifier: calendarTimeZoneIdentifier,
            options: effectiveOptions,
            rollupOutputKeys: Set(semanticRollups.flatMap { rollup in
                (rollup["values"] as? [[String: Any]] ?? []).compactMap { $0["output_key"] as? String }
            }),
            presentationCustomization: presentationCustomization
        ))
        let renderDays = try days.map { day in
            let ownerDate = day["owner_date"] as? String ?? ""
            return try renderDay(
                day,
                registry: registry,
                presentationData: allowNativeProfileDocuments
                    ? presentationByOwnerDate[ownerDate]
                    : nil,
                presentationCustomization: presentationCustomization,
                options: effectiveOptions,
                extensionPayloads: extensionPayloadsByOwnerDate[day["owner_date"] as? String ?? ""] ?? [],
                individualEntries: individualEntriesByOwnerDate[day["owner_date"] as? String ?? ""] ?? [],
                dailyNote: dailyNotesByOwnerDate[day["owner_date"] as? String ?? ""],
                captureContext: captureContext,
                frozenSelectedOutputKeys: root["selected_output_keys"] as? [String]
            )
        }
        let batches = try boundedBatches(renderDays, sessionID: sessionID, version: wakeDate ? 2 : 1)
        return EncodedInput(configuration: configuration, batches: batches)
    }

    private static func configurationObject(
        sessionID: String,
        profile: String,
        registry: CoreMetricRegistrySnapshot,
        semanticProfileRevision: Int,
        calendarTimeZoneIdentifier: String,
        options: Options,
        rollupOutputKeys: Set<String>,
        presentationCustomization: FormatCustomization
    ) throws -> [String: Any] {
        let api: Any
        if let value = options.api {
            let externalRecords = try value.externalRecords.map { record -> Any in
                [
                    "owner_date": record.ownerDate,
                    "value": try JSONSerialization.jsonObject(with: record.json),
                ]
            }
            api = [
                "enabled": true,
                "envelope_version": value.envelopeVersion,
                "exported_at": value.exportedAt,
                "source": value.source,
                "date_range_start": value.dateRangeStart,
                "date_range_end": value.dateRangeEnd,
                "failed_date_details": value.failedDateDetails.map { failure in
                    [
                        "owner_date": failure.ownerDate,
                        "timestamp": failure.timestamp,
                        "reason": failure.reason,
                        "error_details": (failure.errorDetails as Any?) ?? NSNull(),
                    ]
                },
                "external_record_schema": (value.externalRecordSchema as Any?) ?? NSNull(),
                "external_record_schema_version": (value.externalRecordSchemaVersion as Any?) ?? NSNull(),
                "external_records": externalRecords,
                "max_days_per_batch": value.maxDaysPerBatch,
                "max_encoded_bytes": value.maxEncodedBytes,
            ]
        } else {
            api = NSNull()
        }
        let rollups: Any
        if rollupOutputKeys.isEmpty {
            rollups = NSNull()
        } else {
            guard let generatedAt = options.rollupGeneratedAt else {
                throw AdapterError.invalidPresentation
            }
            let entriesByCanonicalKey = Dictionary(
                uniqueKeysWithValues: HealthMetricDataDictionary.entries(using: presentationCustomization)
                    .map { ($0.canonicalKey, $0) }
            )
            var metrics: [String: Any] = [:]
            for outputKey in rollupOutputKeys.sorted() {
                guard let entry = entriesByCanonicalKey[outputKey] else {
                    throw AdapterError.invalidRegistry
                }
                let correctedWorkout = registry.registryVersion == HealthMdWorkoutRangeRegistryContract.registryVersion
                    && (outputKey == "workouts" || outputKey.hasPrefix("workout_"))
                let rule = registry.outputs.first { $0.key == outputKey }?.rollup
                let rangeNotes: Any = correctedWorkout ? workoutRangeNotes(rule: rule) : (entry.rollup.notes as Any?) ?? NSNull()
                metrics[outputKey] = [
                    "key": entry.key,
                    "canonical_key": entry.canonicalKey,
                    "display_name": correctedWorkout ? workoutLabel(outputKey) : entry.displayName,
                    "category": entry.category,
                    "unit": entry.unit,
                    "notes": rangeNotes,
                    "statistic_order": entry.rollup.statistics,
                ]
            }
            rollups = ["generated_at": generatedAt, "metrics": metrics]
        }
        return [
            "schema": "healthmd.render_session_config",
            "render_input_version": profile == AppleExportEnginePin.wakeDateProfileID ? 2 : 1,
            "artifact_plan_version": profile == AppleExportEnginePin.wakeDateProfileID ? 2 : 1,
            "canonical_model_version": profile == AppleExportEnginePin.wakeDateProfileID ? 2 : 1,
            "registry_version": Int(registry.registryVersion),
            "registry_sha256": registry.registrySha256,
            "profile_revision": semanticProfileRevision,
            "render_profile_revision": options.renderProfileRevision,
            "request_id": options.requestID,
            "session_id": sessionID,
            "profile": profile,
            "calendar_time_zone": calendarTimeZoneIdentifier,
            "locale": "en-US",
            "formats": options.formats,
            "unit_system": options.unitSystem,
            "include_metadata": options.includeMetadata,
            "group_by_category": options.groupByCategory,
            "include_platform_extensions": options.includePlatformExtensions,
            "raw_capture_status": options.rawCaptureStatus,
            "write_mode": options.writeMode,
            "markdown": [
                "use_emoji": options.useEmoji,
                "section_header_level": options.sectionHeaderLevel,
                "bullet": options.bullet,
                "include_summary": options.includeSummary,
                "custom_template": options.customTemplate ?? NSNull(),
            ],
            "frontmatter": [
                "include_date": options.includeDate,
                "date_key": options.dateKey,
                "include_type": options.includeType,
                "type_key": options.typeKey,
                "type_value": options.typeValue,
            ],
            "custom_frontmatter": options.customFrontmatter,
            "placeholder_frontmatter": options.placeholderFrontmatter.sorted(),
            "disabled_frontmatter_keys": options.disabledFrontmatterKeys.sorted(),
            "paths": [
                "base_directory": options.baseDirectory,
                "filename_template": options.filenameTemplate,
                "folder_template": options.folderTemplate,
                "format_folders": [
                    "markdown": options.markdownFolder,
                    "obsidian_bases": options.basesFolder,
                    "json": options.jsonFolder,
                    "csv": options.csvFolder,
                ],
                "rollup_directory": options.rollupDirectory,
                "bases_suffix": options.basesSuffix,
            ],
            "rollups": rollups,
            "api": api,
        ]
    }

    private static func renderDay(
        _ day: [String: Any],
        registry: CoreMetricRegistrySnapshot,
        presentationData: HealthData?,
        presentationCustomization: FormatCustomization,
        options: Options,
        extensionPayloads: [[String: Any]],
        individualEntries: [[String: Any]],
        dailyNote: [String: Any]?,
        captureContext: AppleSleepCaptureContext?,
        frozenSelectedOutputKeys: [String]?
    ) throws -> [String: Any] {
        // Historical profile documents are apple-v8/v7, never the current native schema.
        let presentationData = captureContext?.sleepDayAttribution == .morningEnds
            ? presentationData : presentationData?.appleV8Projection()
        guard let ownerDate = day["owner_date"] as? String,
              let values = day["values"] as? [[String: Any]]
        else { throw AdapterError.invalidSemanticResult }
        guard !(options.composeWorkoutRecordsNatively || options.composeStateOfMindRecordsNatively) || captureContext?.sleepDayAttribution == .morningEnds else {
            throw AdapterError.invalidPresentation
        }
        let outputByKey = Dictionary(uniqueKeysWithValues: registry.outputs.map { ($0.key, $0) })
        let metricBySelection = Dictionary(uniqueKeysWithValues: registry.metrics.map { ($0.selectionId, $0) })
        let selectedOutputKeys = try values.map { value -> String in
            guard let outputKey = value["output_key"] as? String else {
                throw AdapterError.invalidPresentation
            }
            return outputKey
        }
        let presentationSnapshot = presentationData?.exportSnapshot(customization: presentationCustomization)
        let metrics: [[String: Any]] = try values.enumerated().map { ordinal, value in
            guard let outputKey = value["output_key"] as? String,
                  let output = outputByKey[outputKey],
                  let metric = output.selectionIds.compactMap({ metricBySelection[$0] }).first,
                  let semanticValue = value["value"] as? [String: Any]
            else { throw AdapterError.invalidRegistry }
            let publicValue = try publicValue(semanticValue)
            let display: String
            if captureContext?.sleepDayAttribution == .morningEnds,
               semanticValue["value_type"] as? String == "number", output.unit.lowercased() != "time" {
                guard let number = publicValue as? NSNumber else { throw AdapterError.invalidPresentation }
                // CSV/frontmatter are machine surfaces too: do not reuse rounded historical display facts.
                display = number.stringValue
            } else {
                display = presentationSnapshot?.frontmatterMetrics[outputKey] ?? displayValue(publicValue)
            }
            let frontmatterKey = captureContext?.sleepDayAttribution == .morningEnds && options.api != nil
                ? outputKey : presentationCustomization.frontmatterConfig.outputKey(for: outputKey) ?? outputKey
            let publicUnit: String
            if captureContext?.sleepDayAttribution == .morningEnds, options.api != nil {
                if semanticValue["value_type"] as? String == "number" {
                    publicUnit = output.unit.isEmpty
                        ? (semanticValue["unit"] as? [String: Any])?["id"] as? String ?? "" : output.unit
                } else { publicUnit = "" }
            } else if let snapshot = presentationSnapshot {
                publicUnit = HealthMetricDataDictionary.unit(
                    for: outputKey,
                    converter: snapshot.converter
                ) ?? ""
            } else {
                publicUnit = output.unit
            }
            let label: String
            if captureContext?.sleepDayAttribution == .morningEnds, outputKey == "sleep_bedtime" {
                label = "Bedtime"
            } else if captureContext?.sleepDayAttribution == .morningEnds, outputKey == "sleep_wake" {
                label = "Wake Time"
            } else if captureContext?.sleepDayAttribution == .morningEnds, outputKey.hasPrefix("workout_") {
                label = workoutLabel(outputKey)
            } else {
                label = metric.referenceName
            }
            let timestamp: Any
            if captureContext?.sleepDayAttribution == .morningEnds,
               let data = presentationData,
               let instant = outputKey == "sleep_bedtime" ? data.sleep.sessionStart
                    : outputKey == "sleep_wake" ? data.sleep.sessionEnd : nil {
                guard let value = CanonicalRFC3339UTC.stringPreservingReferencePrecision(from: instant) else {
                    throw AdapterError.invalidPresentation
                }
                timestamp = value
            } else {
                timestamp = NSNull()
            }
            var rendered: [String: Any] = [
                "output_key": outputKey,
                "category_id": categoryIdentifier(metric.categoryId),
                "category_label": metric.categoryId,
                "label": label,
                "frontmatter_key": frontmatterKey,
                "json_path": (captureContext?.sleepDayAttribution == .morningEnds && options.api != nil ? ["summary"] : [])
                    + [categoryIdentifier(metric.categoryId), outputKey],
                "public_value": publicValue,
                "display_value": display,
                "unit": publicUnit,
                "timestamp": timestamp,
                "ordinal": ordinal,
            ]
            if captureContext?.sleepDayAttribution == .morningEnds, options.api == nil,
               semanticValue["value_type"] as? String == "number", output.unit.lowercased() != "time",
               let number = publicValue as? NSNumber, let snapshot = presentationSnapshot {
                rendered["human_presentation"] = try humanPresentation(
                    number: number, key: outputKey, unit: publicUnit, snapshot: snapshot
                )
            }
            return rendered
        }
        let archiveDiagnostics: Any
        if let snapshot = presentationSnapshot {
            let diagnostics = snapshot.losslessArchiveDiagnostics
            archiveDiagnostics = [
                "capture_status": diagnostics.captureStatus,
                "record_count": diagnostics.recordCount,
                "query_failure_count": diagnostics.queryFailureCount,
                "integrity_warning_count": diagnostics.integrityWarningCount,
                "record_schema": (snapshot.healthKitRecordArchive?.schemaIdentifier as Any?) ?? NSNull(),
                "record_schema_version": (snapshot.healthKitRecordArchive?.recordSchemaVersion as Any?) ?? NSNull(),
            ]
        } else {
            archiveDiagnostics = NSNull()
        }
        var basesFrontmatterBlocks: [[String: Any]] = []
        if captureContext?.sleepDayAttribution != .morningEnds,
           let snapshot = presentationSnapshot,
           !snapshot.workouts.isEmpty,
           presentationCustomization.frontmatterConfig.isFieldEnabled("workout_details") {
            let outputKey = presentationCustomization.frontmatterConfig.outputKey(for: "workout_details") ?? "workout_details"
            basesFrontmatterBlocks.append([
                "key": outputKey,
                "lines": snapshot.workoutFrontmatterDetailLines(
                    gate: presentationCustomization.frontmatterConfig.workoutRecordGate
                ),
                "ordinal": 0,
            ])
        }
        var renderedDay: [String: Any] = [
            "owner_date": ownerDate,
            "title": ownerDate,
            "archive_diagnostics": archiveDiagnostics,
            "bases_frontmatter_fields": [],
            "bases_frontmatter_blocks": basesFrontmatterBlocks,
            "metrics": metrics,
            "extensions": extensionPayloads,
            "individual_entries": individualEntries,
            "daily_note": dailyNote ?? NSNull(),
            "profile_documents": try profileDocuments(
                data: presentationData,
                customization: presentationCustomization,
                options: options,
                semanticOutputKeys: selectedOutputKeys,
                captureContext: captureContext,
                profile: registry.profileId,
                metrics: metrics
            ),
        ]
        if let data = presentationData, let captureContext,
           captureContext.sleepDayAttribution == .morningEnds {
            let bytes = try data.aggregateJSONDataThrowing(customization: presentationCustomization, captureContext: captureContext,
                includeWorkoutRecords: !options.composeWorkoutRecordsNatively,
                includeStateOfMindRecords: !options.composeStateOfMindRecordsNatively)
            guard let root = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                  !hasUnqualifiedDetailArrays(root, path: []) else {
                throw AdapterError.invalidPresentation
            }
            let selected = frozenSelectedOutputKeys ?? selectedOutputKeys
            // Native records stay in every body format; their Bases frontmatter lines follow the
            // Format → Custom switches of the fields that own them (#353).
            let frontmatterConfig = presentationCustomization.frontmatterConfig
            let frontmatter: (String) -> Bool = { frontmatterConfig.isFieldEnabled($0) }
            var details = mergeDetails(try quantityDetails(root, ownerDate: ownerDate, selectedOutputKeys: selected,
                                                           frontmatter: frontmatter),
                try bloodPressureDetails(root, ownerDate: ownerDate, selectedOutputKeys: selected, frontmatter: frontmatter))
            if !data.sleep.stages.isEmpty {
                guard let sleep = root["sleep"] as? [String: Any],
                      let stages = sleep["sleepStages"] as? [[String: Any]] else {
                    throw AdapterError.invalidPresentation
                }
                let sleepDetails = try sleepStageDetails(stages, ownerDate: ownerDate, selectedOutputKeys: selected,
                                                         frontmatter: frontmatter)
                details = mergeDetails(sleepDetails, details)
            }
            details = mergeDetails(details, try workoutDetails(root, ownerDate: ownerDate, selectedOutputKeys: selected,
                frontmatterFieldKeys: frontmatterConfig.nativeOwnerCandidateKeys, frontmatter: frontmatter))
            details = mergeDetails(details, try mindfulnessDetails(root, ownerDate: ownerDate, selectedOutputKeys: selected,
                frontmatter: frontmatter))
            if !(details["output_keys"] as? [String] ?? []).isEmpty { renderedDay["native_details"] = details }
        }
        return renderedDay
    }

    private static func hasUnqualifiedDetailArrays(_ value: Any, path: [String]) -> Bool {
        if let array = value as? [Any] {
            return !array.isEmpty && !qualifiedDetailPaths.contains(path)
        }
        if let object = value as? [String: Any] {
            return object.contains { key, child in hasUnqualifiedDetailArrays(child, path: path + [key]) }
        }
        return false
    }

    private static let qualifiedDetailPaths: [[String]] = [
        ["workouts"], ["sleep", "sleepStages"], ["heart", "heartRateSamples"], ["heart", "hrvSamples"],
        ["vitals", "bloodOxygenSamples"], ["vitals", "bloodGlucoseSamples"], ["vitals", "respiratoryRateSamples"], ["vitals", "bloodPressureSamples"],
        ["mindfulness", "stateOfMindEntries"], ["mindfulness", "emotionLabels"], ["mindfulness", "associations"],
    ]

    private static func nativeJSONCodeCell(_ encoded: String) -> String {
        let escaped = encoded.replacingOccurrences(of: "|", with: "\\u007c")
            .replacingOccurrences(of: "`", with: "\\u0060").replacingOccurrences(of: "<", with: "\\u003c")
            .replacingOccurrences(of: ">", with: "\\u003e").replacingOccurrences(of: "&", with: "\\u0026")
        return "`\(escaped)`"
    }

    private static func mindfulnessDetails(_ root: [String: Any], ownerDate: String,
                                           selectedOutputKeys: [String],
                                           frontmatter: (String) -> Bool) throws -> [String: Any] {
        let samples = (root["mindfulness"] as? [String: Any])?["stateOfMindEntries"] as? [[String: Any]] ?? []
        let owner = ["mood_entries", "mood_labels", "mood_associations"].first(where: selectedOutputKeys.contains)
        // Records without an accepted owner are not authorized; leave them out instead of failing (#353).
        guard owner != nil else { return emptyNativeDetails }
        var rows: [[String: Any]] = []
        var yaml: [String] = []
        var lines = ["| Native Record (JSON) |", "|---|"]
        let clock = ISO8601DateFormatter()
        clock.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for sample in samples {
            guard owner != nil, let id = sample["id"] as? String, UUID(uuidString: id) != nil,
                  let timestamp = sample["timestamp"] as? String, timestamp.count == 30, timestamp.hasSuffix("Z"),
                  let end = sample["endDate"] as? String, end.count == 30, end.hasSuffix("Z"),
                  clock.date(from: timestamp) != nil, clock.date(from: end) != nil,
                  // Native successor UTC clocks have fixed nine-digit fractions. Compare those
                  // exact bytes; ISO8601DateFormatter loses submillisecond ordering precision.
                  end >= timestamp,
                  let valence = sample["valence"] as? NSNumber, valence.doubleValue.isFinite,
                  (-1...1).contains(valence.doubleValue),
                  let kind = sample["kind"] as? String, ["Momentary Emotion", "Daily Mood", "Unknown"].contains(kind)
            else { throw AdapterError.invalidPresentation }
            let encoded = String(decoding: try canonicalJSON(["metric": "state_of_mind", "sample": sample]), as: UTF8.self)
            rows.append(["date": ownerDate, "category": "Native Detail", "metric": "Mindfulness Record",
                "value": encoded, "unit": "json", "timestamp": timestamp, "ordinal": rows.count])
            yaml.append("  - \(encoded)")
            lines.append("| \(nativeJSONCodeCell(encoded)) |")
        }
        return ["output_keys": samples.isEmpty ? [] : [try requireNativeDetailOwner(owner)], "csv_rows": rows,
            "markdown_blocks": samples.isEmpty ? [] : [["heading": "State of Mind Details", "lines": lines, "ordinal": 0]],
            "bases_frontmatter_blocks": yaml.isEmpty || !WakeDateNativeFrontmatterOwners.showsMindfulness(frontmatter)
                ? [] : [["key": "native_mindfulness_details", "lines": yaml, "ordinal": 0]]]
    }

    private static func mergeDetails(_ first: [String: Any], _ second: [String: Any]) -> [String: Any] {
        var result: [String: Any] = ["output_keys": Array(Set((first["output_keys"] as? [String] ?? [])
            + (second["output_keys"] as? [String] ?? []))).sorted()]
        for field in ["csv_rows", "markdown_blocks", "bases_frontmatter_blocks"] {
            result[field] = ((first[field] as? [[String: Any]] ?? []) + (second[field] as? [[String: Any]] ?? []))
                .enumerated().map { index, item in
                    var item = item
                    item["ordinal"] = index
                    return item
                }
        }
        return result
    }

    private static func workoutLabel(_ key: String) -> String {
        key.split(separator: "_").map { $0.capitalized }.joined(separator: " ")
    }

    private static func workoutRangeNotes(rule: String?) -> String {
        switch rule {
        case "weighted_average": "Weighted by active seconds of workouts with this measurement; missing measurements do not contribute."
        case "maximum": "Maximum available workout measurement in the requested range."
        case "minimum": "Minimum available workout measurement in the requested range."
        case "sum": "Sum of available daily workout values in the requested range."
        case "union": "Distinct recorded workout types in the requested range."
        default: "Available recorded workout values in the requested range."
        }
    }

    /// The Bases frontmatter block shows while any Workouts field is on in Format → Custom (#353), and
    /// each of its records keeps only the properties whose Workouts field is on (#465). The Markdown
    /// table and CSV rows are body content and keep the whole record.
    private static func workoutDetails(_ root: [String: Any], ownerDate: String,
                                       selectedOutputKeys: [String],
                                       frontmatterFieldKeys: [String],
                                       frontmatter: (String) -> Bool) throws -> [String: Any] {
        let workouts = root["workouts"] as? [[String: Any]] ?? []
        var rows: [[String: Any]] = []
        var yaml: [String] = []
        var lines = ["| Native Record (JSON) |", "|---|"]
        let owners = ["workout_count", "workouts", "workout_minutes"]
        let owner = owners.first(where: selectedOutputKeys.contains)
            ?? selectedOutputKeys.sorted().first(where: { $0.hasPrefix("workout_") })
        // With every Workouts field off the records are not authorized; leave them out (#353).
        guard owner != nil else { return emptyNativeDetails }
        let gate = WorkoutRecordFrontmatterProjection.Gate(fieldKeys: frontmatterFieldKeys, isEnabled: frontmatter)
        for workout in workouts {
            guard owner != nil, let start = workout["startTimeISO"] as? String,
                  let end = workout["endTimeISO"] as? String,
                  start.hasSuffix("Z"), end.hasSuffix("Z"),
                  let duration = workout["duration"] as? NSNumber, duration.doubleValue.isFinite,
                  duration.doubleValue >= 0 else { throw AdapterError.invalidPresentation }
            let record: [String: Any] = ["metric": "workout", "sample": workout]
            let encoded = String(decoding: try canonicalJSON(record), as: UTF8.self)
            rows.append(["date": ownerDate, "category": "Native Detail", "metric": "Workout",
                "value": encoded, "unit": "json", "timestamp": start, "ordinal": rows.count])
            if gate.keepsEverything {
                yaml.append("  - \(encoded)")
            } else {
                let projected: [String: Any] = ["metric": "workout",
                    "sample": WorkoutRecordFrontmatterProjection.project(workout, gate: gate)]
                yaml.append("  - \(String(decoding: try canonicalJSON(projected), as: UTF8.self))")
            }
            lines.append("| \(nativeJSONCodeCell(encoded)) |")
        }
        return ["output_keys": workouts.isEmpty ? [] : [try requireNativeDetailOwner(owner)], "csv_rows": rows,
            "markdown_blocks": workouts.isEmpty ? [] : [["heading": "Workout Details", "lines": lines, "ordinal": 0]],
            "bases_frontmatter_blocks": yaml.isEmpty
                || !WakeDateNativeFrontmatterOwners.showsWorkouts(fieldKeys: frontmatterFieldKeys, frontmatter)
                ? [] : [["key": "native_workout_details", "lines": yaml, "ordinal": 0]]]
    }

    private static let emptyNativeDetails: [String: Any] = [
        "output_keys": [String](), "csv_rows": [[String: Any]](),
        "markdown_blocks": [[String: Any]](), "bases_frontmatter_blocks": [[String: Any]](),
    ]

    private static func requireNativeDetailOwner(_ value: String?) throws -> String {
        guard let value else { throw AdapterError.invalidPresentation }
        return value
    }

    private static func quantityDetails(_ root: [String: Any], ownerDate: String,
                                        selectedOutputKeys: [String],
                                        frontmatter: (String) -> Bool) throws -> [String: Any] {
        let definitions: [(String, String, String, String, [String], String)] = [
            ("heart", "heartRateSamples", "heart_rate", "bpm", ["average_heart_rate", "heart_rate_min", "heart_rate_max"], "Heart Rate"),
            ("heart", "hrvSamples", "hrv_sdnn", "ms", ["hrv_ms"], "HRV SDNN"),
            ("vitals", "bloodOxygenSamples", "blood_oxygen", "ratio_0_1", ["blood_oxygen", "blood_oxygen_avg", "blood_oxygen_min", "blood_oxygen_max"], "Blood Oxygen"),
            ("vitals", "bloodGlucoseSamples", "blood_glucose", "mg/dL", ["blood_glucose", "blood_glucose_avg", "blood_glucose_min", "blood_glucose_max"], "Blood Glucose"),
            ("vitals", "respiratoryRateSamples", "respiratory_rate", "breaths/min", ["respiratory_rate", "respiratory_rate_avg", "respiratory_rate_min", "respiratory_rate_max"], "Respiratory Rate"),
        ]
        var keys = Set<String>()
        var rows: [[String: Any]] = []
        var blocks: [[String: Any]] = []
        var yaml: [String] = []
        let clock = ISO8601DateFormatter()
        clock.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for (category, field, identity, unit, owners, label) in definitions {
            let samples = (root[category] as? [String: Any])?[field] as? [[String: Any]] ?? []
            guard !samples.isEmpty else { continue }
            // A series without an accepted owner is not authorized; leave it out (#353).
            guard let owner = owners.first(where: selectedOutputKeys.contains) else { continue }
            keys.insert(owner)
            let inFrontmatter = WakeDateNativeFrontmatterOwners.showsQuantity(field: field, frontmatter)
            var lines = ["| Timestamp (UTC) | Value | Unit |", "|---|---|---|"]
            for sample in samples {
                guard let timestamp = sample["timestamp"] as? String, timestamp.hasSuffix("Z"),
                      clock.date(from: timestamp) != nil, let value = sample["value"] as? NSNumber,
                      value.doubleValue.isFinite,
                      unit != "ratio_0_1" || (0...1).contains(value.doubleValue) else { throw AdapterError.invalidPresentation }
                let record: [String: Any] = ["metric": identity, "unit": unit, "sample": sample]
                let encoded = String(decoding: try canonicalJSON(record), as: UTF8.self)
                rows.append(["date": ownerDate, "category": "Native Detail", "metric": "Quantity Sample",
                    "value": encoded, "unit": "json", "timestamp": timestamp, "ordinal": rows.count])
                lines.append("| \(timestamp) | \(value.stringValue) | \(unit) |")
                if inFrontmatter { yaml.append("  - \(encoded)") }
            }
            blocks.append(["heading": "\(label) Sample Details", "lines": lines, "ordinal": blocks.count])
        }
        return ["output_keys": keys.sorted(), "csv_rows": rows, "markdown_blocks": blocks,
            "bases_frontmatter_blocks": yaml.isEmpty ? [] : [["key": "native_quantity_details", "lines": yaml, "ordinal": 0]]]
    }

    private static func bloodPressureDetails(_ root: [String: Any], ownerDate: String,
                                             selectedOutputKeys: [String],
                                             frontmatter: (String) -> Bool) throws -> [String: Any] {
        let samples = (root["vitals"] as? [String: Any])?["bloodPressureSamples"] as? [[String: Any]] ?? []
        var rows: [[String: Any]] = []
        var yaml: [String] = []
        var lines = ["| Timestamp (UTC) | End (UTC) | Systolic | Diastolic | Unit |", "|---|---|---|---|---|"]
        let keys = ["blood_pressure_systolic", "blood_pressure_diastolic"]
        // A pair is authorized only while both halves are accepted; otherwise leave it out (#353).
        guard keys.allSatisfy(selectedOutputKeys.contains) else { return emptyNativeDetails }
        let clock = ISO8601DateFormatter()
        clock.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for sample in samples {
            guard let timestamp = sample["timestamp"] as? String, timestamp.hasSuffix("Z"),
                  let start = clock.date(from: timestamp),
                  let endDate = sample["endDate"] as? String, endDate.hasSuffix("Z"),
                  let end = clock.date(from: endDate), end >= start,
                  sample["unit"] as? String == "mmHg",
                  let systolic = sample["systolic"] as? NSNumber, systolic.doubleValue.isFinite,
                  let diastolic = sample["diastolic"] as? NSNumber, diastolic.doubleValue.isFinite else {
                throw AdapterError.invalidPresentation
            }
            let record: [String: Any] = ["metric": "blood_pressure", "unit": "mmHg", "sample": sample]
            let encoded = String(decoding: try canonicalJSON(record), as: UTF8.self)
            rows.append(["date": ownerDate, "category": "Native Detail", "metric": "Blood Pressure Correlation",
                "value": encoded, "unit": "json", "timestamp": timestamp, "ordinal": rows.count])
            yaml.append("  - \(encoded)")
            lines.append("| \(timestamp) | \(endDate) | \(systolic.stringValue) | \(diastolic.stringValue) | mmHg |")
        }
        return ["output_keys": samples.isEmpty ? [] : keys.sorted(), "csv_rows": rows,
            "markdown_blocks": samples.isEmpty ? [] : [["heading": "Blood Pressure Correlation Details", "lines": lines, "ordinal": 0]],
            "bases_frontmatter_blocks": samples.isEmpty || !WakeDateNativeFrontmatterOwners.showsCorrelation(frontmatter)
                ? [] : [["key": "native_correlation_details", "lines": yaml, "ordinal": 0]]]
    }

    private static func sleepStageDetails(_ stages: [[String: Any]], ownerDate: String,
                                         selectedOutputKeys: [String],
                                         frontmatter: (String) -> Bool) throws -> [String: Any] {
        let keysByStage = ["deep": "sleep_deep_hours", "rem": "sleep_rem_hours",
                           "core": "sleep_core_hours", "awake": "sleep_awake_hours",
                           "inBed": "sleep_in_bed_hours", "unspecified": "sleep_total_hours"]
        var keys = Set<String>()
        var rows: [[String: Any]] = []
        var lines = ["| Start (UTC) | End (UTC) | Stage | Native Record (JSON) |", "|---|---|---|---|"]
        var yaml: [String] = []
        for (ordinal, stage) in stages.enumerated() {
            guard let name = stage["stage"] as? String, let key = keysByStage[name],
                  let start = stage["startDate"] as? String,
                  let end = stage["endDate"] as? String else { throw AdapterError.invalidPresentation }
            // A stage without an accepted owner is not authorized; leave it out (#353).
            guard selectedOutputKeys.contains(key) else { continue }
            let value = String(decoding: try canonicalJSON(stage), as: UTF8.self)
            keys.insert(key)
            rows.append(["date": ownerDate, "category": "Sleep Detail", "metric": "Sleep Stage",
                         "value": value, "unit": "seconds", "timestamp": start, "ordinal": ordinal])
            lines.append("| \(start) | \(end) | \(name) | \(nativeJSONCodeCell(value)) |")
            if WakeDateNativeFrontmatterOwners.showsSleepStage(name, frontmatter) { yaml.append("  - \(value)") }
        }
        guard !rows.isEmpty else { return emptyNativeDetails }
        return ["output_keys": keys.sorted(), "csv_rows": rows,
                "markdown_blocks": [["heading": "Sleep Stage Details", "lines": lines, "ordinal": 0]],
                "bases_frontmatter_blocks": yaml.isEmpty ? [] : [["key": "sleep_stage_details", "lines": yaml, "ordinal": 0]]]
    }

    private static func profileDocuments(
        data: HealthData?,
        customization: FormatCustomization,
        options: Options,
        semanticOutputKeys: [String],
        captureContext: AppleSleepCaptureContext?,
        profile: String,
        metrics: [[String: Any]]
    ) throws -> [String: Any] {
        guard let data else {
            return [
                "semantic_output_keys": [],
                "markdown_body": NSNull(),
                "csv_rows": NSNull(),
                "json_root": NSNull(),
            ]
        }
        let requested = Set(options.formats)
        if let captureContext, captureContext.sleepDayAttribution == .morningEnds {
            // The native document attests the captured values for every output format.
            // Keeping it in the handoff does not select a JSON output artifact.
            let json: Any
            do {
                let bytes = try data.aggregateJSONDataThrowing(customization: customization, captureContext: captureContext,
                    includeWorkoutRecords: !options.composeWorkoutRecordsNatively,
                includeStateOfMindRecords: !options.composeStateOfMindRecordsNatively)
                guard var root = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else {
                    throw AdapterError.invalidPresentation
                }
                if options.api != nil {
                    guard root["summary"] == nil else { throw AdapterError.invalidPresentation }
                    var summary: [String: [String: Any]] = [:]
                    var units: [String: String] = [:]
                    for metric in metrics {
                        guard let path = metric["json_path"] as? [String], path.count == 3, path[0] == "summary",
                              let value = metric["public_value"], let unit = metric["unit"] as? String else {
                            throw AdapterError.invalidPresentation
                        }
                        summary[path[1], default: [:]][path[2]] = value
                        if !unit.isEmpty { units[path[2]] = unit }
                    }
                    root["summary"] = summary
                    root["units"] = units
                }
                json = try orderedJSON(root)
            }
            // Other formats use completed successor projections, never historical native bodies.
            return [
                "semantic_output_keys": semanticOutputKeys.sorted(), "markdown_body": NSNull(),
                "csv_rows": NSNull(), "json_root": json,
            ]
        }
        let markdown: Any
        if requested.contains("markdown") {
            let rendered = try historicalNativeContent(data.toMarkdown(
                includeMetadata: options.includeMetadata,
                groupByCategory: options.groupByCategory,
                customization: customization
            ), format: .markdown, profile: profile)
            let body: String
            if options.includeMetadata, rendered.hasPrefix("---\n") {
                guard let delimiter = rendered.range(of: "\n---\n\n", range: rendered.index(rendered.startIndex, offsetBy: 4)..<rendered.endIndex)
                else { throw AdapterError.invalidPresentation }
                body = String(rendered[delimiter.upperBound...])
            } else {
                body = rendered
            }
            markdown = lineDocument(body)
        } else {
            markdown = NSNull()
        }
        let csvRows: Any
        if requested.contains("csv") {
            let parsed = try parseCSV(historicalNativeContent(data.toCSVThrowing(customization: customization), format: .csv, profile: profile))
            guard parsed.first == ["Date", "Category", "Metric", "Value", "Unit", "Timestamp"]
            else { throw AdapterError.invalidPresentation }
            csvRows = parsed.dropFirst().map { row in
                ["cells": row] as [String: Any]
            }
        } else {
            csvRows = NSNull()
        }
        let jsonRoot: Any
        if requested.contains("json") || options.api != nil {
            let rendered = try historicalNativeContent(data.toJSONThrowing(customization: customization), format: .json, profile: profile)
            jsonRoot = try orderedJSON(JSONSerialization.jsonObject(with: Data(rendered.utf8)))
        } else {
            jsonRoot = NSNull()
        }
        let hasProfileDocument = !(markdown is NSNull && csvRows is NSNull && jsonRoot is NSNull)
        return [
            "semantic_output_keys": hasProfileDocument ? semanticOutputKeys.sorted() : [],
            "markdown_body": markdown,
            "csv_rows": csvRows,
            "json_root": jsonRoot,
        ]
    }

    private static func lineDocument(_ value: String) -> [String: Any] {
        let trailing = value.hasSuffix("\n")
        let body = trailing ? String(value.dropLast()) : value
        return [
            "lines": body.isEmpty ? [] : body.split(separator: "\n", omittingEmptySubsequences: false).map(String.init),
            "trailing_newline": trailing,
        ]
    }

    private static func parseCSV(_ value: String, allowedColumnCounts: Set<Int> = [5, 6]) throws -> [[String]] {
        var rows: [[String]] = []
        var row: [String] = []
        var cell = ""
        var quoted = false
        let characters = Array(value)
        var index = 0
        while index < characters.count {
            let character = characters[index]
            if character == "\"", quoted, index + 1 < characters.count, characters[index + 1] == "\"" {
                cell.append("\"")
                index += 1
            } else if character == "\"" {
                quoted.toggle()
            } else if character == ",", !quoted {
                row.append(cell)
                cell = ""
            } else if character == "\n", !quoted {
                row.append(cell)
                cell = ""
                rows.append(row)
                row = []
            } else if character != "\r" || quoted {
                cell.append(character)
            }
            index += 1
        }
        guard !quoted else { throw AdapterError.invalidPresentation }
        if !cell.isEmpty || !row.isEmpty {
            row.append(cell)
            rows.append(row)
        }
        guard rows.allSatisfy({ allowedColumnCounts.contains($0.count) }) else {
            throw AdapterError.invalidPresentation
        }
        return rows
    }

    private static func orderedJSON(_ value: Any) throws -> [String: Any] {
        if value is NSNull { return ["value_type": "null"] }
        if let value = value as? String {
            return ["value_type": "string", "value": value]
        }
        if let value = value as? NSNumber {
            if CFGetTypeID(value) == CFBooleanGetTypeID() {
                return ["value_type": "boolean", "value": value.boolValue]
            }
            let encoded = try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])
            guard let decimal = String(data: encoded, encoding: .utf8) else {
                throw AdapterError.invalidPresentation
            }
            return ["value_type": "number", "decimal": decimal]
        }
        if let value = value as? [Any] {
            return ["value_type": "array", "items": try value.map { try orderedJSON($0) }]
        }
        if let value = value as? [String: Any] {
            return [
                "value_type": "object",
                "entries": try value.keys.sorted().map { key in
                    ["key": key, "value": try orderedJSON(value[key] as Any)] as [String: Any]
                },
            ]
        }
        throw AdapterError.invalidPresentation
    }

    private static func publicValue(_ value: [String: Any]) throws -> Any {
        guard let type = value["value_type"] as? String else { throw AdapterError.invalidPresentation }
        switch type {
        case "number":
            guard let number = value["number"] as? [String: Any],
                  let representation = number["representation"] as? String
            else { throw AdapterError.invalidPresentation }
            switch representation {
            case "binary64":
                guard let bits = number["bits"] as? String,
                      let raw = UInt64(bits, radix: 16)
                else { throw AdapterError.invalidPresentation }
                let result = Double(bitPattern: raw)
                guard result.isFinite else { throw AdapterError.invalidPresentation }
                return result
            case "signed_integer":
                guard let decimal = number["decimal"] as? String,
                      let result = Int64(decimal)
                else { throw AdapterError.invalidPresentation }
                return NSNumber(value: result)
            case "unsigned_integer":
                guard let decimal = number["decimal"] as? String,
                      let result = UInt64(decimal)
                else { throw AdapterError.invalidPresentation }
                return NSNumber(value: result)
            default: throw AdapterError.invalidPresentation
            }
        case "text":
            guard let text = value["text"] as? String else { throw AdapterError.invalidPresentation }
            return text
        case "boolean":
            guard let boolean = value["boolean"] as? Bool else { throw AdapterError.invalidPresentation }
            return boolean
        case "text_list":
            guard let items = value["items"] as? [String] else { throw AdapterError.invalidPresentation }
            return items
        default: throw AdapterError.invalidPresentation
        }
    }

    /// Native human formatting is independent of attested machine quantities.
    /// The dictionary and numeric CSV/frontmatter continue to use canonical units.
    private static func humanPresentation(
        number: NSNumber, key: String, unit: String, snapshot: ExportDataSnapshot
    ) throws -> [String: String] {
        let value = number.doubleValue
        let converter = snapshot.converter
        let formatted: String
        switch unit {
        case "kg": formatted = converter.formatWeight(value)
        case "km": formatted = converter.formatDistance(value * 1_000)
        case "m" where key == "height_m":
            // The native formatter decomposes feet/inches using Int.
            guard value.isFinite, abs(value) < Double(Int.max) / 100 else {
                throw AdapterError.invalidPresentation
            }
            formatted = converter.formatHeight(value)
        case "m":
            guard value.isFinite, abs(value) < Double(Int.max) / 100 else {
                throw AdapterError.invalidPresentation
            }
            formatted = converter.formatDistance(value)
        case "cm": formatted = converter.formatLength(value / 100)
        case "°C": formatted = converter.formatTemperature(value)
        case "m/s": formatted = converter.formatSpeed(value)
        case "L": formatted = converter.formatVolume(value)
        default:
            return ["display_value": snapshot.frontmatterMetrics[key] ?? number.stringValue, "unit": unit]
        }
        return ["display_value": formatted, "unit": ""]
    }

    private static func displayValue(_ value: Any) -> String {
        if let boolean = value as? Bool { return boolean ? "true" : "false" }
        if let number = value as? NSNumber { return number.stringValue }
        if let text = value as? String { return text }
        if let list = value as? [String] { return list.joined(separator: ", ") }
        return ""
    }

    private static func factCount(_ day: [String: Any]) -> Int {
        var count = ((day["metrics"] as? [Any])?.count ?? 0) + ((day["extensions"] as? [Any])?.count ?? 0)
        if let details = day["native_details"] as? [String: Any] {
            count += (details["csv_rows"] as? [Any])?.count ?? 0
            for key in ["markdown_blocks", "bases_frontmatter_blocks"] {
                for block in details[key] as? [[String: Any]] ?? [] {
                    count += 1 + ((block["lines"] as? [Any])?.count ?? 0)
                }
            }
        }
        return count
    }

    private static func boundedBatches(_ days: [[String: Any]], sessionID: String, version: Int) throws -> [Data] {
        var partitions: [[[String: Any]]] = []
        var current: [[String: Any]] = []
        var totalBytes = 0
        for day in days {
            let facts = factCount(day)
            guard facts <= maxFactsPerBatch else { throw AdapterError.limitExceeded }
            let candidate = current + [day]
            let placeholder = try batchData(days: candidate, sessionID: sessionID, index: partitions.count, final: false, version: version)
            if !current.isEmpty && (placeholder.count > maxBatchBytes || candidate.reduce(0, { $0 + factCount($1) }) > maxFactsPerBatch) {
                partitions.append(current)
                current = [day]
            } else {
                current = candidate
            }
            guard try batchData(days: current, sessionID: sessionID, index: partitions.count, final: false, version: version).count <= maxBatchBytes else {
                throw AdapterError.limitExceeded
            }
        }
        if !current.isEmpty || days.isEmpty { partitions.append(current) }
        var result: [Data] = []
        for (index, partition) in partitions.enumerated() {
            let data = try batchData(days: partition, sessionID: sessionID, index: index, final: index + 1 == partitions.count, version: version)
            totalBytes += data.count
            guard data.count <= maxBatchBytes, totalBytes <= maxSessionBytes else { throw AdapterError.limitExceeded }
            result.append(data)
        }
        return result
    }

    private static func batchData(days: [[String: Any]], sessionID: String, index: Int, final: Bool, version: Int) throws -> Data {
        guard index <= Int(UInt32.max) else { throw AdapterError.limitExceeded }
        return try canonicalJSON([
            "schema": "healthmd.render_input",
            "render_input_version": version,
            "session_id": sessionID,
            "batch_index": index,
            "final_batch": final,
            "days": days,
        ])
    }

    private static func canonicalJSON(_ object: Any) throws -> Data {
        guard JSONSerialization.isValidJSONObject(object) else { throw AdapterError.serializationFailed }
        do { return try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) }
        catch { throw AdapterError.serializationFailed }
    }

    private static func categoryIdentifier(_ value: String) -> String {
        switch value {
        case "Body Measurements": return "body"
        case "Reproductive", "Reproductive Health": return "reproductive_health"
        default:
            return value.lowercased()
                .replacingOccurrences(of: "[^a-z0-9]+", with: "_", options: .regularExpression)
                .trimmingCharacters(in: CharacterSet(charactersIn: "_"))
        }
    }
}
