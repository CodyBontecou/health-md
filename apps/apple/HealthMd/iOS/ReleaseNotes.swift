import SwiftUI
import Notelet

// MARK: - In-app release notes

/// What's New is the bundled `CHANGELOG.md`, shown by `ChangelogSheet`. Notelet is kept only for
/// its persisted "latest seen version" key (`NoteletStorageKey.latestSeenAppVersion`), so people
/// who already saw a version keep that state across the switch from the hand-written notes.
enum HealthMdReleaseNotes {
    /// Whether release notes may present in this launch (never during capture or
    /// ordinary UI tests).
    static var isPresentationAllowed: Bool {
        guard !TestMode.isUITesting || TestMode.showsReleaseNotes else { return false }

        #if DEBUG
        guard !MarketingCapture.isActive else { return false }
        #endif

        return true
    }

    static var currentAppVersion: String {
        #if DEBUG
        // UI tests pin a release, so the sheet's contents don't change with every MARKETING_VERSION.
        if let pinned = TestMode.releaseNotesVersion { return pinned }
        #endif
        return Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
    }

    /// Every version in the bundled changelog for the reader's language, newest first, including
    /// notes written ahead for a version newer than the running one (callers filter those out).
    /// A legacy `## [Unreleased]` heading is skipped.
    static func allReleases() -> [ChangelogRelease] {
        #if DEBUG
        if TestMode.usesChangelogFixture { return ChangelogParser.parse(ChangelogUITestFixture.markdown) }
        #endif
        return ChangelogLoader.load()
    }

    /// The full history (Settings and "Full changelog"): every release up to the running version,
    /// newest first. A version newer than the running build is never listed.
    static func historyReleases(version: String = currentAppVersion) -> [ChangelogRelease] {
        ChangelogVersion.history(in: allReleases(), current: version)
    }

    /// Versions released since `latestSeenVersion`, up to the running version, newest first;
    /// empty when nothing is due. Shown once per major/minor release family, as before: a
    /// patch update waits and is then included with the next family's notes.
    static func unseenReleases(
        version: String = currentAppVersion,
        latestSeenVersion: String? = NoteletStorage.getLatestSeenAppVersion(),
        releases: [ChangelogRelease]? = nil
    ) -> [ChangelogRelease] {
        guard latestSeenVersion != version else { return [] }
        if !TestMode.isUITesting {
            guard ReviewManager.shouldPresentReleaseNotes(current: version, lastSeen: latestSeenVersion) else { return [] }
        }
        return ChangelogVersion.unseen(in: releases ?? allReleases(), lastSeen: latestSeenVersion, current: version)
    }

    static func markCurrentVersionAsSeen() {
        NoteletStorage.markCurrentVersionAsSeen()
    }

    /// First-run onboarding already introduces the current app version. Mark it
    /// seen before replacing onboarding with the export UI so release notes cannot
    /// race and replace the requested first-export preview.
    static func markCurrentVersionAsSeenAfterOnboarding() {
        NoteletStorage.markCurrentVersionAsSeen()
    }

    /// UI tests start from no seen version, or from `UITEST_RELEASE_NOTES_LAST_SEEN` to simulate an upgrade.
    static func resetSeenVersionForUITesting() {
        guard TestMode.isUITesting else { return }
        NoteletStorage.resetSeenVersion()
        if let lastSeen = TestMode.releaseNotesLastSeenVersion {
            UserDefaults.standard.set(lastSeen, forKey: NoteletStorageKey.latestSeenAppVersion)
        }
        if TestMode.resetsChangelogMediaPreference {
            UserDefaults.standard.removeObject(forKey: ChangelogSheet.mediaPreferenceKey)
        }
    }
}

private struct HealthMdReleaseNotesSheet: ViewModifier {
    @State private var presented: [ChangelogRelease] = []

    func body(content: Content) -> some View {
        content
            .onAppear {
                guard presented.isEmpty, HealthMdReleaseNotes.isPresentationAllowed else { return }
                presented = HealthMdReleaseNotes.unseenReleases()
            }
            .sheet(
                isPresented: Binding(get: { !presented.isEmpty }, set: { if !$0 { presented = [] } }),
                onDismiss: HealthMdReleaseNotes.markCurrentVersionAsSeen
            ) {
                ChangelogSheet(
                    mode: .whatsNew,
                    whatsNewReleases: presented,
                    allReleases: HealthMdReleaseNotes.historyReleases()
                ) { presented = [] }
            }
    }
}

extension View {
    /// Presents the changelog What's New sheet once per release family. It never leads into a
    /// review request; those follow a visible export success (`reviewPrompt`).
    func healthMdReleaseNotesSheet() -> some View {
        modifier(HealthMdReleaseNotesSheet())
    }
}
