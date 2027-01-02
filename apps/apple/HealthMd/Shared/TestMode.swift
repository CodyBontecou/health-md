import Foundation

/// Detects app-hosted unit tests and UI-test launch arguments, and exposes
/// deterministic scenario configuration for test-mode dependency injection.
///
/// Usage in UI tests:
///   app.launchArguments += ["--uitesting"]
///   app.launchEnvironment["UITEST_HEALTH_AUTHORIZED"] = "true"
enum TestMode {

    /// True when the app was launched from UI tests.
    static let isUITesting: Bool = ProcessInfo.processInfo.arguments.contains("--uitesting")

    /// True only for an XCTest-hosted app process, not the app launched by an XCUI test.
    static let isUnitTesting: Bool = !isUITesting && (
        env("XCTestConfigurationFilePath") != nil || env("XCTestBundlePath") != nil
    )

    static let suppressesRuntimeServices: Bool = isUITesting || isUnitTesting

    // MARK: - Scenario Configuration

    /// Synthetic feedback boundaries never leave the app, and are unavailable in Release.
    static var rejectsFeedbackHandoffs: Bool {
        #if DEBUG
        isUITesting && env("UITEST_FEEDBACK_SCENARIO") == "rejected-handoffs"
        #else
        false
        #endif
    }

    static var simulatesFailedMailSheet: Bool {
        #if DEBUG
        isUITesting && env("UITEST_FEEDBACK_SCENARIO") == "failed-mail-sheet"
        #else
        false
        #endif
    }

    /// Debug builds only: run the synthetic lock-pending recovery scenario (`-UITEST_LOCK_PENDING_RECOVERY true`).
    static var runsLockPendingRecoveryProbe: Bool {
        #if DEBUG
        isUITesting && env("UITEST_LOCK_PENDING_RECOVERY") == "true"
        #else
        false
        #endif
    }

    /// Debug UI tests only: synthetic clinic daily connection (`-UITEST_CLINIC <scenario>`), with a
    /// fake licensing service and a launch-generated signing key (`ClinicTestLicensing`). Turns
    /// clinic access on for this launch. Scenarios: `on`, `joined`, `sharing-off`, `pending`,
    /// `ended`, `left`, `no-policy`, `new-request` (the clinic asks for more), `no-data`. Release builds never read it.
    static var clinicScenario: String? {
        #if DEBUG
        guard isUITesting, let value = env("UITEST_CLINIC"), !value.isEmpty else { return nil }
        return value
        #else
        nil
        #endif
    }

    /// Debug UI tests only: after the clinic scenario is seeded, act as if the patient tapped a
    /// clinic refresh notification whose send ends `sent` or `failed` (`-UITEST_CLINIC_SYNC_TAP`).
    static var clinicSyncTapResult: String? {
        #if DEBUG
        guard clinicScenario != nil, let value = env("UITEST_CLINIC_SYNC_TAP"), ["sent", "failed"].contains(value) else { return nil }
        return value
        #else
        nil
        #endif
    }

    /// Whether the real first-run onboarding flow should remain visible in UI tests.
    static var showsOnboarding: Bool {
        env("UITEST_SHOW_ONBOARDING") == "true"
    }

    /// Deterministic persisted onboarding state for this UI-test launch.
    static var hasCompletedOnboarding: Bool {
        env("UITEST_HAS_COMPLETED_ONBOARDING") != "false"
    }

    /// Debug builds only: pretend a paired Apple Watch with Health.md installed is (`true`) or is
    /// not (`false`) present, so UI tests can reach the endpoint editor's "Send to Apple Watch" row
    /// on a simulator. nil leaves WatchConnectivity in charge.
    static var simulatedWatchAppInstalled: Bool? {
        #if DEBUG
        guard isUITesting, let value = env("UITEST_WATCH_APP_INSTALLED") else { return nil }
        return value == "true"
        #else
        nil
        #endif
    }

    /// Debug builds only: act as if Obsidian is installed (`-UITEST_OBSIDIAN_INSTALLED true`), so UI
    /// tests can reach "Open in Obsidian" on a simulator that has no app for its links.
    static var simulatesObsidianInstalled: Bool {
        #if DEBUG
        isUITesting && env("UITEST_OBSIDIAN_INSTALLED") == "true"
        #else
        false
        #endif
    }

    /// Debug builds only: start the synthetic UI-test vault empty (`-UITEST_RESET_TEST_VAULT true`),
    /// so a journey never inherits files written by an earlier run.
    static var resetsTestVault: Bool {
        #if DEBUG
        isUITesting && env("UITEST_RESET_TEST_VAULT") == "true"
        #else
        false
        #endif
    }

    /// Debug builds only: start from an empty filename prefix (`-UITEST_RESET_FILENAME_PREFIX true`).
    static var resetsFilenamePrefix: Bool {
        #if DEBUG
        isUITesting && env("UITEST_RESET_FILENAME_PREFIX") == "true"
        #else
        false
        #endif
    }

    /// Whether Notelet release notes should use their production presentation path in UI tests.
    static var showsReleaseNotes: Bool {
        env("UITEST_SHOW_RELEASE_NOTES") == "true"
    }

    /// The release What's New acts as, whatever the build's own version is (`UITEST_RELEASE_NOTES_VERSION`).
    static var releaseNotesVersion: String? {
        guard showsReleaseNotes, let value = env("UITEST_RELEASE_NOTES_VERSION"), !value.isEmpty else { return nil }
        return value
    }

    /// The seen version a release-notes UI test starts from, to simulate an upgrade (e.g. `4.0.0`).
    static var releaseNotesLastSeenVersion: String? {
        guard showsReleaseNotes, let value = env("UITEST_RELEASE_NOTES_LAST_SEEN"), !value.isEmpty else { return nil }
        return value
    }

    /// Clears the reader's persisted changelog Media switch so the authors' defaults apply.
    static var resetsChangelogMediaPreference: Bool {
        showsReleaseNotes && env("UITEST_RESET_CHANGELOG_MEDIA") != "false"
    }

    /// Debug builds only: force the changelog sheet's appearance (`light` or `dark`) for screenshots.
    static var changelogColorScheme: String? {
        #if DEBUG
        guard isUITesting, let value = env("UITEST_COLOR_SCHEME"), ["light", "dark"].contains(value) else { return nil }
        return value
        #else
        nil
        #endif
    }

    /// Debug builds only: replace the bundled changelog with a synthetic one that has media of every kind.
    static var usesChangelogFixture: Bool {
        #if DEBUG
        isUITesting && env("UITEST_CHANGELOG_FIXTURE") == "media"
        #else
        false
        #endif
    }

    /// Whether HealthKit should report as authorized.
    static var healthAuthorized: Bool {
        env("UITEST_HEALTH_AUTHORIZED") == "true"
    }

    /// Whether a vault folder should appear selected.
    static var vaultSelected: Bool {
        env("UITEST_VAULT_SELECTED") == "true"
    }

    /// Whether the in-app purchase is unlocked.
    static var purchaseUnlocked: Bool {
        env("UITEST_PURCHASE_UNLOCKED") == "true"
    }

    /// Debug UI tests: the subscription product the unlocked user holds (a `HealthMdPurchaseOption`
    /// raw value such as `yearly`), so plan management shows the subscriber's Switch to Lifetime.
    static var subscriptionOptionRawValue: String? {
        #if DEBUG
        isUITesting ? env("UITEST_SUBSCRIPTION_OPTION") : nil
        #else
        nil
        #endif
    }

    /// Debug UI tests: buying a plan records its entitlement locally instead of calling StoreKit,
    /// so a flow can follow Switch to Lifetime without a sandbox account. Not a StoreKit transaction.
    static var simulatesPurchases: Bool {
        #if DEBUG
        isUITesting && env("UITEST_SIMULATE_PURCHASES") == "true"
        #else
        false
        #endif
    }

    /// Debug UI tests: buying a plan fails as an unexplained App Store error (`StoreKitError.unknown`),
    /// so a flow can check what the person reads. No StoreKit call is made.
    static var simulatesPurchaseFailure: Bool {
        #if DEBUG
        isUITesting && env("UITEST_SIMULATE_PURCHASE_FAILURE") == "true"
        #else
        false
        #endif
    }

    /// Debug UI tests: `false` seeds a subscriber whose auto-renew is off ("Ends <date>").
    static var subscriptionAutoRenews: Bool {
        #if DEBUG
        isUITesting ? env("UITEST_SUBSCRIPTION_AUTORENEW") != "false" : true
        #else
        true
        #endif
    }

    /// Seeds a Lifetime owner with a still-renewing subscription (cancel notice).
    static var lifetimeRenewingSubscription: Bool {
        env("UITEST_LIFETIME_RENEWING_SUB") == "true"
    }

    /// Number of free exports already consumed (0-5).
    static var freeExportsUsed: Int {
        Int(env("UITEST_FREE_EXPORTS_USED") ?? "0") ?? 0
    }

    /// Value-moment milestones (1 or 3) that UI tests want suppressed, so an
    /// unexpected soft prompt cannot obstruct an unrelated flow. Passed as a
    /// comma-separated list, e.g. `UITEST_SUPPRESSED_UPGRADE_PROMPTS=1,3`.
    static var suppressedUpgradePromptMilestones: Set<String> {
        Set((env("UITEST_SUPPRESSED_UPGRADE_PROMPTS") ?? "").split(separator: ",").map(String.init))
    }

    /// Whether the one-time post-onboarding paywall may appear in a UI-test
    /// launch. Opt-in so existing journeys stay deterministic; the onboarding
    /// journey test enables it to verify the offer end to end.
    static var showsPostOnboardingPaywall: Bool {
        env("UITEST_SHOW_POST_ONBOARDING_PAYWALL") == "true"
    }

    /// Simulated sync connection state.
    static var syncState: String {
        env("UITEST_SYNC_STATE") ?? "disconnected"
    }

    /// Whether a UI journey starts with an inactive copy of its migrated profile.
    /// Opt-in setup only; the CRUD journey still exercises real UI duplication.
    static var duplicateExportProfile: Bool {
        isUITesting && env("UITEST_DUPLICATE_EXPORT_PROFILE") == "true"
    }

    /// Whether the export schedule is enabled.
    static var scheduleEnabled: Bool {
        env("UITEST_SCHEDULE_ENABLED") == "true"
    }

    /// Whether Prevent Accidental Changes starts enabled for this UI-test launch.
    static var configurationProtectionEnabled: Bool {
        env("UITEST_CONFIGURATION_PROTECTION_ENABLED") == "true"
    }

    /// Simulated export result ("success", "intermediate-success", "partial", "fail", or nil for default).
    /// Debug builds also take "recorded-success" and "recorded-partial", which add a history entry
    /// and so show the export-finished card or the result sheet.
    static var exportResult: String? {
        env("UITEST_EXPORT_RESULT")
    }

    /// Review-request scenario for UI tests. Automatic review requests stay off in
    /// UI-test launches unless this is "eligible" (Debug only), which also seeds the
    /// usage threshold so the next visible full success asks StoreKit.
    static var reviewPromptScenario: String? {
        #if DEBUG
        isUITesting ? env("UITEST_REVIEW_PROMPT") : nil
        #else
        nil
        #endif
    }

    /// Simulated connected-Mac destination state for iOS export-target UI tests.
    /// Supported values: "none", "ready", "noFolder", "accessDenied", "busy".
    static var macExportStatus: String {
        env("UITEST_MAC_EXPORT_STATUS") ?? "none"
    }

    /// Simulated connected-Mac destination path shown in target status and previews.
    static var macDestinationPath: String {
        env("UITEST_MAC_DESTINATION_PATH") ?? "/tmp/TestMacVault"
    }

    /// Fixed "today" (yyyy-MM-dd, UTC noon) for format-customization date previews, so
    /// UI tests can assert exact preview strings. Unavailable in Release.
    static var formatPreviewDate: Date? {
        #if DEBUG
        guard isUITesting, let value = env("UITEST_FORMAT_PREVIEW_DATE") else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "yyyy-MM-dd HH:mm"
        return formatter.date(from: value + " 12:00")
        #else
        return nil
        #endif
    }

    /// Debug builds only: which synthetic note (`full` or `viz`, see UITestExportNotes) the
    /// simulated UI-test export writes instead of its built-in 2026-03-28 note.
    static var exportNoteVariant: String? {
        #if DEBUG
        isUITesting ? env("UITEST_EXPORT_NOTE") : nil
        #else
        nil
        #endif
    }

    /// Whether export preview should use deterministic in-app HealthKit fixtures.
    static var useHealthKitExportPreviewFixtures: Bool {
        env("UITEST_HEALTHKIT_EXPORT_PREVIEW_FIXTURES") == "true"
    }

    /// Debug builds only: every health read returns the synthetic fixture day, so a journey can run
    /// setup's real save (files, history, free-export accounting) without HealthKit records.
    static var servesSyntheticHealthRecords: Bool {
        #if DEBUG
        isUITesting && env("UITEST_SYNTHETIC_HEALTH_RECORDS") == "true"
        #else
        false
        #endif
    }

    /// Explicit synthetic QA configuration; existing preview journeys retain Lossless + range.
    static var healthKitExportPreviewDetailPolicy: AppleExportDetailPolicy {
        switch env("UITEST_HEALTHKIT_EXPORT_PREVIEW_DETAIL_POLICY") {
        case "summary": .summary
        case "detailed_time_series": .detailedTimeSeries
        case "archive_only": .archiveOnly
        default: .lossless
        }
    }

    static var healthKitExportPreviewFormats: Set<ExportFormat> {
        switch env("UITEST_HEALTHKIT_EXPORT_PREVIEW_FORMATS") {
        case "all": return Set(ExportFormat.allCases)
        // App Store captures: the Daily automation of ComposeGlass writes Markdown + Bases.
        case "markdown+bases": return [.markdown, .obsidianBases]
        default: return [.markdown]
        }
    }

    static var healthKitExportPreviewPartialCapture: Bool {
        useHealthKitExportPreviewFixtures && env("UITEST_HEALTHKIT_EXPORT_PREVIEW_PARTIAL_CAPTURE") == "true"
    }

    /// Explicit synthetic large-source scenario; never reads or creates HealthKit records.
    static var healthKitExportPreviewLargeArchive: Bool {
        useHealthKitExportPreviewFixtures && env("UITEST_HEALTHKIT_EXPORT_PREVIEW_LARGE_ARCHIVE") == "true"
    }

    static var healthKitExportPreviewRangeSummary: Bool {
        env("UITEST_HEALTHKIT_EXPORT_PREVIEW_RANGE_SUMMARY") != "false"
    }

    /// Explicit steps-only earliest-query fixture; history authorization has its
    /// own independent fixture. The adapter rejects any other queried type.
    static var earliestStepDiscovery: String? {
        #if DEBUG
        return isUITesting ? env("UITEST_EARLIEST_STEP_DISCOVERY") : nil
        #else
        return nil
        #endif
    }

    /// Whether UI-test launch should start with every export format deselected.
    static var noExportFormats: Bool {
        env("UITEST_NO_EXPORT_FORMATS") == "true"
    }

    /// Whether UI-test launch should pre-enable ZIP export archives.
    static var archiveExports: Bool {
        env("UITEST_ARCHIVE_EXPORTS") == "true" || env("UITEST_ARCHIVE_MARKDOWN_EXPORTS") == "true"
    }

    /// Simulated pricing analytics transport. Supported values: "noop" or "offline".
    static var analyticsTransport: String {
        env("UITEST_ANALYTICS_TRANSPORT") ?? "noop"
    }

    /// Forces the app-milestones region rule (`opt-in` or `opt-out`) without asking
    /// healthmd.app, so QA can see the Welcome notice or the Allow/No thanks prompt
    /// (`-UITEST_ANALYTICS_REGION opt-in`). UI-test launches only; without it a UI-test
    /// launch never looks up the region and Welcome shows neither. Milestones in these
    /// runs are logged, never sent (docs/analytics/app-milestones.md).
    static var analyticsRegionOverride: AppMilestoneRegionRule? {
        guard isUITesting, let value = env("UITEST_ANALYTICS_REGION") else { return nil }
        return AppMilestoneRegionRule(rawValue: value)
    }

    /// Simulated remote-config state. Supported values: "available" or "offline".
    /// Incremental scheduled-export status shown on the schedule page in UI tests.
    /// "incremental" renders a fixed synthetic run (Nov 18, 21, 23 2026, UTC) through the
    /// real summary formatter, since UI-test launches never run a HealthKit export.
    static var incrementalStatusFixture: String? {
        guard isUITesting, env("UITEST_INCREMENTAL_STATUS") == "incremental" else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let days = [18, 21, 23].compactMap {
            calendar.date(from: DateComponents(year: 2026, month: 11, day: $0))
        }
        return IncrementalRunSummary(
            runAt: days.last ?? Date(),
            mode: .incremental,
            fullReason: nil,
            updatedDays: days,
            changedDayCount: 1,
            unchangedDayCount: 27,
            calendarTimeZoneIdentifier: "UTC"
        ).statusText
    }

    static var remoteConfig: String {
        env("UITEST_REMOTE_CONFIG") ?? "available"
    }

    // MARK: - Private

    private static func env(_ key: String) -> String? {
        if let value = ProcessInfo.processInfo.environment[key] { return value }
        // Argent launches use arguments; XCTest continues to supply environment values.
        // Read this fallback only in explicit UI-test mode, never from persisted defaults.
        guard isUITesting else { return nil }
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "-" + key), index + 1 < arguments.count else { return nil }
        return arguments[index + 1]
    }
}
