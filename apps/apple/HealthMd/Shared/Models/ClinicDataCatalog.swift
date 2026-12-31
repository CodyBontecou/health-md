import Foundation

/// The types a patient can send from this iPhone: the app's own metric catalog without hospital
/// records, except lab results. Those go as `LabResults`, in a message of their own that names nobody;
/// the raw records never do. `data-types.json` lists the same ids; a contract test keeps them equal.
enum ClinicDataCatalog {
    /// Shown apart and never turned on for the patient (`"private": true` in data-types.json).
    static let privateCategories: Set<HealthMetricCategory> =
        [.mindfulness, .reproductiveHealth, .symptoms, .clinicalRecords, .medications, .other]

    static let metrics: [HealthMetricDefinition] = HealthMetrics.all.filter {
        $0.id == LabResults.metricID || ($0.category != .clinicalRecords && $0.category != .clinicalDocuments)
    }
    static let availableMetrics = metrics.filter {
        $0.availability.isAvailableOnCurrentPlatform
            && ($0.id != LabResults.metricID || ClinicalHealthRecordsBuildConfiguration.isEnabled)
    }
    static let availableIDs = Set(availableMetrics.map(\.id))
    /// No daily summary exists for these; their records are the data.
    static let recordOnlyIDs = Set(metrics.filter(\.isArchiveOnly).map(\.id))
    private static let byID = Dictionary(uniqueKeysWithValues: metrics.map { ($0.id, $0) })

    static let categories: [HealthMetricCategory] = HealthMetricCategory.allCases.filter { category in
        availableMetrics.contains { $0.category == category }
    }

    static func metric(_ id: String) -> HealthMetricDefinition? { byID[id] }
    static func available(_ ids: [String]) -> [String] { ids.filter(availableIDs.contains) }
    static func isPrivate(_ id: String) -> Bool { byID[id].map { privateCategories.contains($0.category) } ?? true }
    static func categoryIDs(_ ids: Set<String>) -> Set<String> { Set(ids.compactMap { byID[$0]?.category.rawValue }) }

    /// Lab results are the only clinical type here, so neither they nor their group read as "records".
    static func name(_ id: String) -> String {
        id == LabResults.metricID ? String(localized: "Lab results") : byID[id]?.localizedDisplayName ?? id
    }
    static func groupName(_ category: HealthMetricCategory) -> String {
        category == .clinicalRecords ? String(localized: "Lab results") : category.displayName
    }

    /// "Sleep, Heart, Activity and 2 more": the groups of a selection, never clinic-supplied text.
    static func groupSummary(_ ids: some Collection<String>, limit: Int = 4) -> String {
        let used = Set(ids.compactMap { byID[$0]?.category })
        let names = categories.filter(used.contains).map(groupName)
        guard names.count > limit else { return names.joined(separator: ", ") }
        return String(localized: "\(names.prefix(limit).joined(separator: ", ")) and \(names.count - limit) more")
    }
}

extension ClinicDataChoice {
    var includesLabResults: Bool {
        types.contains(LabResults.metricID) && ClinicDataCatalog.availableIDs.contains(LabResults.metricID)
    }
    /// The chosen types the daily upload carries. Lab results never do.
    var dailyTypes: Set<String> {
        typeSet.intersection(ClinicDataCatalog.availableIDs).subtracting([LabResults.metricID])
    }

    /// Limits a clinic send to the patient's choice: only the chosen types that the profile also
    /// selects, summary detail, JSON, and none of the patient's own extras (metadata, individual
    /// tracking, daily notes, range summaries, connected apps). A type that has no daily summary
    /// (an ECG, a symptom) carries its own records, and only that type's.
    /// Lab results are left out, so their raw records can't reach an upload.
    /// Returns nil when no daily data is left to send.
    func restrict(_ snapshot: ExportSettingsSnapshot) -> ExportSettingsSnapshot? {
        let restricted = narrowed(snapshot)
        return restricted.metricSelection.enabledMetricIDs.isEmpty ? nil : restricted
    }

    /// `restrict` for the stored managed profile, which selects no daily types when the patient chose
    /// only lab results.
    func narrowed(_ snapshot: ExportSettingsSnapshot) -> ExportSettingsSnapshot {
        var restricted = snapshot
        var selection = snapshot.metricSelection
        selection.enabledMetricIDs = selection.enabledMetricIDs.intersection(dailyTypes)
        selection.enabledCategoryIDs = ClinicDataCatalog.categoryIDs(selection.enabledMetricIDs)
        selection.nativeDetailMetricIDs = selection.enabledMetricIDs.intersection(ClinicDataCatalog.recordOnlyIDs)
        restricted.metricSelection = selection
        restricted.detailPolicy = .summary
        restricted.exportFormats = [.json]
        restricted.includeMetadata = false
        restricted.individualTracking.globalEnabled = false
        restricted.individualTracking.metricConfigs = [:]
        restricted.dailyNoteInjection.enabled = false
        restricted.generateRangeSummary = false
        restricted.externalProviderCaptureAuthority = ExternalProviderCaptureAuthority(connections: [:])
        return restricted
    }
}
