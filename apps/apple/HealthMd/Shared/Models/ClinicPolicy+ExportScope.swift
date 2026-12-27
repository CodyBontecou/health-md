import Foundation

// App-side helpers for a verified policy. They depend on the export model, so they live apart
// from ClinicPolicy.swift, which stays host-compilable for scripts/tests/test_clinic_export_authorization.py.

extension ClinicPolicyDataType {
    /// The metric category the managed profile enables for this type.
    var appleCategoryID: String {
        switch self {
        case .sleep: return HealthMetricCategory.sleep.rawValue
        case .heartRate, .heartRateVariability: return HealthMetricCategory.heart.rawValue
        case .steps: return HealthMetricCategory.activity.rawValue
        case .workouts: return HealthMetricCategory.workouts.rawValue
        case .bodyMass: return HealthMetricCategory.bodyMeasurements.rawValue
        }
    }
}

extension ClinicPolicy {
    /// Limits a clinic send to this policy (daily-connection.md, "Data types"): only the policy's
    /// metrics that the profile also selects, summary detail, JSON, and none of the patient's own
    /// extras (metadata, individual tracking, daily notes, range summaries, connected apps).
    /// Returns nil when nothing the policy allows is left to send.
    func restrict(_ snapshot: ExportSettingsSnapshot) -> ExportSettingsSnapshot? {
        var restricted = snapshot
        var selection = snapshot.metricSelection
        selection.enabledMetricIDs = selection.enabledMetricIDs.intersection(allowedAppleMetricIDs)
        guard !selection.enabledMetricIDs.isEmpty else { return nil }
        selection.enabledCategoryIDs = Set(data.filter {
            !$0.appleMetricIDs.isDisjoint(with: selection.enabledMetricIDs)
        }.map(\.appleCategoryID))
        selection.nativeDetailMetricIDs = []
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
