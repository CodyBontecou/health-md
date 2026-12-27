import Foundation

/// Readable compatibility detail retained alongside daily aggregates.
///
/// These projections are intentionally distinct from canonical HealthKit source
/// records: they use Health.md's established day ownership, clipping, units, and
/// presentation semantics.
nonisolated enum ExportCompatibilityDetail: String, Codable, CaseIterable, Sendable {
    case summary
    case selectedTimeSeries = "selected_time_series"

    var includesSelectedTimeSeries: Bool { self == .selectedTimeSeries }
}

/// Stable, platform-neutral detail groups shared with Android (`ExportDetailGroup` in
/// ExportDetailPolicy.kt) and documented in docs/features/per-group-export-detail.md.
/// Never rename a raw value.
nonisolated enum ExportDetailGroup: String, Codable, CaseIterable, Sendable, Comparable {
    case sleep
    case activity
    case heart
    case vitals
    case nutrition
    case mobility
    case reproductiveHealth = "reproductive_health"
    case mindfulness
    case workouts
    case body

    /// Groups whose compatibility detail Apple exports can select independently. Sleep, heart,
    /// vitals and workouts select their apple-v8 detail arrays. Activity, nutrition, mobility,
    /// reproductive health, mindfulness, body and the vitals temperature/spirometry types are
    /// projected only by the apple-v12 successor (`AppleExportDetailPolicy.selectsAppleV12`).
    static let appleSupported: [ExportDetailGroup] = allCases

    /// Groups an apple-v8 peer already understands as override keys.
    static let appleV8OverrideGroups: Set<ExportDetailGroup> = [.sleep, .heart, .vitals, .workouts]

    /// Groups whose explicit `detailed` override selects the apple-v12 successor because their
    /// `detailSamples` cannot be represented by apple-v8.
    static let appleV12ExpansionGroups: Set<ExportDetailGroup> = [
        .activity, .nutrition, .mobility, .reproductiveHealth, .mindfulness, .body, .vitals,
    ]

    /// Groups whose explicit `detailed` override selects apple-v12. Sleep has no
    /// `detailSamples`; under apple-v12 its `sleepStages` entries carry source attribution
    /// (`sourceUUID`, `source`, `sourceName`) that apple-v8 cannot represent.
    static let appleV12SelectingGroups: Set<ExportDetailGroup> = appleV12ExpansionGroups.union([.sleep])

    /// Choices Apple can honor. HealthKit exposes sleep category intervals, not source sessions,
    /// so Apple never offers `sessions`.
    var appleSupportedChoices: [ExportDetailChoice] { [.summary, .detailed] }

    static func < (lhs: Self, rhs: Self) -> Bool {
        allCases.firstIndex(of: lhs)! < allCases.firstIndex(of: rhs)!
    }
}

/// Per-group detail request. `sessions` is Android-only (Health Connect sleep sessions).
nonisolated enum ExportDetailChoice: String, Codable, CaseIterable, Sendable {
    case summary
    case sessions
    case detailed
}

/// Apple-only canonical source-record archive policy.
nonisolated enum HealthKitSourceArchivePolicy: String, Codable, CaseIterable, Sendable {
    case none
    case canonicalV1 = "canonical_v1"

    var includesCanonicalArchive: Bool { self == .canonicalV1 }
}

/// Orthogonal detail policy for one Apple export operation.
///
/// The durable model deliberately supports archive-only output even though the
/// primary UI presents Summary, Detailed Time-Series, and Lossless presets.
nonisolated struct AppleExportDetailPolicy: Codable, Equatable, Sendable {
    /// Default compatibility detail for every group without an explicit override.
    var compatibilityDetail: ExportCompatibilityDetail
    var healthKitSourceArchive: HealthKitSourceArchivePolicy
    /// Explicit per-group compatibility detail. Empty reproduces the historical uniform policy
    /// exactly. Only `ExportDetailGroup.appleSupported` groups with Apple choices are honored.
    var compatibilityDetailOverrides: [ExportDetailGroup: ExportDetailChoice] = [:]
    /// Nil preserves the historical policy. These IDs request only native source detail.
    var nativeDetailMetricIDs: Set<String>? = nil

    init(
        compatibilityDetail: ExportCompatibilityDetail,
        healthKitSourceArchive: HealthKitSourceArchivePolicy,
        compatibilityDetailOverrides: [ExportDetailGroup: ExportDetailChoice] = [:],
        nativeDetailMetricIDs: Set<String>? = nil
    ) {
        self.compatibilityDetail = compatibilityDetail
        self.healthKitSourceArchive = healthKitSourceArchive
        self.compatibilityDetailOverrides = Self.supportedOverrides(compatibilityDetailOverrides)
        self.nativeDetailMetricIDs = nativeDetailMetricIDs
    }

    enum CodingKeys: String, CodingKey {
        case compatibilityDetail
        case healthKitSourceArchive
        case compatibilityDetailOverrides
        case nativeDetailMetricIDs
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        compatibilityDetail = try container.decode(ExportCompatibilityDetail.self, forKey: .compatibilityDetail)
        healthKitSourceArchive = try container.decode(HealthKitSourceArchivePolicy.self, forKey: .healthKitSourceArchive)
        compatibilityDetailOverrides = try Self.decodeOverrides(
            container.decodeIfPresent([String: String].self, forKey: .compatibilityDetailOverrides)
        )
        nativeDetailMetricIDs = try container.decodeIfPresent(Set<String>.self, forKey: .nativeDetailMetricIDs)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(compatibilityDetail, forKey: .compatibilityDetail)
        try container.encode(healthKitSourceArchive, forKey: .healthKitSourceArchive)
        if !compatibilityDetailOverrides.isEmpty {
            try container.encode(overridesWireValue, forKey: .compatibilityDetailOverrides)
        }
        try container.encodeIfPresent(nativeDetailMetricIDs, forKey: .nativeDetailMetricIDs)
    }

    /// Wire form keyed by group raw value. Unknown or unsupported entries fail decoding so a
    /// durable job never silently loses requested detail.
    var overridesWireValue: [String: String] {
        Dictionary(uniqueKeysWithValues: compatibilityDetailOverrides.map { ($0.key.rawValue, $0.value.rawValue) })
    }

    static func decodeOverrides(_ raw: [String: String]?) throws -> [ExportDetailGroup: ExportDetailChoice] {
        guard let raw else { return [:] }
        var result: [ExportDetailGroup: ExportDetailChoice] = [:]
        for (key, value) in raw {
            guard let group = ExportDetailGroup(rawValue: key),
                  let choice = ExportDetailChoice(rawValue: value),
                  ExportDetailGroup.appleSupported.contains(group),
                  group.appleSupportedChoices.contains(choice) else {
                throw DecodingError.dataCorrupted(.init(
                    codingPath: [CodingKeys.compatibilityDetailOverrides],
                    debugDescription: "Unsupported export detail override."
                ))
            }
            result[group] = choice
        }
        return result
    }

    private static func supportedOverrides(
        _ overrides: [ExportDetailGroup: ExportDetailChoice]
    ) -> [ExportDetailGroup: ExportDetailChoice] {
        overrides.filter { ExportDetailGroup.appleSupported.contains($0.key) && $0.key.appleSupportedChoices.contains($0.value) }
    }

    /// The uniform policy without per-group overrides; presets and legacy bridges use it.
    var basePolicy: AppleExportDetailPolicy {
        AppleExportDetailPolicy(
            compatibilityDetail: compatibilityDetail,
            healthKitSourceArchive: healthKitSourceArchive,
            nativeDetailMetricIDs: nativeDetailMetricIDs
        )
    }

    var hasDetailOverrides: Bool { !compatibilityDetailOverrides.isEmpty }

    /// Applies a preset's default levels while keeping every explicit per-group choice.
    func replacingBase(with preset: AppleExportDetailPolicy) -> AppleExportDetailPolicy {
        AppleExportDetailPolicy(
            compatibilityDetail: preset.compatibilityDetail,
            healthKitSourceArchive: preset.healthKitSourceArchive,
            compatibilityDetailOverrides: compatibilityDetailOverrides,
            nativeDetailMetricIDs: nativeDetailMetricIDs
        )
    }

    /// Sets one group's explicit choice; `nil` returns it to the default.
    func settingCompatibilityDetail(_ choice: ExportDetailChoice?, for group: ExportDetailGroup) -> AppleExportDetailPolicy {
        var overrides = compatibilityDetailOverrides
        overrides[group] = choice
        return AppleExportDetailPolicy(
            compatibilityDetail: compatibilityDetail,
            healthKitSourceArchive: healthKitSourceArchive,
            compatibilityDetailOverrides: overrides,
            nativeDetailMetricIDs: nativeDetailMetricIDs
        )
    }

    /// Resolved compatibility detail for one group.
    func includesSelectedTimeSeries(for group: ExportDetailGroup) -> Bool {
        switch compatibilityDetailOverrides[group] {
        case .detailed?, .sessions?: return true
        case .summary?: return false
        case nil: return compatibilityDetail.includesSelectedTimeSeries
        }
    }

    /// True when an explicit `detailed` override on an expansion group or sleep selects the apple-v12
    /// successor. Uniform presets (Detailed Time-Series, Lossless) never select it, so their
    /// output stays apple-v8 byte-for-byte. Morning ends keeps apple-v11; see
    /// `selectsAppleV12(sleepDayAttribution:)`.
    var selectsAppleV12: Bool {
        compatibilityDetailOverrides.contains { group, choice in
            choice == .detailed && ExportDetailGroup.appleV12SelectingGroups.contains(group)
        }
    }

    /// apple-v12 is a Night begins successor. Under Morning ends the profile stays apple-v11 and
    /// expansion detail is neither captured nor written.
    func selectsAppleV12(sleepDayAttribution: SleepDayAttribution?) -> Bool {
        selectsAppleV12 && sleepDayAttribution != .morningEnds
    }

    /// Whether `group` captures and writes apple-v12 `detailSamples`.
    func includesDetailSamples(for group: ExportDetailGroup, sleepDayAttribution: SleepDayAttribution?) -> Bool {
        ExportDetailGroup.appleV12ExpansionGroups.contains(group)
            && selectsAppleV12(sleepDayAttribution: sleepDayAttribution)
            && includesSelectedTimeSeries(for: group)
    }

    /// Overrides an apple-v8-only per-group peer cannot decode or render.
    var requiresAppleV12PeerSupport: Bool {
        selectsAppleV12
            || compatibilityDetailOverrides.keys.contains { !ExportDetailGroup.appleV8OverrideGroups.contains($0) }
    }

    static let summary = AppleExportDetailPolicy(
        compatibilityDetail: .summary,
        healthKitSourceArchive: .none
    )
    static let detailedTimeSeries = AppleExportDetailPolicy(
        compatibilityDetail: .selectedTimeSeries,
        healthKitSourceArchive: .none
    )
    static let archiveOnly = AppleExportDetailPolicy(
        compatibilityDetail: .summary,
        healthKitSourceArchive: .canonicalV1
    )
    static let lossless = AppleExportDetailPolicy(
        compatibilityDetail: .selectedTimeSeries,
        healthKitSourceArchive: .canonicalV1
    )

    /// True when any group emits compatibility time-series.
    var includesSelectedTimeSeries: Bool {
        compatibilityDetail.includesSelectedTimeSeries
            || compatibilityDetailOverrides.values.contains { $0 != .summary }
    }

    var includesCanonicalArchive: Bool {
        healthKitSourceArchive.includesCanonicalArchive || !(nativeDetailMetricIDs?.isEmpty ?? true)
    }

    var hasAnyDetail: Bool {
        includesSelectedTimeSeries || includesCanonicalArchive
    }

    /// The historical Boolean can represent only uniform Summary and Lossless exactly.
    var isLegacyRepresentable: Bool {
        self == .summary || self == .lossless
    }

    /// Split detail states older peers may understand, provided they lack no override support.
    var isSplitRepresentable: Bool { !hasDetailOverrides }

    /// Safe downgrade projection. Split states become Summary instead of
    /// unexpectedly enabling a very large archive or claiming dropped detail.
    var legacyIncludeGranularData: Bool {
        self == .lossless
    }

    var historyDetailLevelToken: String {
        let base = basePolicy
        if hasDetailOverrides {
            return base.healthKitSourceArchive.includesCanonicalArchive ? "custom_with_archive" : "custom"
        }
        return base.uniformHistoryDetailLevelToken
    }

    private var uniformHistoryDetailLevelToken: String {
        if self == .detailedTimeSeries {
            return "detailed_time_series"
        } else if self == .archiveOnly {
            return "archive_only"
        } else if self == .lossless {
            return "lossless"
        }
        return "summary"
    }
}

/// User-facing presets backed by the orthogonal durable policy.
nonisolated enum AppleExportDetailPreset: String, CaseIterable, Identifiable, Sendable {
    case summary
    case detailedTimeSeries = "detailed_time_series"
    case losslessHealthRecords = "lossless_health_records"
    case archiveOnly = "archive_only"

    var id: String { rawValue }

    var policy: AppleExportDetailPolicy {
        switch self {
        case .summary: .summary
        case .detailedTimeSeries: .detailedTimeSeries
        case .losslessHealthRecords: .lossless
        case .archiveOnly: .archiveOnly
        }
    }

    var localizedTitle: String {
        switch self {
        case .summary:
            String(localized: "Summary", comment: "Export data-detail preset")
        case .detailedTimeSeries:
            String(localized: "Detailed Time-Series", comment: "Export data-detail preset")
        case .losslessHealthRecords:
            String(localized: "Lossless Health Records", comment: "Export data-detail preset")
        case .archiveOnly:
            String(localized: "HealthKit Archive Only", comment: "Advanced export data-detail preset")
        }
    }

    var localizedDescription: String {
        switch self {
        case .summary:
            String(localized: "Daily aggregates such as averages, minimums, and maximums.", comment: "Export data-detail preset description")
        case .detailedTimeSeries:
            String(localized: "Adds selected timestamped samples such as heart rate, HRV, blood oxygen, respiratory rate, and sleep stages without the canonical source archive.", comment: "Export data-detail preset description")
        case .losslessHealthRecords:
            String(localized: "Adds detailed time-series and the canonical HealthKit source archive with identities, provenance, metadata, and relationships. Files may be much larger.", comment: "Export data-detail preset description")
        case .archiveOnly:
            String(localized: "Adds the canonical HealthKit source archive without duplicate compatibility time-series projections.", comment: "Advanced export data-detail preset description")
        }
    }

    /// Guidance shown under archive-bearing presets so users exporting long
    /// ranges choose the lighter preset up front instead of meeting the
    /// large-export memory warning at confirmation time.
    var localizedLongRangeNote: String? {
        switch self {
        case .summary, .detailedTimeSeries:
            nil
        case .losslessHealthRecords, .archiveOnly:
            String(localized: "Exporting months or years? Detailed Time-Series keeps timestamped samples without the source archive and is much faster and lighter for long ranges.", comment: "Data-detail note recommending Detailed Time-Series for long export ranges")
        }
    }

    init(policy fullPolicy: AppleExportDetailPolicy) {
        // Presets describe the default level; per-group overrides are edited separately.
        let policy = fullPolicy.basePolicy
        if policy == .summary {
            self = .summary
        } else if policy == .detailedTimeSeries {
            self = .detailedTimeSeries
        } else if policy == .lossless {
            self = .losslessHealthRecords
        } else if policy == .archiveOnly {
            self = .archiveOnly
        } else {
            // Both dimensions are closed enums, so this is defensive against a
            // future additive combination until the preset UI is extended.
            self = .summary
        }
    }
}

/// Immutable, portable copy of every setting that affects export output.
///
/// iOS sends this snapshot to macOS with a Mac export job. The Mac can then
/// render/write files exactly as iOS would without persisting these choices as
/// Mac-local preferences.
struct ExportSettingsSnapshot: Codable, Equatable {
    var exportFormats: Set<ExportFormat>
    var includeMetadata: Bool
    var groupByCategory: Bool
    var filenameFormat: String
    /// Optional prefix for exported file names. Older payloads decode as empty.
    var filenamePrefix: String = ""
    var folderStructure: String
    /// iPhone-owned export subfolder appended to the Mac-selected destination root.
    /// Nil preserves compatibility with jobs sent by older iPhone versions.
    var healthSubfolder: String?
    var organizeFormatsIntoFolders: Bool
    var archiveExportFiles: Bool
    var includeDataDictionary: Bool
    var summaryOnlyExport: Bool
    var writeMode: WriteMode
    var formatCustomization: FormatCustomizationSnapshot
    var individualTracking: IndividualTrackingSnapshot
    var dailyNoteInjection: DailyNoteInjectionSnapshot
    var compatibilityDetail: ExportCompatibilityDetail
    var healthKitSourceArchivePolicy: HealthKitSourceArchivePolicy
    /// Per-group compatibility detail. Encoded only when non-empty so historical snapshot bytes
    /// and fingerprints stay unchanged; peers that cannot honor it are rejected before transfer.
    var compatibilityDetailOverrides: [ExportDetailGroup: ExportDetailChoice] = [:]

    var detailPolicy: AppleExportDetailPolicy {
        get {
            AppleExportDetailPolicy(
                compatibilityDetail: compatibilityDetail,
                healthKitSourceArchive: healthKitSourceArchivePolicy,
                compatibilityDetailOverrides: compatibilityDetailOverrides,
                nativeDetailMetricIDs: metricSelection.nativeDetailMetricIDs.isEmpty ? nil
                    : metricSelection.nativeDetailMetricIDs.intersection(metricSelection.enabledMetricIDs)
            )
        }
        set {
            compatibilityDetail = newValue.compatibilityDetail
            healthKitSourceArchivePolicy = newValue.healthKitSourceArchive
            compatibilityDetailOverrides = newValue.compatibilityDetailOverrides
        }
    }

    /// Source compatibility for historical callers. New runtime decisions must
    /// use `detailPolicy`; the legacy Boolean represents only Summary/Lossless.
    var includeGranularData: Bool {
        get { detailPolicy.legacyIncludeGranularData }
        set { detailPolicy = newValue ? .lossless : .summary }
    }

    /// New v9 range-summary preference. New snapshots encode only this key.
    var generateRangeSummary: Bool
    /// Decoded operation state, never a new setting or a new wire key. A known v7 pin
    /// keeps the exact historical calendar keys instead of migrating its pending work.
    private(set) var historicalCalendarRollupPeriods: [HealthRollupPeriod]? = nil
    var metricSelection: MetricSelectionSnapshot

    var operationRollupPeriods: [HealthRollupPeriod] {
        guard !dailyNotesOnlyModeEnabled else { return [] }
        return historicalCalendarRollupPeriods ?? (generateRangeSummary ? [.range] : [])
    }

    // Transitional source compatibility for call sites migrating to the single
    // range-summary preference. New durable snapshots never encode these keys.
    var generateWeeklyRollups: Bool {
        get { historicalCalendarRollupPeriods?.contains(.weekly) ?? generateRangeSummary }
        set { generateRangeSummary = newValue }
    }
    var generateMonthlyRollups: Bool {
        get { historicalCalendarRollupPeriods?.contains(.monthly) ?? generateRangeSummary }
        set { if newValue { generateRangeSummary = true } }
    }
    var generateYearlyRollups: Bool {
        get { historicalCalendarRollupPeriods?.contains(.yearly) ?? generateRangeSummary }
        set { if newValue { generateRangeSummary = true } }
    }
    /// Immutable renderer provenance for newly planned Apple output. Missing means the snapshot
    /// predates engine pinning and must retain legacy renderer authority.
    var appleExportEnginePin: AppleExportEnginePin?
    /// Whether authority was resolved when this durable snapshot was created. Nil pin plus true is
    /// explicit legacy; it must not inherit a later rollout default during resume.
    var appleExportEngineAuthorityIsFrozen: Bool
    /// Explicit source calendar used for day ownership, roll-ups, filenames, and clock fields.
    /// Missing preserves the legacy behavior of consulting the process's current time zone.
    var calendarTimeZoneIdentifier: String?
    /// Internal durable capture authority. Missing remains missing on decode;
    /// a pending job cannot acquire today's mutable preference during recovery.
    var sleepCaptureContext: AppleSleepCaptureContext? = nil
    /// Private local job source selection. Never included in wire settings or exports.
    var externalProviderCaptureAuthority: ExternalProviderCaptureAuthority? = nil
    /// Journal stores opt in explicitly. Wire packets, canonical request
    /// fingerprints and portable configuration retain their historical bytes.
    static let durableSleepContextEncoding = CodingUserInfoKey(rawValue: "healthmd.durable_sleep_context")!

    enum CodingKeys: String, CodingKey {
        case exportFormats
        case includeMetadata
        case groupByCategory
        case filenameFormat
        case filenamePrefix
        case folderStructure
        case healthSubfolder
        case organizeFormatsIntoFolders
        case archiveExportFiles
        case includeDataDictionary
        case summaryOnlyExport
        case writeMode
        case formatCustomization
        case individualTracking
        case dailyNoteInjection
        case compatibilityDetail
        case healthKitSourceArchivePolicy
        case compatibilityDetailOverrides
        case includeGranularData
        case generateRangeSummary
        case generateWeeklyRollups
        case generateMonthlyRollups
        case generateYearlyRollups
        case metricSelection
        case appleExportEnginePin
        case appleExportEngineAuthorityIsFrozen
        case calendarTimeZoneIdentifier
        case sleepCaptureContext
        case externalProviderCaptureAuthority
    }

    private enum LegacyCodingKeys: String, CodingKey {
        case archiveMarkdownExports
    }

    var dailyNotesOnlyModeEnabled: Bool {
        dailyNoteInjection.enabled && dailyNoteInjection.dailyNotesOnly
    }

    var hasFileDestinationOutput: Bool {
        dailyNotesOnlyModeEnabled || !exportFormats.isEmpty
    }

    init(
        exportFormats: Set<ExportFormat>,
        includeMetadata: Bool,
        groupByCategory: Bool,
        filenameFormat: String,
        filenamePrefix: String = "",
        folderStructure: String,
        healthSubfolder: String? = nil,
        organizeFormatsIntoFolders: Bool,
        archiveExportFiles: Bool,
        includeDataDictionary: Bool = true,
        summaryOnlyExport: Bool = false,
        writeMode: WriteMode,
        formatCustomization: FormatCustomizationSnapshot,
        individualTracking: IndividualTrackingSnapshot,
        dailyNoteInjection: DailyNoteInjectionSnapshot,
        includeGranularData: Bool,
        compatibilityDetail: ExportCompatibilityDetail? = nil,
        healthKitSourceArchivePolicy: HealthKitSourceArchivePolicy? = nil,
        generateRangeSummary: Bool,
        metricSelection: MetricSelectionSnapshot,
        appleExportEnginePin: AppleExportEnginePin? = nil,
        appleExportEngineAuthorityIsFrozen: Bool = true,
        calendarTimeZoneIdentifier: String? = nil
    ) {
        self.exportFormats = exportFormats
        self.includeMetadata = includeMetadata
        self.groupByCategory = groupByCategory
        self.filenameFormat = filenameFormat
        self.filenamePrefix = filenamePrefix
        self.folderStructure = folderStructure
        self.healthSubfolder = healthSubfolder
        self.organizeFormatsIntoFolders = organizeFormatsIntoFolders
        self.archiveExportFiles = archiveExportFiles
        self.includeDataDictionary = includeDataDictionary
        self.summaryOnlyExport = summaryOnlyExport
        self.writeMode = writeMode
        self.formatCustomization = formatCustomization
        self.individualTracking = individualTracking
        self.dailyNoteInjection = dailyNoteInjection
        let legacyPolicy: AppleExportDetailPolicy = includeGranularData ? .lossless : .summary
        self.compatibilityDetail = compatibilityDetail ?? legacyPolicy.compatibilityDetail
        self.healthKitSourceArchivePolicy = healthKitSourceArchivePolicy
            ?? legacyPolicy.healthKitSourceArchive
        self.generateRangeSummary = generateRangeSummary
        self.metricSelection = metricSelection
        self.appleExportEnginePin = appleExportEnginePin
        self.appleExportEngineAuthorityIsFrozen = appleExportEngineAuthorityIsFrozen
        self.calendarTimeZoneIdentifier = calendarTimeZoneIdentifier
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let legacyContainer = try decoder.container(keyedBy: LegacyCodingKeys.self)
        exportFormats = try container.decode(Set<ExportFormat>.self, forKey: .exportFormats)
        includeMetadata = try container.decode(Bool.self, forKey: .includeMetadata)
        groupByCategory = try container.decode(Bool.self, forKey: .groupByCategory)
        filenameFormat = try container.decode(String.self, forKey: .filenameFormat)
        filenamePrefix = try container.decodeIfPresent(String.self, forKey: .filenamePrefix) ?? ""
        folderStructure = try container.decode(String.self, forKey: .folderStructure)
        healthSubfolder = try container.decodeIfPresent(String.self, forKey: .healthSubfolder)
        organizeFormatsIntoFolders = try container.decodeIfPresent(Bool.self, forKey: .organizeFormatsIntoFolders) ?? false
        archiveExportFiles = try container.decodeIfPresent(Bool.self, forKey: .archiveExportFiles)
            ?? legacyContainer.decodeIfPresent(Bool.self, forKey: .archiveMarkdownExports)
            ?? false
        includeDataDictionary = try container.decodeIfPresent(
            Bool.self,
            forKey: .includeDataDictionary
        ) ?? true
        summaryOnlyExport = try container.decodeIfPresent(Bool.self, forKey: .summaryOnlyExport) ?? false
        writeMode = try container.decode(WriteMode.self, forKey: .writeMode)
        formatCustomization = try container.decode(FormatCustomizationSnapshot.self, forKey: .formatCustomization)
        individualTracking = try container.decode(IndividualTrackingSnapshot.self, forKey: .individualTracking)
        dailyNoteInjection = try container.decode(DailyNoteInjectionSnapshot.self, forKey: .dailyNoteInjection)
        // The historical Boolean coupled compatibility time-series with the
        // canonical archive. Exact fields win when present; old durable work maps
        // true to both and false/missing to neither without consulting live defaults.
        let legacyIncludeGranularData = try container.decodeIfPresent(
            Bool.self,
            forKey: .includeGranularData
        ) ?? false
        let legacyPolicy: AppleExportDetailPolicy = legacyIncludeGranularData ? .lossless : .summary
        compatibilityDetail = try container.decodeIfPresent(
            ExportCompatibilityDetail.self,
            forKey: .compatibilityDetail
        ) ?? legacyPolicy.compatibilityDetail
        healthKitSourceArchivePolicy = try container.decodeIfPresent(
            HealthKitSourceArchivePolicy.self,
            forKey: .healthKitSourceArchivePolicy
        ) ?? legacyPolicy.healthKitSourceArchive
        compatibilityDetailOverrides = try AppleExportDetailPolicy.decodeOverrides(
            container.decodeIfPresent([String: String].self, forKey: .compatibilityDetailOverrides)
        )
        if let rangeSummary = try container.decodeIfPresent(Bool.self, forKey: .generateRangeSummary) {
            generateRangeSummary = rangeSummary
        } else {
            let legacyWeekly = try container.decodeIfPresent(Bool.self, forKey: .generateWeeklyRollups) ?? false
            let legacyMonthly = try container.decodeIfPresent(Bool.self, forKey: .generateMonthlyRollups) ?? false
            let legacyYearly = try container.decodeIfPresent(Bool.self, forKey: .generateYearlyRollups) ?? false
            generateRangeSummary = legacyWeekly || legacyMonthly || legacyYearly
        }
        metricSelection = try container.decode(MetricSelectionSnapshot.self, forKey: .metricSelection)
        // Decoding is data-only. In particular, it never resolves the current engine flag or calls
        // the packaged Rust core. Missing fields are explicitly legacy.
        appleExportEnginePin = try container.decodeIfPresent(
            AppleExportEnginePin.self,
            forKey: .appleExportEnginePin
        )
        if appleExportEnginePin?.profile == "apple_health_data_v7",
           appleExportEnginePin?.registrySHA256 == AppleExportEnginePin.historicalRegistrySHA256,
           !container.contains(.generateRangeSummary),
           [CodingKeys.generateWeeklyRollups, .generateMonthlyRollups, .generateYearlyRollups]
            .contains(where: container.contains) {
            historicalCalendarRollupPeriods = try [
                (CodingKeys.generateWeeklyRollups, HealthRollupPeriod.weekly),
                (.generateMonthlyRollups, .monthly),
                (.generateYearlyRollups, .yearly)
            ].compactMap { key, period in
                try container.decodeIfPresent(Bool.self, forKey: key) == true ? period : nil
            }
            generateRangeSummary = false
        }
        // Snapshots from builds before this marker are already durable work. Missing pin always
        // meant legacy, so decode the absent marker as frozen rather than consulting current flags.
        appleExportEngineAuthorityIsFrozen = try container.decodeIfPresent(
            Bool.self,
            forKey: .appleExportEngineAuthorityIsFrozen
        ) ?? true
        calendarTimeZoneIdentifier = try container.decodeIfPresent(
            String.self,
            forKey: .calendarTimeZoneIdentifier
        )
        sleepCaptureContext = try container.decodeIfPresent(AppleSleepCaptureContext.self, forKey: .sleepCaptureContext)
        if decoder.userInfo[Self.durableSleepContextEncoding] as? Bool == true {
            externalProviderCaptureAuthority = try container.decodeIfPresent(ExternalProviderCaptureAuthority.self,
                forKey: .externalProviderCaptureAuthority)
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(exportFormats, forKey: .exportFormats)
        try container.encode(includeMetadata, forKey: .includeMetadata)
        try container.encode(groupByCategory, forKey: .groupByCategory)
        try container.encode(filenameFormat, forKey: .filenameFormat)
        // Missing is the canonical no-prefix representation. A Mac built before this
        // field drops the key when it re-encodes the manifest to check the request
        // fingerprint, so always writing it made every Connected Mac job fail there.
        if !filenamePrefix.isEmpty {
            try container.encode(filenamePrefix, forKey: .filenamePrefix)
        }
        try container.encode(folderStructure, forKey: .folderStructure)
        try container.encodeIfPresent(healthSubfolder, forKey: .healthSubfolder)
        try container.encode(organizeFormatsIntoFolders, forKey: .organizeFormatsIntoFolders)
        try container.encode(archiveExportFiles, forKey: .archiveExportFiles)
        // Missing is the canonical legacy/default-on representation. Preserving it keeps
        // durable corpus fingerprints stable across upgrades and mixed-version peers.
        if !includeDataDictionary {
            try container.encode(false, forKey: .includeDataDictionary)
        }
        try container.encode(summaryOnlyExport, forKey: .summaryOnlyExport)
        try container.encode(writeMode, forKey: .writeMode)
        try container.encode(formatCustomization, forKey: .formatCustomization)
        try container.encode(individualTracking, forKey: .individualTracking)
        try container.encode(dailyNoteInjection, forKey: .dailyNoteInjection)
        try container.encode(compatibilityDetail, forKey: .compatibilityDetail)
        try container.encode(healthKitSourceArchivePolicy, forKey: .healthKitSourceArchivePolicy)
        if !compatibilityDetailOverrides.isEmpty {
            try container.encode(detailPolicy.overridesWireValue, forKey: .compatibilityDetailOverrides)
        }
        // Keep a safe bridge for old decoders. Connected peers reject split
        // policies before transfer, so this field is never used to approximate
        // a split state on an old Mac.
        try container.encode(
            detailPolicy.legacyIncludeGranularData,
            forKey: .includeGranularData
        )
        if let periods = historicalCalendarRollupPeriods {
            try container.encode(periods.contains(.weekly), forKey: .generateWeeklyRollups)
            try container.encode(periods.contains(.monthly), forKey: .generateMonthlyRollups)
            try container.encode(periods.contains(.yearly), forKey: .generateYearlyRollups)
        } else {
            try container.encode(generateRangeSummary, forKey: .generateRangeSummary)
        }
        try container.encode(metricSelection, forKey: .metricSelection)
        try container.encodeIfPresent(appleExportEnginePin, forKey: .appleExportEnginePin)
        try container.encode(
            appleExportEngineAuthorityIsFrozen,
            forKey: .appleExportEngineAuthorityIsFrozen
        )
        try container.encodeIfPresent(
            calendarTimeZoneIdentifier,
            forKey: .calendarTimeZoneIdentifier
        )
        if encoder.userInfo[Self.durableSleepContextEncoding] as? Bool == true {
            try container.encodeIfPresent(sleepCaptureContext, forKey: .sleepCaptureContext)
            try container.encodeIfPresent(externalProviderCaptureAuthority, forKey: .externalProviderCaptureAuthority)
        }
    }

    static func from(
        _ settings: AdvancedExportSettings,
        healthSubfolder: String? = nil,
        appleExportEnginePin: AppleExportEnginePin? = nil,
        appleExportEngineAuthorityIsFrozen: Bool = true,
        calendarTimeZoneIdentifier: String? = nil
    ) -> ExportSettingsSnapshot {
        var snapshot = ExportSettingsSnapshot(
            exportFormats: settings.exportFormats,
            includeMetadata: settings.includeMetadata,
            groupByCategory: settings.groupByCategory,
            filenameFormat: settings.filenameFormat,
            filenamePrefix: settings.filenamePrefix,
            folderStructure: settings.folderStructure,
            healthSubfolder: healthSubfolder,
            organizeFormatsIntoFolders: settings.organizeFormatsIntoFolders,
            archiveExportFiles: settings.archiveExportFiles,
            includeDataDictionary: settings.includeDataDictionary,
            summaryOnlyExport: settings.summaryOnlyExport,
            writeMode: settings.writeMode,
            formatCustomization: .from(settings.formatCustomization),
            individualTracking: .from(settings.individualTracking),
            dailyNoteInjection: .from(settings.dailyNoteInjection),
            includeGranularData: settings.detailPolicy.legacyIncludeGranularData,
            compatibilityDetail: settings.compatibilityDetail,
            healthKitSourceArchivePolicy: settings.healthKitSourceArchivePolicy,
            generateRangeSummary: settings.generateRangeSummary,
            metricSelection: .from(settings.metricSelection),
            appleExportEnginePin: appleExportEnginePin ?? settings.executionAppleExportEnginePin,
            appleExportEngineAuthorityIsFrozen: appleExportEngineAuthorityIsFrozen
                || settings.executionAppleExportEngineAuthorityIsFrozen,
            calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
                ?? settings.exportTimeZoneOverride?.identifier
        )
        snapshot.compatibilityDetailOverrides = settings.detailPolicy.compatibilityDetailOverrides
        snapshot.sleepCaptureContext = settings.executionSleepCaptureContext
            ?? (settings.executionSleepCaptureContextIsFrozen ? nil : AppleSleepCaptureContext.pinned.wrappedValue)
        snapshot.externalProviderCaptureAuthority = settings.executionExternalProviderCaptureAuthority
        return snapshot
    }

    /// Check saved capture and renderer authority as one value without opening a
    /// production gate or borrowing today's settings. Capture-only pending requests
    /// may provide their own separately persisted context.
    func validatedSleepCaptureContext(captureContext: AppleSleepCaptureContext? = nil) throws -> AppleSleepCaptureContext {
        guard let context = captureContext ?? sleepCaptureContext else {
            throw AppleSleepCaptureContext.AvailabilityError.missingDurableAttribution
        }
        if let captureContext, let sleepCaptureContext, captureContext != sleepCaptureContext {
            throw AppleSleepCaptureContext.AvailabilityError.incompatibleDurableAuthority
        }
        try context.validatePersistedOperationAuthority(enginePin: appleExportEnginePin,
            calendarTimeZoneIdentifier: calendarTimeZoneIdentifier,
            engineAuthorityIsFrozen: appleExportEngineAuthorityIsFrozen)
        return context
    }

    func recoveredSleepCaptureContext(captureContext: AppleSleepCaptureContext? = nil) throws -> AppleSleepCaptureContext {
        // Preserve the production-gated error for capture-only historical draft jobs.
        if (captureContext ?? sleepCaptureContext)?.sleepDayAttribution == .morningEnds, appleExportEnginePin == nil {
            _ = try AppleSleepCaptureContext.recovered(captureContext ?? sleepCaptureContext)
        }
        let context = try validatedSleepCaptureContext(captureContext: captureContext)
        try context.requireShippedProfile()
        return context
    }

    /// Freezes the nondeterministic Apple operation inputs only while planning new work. Persisted
    /// snapshots must be copied directly and must never call this factory during resume.
    /// Preview daily files separately from the operation's range outputs, retaining
    /// its captured profile, registry and clock. The original snapshot remains intact.
    func forDailyArtifactPreview() -> Self {
        guard sleepCaptureContext?.sleepDayAttribution == .morningEnds else { return self }
        var daily = self
        daily.generateRangeSummary = false
        daily.historicalCalendarRollupPeriods = nil
        return daily
    }

    static func forNewAppleOperation(
        _ settings: AdvancedExportSettings,
        healthSubfolder: String? = nil,
        calendarTimeZone: TimeZone? = nil,
        surface: AppleExportOperationSurface = .legacyOnly,
        hasNativeOnlyCompanionAction: Bool = false,
        policyResolver: AppleExportEnginePolicyResolver = AppleExportEnginePolicyResolver(),
        coreExecutor: any AppleLooseDailyCoreExecuting = SystemAppleLooseDailyCoreExecutor()
    ) async -> ExportSettingsSnapshot {
        if settings.executionSleepCaptureContextIsFrozen, settings.executionSleepCaptureContext == nil {
            // A frozen missing context cannot borrow a parent operation's clock,
            // attribution or new renderer authority. Preserve the stored settings.
            return from(settings, healthSubfolder: healthSubfolder,
                appleExportEngineAuthorityIsFrozen: true)
        }
        let resolvedTimeZone = settings.executionSleepCaptureContext?.timeZone
            ?? AppleSleepCaptureContext.pinned.wrappedValue?.timeZone
            ?? calendarTimeZone ?? settings.exportTimeZoneOverride ?? .current
        let identifier = resolvedTimeZone.identifier
        var snapshot = from(
            settings,
            healthSubfolder: healthSubfolder,
            appleExportEngineAuthorityIsFrozen: true,
            calendarTimeZoneIdentifier: identifier
        )

        if snapshot.sleepCaptureContext == nil, !settings.executionSleepCaptureContextIsFrozen {
            snapshot.sleepCaptureContext = AppleSleepCaptureContext.resolve(
                timeZone: resolvedTimeZone, attribution: HealthKitManager.shared.sleepDayAttribution
            )
        }

        // This factory is only for new work, but preserve an injected execution pin defensively so
        // an accidental call during resume can never replace persisted authority with today's flag.
        if snapshot.appleExportEnginePin != nil {
            return snapshot
        }
        if snapshot.sleepCaptureContext?.sleepDayAttribution == .morningEnds {
            // Wake-date semantics have one renderer authority: explicit Apple-v11
            // Rust. Apple-v8 rollout flags cannot select or retag this profile.
            // Durable frozen nil authority and old draft markers retain their identity.
            guard !(settings.executionAppleExportEngineAuthorityIsFrozen
                        && settings.executionSleepCaptureContextIsFrozen),
                  !hasNativeOnlyCompanionAction,
                  (surface == .apiEndpoint ? APIEndpointExportRunner.supportsNewEnginePin(settingsSnapshot: snapshot)
                    : AppleLooseDailyExportPlanner.supportsNewWakeDateSettings(
                        settingsSnapshot: snapshot, surface: surface)) else { return snapshot }
            snapshot.appleExportEnginePin = await policyResolver.pinForNewWakeDateOperation(
                calendarTimeZoneIdentifier: identifier,
                expectedRegistryVersion: surface != .apiEndpoint && snapshot.generateRangeSummary ? AppleExportEnginePin.wakeDateRangeRegistryVersion
                    : AppleExportEnginePin.wakeDateDailyRegistryVersion,
                coreExecutor: coreExecutor)
            return snapshot
        }
        guard !hasNativeOnlyCompanionAction,
              supportsNewEnginePin(snapshot: snapshot, surface: surface) else {
            snapshot.appleExportEnginePin = nil
            return snapshot
        }

        let requestedMode = policyResolver.requestedAppleModeForNewOperation()
        if ApplePureRustAuthorityAdmission.applies(to: surface),
           requestedMode == .rust,
           !ApplePureRustAuthorityAdmission.supports(
               settings: snapshot,
               surface: surface
           ) {
            // Pure Rust authority is narrower than shadow coverage. Unsupported new Rust requests
            // resolve wholly to explicit legacy before the packaged core or native renderer opens.
            snapshot.appleExportEnginePin = nil
            return snapshot
        }

        snapshot.appleExportEnginePin = await policyResolver.pinForNewOperation(
            calendarTimeZoneIdentifier: identifier,
            requestedMode: requestedMode,
            coreExecutor: coreExecutor
        )
        return snapshot
    }

    private static func supportsNewEnginePin(
        snapshot: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) -> Bool {
        switch surface {
        case .localVaultWithoutSideEffects,
             .localVaultRangeWithoutSideEffects,
             .localVaultRangeWithProviderSidecars,
             .connectedReceivedRangeWithProviderSidecars,
             .directGeneratedFilesWithProviderSidecars,
             .directGeneratedFilesWithoutSideEffects,
             .connectedReceivedFilesWithoutSideEffects,
             .connectedReceivedRangeWithoutSideEffects,
             .preview:
            return AppleLooseDailyExportPlanner.supports(
                settingsSnapshot: snapshot,
                surface: surface
            )
        case .apiEndpoint:
            return APIEndpointExportRunner.supportsNewEnginePin(settingsSnapshot: snapshot)
        case .legacyOnly:
            return false
        }
    }

    /// Builds a temporary `AdvancedExportSettings` object backed by isolated
    /// UserDefaults so applying a received iOS snapshot never mutates the Mac's
    /// persisted export preferences.
    func makeAdvancedExportSettings(
        userDefaults: UserDefaults = ExportSettingsSnapshot.makeTemporaryUserDefaults(),
        forNewConfiguration: Bool = false
    ) -> AdvancedExportSettings {
        let settings = AdvancedExportSettings(snapshot: self, userDefaults: userDefaults)
        if forNewConfiguration {
            settings.executionSleepCaptureContext = nil
            settings.executionSleepCaptureContextIsFrozen = false
            settings.executionExternalProviderCaptureAuthority = nil
            settings.executionExternalProviderCaptureAuthorityIsFrozen = false
        }
        applyCalendarTimeZone(to: settings, includeSleepContext: !forNewConfiguration)
        return settings
    }

    func apply(to settings: AdvancedExportSettings) {
        settings.historicalCalendarRollupPeriods = historicalCalendarRollupPeriods
        settings.exportFormats = exportFormats
        settings.includeMetadata = includeMetadata
        settings.groupByCategory = groupByCategory
        settings.filenameFormat = filenameFormat
        settings.filenamePrefix = AdvancedExportSettings.sanitizedFilenamePrefix(filenamePrefix)
        settings.folderStructure = folderStructure
        settings.organizeFormatsIntoFolders = organizeFormatsIntoFolders
        settings.archiveExportFiles = archiveExportFiles
        settings.includeDataDictionary = includeDataDictionary
        settings.summaryOnlyExport = summaryOnlyExport
        settings.writeMode = writeMode
        formatCustomization.apply(to: settings.formatCustomization)
        individualTracking.apply(to: settings.individualTracking)
        dailyNoteInjection.apply(to: settings.dailyNoteInjection)
        settings.detailPolicy = detailPolicy
        settings.generateRangeSummary = generateRangeSummary
        metricSelection.apply(to: settings.metricSelection)
        settings.executionAppleExportEnginePin = appleExportEnginePin
        settings.executionAppleExportEngineAuthorityIsFrozen = appleExportEngineAuthorityIsFrozen
        applyCalendarTimeZone(to: settings)
    }

    private func applyCalendarTimeZone(to settings: AdvancedExportSettings, includeSleepContext: Bool = false) {
        if includeSleepContext, let sleepCaptureContext {
            settings.exportTimeZoneOverride = sleepCaptureContext.timeZone
            return
        }
        if let calendarTimeZoneIdentifier,
           AppleExportEnginePin.isIANAIdentifier(calendarTimeZoneIdentifier),
           let timeZone = TimeZone(identifier: calendarTimeZoneIdentifier) {
            settings.exportTimeZoneOverride = timeZone
        }
    }

    static func makeTemporaryUserDefaults() -> UserDefaults {
        let suiteName = "ExportSettingsSnapshot.\(UUID().uuidString)"
        guard let defaults = UserDefaults(suiteName: suiteName) else {
            fatalError("Unable to create isolated UserDefaults for ExportSettingsSnapshot")
        }
        defaults.removePersistentDomain(forName: suiteName)
        return defaults
    }
}

extension ExportSettingsSnapshot {
    /// Source-compatible initializer for call sites that still construct the
    /// historical shape. Any enabled legacy period opts into the range summary.
    init(
        exportFormats: Set<ExportFormat>,
        includeMetadata: Bool,
        groupByCategory: Bool,
        filenameFormat: String,
        folderStructure: String,
        healthSubfolder: String? = nil,
        organizeFormatsIntoFolders: Bool,
        archiveExportFiles: Bool,
        includeDataDictionary: Bool = true,
        summaryOnlyExport: Bool = false,
        writeMode: WriteMode,
        formatCustomization: FormatCustomizationSnapshot,
        individualTracking: IndividualTrackingSnapshot,
        dailyNoteInjection: DailyNoteInjectionSnapshot,
        includeGranularData: Bool,
        generateWeeklyRollups: Bool,
        generateMonthlyRollups: Bool,
        generateYearlyRollups: Bool,
        metricSelection: MetricSelectionSnapshot,
        appleExportEnginePin: AppleExportEnginePin? = nil,
        appleExportEngineAuthorityIsFrozen: Bool = true,
        calendarTimeZoneIdentifier: String? = nil
    ) {
        self.init(
            exportFormats: exportFormats,
            includeMetadata: includeMetadata,
            groupByCategory: groupByCategory,
            filenameFormat: filenameFormat,
            folderStructure: folderStructure,
            healthSubfolder: healthSubfolder,
            organizeFormatsIntoFolders: organizeFormatsIntoFolders,
            archiveExportFiles: archiveExportFiles,
            includeDataDictionary: includeDataDictionary,
            summaryOnlyExport: summaryOnlyExport,
            writeMode: writeMode,
            formatCustomization: formatCustomization,
            individualTracking: individualTracking,
            dailyNoteInjection: dailyNoteInjection,
            includeGranularData: includeGranularData,
            generateRangeSummary: generateWeeklyRollups
                || generateMonthlyRollups || generateYearlyRollups,
            metricSelection: metricSelection,
            appleExportEnginePin: appleExportEnginePin,
            appleExportEngineAuthorityIsFrozen: appleExportEngineAuthorityIsFrozen,
            calendarTimeZoneIdentifier: calendarTimeZoneIdentifier
        )
    }
}

// MARK: - Format Customization Snapshot

/// Audited subset where Rust can plan exact Apple v8 bytes without asking a native renderer for
/// expected content. Shadow remains broader because native output stays authoritative there.
nonisolated enum ApplePureRustAuthorityAdmission {
    static func applies(to surface: AppleExportOperationSurface) -> Bool {
        switch surface {
        case .localVaultWithoutSideEffects,
             .localVaultRangeWithoutSideEffects,
             .localVaultRangeWithProviderSidecars,
             .connectedReceivedRangeWithProviderSidecars,
             .directGeneratedFilesWithProviderSidecars,
             .directGeneratedFilesWithoutSideEffects,
             .connectedReceivedFilesWithoutSideEffects,
             .connectedReceivedRangeWithoutSideEffects,
             .apiEndpoint,
             .preview:
            true
        case .legacyOnly:
            false
        }
    }

    static func supports(
        settings: ExportSettingsSnapshot,
        surface: AppleExportOperationSurface
    ) -> Bool {
        let isRangeSummaryOnly = settings.summaryOnlyExport && settings.generateRangeSummary
        let isRangeLimitDailyFallback = settings.summaryOnlyExport && !settings.generateRangeSummary
        guard isRangeSummaryOnly || isRangeLimitDailyFallback else { return false }
        switch surface {
        case .localVaultRangeWithoutSideEffects,
             .directGeneratedFilesWithoutSideEffects,
             .connectedReceivedRangeWithoutSideEffects:
            return true
        case .legacyOnly,
             .localVaultRangeWithProviderSidecars,
             .connectedReceivedRangeWithProviderSidecars,
             .directGeneratedFilesWithProviderSidecars,
             .localVaultWithoutSideEffects,
             .connectedReceivedFilesWithoutSideEffects,
             .apiEndpoint,
             .preview:
            return false
        }
    }
}

struct FormatCustomizationSnapshot: Codable, Equatable {
    var dateFormat: DateFormatPreference
    /// Nil when unused, so snapshots saved before custom patterns existed decode
    /// and re-encode unchanged.
    var customDatePattern: String? = nil
    var timeFormat: TimeFormatPreference
    var unitPreference: UnitPreference
    var frontmatterConfig: FrontmatterConfigurationSnapshot
    var markdownTemplate: MarkdownTemplateConfig

    static func from(_ customization: FormatCustomization) -> FormatCustomizationSnapshot {
        FormatCustomizationSnapshot(
            dateFormat: customization.dateFormat,
            customDatePattern: customization.customDatePattern.isEmpty ? nil : customization.customDatePattern,
            timeFormat: customization.timeFormat,
            unitPreference: customization.unitPreference,
            frontmatterConfig: .from(customization.frontmatterConfig),
            markdownTemplate: customization.markdownTemplate
        )
    }

    func apply(to customization: FormatCustomization) {
        customization.dateFormat = dateFormat
        customization.customDatePattern = customDatePattern ?? ""
        customization.timeFormat = timeFormat
        customization.unitPreference = unitPreference
        frontmatterConfig.apply(to: customization.frontmatterConfig)
        customization.markdownTemplate = markdownTemplate
    }
}

struct FrontmatterConfigurationSnapshot: Codable, Equatable {
    var fields: [CustomFrontmatterField]
    var customFields: [String: String]
    var placeholderFields: [String]
    var includeDate: Bool
    var includeType: Bool
    var customDateKey: String
    var customTypeKey: String
    var customTypeValue: String
    var keyStyle: FrontmatterKeyStyle

    static func from(_ config: FrontmatterConfiguration) -> FrontmatterConfigurationSnapshot {
        FrontmatterConfigurationSnapshot(
            fields: config.fields,
            customFields: config.customFields,
            placeholderFields: config.placeholderFields,
            includeDate: config.includeDate,
            includeType: config.includeType,
            customDateKey: config.customDateKey,
            customTypeKey: config.customTypeKey,
            customTypeValue: config.customTypeValue,
            keyStyle: config.keyStyle
        )
    }

    func apply(to config: FrontmatterConfiguration) {
        config.fields = fields
        config.customFields = customFields
        config.placeholderFields = placeholderFields
        config.includeDate = includeDate
        config.includeType = includeType
        config.customDateKey = customDateKey
        config.customTypeKey = customTypeKey
        config.customTypeValue = customTypeValue
        config.keyStyle = keyStyle
    }

    /// The same key-conflict check Format → Custom and the export preflight run (#465).
    func keyConflicts(exportedMetricIDs: Set<String>?) -> [FrontmatterKeyConflict] {
        let config = FrontmatterConfiguration()
        apply(to: config)
        return config.keyConflicts(exportedMetricIDs: exportedMetricIDs)
    }
}

// MARK: - Individual Tracking Snapshot

struct IndividualTrackingSnapshot: Codable, Equatable {
    var globalEnabled: Bool
    var metricConfigs: [String: MetricTrackingConfig]
    var entriesFolder: String
    var useCategoryFolders: Bool
    var filenameTemplate: String

    static func from(_ settings: IndividualTrackingSettings) -> IndividualTrackingSnapshot {
        IndividualTrackingSnapshot(
            globalEnabled: settings.globalEnabled,
            metricConfigs: settings.metricConfigs,
            entriesFolder: settings.entriesFolder,
            useCategoryFolders: settings.useCategoryFolders,
            filenameTemplate: settings.filenameTemplate
        )
    }

    func apply(to settings: IndividualTrackingSettings) {
        settings.globalEnabled = globalEnabled
        settings.metricConfigs = metricConfigs
        settings.entriesFolder = entriesFolder
        settings.useCategoryFolders = useCategoryFolders
        settings.filenameTemplate = filenameTemplate
    }
}

// MARK: - Daily Note Injection Snapshot

nonisolated struct DailyNoteInjectionSnapshot: Codable, Equatable, Sendable {
    var enabled: Bool
    var folderPath: String
    var filenamePattern: String
    var createIfMissing: Bool
    var injectMarkdownSections: Bool
    var dailyNotesOnly: Bool

    enum CodingKeys: String, CodingKey {
        case enabled, folderPath, filenamePattern, createIfMissing, injectMarkdownSections, dailyNotesOnly
    }

    init(
        enabled: Bool,
        folderPath: String,
        filenamePattern: String,
        createIfMissing: Bool,
        injectMarkdownSections: Bool,
        dailyNotesOnly: Bool = false
    ) {
        self.enabled = enabled
        self.folderPath = folderPath
        self.filenamePattern = filenamePattern
        self.createIfMissing = createIfMissing
        self.injectMarkdownSections = injectMarkdownSections
        self.dailyNotesOnly = dailyNotesOnly
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
        folderPath = try container.decodeIfPresent(String.self, forKey: .folderPath) ?? "Daily"
        filenamePattern = try container.decodeIfPresent(String.self, forKey: .filenamePattern) ?? "{date}"
        createIfMissing = try container.decodeIfPresent(Bool.self, forKey: .createIfMissing) ?? false
        injectMarkdownSections = try container.decodeIfPresent(Bool.self, forKey: .injectMarkdownSections) ?? false
        dailyNotesOnly = try container.decodeIfPresent(Bool.self, forKey: .dailyNotesOnly) ?? false
    }

    @MainActor static func from(_ settings: DailyNoteInjectionSettings) -> DailyNoteInjectionSnapshot {
        DailyNoteInjectionSnapshot(
            enabled: settings.enabled,
            folderPath: settings.folderPath,
            filenamePattern: settings.filenamePattern,
            createIfMissing: settings.createIfMissing,
            injectMarkdownSections: settings.injectMarkdownSections,
            dailyNotesOnly: settings.dailyNotesOnly
        )
    }

    @MainActor func apply(to settings: DailyNoteInjectionSettings) {
        settings.enabled = enabled
        settings.folderPath = folderPath
        settings.filenamePattern = filenamePattern
        settings.createIfMissing = createIfMissing
        settings.injectMarkdownSections = injectMarkdownSections
        settings.dailyNotesOnly = dailyNotesOnly
    }
}

// MARK: - Metric Selection Snapshot

struct MetricSelectionSnapshot: Codable, Equatable {
    var enabledMetricIDs: Set<String>
    var enabledCategoryIDs: Set<String>
    var nativeDetailMetricIDs: Set<String> = []

    enum CodingKeys: String, CodingKey { case enabledMetricIDs, enabledCategoryIDs, nativeDetailMetricIDs }

    init(enabledMetricIDs: Set<String>, enabledCategoryIDs: Set<String>, nativeDetailMetricIDs: Set<String> = []) {
        self.enabledMetricIDs = enabledMetricIDs
        self.enabledCategoryIDs = enabledCategoryIDs
        self.nativeDetailMetricIDs = nativeDetailMetricIDs
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        enabledMetricIDs = try values.decode(Set<String>.self, forKey: .enabledMetricIDs)
        enabledCategoryIDs = try values.decode(Set<String>.self, forKey: .enabledCategoryIDs)
        nativeDetailMetricIDs = try values.decodeIfPresent(Set<String>.self, forKey: .nativeDetailMetricIDs) ?? []
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(enabledMetricIDs, forKey: .enabledMetricIDs)
        try values.encode(enabledCategoryIDs, forKey: .enabledCategoryIDs)
        if !nativeDetailMetricIDs.isEmpty {
            try values.encode(nativeDetailMetricIDs, forKey: .nativeDetailMetricIDs)
        }
    }

    static func from(_ selection: MetricSelectionState) -> MetricSelectionSnapshot {
        MetricSelectionSnapshot(
            enabledMetricIDs: selection.enabledMetrics,
            enabledCategoryIDs: selection.enabledCategories,
            nativeDetailMetricIDs: selection.nativeDetailMetricIDs
        )
    }

    func apply(to selection: MetricSelectionState) {
        selection.enabledMetrics = enabledMetricIDs
        selection.enabledCategories = enabledCategoryIDs
        selection.nativeDetailMetricIDs = nativeDetailMetricIDs
    }
}

// MARK: - Metric selection and frontmatter fields

extension ExportSettingsSnapshot {
    /// Replaces the metric selection. A metric turned on also turns on its frontmatter fields:
    /// a note writes a field only when its metric is selected *and* the field is on in
    /// Format → Custom, so a field switched off there earlier silently dropped a metric the
    /// user had just picked. Fields of metrics that stay on, or are turned off, are unchanged,
    /// so Metrics → a metric's fields still trims them (for example Workouts' 17, #546).
    mutating func setMetricSelection(_ selection: MetricSelectionSnapshot) {
        let newlyEnabled = selection.enabledMetricIDs.subtracting(metricSelection.enabledMetricIDs)
        metricSelection = selection
        enableFrontmatterFields(forMetrics: newlyEnabled)
    }

    /// Turns on every Format → Custom field of the given metrics, structured blocks included.
    mutating func enableFrontmatterFields<Metrics: Sequence>(forMetrics metricIDs: Metrics)
        where Metrics.Element == String {
        let keys = Set(metricIDs.flatMap { HealthMetricExportMapping.ownedFrontmatterFieldKeys(for: $0) })
        guard !keys.isEmpty else { return }
        for index in formatCustomization.frontmatterConfig.fields.indices
            where keys.contains(formatCustomization.frontmatterConfig.fields[index].originalKey) {
            formatCustomization.frontmatterConfig.fields[index].isEnabled = true
        }
    }

    /// Switches the metrics' Format → Custom fields off, so they stay in the note as text only.
    mutating func disableFrontmatterFields<Metrics: Sequence>(forMetrics metricIDs: Metrics)
        where Metrics.Element == String {
        let keys = Set(metricIDs.flatMap { HealthMetricExportMapping.ownedFrontmatterFieldKeys(for: $0) })
        guard !keys.isEmpty else { return }
        let config = formatCustomization.frontmatterConfig
        for index in config.fields.indices where keys.contains(config.fields[index].originalKey) {
            formatCustomization.frontmatterConfig.fields[index].isEnabled = false
        }
        // A key with no entry counts as on (export, counts and conflict checks), so switching it
        // off needs an entry of its own; it takes the key style a migrated field would.
        let listed = Set(config.fields.map(\.originalKey))
        for key in keys.subtracting(listed).sorted() {
            formatCustomization.frontmatterConfig.fields.append(
                CustomFrontmatterField(originalKey: key, customKey: config.keyStyle.apply(to: key), isEnabled: false))
        }
    }

    /// How many of the metric's Format → Custom fields are on (a field missing from the list
    /// counts as on), out of how many it has, structured blocks included.
    func frontmatterFieldCounts(forMetric metricID: String) -> (on: Int, total: Int) {
        let keys = HealthMetricExportMapping.ownedFrontmatterFieldKeys(for: metricID)
        let on = keys.filter { isFrontmatterFieldEnabled($0) }.count
        return (on, keys.count)
    }

    /// Whether a Format → Custom field is on. A key with no entry counts as on, as the
    /// exporter treats it.
    func isFrontmatterFieldEnabled(_ key: String) -> Bool {
        formatCustomization.frontmatterConfig.fields.first { $0.originalKey == key }?.isEnabled ?? true
    }

    /// The key a Format → Custom field is written as: its rename, else the key style applied.
    func frontmatterOutputKey(_ key: String) -> String {
        let config = formatCustomization.frontmatterConfig
        return config.fields.first { $0.originalKey == key }?.outputKey ?? config.keyStyle.apply(to: key)
    }

    /// Switches one Format → Custom field on or off (#546: Metrics → a metric's fields). A key
    /// with no entry gets one, so switching it off sticks.
    mutating func setFrontmatterField(_ key: String, enabled: Bool) {
        let config = formatCustomization.frontmatterConfig
        if let index = config.fields.firstIndex(where: { $0.originalKey == key }) {
            formatCustomization.frontmatterConfig.fields[index].isEnabled = enabled
        } else if !enabled {
            formatCustomization.frontmatterConfig.fields.append(
                CustomFrontmatterField(originalKey: key, customKey: config.keyStyle.apply(to: key), isEnabled: false))
        }
    }

    /// The frontmatter keys, as written (renamed), that the profile's selected metrics produce.
    var writtenMetricFrontmatterKeys: Set<String> {
        let fields = Dictionary(
            formatCustomization.frontmatterConfig.fields.map { ($0.originalKey, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        var keys = Set<String>()
        for metricID in metricSelection.enabledMetricIDs {
            for key in HealthMetricExportMapping.frontmatterKeys(for: metricID) {
                let field = fields[key]
                // As the exporter does: a key with no entry is on and takes the key style.
                if field?.isEnabled ?? true {
                    keys.insert(field?.outputKey ?? formatCustomization.frontmatterConfig.keyStyle.apply(to: key))
                }
            }
        }
        return keys
    }

    /// Whether the metric reaches a daily note's frontmatter: it is selected and at least one
    /// of its fields is on in Format → Custom (a field missing from the list counts as on).
    func writesFrontmatter(forMetric metricID: String) -> Bool {
        guard metricSelection.enabledMetricIDs.contains(metricID) else { return false }
        let keys = HealthMetricExportMapping.frontmatterKeys(for: metricID)
        guard !keys.isEmpty else { return true }
        let fields = formatCustomization.frontmatterConfig.fields
        return keys.contains { key in fields.first { $0.originalKey == key }?.isEnabled ?? true }
    }
}
