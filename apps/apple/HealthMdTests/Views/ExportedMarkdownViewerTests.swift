#if os(iOS)
import WebKit
import XCTest
@testable import HealthMd

@MainActor
final class ExportedMarkdownViewerTests: XCTestCase {
    func testMarkdownExtensionsUseInAppViewer() {
        XCTAssertEqual(
            ExportFilePreviewRoute.route(for: URL(fileURLWithPath: "/tmp/export.md")),
            .inAppMarkdown
        )
        XCTAssertEqual(
            ExportFilePreviewRoute.route(for: URL(fileURLWithPath: "/tmp/export.MD")),
            .inAppMarkdown
        )
        XCTAssertEqual(
            ExportFilePreviewRoute.route(for: URL(fileURLWithPath: "/tmp/export.markdown")),
            .inAppMarkdown
        )
    }

    func testNonMarkdownFilesContinueUsingQuickLook() {
        for path in ["export.zip", "export.json", "export.csv", "export.txt"] {
            XCTAssertEqual(
                ExportFilePreviewRoute.route(for: URL(fileURLWithPath: "/tmp/\(path)")),
                .quickLook
            )
        }
    }

    func testParserRecognizesHealthExportStructure() {
        let source = """
        ---
        schema_version: 7
        date: 2026-03-28
        ---

        # Health Data

        ## Activity

        - **Steps:** 12,500 steps
        1. First numbered item

        | Metric | Value |
        |---|---|
        | Steps | 12,500 |

        ```json
        {"steps": 12500}
        ```
        """

        let blocks = ExportedMarkdownParser.parse(source)

        XCTAssertEqual(blocks.first?.kind, .metadata)
        XCTAssertEqual(blocks.first?.text, "schema_version: 7\ndate: 2026-03-28")
        XCTAssertTrue(blocks.contains { $0.kind == .heading(level: 1) && $0.text == "Health Data" })
        XCTAssertTrue(blocks.contains { $0.kind == .heading(level: 2) && $0.text == "Activity" })
        XCTAssertTrue(blocks.contains { $0.kind == .bullet(level: 0) && $0.text == "**Steps:** 12,500 steps" })
        XCTAssertTrue(blocks.contains { $0.kind == .numbered(marker: "1.", level: 0) })
        XCTAssertTrue(blocks.contains { $0.kind == .table && $0.text.contains("12,500") })
        XCTAssertTrue(blocks.contains { $0.kind == .code(language: "json") && $0.text == "{\"steps\": 12500}" })
    }

    func testParserPreservesPlainParagraphText() {
        let blocks = ExportedMarkdownParser.parse("A first line\nthat continues.\n\nA second paragraph.")

        XCTAssertEqual(
            blocks,
            [
                ExportedMarkdownBlock(id: 0, kind: .paragraph, text: "A first line that continues."),
                ExportedMarkdownBlock(id: 1, kind: .paragraph, text: "A second paragraph.")
            ]
        )
    }

    // MARK: - Obsidian tab

    private static let syntheticDailyNote = """
    ---
    schema: healthmd.health_data
    schema_version: 11
    schema_profile: apple-v11
    time_context:
      calendar_timezone: GMT
      timestamp_timezone: UTC
      sleep_day_attribution: morning_ends
      sleep_owner_day_rule: session_end_date
      sleep_interval_clipping: none
    date: 2026-03-15
    type: health-data
    raw_capture_status: not_requested
    steps: 4321
    active_calories: 412
    exercise_minutes: 31
    heart_rate_min: 55
    heart_rate_max: 70
    average_heart_rate: 61.5
    ---

    # Health Data — 2026-03-15
    """

    func testObsidianPageRendersSyntheticNoteWithBundledPlugin() async throws {
        let webView = try await loadObsidianPage()
        let result = try await webView.callAsyncJavaScript(
            "const r = window.renderHealthMdNote(payload); return [r, document.body.getAttribute('data-rendered-blocks'), document.querySelectorAll('canvas').length, document.querySelector('.hm-note-title').textContent];",
            arguments: ["payload": ["source": Self.syntheticDailyNote, "theme": "dark", "strings": [:]]],
            contentWorld: .page
        ) as? [Any]
        let values = try XCTUnwrap(result)
        XCTAssertEqual(values[0] as? Int, -1, "No health-viz blocks: the default plugin views render")
        let blockCount = Int(try XCTUnwrap(values[1] as? String)) ?? 0
        XCTAssertGreaterThanOrEqual(blockCount, 3, "summary card, activity rings and heart range")
        XCTAssertGreaterThanOrEqual(values[2] as? Int ?? 0, 2)
        XCTAssertEqual(values[3] as? String, "2026-03-15")
    }

    func testObsidianPageRendersHealthVizBlocksFromTheNote() async throws {
        let webView = try await loadObsidianPage()
        let note = Self.syntheticDailyNote + "\n\n```health-viz\ntype: activity-rings\nheight: 240\n```\n"
        let result = try await webView.callAsyncJavaScript(
            "return [window.renderHealthMdNote(payload), document.querySelectorAll('.health-md-error').length];",
            arguments: ["payload": ["source": note, "theme": "light", "strings": [:]]],
            contentWorld: .page
        ) as? [Any]
        let values = try XCTUnwrap(result)
        XCTAssertEqual(values[0] as? Int, 1)
        XCTAssertEqual(values[1] as? Int, 0)
    }

    func testObsidianPageExplainsNonHealthNotes() async throws {
        let webView = try await loadObsidianPage()
        let result = try await webView.callAsyncJavaScript(
            "return [window.renderHealthMdNote(payload), document.getElementById('note').textContent];",
            arguments: ["payload": ["source": "# Shopping list\n\n- milk", "theme": "light", "strings": ["noData": "NO DATA"]]],
            contentWorld: .page
        ) as? [Any]
        let values = try XCTUnwrap(result)
        XCTAssertEqual(values[0] as? Int, 0)
        XCTAssertEqual(values[1] as? String, "NO DATA")
    }

    /// Synthetic reference exports (apps/apple/docs/reference/generated/core).
    private static func referenceExport(_ name: String) throws -> String {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // Views
            .deletingLastPathComponent() // HealthMdTests
            .deletingLastPathComponent() // apps/apple
            .appendingPathComponent("docs/reference/generated/core/\(name)")
        return try String(contentsOf: url, encoding: .utf8)
    }

    func testObsidianPageShowsOneSummaryCardPerMetricWithData() async throws {
        let webView = try await loadObsidianPage()
        let result = try await webView.callAsyncJavaScript(
            """
            window.renderHealthMdNote(payload);
            const pills = Array.from(document.querySelectorAll('.health-md-summary-card .health-md-summary-pill'), e => e.textContent);
            return [pills, document.querySelectorAll('.hm-summary-grid .health-md-error').length];
            """,
            arguments: ["payload": ["source": try Self.referenceExport("summary-day.md"), "theme": "light", "strings": [:]]],
            contentWorld: .page
        ) as? [Any]
        let values = try XCTUnwrap(result)
        let pills = try XCTUnwrap(values[0] as? [String])
        // heart rate, steps, sleep, active calories, HRV, blood oxygen, respiratory rate
        XCTAssertEqual(pills.count, 7, "\(pills)")
        XCTAssertTrue(pills.contains("SLEEP"))
        XCTAssertTrue(pills.contains("ACTIVITY"))
        XCTAssertEqual(values[1] as? Int, 0, "Cards without data are dropped, not shown as errors")
    }

    func testObsidianPageDoesNotRepeatTitlesTheChartDrawsItself() async throws {
        let webView = try await loadObsidianPage()
        let result = try await webView.callAsyncJavaScript(
            """
            window.renderHealthMdNote(payload);
            const titles = Array.from(document.querySelectorAll('.hm-block-title'), e => e.textContent);
            return [titles, document.querySelectorAll('canvas').length];
            """,
            arguments: ["payload": ["source": try Self.referenceExport("summary-day.md"), "theme": "light", "strings": [:]]],
            contentWorld: .page
        ) as? [Any]
        let values = try XCTUnwrap(result)
        let titles = try XCTUnwrap(values[0] as? [String])
        XCTAssertFalse(titles.contains("Mood day timeline"), "The mood chart draws its own title: \(titles)")
        XCTAssertTrue(titles.contains("Heart range"), "\(titles)")
    }

    func testObsidianPageClipsEmptyCanvasSpaceUnderShortWorkoutLog() async throws {
        let webView = try await loadObsidianPage()
        let result = try await webView.callAsyncJavaScript(
            """
            window.renderHealthMdNote(payload);
            const canvas = Array.from(document.querySelectorAll('.hm-block')).find(b => (b.querySelector('.hm-block-title') || {}).textContent === 'Workout log').querySelector('canvas');
            return [canvas.parentElement.getBoundingClientRect().height, canvas.getBoundingClientRect().height];
            """,
            arguments: ["payload": ["source": try Self.referenceExport("summary-day-bases.md"), "theme": "light", "strings": [:]]],
            contentWorld: .page
        ) as? [Any]
        let values = try XCTUnwrap(result)
        let shown = try XCTUnwrap(values[0] as? Double)
        let canvasHeight = try XCTUnwrap(values[1] as? Double)
        XCTAssertLessThan(shown, canvasHeight - 24, "Three workouts leave most of the 240pt canvas empty")
        XCTAssertGreaterThan(shown, 3 * 28, "Every workout row stays visible")
    }

    func testObsidianPageUsesAppBackgroundAndKeepsScrollOnThemeChange() async throws {
        let webView = try await loadObsidianPage()
        let result = try await webView.callAsyncJavaScript(
            """
            window.renderHealthMdNote(payload);
            const target = Math.min(400, document.documentElement.scrollHeight - window.innerHeight);
            window.scrollTo(0, target);
            window.setHealthMdNoteTheme('dark', '#0e0e11');
            return [target, window.scrollY, getComputedStyle(document.body).backgroundColor, getComputedStyle(document.documentElement).backgroundColor];
            """,
            arguments: ["payload": ["source": try Self.referenceExport("summary-day.md"), "theme": "light", "background": "#f2f2f5", "strings": [:]]],
            contentWorld: .page
        ) as? [Any]
        let values = try XCTUnwrap(result)
        let target = try XCTUnwrap(values[0] as? Double)
        XCTAssertGreaterThan(target, 100, "The note must be long enough to scroll")
        XCTAssertEqual(try XCTUnwrap(values[1] as? Double), target, accuracy: 1, "Theme change keeps the reader's place")
        XCTAssertEqual(values[2] as? String, "rgb(14, 14, 17)")
        XCTAssertEqual(values[3] as? String, "rgb(14, 14, 17)")
    }

    func testObsidianBackgroundHexResolvesAppPalette() {
        XCTAssertEqual(ObsidianPluginNotePreview.hex(GlassPalette.light.bg, isDark: false), "#f2f2f5")
        XCTAssertEqual(ObsidianPluginNotePreview.hex(GlassPalette.dark.bg, isDark: true), "#0e0e11")
    }

    private func loadObsidianPage() async throws -> WKWebView {
        let pageURL = try XCTUnwrap(ObsidianPluginNotePreview.pageURL, "The page must ship in the app bundle")
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 800), configuration: configuration)
        let delegate = PageLoadDelegate()
        webView.navigationDelegate = delegate
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            delegate.continuation = continuation
            webView.loadFileURL(pageURL, allowingReadAccessTo: pageURL.deletingLastPathComponent())
        }
        let ready = try await webView.callAsyncJavaScript(
            "return typeof window.HealthMdPluginVisualizations.parseMarkdownNote === 'function';",
            contentWorld: .page
        ) as? Bool
        XCTAssertEqual(ready, true)
        return webView
    }
}

@MainActor
private final class PageLoadDelegate: NSObject, WKNavigationDelegate {
    var continuation: CheckedContinuation<Void, Error>?

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        continuation?.resume()
        continuation = nil
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        continuation?.resume(throwing: error)
        continuation = nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        continuation?.resume(throwing: error)
        continuation = nil
    }
}
#endif
