import XCTest
@testable import HealthMd

nonisolated final class ChangelogParserTests: XCTestCase {
    private let sample = """
    # Changelog

    All notable changes.

    ## [Unreleased]

    ### Added
    - Clinical Health Records are back.

    ## [4.0.2] - 2026-11-30

    ### Fixed
    - Paid owners no longer see the limit (#429), and Shortcuts agree (#515).

    ### Added
    - Date property format: a `{day}-{month}-{year}` pattern with a
      live preview. Existing settings don't change (#452).
      ![Typing a custom pattern](changelog-media/4.0.2-date.mp4 "gif collapsed aspect=16:10")

    ### Changed
    - See the [guide](https://healthmd.app/guide) for **Detailed** exports (#465, #471, #514).

    ### New Features
    - A second added heading merges into Added.

    ## [3.5.0] - 2026-10-30

    ### Mac companion
    - Sandbox the CLI helpers.

    ### Security
    - Tighter pairing.

    ### Removed
    - Custom analytics.
    """

    func testVersionsAndDatesSkipUnreleased() {
        let releases = ChangelogParser.parse(sample)
        XCTAssertEqual(releases.map(\.version), ["4.0.2", "3.5.0"])
        XCTAssertEqual(releases[0].date, DateComponents(year: 2026, month: 11, day: 30))
    }

    func testSectionsRenderAddedChangedFixedThenOthers() {
        let releases = ChangelogParser.parse(sample)
        XCTAssertEqual(releases[0].sections.map(\.kind), [.added, .changed, .fixed])
        XCTAssertEqual(releases[0].sections[0].entries.count, 2, "New Features merges into Added")
        XCTAssertEqual(releases[1].sections.map(\.kind), [.removed, .security, .other])
        XCTAssertEqual(releases[1].sections[2].title, "Mac companion")
    }

    func testWrappedLinesJoinAndRefsLinksCodeAndBoldAreStripped() {
        let release = ChangelogParser.parse(sample)[0]
        XCTAssertEqual(
            release.sections[0].entries[0].text,
            "Date property format: a {day}-{month}-{year} pattern with a live preview. Existing settings don't change."
        )
        XCTAssertEqual(release.sections[1].entries[0].text, "See the guide for Detailed exports.")
        XCTAssertEqual(release.sections[2].entries[0].text, "Paid owners no longer see the limit, and Shortcuts agree.")
    }

    func testMediaFlags() throws {
        let media = try XCTUnwrap(ChangelogParser.parse(sample)[0].sections[0].entries[0].media)
        XCTAssertEqual(media.kind, .gif)
        XCTAssertEqual(media.path, "changelog-media/4.0.2-date.mp4")
        XCTAssertEqual(media.alt, "Typing a custom pattern")
        XCTAssertTrue(media.collapsed)
        XCTAssertEqual(try XCTUnwrap(media.aspectRatio), 1.6, accuracy: 0.0001)
        XCTAssertNil(media.duration)

        let video = try XCTUnwrap(ChangelogParser.parseMedia(#"![Clip](a/b.mov "duration=0:14 aspect=9:16")"#))
        XCTAssertEqual(video.kind, .video, "Inferred from the extension")
        XCTAssertFalse(video.collapsed)
        XCTAssertEqual(video.duration, "0:14")
        XCTAssertEqual(try XCTUnwrap(video.aspectRatio), 9.0 / 16.0, accuracy: 0.0001)

        XCTAssertEqual(ChangelogParser.parseMedia("![Shot](shot.png)")?.kind, .image)
        XCTAssertEqual(ChangelogParser.parseMedia("![Loop](loop.gif)")?.kind, .gif)
        XCTAssertNil(ChangelogParser.parseMedia("![broken](no closing paren"))
    }

    func testOnlyOneMediaPerEntryAndUnindentedImagesAreNotMedia() {
        let releases = ChangelogParser.parse("""
        ## [1.0.0] - 2026-01-01
        ### Added
        - First.
          ![One](one.png)
          ![Two](two.png)
        - Second.
        ![Not indented](three.png)
        """)
        let entries = releases[0].sections[0].entries
        XCTAssertEqual(entries[0].media?.path, "one.png")
        XCTAssertNil(entries[1].media)
        XCTAssertEqual(entries[1].text, "Second.")
    }

    func testMalformedInputDoesNotCrash() {
        let inputs = [
            "", "##", "## ", "## []", "## [", "### Added\n- orphan", "## [1.0] - not-a-date\n- loose bullet",
            "## [2.0.0] - 2026-13-45\n### Fixed\n-\n- \n  ![](\n  ![x]( \"\")",
            String(repeating: "## [9.9.9]\n### Added\n- x\n", count: 200),
            "\u{0000}\r\n## [1.0.0]\r\n### Added\r\n- CRLF\r\n",
        ]
        for input in inputs { _ = ChangelogParser.parse(input) }

        let loose = ChangelogParser.parse("## [1.0] - not-a-date\n- loose bullet")
        XCTAssertEqual(loose.first?.version, "1.0")
        XCTAssertNil(loose.first?.date)
        XCTAssertEqual(loose.first?.sections.first?.kind, .other)
        XCTAssertEqual(ChangelogParser.parse("\u{0000}\r\n## [1.0.0]\r\n### Added\r\n- CRLF\r\n").first?.sections.first?.entries.first?.text, "CRLF")
        XCTAssertTrue(ChangelogParser.parse("## [Unreleased]\n### Added\n- hidden").isEmpty)
    }

    func testVersionOrderingAndUnseenSelection() {
        XCTAssertEqual(ChangelogVersion.compare("3.2", "3.2.0"), .orderedSame)
        XCTAssertEqual(ChangelogVersion.compare("3.2.1", "3.10"), .orderedAscending)
        let releases = ChangelogParser.parse(sample)
        XCTAssertEqual(ChangelogVersion.unseen(in: releases, lastSeen: "3.4.0", current: "4.1.0").map(\.version), ["4.0.2", "3.5.0"])
        XCTAssertEqual(ChangelogVersion.unseen(in: releases, lastSeen: "3.5.0", current: "4.0.1").map(\.version), [])
        XCTAssertEqual(ChangelogVersion.unseen(in: releases, lastSeen: nil, current: "4.0.2").map(\.version), ["4.0.2"])
        // The launch sheet never lists a version newer than the running one, even after a downgrade.
        XCTAssertEqual(ChangelogVersion.unseen(in: releases, lastSeen: "3.4.0", current: "3.5.0").map(\.version), ["3.5.0"])
        XCTAssertEqual(ChangelogVersion.unseen(in: releases, lastSeen: "4.0.2", current: "4.0.1").map(\.version), [])
        // The full history (Settings) hides versions newer than the running one too.
        XCTAssertEqual(ChangelogVersion.history(in: releases, current: "4.0.1").map(\.version), ["3.5.0"])
        XCTAssertEqual(ChangelogVersion.history(in: releases, current: "4.1.0").map(\.version), ["4.0.2", "3.5.0"])
        XCTAssertEqual(ChangelogVersion.history(in: releases, current: "3.0.0").map(\.version), [])
    }

    func testNotesWrittenAheadStayHiddenUntilThatVersionRuns() {
        // Next release's notes sit undated under their own version, above the running one.
        let releases = ChangelogParser.parse("""
        ## [4.1.0]
        ### Added
        - Clinical Health Records.

        ## [4.0.2] - 2026-11-30
        ### Fixed
        - Paid owners.

        ## [4.0.1] - 2026-11-22
        ### Fixed
        - Watch labels.
        """)
        XCTAssertEqual(releases.map(\.version), ["4.1.0", "4.0.2", "4.0.1"])
        XCTAssertNil(releases[0].date, "The date is optional")
        // Running 4.0.2: the 4.1.0 notes are in neither the launch sheet nor the full history.
        XCTAssertEqual(ChangelogVersion.unseen(in: releases, lastSeen: "4.0.0", current: "4.0.2").map(\.version), ["4.0.2", "4.0.1"])
        XCTAssertEqual(ChangelogVersion.unseen(in: releases, lastSeen: nil, current: "4.0.2").map(\.version), ["4.0.2"])
        XCTAssertEqual(ChangelogVersion.history(in: releases, current: "4.0.2").map(\.version), ["4.0.2", "4.0.1"])
        // Once 4.1.0 runs they show, still undated.
        XCTAssertEqual(ChangelogVersion.unseen(in: releases, lastSeen: "4.0.2", current: "4.1.0").map(\.version), ["4.1.0"])
        XCTAssertEqual(ChangelogVersion.history(in: releases, current: "4.1.0").map(\.version), ["4.1.0", "4.0.2", "4.0.1"])
    }

    func testLocalizedChangelogNamesFallBackToEnglish() {
        XCTAssertEqual(
            ChangelogLoader.candidateNames(preferredLanguages: ["pt-BR", "de-DE", "en-US", "fr"]),
            ["CHANGELOG.pt-BR", "CHANGELOG.pt", "CHANGELOG.de-DE", "CHANGELOG.de", "CHANGELOG"]
        )
        XCTAssertEqual(ChangelogLoader.candidateNames(preferredLanguages: ["en-GB", "de"]), ["CHANGELOG"])
        XCTAssertEqual(ChangelogLoader.candidateNames(preferredLanguages: []), ["CHANGELOG"])
    }

    func testShippedChangelogParses() throws {
        let appleRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let text = try String(contentsOf: appleRoot.appendingPathComponent("CHANGELOG.md"), encoding: .utf8)
        let releases = ChangelogParser.parse(text)
        XCTAssertGreaterThan(releases.count, 10)
        XCTAssertTrue(releases.allSatisfy { !$0.sections.isEmpty })
        XCTAssertFalse(text.contains("## [Unreleased]"), "Notes go under their version heading; the app hides newer versions")
        XCTAssertFalse(releases.contains { $0.sections.contains { $0.entries.contains { $0.text.contains("(#") } } })
    }
}
