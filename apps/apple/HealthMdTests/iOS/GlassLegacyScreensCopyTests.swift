#if os(iOS)
import XCTest
@testable import HealthMd

@MainActor
final class GlassLegacyScreensCopyTests: XCTestCase {
    func testConnectedAppsStatusUsesLastSuccessfulExport() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let now = Date(timeIntervalSince1970: 1_793_000_000)
        XCTAssertEqual(ConnectedAppsStatusText.status(connected: false, lastSync: now, now: now, calendar: calendar),
                       String(localized: "Not connected"))
        XCTAssertEqual(ConnectedAppsStatusText.status(connected: true, lastSync: nil, now: now, calendar: calendar),
                       String(localized: "Connected"))
        let today = ConnectedAppsStatusText.status(connected: true, lastSync: now.addingTimeInterval(-60), now: now, calendar: calendar)
        let earlier = ConnectedAppsStatusText.status(connected: true, lastSync: now.addingTimeInterval(-3 * 86_400), now: now, calendar: calendar)
        XCTAssertTrue(today.hasPrefix("Connected · last sync"), today)
        XCTAssertNotEqual(today, earlier, "Earlier days include the date")
    }

    func testWHOOPChipsFollowFetchedResources() {
        XCTAssertEqual(ConnectedAppsStatusText.whoopSnapshots.count, WHOOPResourceName.allCases.count)
        XCTAssertEqual(ConnectedAppsStatusText.whoopSnapshots.first, String(localized: "Recovery"))
    }

    func testReleaseNotesPresentOnlyReleasesSinceTheSeenVersion() {
        let releases = ChangelogParser.parse("""
        ## [Unreleased]
        ### Added
        - Not yet.
        ## [3.5.0] - 2026-10-30
        ### Changed
        - Five.
        ## [3.4.5] - 2026-10-28
        ### Added
        - Four five.
        ## [3.4.4] - 2026-10-27
        ### Added
        - Four four.
        """)
        let since344 = HealthMdReleaseNotes.unseenReleases(version: "3.5.0", latestSeenVersion: "3.4.4", releases: releases)
        XCTAssertEqual(since344.map(\.version), ["3.5.0", "3.4.5"])
        XCTAssertEqual(
            HealthMdReleaseNotes.unseenReleases(version: "3.5.0", latestSeenVersion: nil, releases: releases).map(\.version),
            ["3.5.0"]
        )
        XCTAssertTrue(HealthMdReleaseNotes.unseenReleases(version: "3.5.0", latestSeenVersion: "3.5.0", releases: releases).isEmpty)
        XCTAssertTrue(HealthMdReleaseNotes.unseenReleases(version: "0.0.1", latestSeenVersion: nil, releases: releases).isEmpty)
    }

    func testBundledChangelogHasReleasedVersions() {
        let releases = HealthMdReleaseNotes.allReleases()
        XCTAssertFalse(releases.isEmpty, "CHANGELOG.md must be bundled as an app resource")
        XCTAssertFalse(releases.contains { $0.version.lowercased() == "unreleased" })
        XCTAssertNotEqual(
            ChangelogVersion.compare(releases[0].version, HealthMdReleaseNotes.currentAppVersion),
            .orderedDescending,
            "The newest released changelog version cannot be newer than the app"
        )
    }
}
#endif
