import Foundation
import SwiftUI
import UniformTypeIdentifiers
import WebKit

/// Routes Markdown around Quick Look because iOS can classify the `.md` extension
/// as a game ROM instead of a text document.
enum ExportFilePreviewRoute: Equatable {
    case inAppMarkdown
    case quickLook

    static func route(for url: URL) -> Self {
        switch url.pathExtension.lowercased() {
        case "md", "markdown": return .inAppMarkdown
        default: return .quickLook
        }
    }
}

struct ExportedMarkdownPresentation: Identifiable {
    let id = UUID()
    let target: ExportPresentationTarget
}

struct ExportedMarkdownViewer: View {
    private static let richPreviewByteLimit = 1_000_000

    enum DisplayMode: Hashable {
        case preview
        case source
        /// The note as the Health.md Visualizations Obsidian plugin renders it.
        case obsidian
    }

    let target: ExportPresentationTarget
    /// FileViewerG is a pushed page (Back, no Done). The current call sites (export
    /// result, status banner, folder browser) are modal, so by default the viewer hosts
    /// itself in a stack with a Back-styled dismiss; pass `false` to push it.
    var presentedModally = true

    @State private var document: ExportedMarkdownDocument?
    @State private var errorMessage: String?
    @State private var isLoading = true
    @State private var displayMode: DisplayMode = .preview
    @State private var loadRequestID = UUID()
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    private var glassPalette: GlassPalette {
        .resolved(colorScheme: colorScheme, reduceTransparency: reduceTransparency)
    }

    private var pageBackground: Color { glassPalette.bg }

    var body: some View {
        Group {
            if presentedModally {
                GlassModalBackStack(backIdentifier: AccessibilityID.ExportedFile.done) { page }
            } else {
                page
            }
        }
        // Fill the whole sheet, safe areas included, so no differently-coloured strip
        // shows under the web view at the bottom.
        .background(pageBackground.ignoresSafeArea())
        .glassTheme()
        // Debug UI-test launches may force the appearance (`-UITEST_COLOR_SCHEME`); nil otherwise.
        .preferredColorScheme(TestMode.changelogColorScheme.flatMap { $0 == "dark" ? ColorScheme.dark : ColorScheme.light })
        .accessibilityIdentifier(AccessibilityID.ExportedFile.viewer)
        .task(id: loadRequestID) {
            await loadDocument()
        }
    }

    private var page: some View {
            Group {
                if isLoading {
                    ProgressView("Loading exported file…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .accessibilityIdentifier(AccessibilityID.ExportedFile.loading)
                } else if let errorMessage {
                    ContentUnavailableView {
                        Label("Couldn’t Open File", systemImage: "doc.badge.exclamationmark")
                    } description: {
                        Text(errorMessage)
                    } actions: {
                        Button("Try Again") {
                            loadRequestID = UUID()
                        }
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier(AccessibilityID.ExportedFile.retry)
                    }
                } else if let document {
                    documentView(document)
                }
            }
            .background(pageBackground)
            .navigationTitle(target.fileURL.lastPathComponent)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let document {
                    ToolbarItem(placement: .confirmationAction) {
                        let item = ExportedMarkdownShareItem(name: target.fileURL.lastPathComponent, source: document.source)
                        ShareLink(item: item, preview: SharePreview(item.name)) {
                            Text("Share")
                        }
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("exportedFile.share")
                    }
                }
            }
    }

    @ViewBuilder
    private func documentView(_ document: ExportedMarkdownDocument) -> some View {
        VStack(spacing: 0) {
            if document.hasRichPreview {
                GlassSegmentedControl(
                    segments: [
                        .init(value: .preview, title: String(localized: "Preview")),
                        .init(value: .source, title: String(localized: "Source")),
                        .init(value: .obsidian, title: String(localized: "Obsidian"))
                    ],
                    selection: $displayMode
                )
                .padding(.horizontal, Spacing.s4)
                .padding(.vertical, Spacing.s3)
                .accessibilityIdentifier(AccessibilityID.ExportedFile.displayMode)
            } else {
                Label(
                    "This export is too large for rich preview. The complete source is shown instead.",
                    systemImage: "doc.text"
                )
                .glassFont(.caption)
                .foregroundStyle(glassPalette.sec)
                .padding(Spacing.s3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(glassPalette.surface2)
                .accessibilityIdentifier(AccessibilityID.ExportedFile.largeFileNotice)
            }

            Rectangle().fill(glassPalette.line).frame(height: 1)

            if displayMode == .preview, document.hasRichPreview {
                ExportedMarkdownRenderedView(blocks: document.blocks)
            } else if displayMode == .obsidian, document.hasRichPreview {
                ObsidianPluginNotePreview(
                    source: document.source,
                    isDark: colorScheme == .dark,
                    backgroundHex: ObsidianPluginNotePreview.hex(pageBackground, isDark: colorScheme == .dark)
                )
                .background(pageBackground.ignoresSafeArea())
                .ignoresSafeArea(.container, edges: .bottom)
                .accessibilityIdentifier(AccessibilityID.ExportedFile.obsidian)
            } else {
                ScrollView([.horizontal, .vertical]) {
                    Text(document.source.isEmpty ? "This file is empty." : document.source)
                        .font(.system(.body, design: .monospaced))
                        .foregroundStyle(glassPalette.text)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: true, vertical: false)
                        .padding(Spacing.s4)
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                        .accessibilityIdentifier(AccessibilityID.ExportedFile.source)
                }
                .background(pageBackground)
            }
        }
    }

    private func loadDocument() async {
        isLoading = true
        errorMessage = nil

        let fileURL = target.fileURL
        let securityScopedRootURL = target.securityScopedRootURL

        do {
            let payload = try await Task.detached(priority: .userInitiated) {
                let startedSecurityScope = securityScopedRootURL?.startAccessingSecurityScopedResource() ?? false
                defer {
                    if startedSecurityScope {
                        securityScopedRootURL?.stopAccessingSecurityScopedResource()
                    }
                }

                let values = try fileURL.resourceValues(forKeys: [.isDirectoryKey])
                guard values.isDirectory != true else {
                    throw ExportedMarkdownReaderError.isDirectory
                }

                let data = try Data(contentsOf: fileURL, options: .mappedIfSafe)
                guard let source = String(data: data, encoding: .utf8) else {
                    throw ExportedMarkdownReaderError.invalidUTF8
                }
                return ExportedMarkdownPayload(source: source, byteCount: data.count)
            }.value

            guard !Task.isCancelled else { return }
            let hasRichPreview = payload.byteCount <= Self.richPreviewByteLimit
            document = ExportedMarkdownDocument(
                source: payload.source,
                blocks: hasRichPreview ? ExportedMarkdownParser.parse(payload.source) : [],
                hasRichPreview: hasRichPreview
            )
            displayMode = hasRichPreview ? .preview : .source
            isLoading = false
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            document = nil
            errorMessage = error.localizedDescription
            isLoading = false
        }
    }
}

/// FileViewerG Share: the loaded file's exact text under its original filename. Built
/// from the bytes already read, so sharing needs no further folder access.
nonisolated struct ExportedMarkdownShareItem: Transferable, Sendable {
    let name: String
    let source: String

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .plainText) { item in Data(item.source.utf8) }
            .suggestedFileName { $0.name }
    }
}

private struct ExportedMarkdownPayload: Sendable {
    let source: String
    let byteCount: Int
}

private enum ExportedMarkdownReaderError: LocalizedError {
    case isDirectory
    case invalidUTF8

    var errorDescription: String? {
        switch self {
        case .isDirectory:
            return "The selected item is a folder, not a Markdown file."
        case .invalidUTF8:
            return "This file isn’t valid UTF-8 text."
        }
    }
}

struct ExportedMarkdownDocument {
    let source: String
    let blocks: [ExportedMarkdownBlock]
    let hasRichPreview: Bool
}

struct ExportedMarkdownBlock: Identifiable, Equatable {
    enum Kind: Equatable {
        case heading(level: Int)
        case paragraph
        case bullet(level: Int)
        case numbered(marker: String, level: Int)
        case code(language: String?)
        case table
        case metadata
        case divider
    }

    let id: Int
    let kind: Kind
    let text: String
}

enum ExportedMarkdownParser {
    static func parse(_ source: String) -> [ExportedMarkdownBlock] {
        let lines = source.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var blocks: [ExportedMarkdownBlock] = []
        var paragraphLines: [String] = []
        var index = 0
        var nextID = 0

        func append(_ kind: ExportedMarkdownBlock.Kind, _ text: String = "") {
            blocks.append(ExportedMarkdownBlock(id: nextID, kind: kind, text: text))
            nextID += 1
        }

        func flushParagraph() {
            guard !paragraphLines.isEmpty else { return }
            append(.paragraph, paragraphLines.joined(separator: " "))
            paragraphLines.removeAll(keepingCapacity: true)
        }

        if lines.first?.trimmingCharacters(in: .whitespaces) == "---" {
            var metadata: [String] = []
            index = 1
            while index < lines.count,
                  lines[index].trimmingCharacters(in: .whitespaces) != "---" {
                metadata.append(lines[index])
                index += 1
            }
            if index < lines.count {
                append(.metadata, metadata.joined(separator: "\n"))
                index += 1
            } else {
                index = 0
            }
        }

        while index < lines.count {
            let line = lines[index]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                flushParagraph()
                index += 1
                continue
            }

            if trimmed.hasPrefix("```") {
                flushParagraph()
                let language = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                var codeLines: [String] = []
                index += 1
                while index < lines.count,
                      !lines[index].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                    codeLines.append(lines[index])
                    index += 1
                }
                if index < lines.count { index += 1 }
                append(.code(language: language.isEmpty ? nil : language), codeLines.joined(separator: "\n"))
                continue
            }

            let headingLevel = trimmed.prefix { $0 == "#" }.count
            if (1...6).contains(headingLevel),
               trimmed.dropFirst(headingLevel).first == " " {
                flushParagraph()
                append(.heading(level: headingLevel), String(trimmed.dropFirst(headingLevel + 1)))
                index += 1
                continue
            }

            if trimmed == "---" || trimmed == "***" || trimmed == "___" {
                flushParagraph()
                append(.divider)
                index += 1
                continue
            }

            if trimmed.hasPrefix("|") {
                flushParagraph()
                var tableLines: [String] = []
                while index < lines.count,
                      lines[index].trimmingCharacters(in: .whitespaces).hasPrefix("|") {
                    tableLines.append(lines[index].trimmingCharacters(in: .whitespaces))
                    index += 1
                }
                append(.table, tableLines.joined(separator: "\n"))
                continue
            }

            let indentation = line.prefix { $0 == " " }.count
            let listLevel = max(0, indentation / 2)
            if let bulletText = bulletText(from: trimmed) {
                flushParagraph()
                append(.bullet(level: listLevel), bulletText)
                index += 1
                continue
            }

            if let numbered = numberedListItem(from: trimmed) {
                flushParagraph()
                append(.numbered(marker: numbered.marker, level: listLevel), numbered.text)
                index += 1
                continue
            }

            paragraphLines.append(trimmed)
            index += 1
        }

        flushParagraph()
        return blocks
    }

    private static func bulletText(from line: String) -> String? {
        for prefix in ["- ", "* ", "+ "] where line.hasPrefix(prefix) {
            return String(line.dropFirst(prefix.count))
        }
        return nil
    }

    private static func numberedListItem(from line: String) -> (marker: String, text: String)? {
        guard let separator = line.firstIndex(of: ".") else { return nil }
        let marker = String(line[..<separator])
        guard !marker.isEmpty,
              marker.allSatisfy(\.isNumber),
              line.index(after: separator) < line.endIndex,
              line[line.index(after: separator)] == " " else { return nil }
        return (marker + ".", String(line[line.index(separator, offsetBy: 2)...]))
    }
}

private struct ExportedMarkdownRenderedView: View {
    let blocks: [ExportedMarkdownBlock]

    @Environment(\.glassPalette) private var palette

    private var primaryText: Color { palette.text }
    private var secondaryText: Color { palette.sec }
    private var mutedText: Color { palette.muted }
    private var pageBackground: Color { palette.bg }
    private var blockBackground: Color { palette.surface }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Spacing.s3) {
                if blocks.isEmpty {
                    Text("This file is empty.")
                        .foregroundStyle(secondaryText)
                } else {
                    ForEach(blocks) { block in
                        blockView(block)
                    }
                }
            }
            .padding(Spacing.s4)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(pageBackground)
        .accessibilityIdentifier(AccessibilityID.ExportedFile.rendered)
    }

    @ViewBuilder
    private func blockView(_ block: ExportedMarkdownBlock) -> some View {
        switch block.kind {
        case .heading(let level):
            Text(inlineMarkdown(block.text))
                .font(headingFont(level: level))
                .fontWeight(.semibold)
                .foregroundStyle(primaryText)
                .textSelection(.enabled)
                .accessibilityAddTraits(.isHeader)

        case .paragraph:
            Text(inlineMarkdown(block.text))
                .font(.body)
                .foregroundStyle(primaryText)
                .textSelection(.enabled)

        case .bullet(let level):
            HStack(alignment: .firstTextBaseline, spacing: Spacing.s2) {
                Text("•")
                    .accessibilityHidden(true)
                Text(inlineMarkdown(block.text))
                    .textSelection(.enabled)
            }
            .font(.body)
            .foregroundStyle(primaryText)
            .padding(.leading, CGFloat(level) * Spacing.s4)
            .accessibilityElement(children: .combine)

        case .numbered(let marker, let level):
            HStack(alignment: .firstTextBaseline, spacing: Spacing.s2) {
                Text(marker)
                    .foregroundStyle(secondaryText)
                Text(inlineMarkdown(block.text))
                    .textSelection(.enabled)
            }
            .font(.body)
            .foregroundStyle(primaryText)
            .padding(.leading, CGFloat(level) * Spacing.s4)
            .accessibilityElement(children: .combine)

        case .code(let language):
            VStack(alignment: .leading, spacing: Spacing.s2) {
                if let language {
                    Text(language.uppercased())
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(mutedText)
                }
                Text(block.text)
                    .font(.system(.callout, design: .monospaced))
                    .foregroundStyle(primaryText)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .padding(Spacing.s3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(blockBackground)
            .clipShape(RoundedRectangle(cornerRadius: GeistRadius.sm))

        case .table:
            ScrollView(.horizontal) {
                Text(block.text)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(primaryText)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(Spacing.s3)
            }
            .background(blockBackground)
            .clipShape(RoundedRectangle(cornerRadius: GeistRadius.sm))

        case .metadata:
            DisclosureGroup {
                Text(block.text)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(secondaryText)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, Spacing.s2)
            } label: {
                Label("Export Metadata", systemImage: "info.circle")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(primaryText)
            }
            .padding(Spacing.s3)
            .background(blockBackground)
            .clipShape(RoundedRectangle(cornerRadius: GeistRadius.sm))

        case .divider:
            Divider()
        }
    }

    private func inlineMarkdown(_ source: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace,
            failurePolicy: .returnPartiallyParsedIfPossible
        )
        return (try? AttributedString(markdown: source, options: options)) ?? AttributedString(source)
    }

    private func headingFont(level: Int) -> Font {
        switch level {
        case 1: return .title
        case 2: return .title2
        case 3: return .title3
        default: return .headline
        }
    }
}

/// The exported note rendered by the Health.md Visualizations Obsidian plugin itself.
///
/// The page and plugin code are bundled resources generated from the plugin source
/// (`apps/website/scripts/build-plugin-visualizations.mjs`), so a plugin update reaches
/// this tab through the same `visualizations:sync` step as the website. The note is
/// parsed by the plugin's own Markdown/Bases parser inside a non-persistent web view
/// that loads only local files; nothing leaves the device.
struct ObsidianPluginNotePreview: UIViewRepresentable {
    static let pageResource = "obsidian-note-preview"

    let source: String
    let isDark: Bool
    /// The viewer's page colour as `#rrggbb`, so the note and its charts sit on the
    /// same background as the rest of the app.
    var backgroundHex: String?

    static var pageURL: URL? {
        Bundle.main.url(forResource: pageResource, withExtension: "html")
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.navigationDelegate = context.coordinator
        context.coordinator.webView = webView
        context.coordinator.update(source: source, isDark: isDark, background: backgroundHex)
        if let pageURL = Self.pageURL {
            webView.loadFileURL(pageURL, allowingReadAccessTo: pageURL.deletingLastPathComponent())
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.update(source: source, isDark: isDark, background: backgroundHex)
    }

    /// `#rrggbb` for an opaque colour resolved in the given appearance.
    static func hex(_ color: Color, isDark: Bool) -> String? {
        let traits = UITraitCollection(userInterfaceStyle: isDark ? .dark : .light)
        let resolved = UIColor(color).resolvedColor(with: traits)
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        guard resolved.getRed(&red, green: &green, blue: &blue, alpha: &alpha), alpha >= 0.999 else { return nil }
        func byte(_ value: CGFloat) -> Int { Int((min(max(value, 0), 1) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.navigationDelegate = nil
        webView.stopLoading()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        weak var webView: WKWebView?
        private var source = ""
        private var isDark = false
        private var background: String?
        private var renderedSource: String?
        private var renderedTheme: String?
        private var pageLoaded = false

        func update(source: String, isDark: Bool, background: String?) {
            self.source = source
            self.isDark = isDark
            self.background = background
            renderIfNeeded()
        }

        private var themeKey: String { "\(isDark ? "dark" : "light") \(background ?? "")" }

        private func renderIfNeeded() {
            guard pageLoaded, let webView else { return }
            if renderedSource != source {
                renderedSource = source
                renderedTheme = themeKey
                let payload: [String: Any] = [
                    "source": source,
                    "theme": isDark ? "dark" : "light",
                    "background": background ?? "",
                    "strings": Self.localizedStrings,
                ]
                webView.callAsyncJavaScript(
                    "return window.renderHealthMdNote(payload);",
                    arguments: ["payload": payload],
                    in: nil,
                    in: .page,
                    completionHandler: nil
                )
            } else if renderedTheme != themeKey {
                renderedTheme = themeKey
                webView.callAsyncJavaScript(
                    "window.setHealthMdNoteTheme(theme, background);",
                    arguments: ["theme": isDark ? "dark" : "light", "background": background ?? ""],
                    in: nil,
                    in: .page,
                    completionHandler: nil
                )
            }
        }

        private static var localizedStrings: [String: String] {
            [
                "subtitle": String(localized: "Rendered by the Health.md Visualizations plugin for Obsidian."),
                "noData": String(localized: "This file has no Health.md data to visualize."),
                "unavailable": String(localized: "Visualizations are unavailable."),
                "rollupOnly": String(localized: "This chart needs Health.md roll-up summaries."),
                "multiDayOnly": String(localized: "This chart compares several days; this note has one."),
                "needsSamples": String(localized: "This chart needs sample rows this note doesn’t include."),
            ]
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            pageLoaded = true
            renderedSource = nil
            renderIfNeeded()
        }

        /// Only the bundled page may load; links in the note never navigate the preview.
        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
        ) {
            let requested = navigationAction.request.url?.standardizedFileURL
            let allowed = requested != nil && requested == ObsidianPluginNotePreview.pageURL?.standardizedFileURL
            decisionHandler(allowed ? .allow : .cancel)
        }
    }
}
