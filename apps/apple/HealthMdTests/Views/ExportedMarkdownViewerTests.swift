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
