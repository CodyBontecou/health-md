#if os(iOS) && DEBUG && targetEnvironment(simulator)
import Foundation
import HealthMdTypeScriptRegistryHost
import OSLog

@MainActor
enum SyntheticComposerDraftObserver {
    private static let enabled = TestMode.isUITesting
        && ProcessInfo.processInfo.environment["HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_SHADOW"] == "YES"
        && Bundle.main.url(forResource: "healthmd-automation-composer-draft.ios", withExtension: "js") != nil
    private static let log = Logger(subsystem: "com.healthmd", category: "ComposerDraftShadow")
    private static var isComparing = false

    static func observe(
        before: ComposerDraft,
        after: ComposerDraft,
        metricID: String?,
        saved: ExportSettingsSnapshot
    ) {
        guard enabled, !isComparing,
              let comparison = ComposerDraftComparison.project(
                  before: before, after: after, metricID: metricID, saved: saved
              ) else { return }
        isComparing = true
        HMDTypeScriptRegistryHost.compareSyntheticComposerDraft(comparison.request, expected: comparison.expected) { status in
            Task { @MainActor in
                isComparing = false
                log.debug("\(status, privacy: .public)")
            }
        }
    }
}
#endif
