import Foundation

// MARK: - Model

/// One version from `CHANGELOG.md` (Keep a Changelog shape). It may be newer than the running app
/// (notes written ahead); `ChangelogVersion` hides those.
nonisolated struct ChangelogRelease: Equatable, Identifiable {
    let version: String
    /// The `YYYY-MM-DD` date from the heading, when present and valid.
    let date: DateComponents?
    let sections: [ChangelogSection]

    var id: String { version }
    var hasMedia: Bool { sections.contains { $0.entries.contains { $0.media != nil } } }
}

nonisolated struct ChangelogSection: Equatable {
    enum Kind: Equatable {
        case added, changed, fixed, removed, security
        /// Any other heading (for example "Mac companion"); shown with its own title after the known kinds.
        case other
    }

    let kind: Kind
    /// The heading as written in the file ("Added", "Privacy and Security", or "" for bullets without a heading).
    let title: String
    let entries: [ChangelogEntry]
}

nonisolated struct ChangelogEntry: Equatable {
    /// Display text: PR refs, link URLs, inline-code backticks and bold markers removed.
    let text: String
    let media: ChangelogMedia?
}

nonisolated struct ChangelogMedia: Equatable {
    enum Kind: String, Equatable { case image, gif, video }

    let kind: Kind
    /// The path as written; resolved against the bundle by its file name.
    let path: String
    let alt: String
    /// The author's default: closed until the reader opens it.
    let collapsed: Bool
    /// Width / height, when the author gave `aspect=W:H`.
    let aspectRatio: Double?
    /// Display duration such as `0:14`.
    let duration: String?
}

// MARK: - Parser

/// A small, dependency-free parser for the Keep a Changelog subset Health.md writes.
/// It never throws: unknown lines are ignored, so malformed input yields fewer entries, not a crash.
nonisolated enum ChangelogParser {
    static func parse(_ markdown: String) -> [ChangelogRelease] {
        var releases: [ChangelogRelease] = []
        var current: ReleaseBuilder?

        func finishRelease() {
            if let built = current?.build() { releases.append(built) }
            current = nil
        }

        for rawLine in markdown.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
            let line = rawLine.replacingOccurrences(of: "\t", with: "    ")
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.hasPrefix("## ") && !trimmed.hasPrefix("### ") {
                finishRelease()
                current = ReleaseBuilder(heading: String(trimmed.dropFirst(3)))
                continue
            }
            guard current != nil else { continue }
            if trimmed.hasPrefix("# ") {
                // A new top-level title ends the release list.
                finishRelease()
                continue
            }
            current?.consume(line: line, trimmed: trimmed)
        }
        finishRelease()
        return releases
    }

    // MARK: Heading

    /// `[4.0.2] - 2026-11-30`, `4.0.2 - 2026-11-30`, `[4.0.2]` (undated: notes written ahead of the
    /// release); nil for a legacy `[Unreleased]` heading or junk.
    static func parseHeading(_ heading: String) -> (version: String, date: DateComponents?)? {
        var rest = heading.trimmingCharacters(in: .whitespaces)
        var version: String
        if rest.hasPrefix("["), let close = rest.firstIndex(of: "]") {
            version = String(rest[rest.index(after: rest.startIndex)..<close])
            rest = String(rest[rest.index(after: close)...])
            // `[4.0.2](https://…)` compare links.
            if rest.hasPrefix("("), let end = rest.firstIndex(of: ")") {
                rest = String(rest[rest.index(after: end)...])
            }
        } else {
            let parts = rest.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true)
            guard let first = parts.first else { return nil }
            version = String(first)
            rest = parts.count > 1 ? String(parts[1]) : ""
        }
        version = version.trimmingCharacters(in: .whitespaces)
        if version.lowercased().hasPrefix("v"), version.dropFirst().first?.isNumber == true {
            version.removeFirst()
        }
        guard !version.isEmpty, version.lowercased() != "unreleased",
              version.first?.isNumber == true else { return nil }

        let dateText = rest.trimmingCharacters(in: CharacterSet(charactersIn: " -–—"))
        return (version, parseDate(dateText))
    }

    static func parseDate(_ text: String) -> DateComponents? {
        let parts = text.prefix(10).split(separator: "-")
        guard text.count >= 10, parts.count == 3,
              let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]),
              (1...12).contains(month), (1...31).contains(day), year > 1900 else { return nil }
        return DateComponents(year: year, month: month, day: day)
    }

    // MARK: Sections

    static func sectionKind(for title: String) -> ChangelogSection.Kind {
        switch title.trimmingCharacters(in: .whitespaces).lowercased() {
        case "added", "new", "new features", "features": return .added
        case "changed", "improved", "improvements": return .changed
        case "fixed", "fixes", "bug fixes": return .fixed
        case "removed": return .removed
        case "security": return .security
        default: return .other
        }
    }

    // MARK: Media

    /// `![alt](path "video collapsed aspect=9:16 duration=0:14")`
    static func parseMedia(_ line: String) -> ChangelogMedia? {
        let text = line.trimmingCharacters(in: .whitespaces)
        guard text.hasPrefix("!["), let altEnd = text.range(of: "]("), text.hasSuffix(")") else { return nil }
        let alt = String(text[text.index(text.startIndex, offsetBy: 2)..<altEnd.lowerBound])
        let inner = String(text[altEnd.upperBound..<text.index(before: text.endIndex)])
            .trimmingCharacters(in: .whitespaces)

        var path = inner
        var flags: [String] = []
        if let quote = inner.firstIndex(of: "\"") {
            path = String(inner[..<quote]).trimmingCharacters(in: .whitespaces)
            flags = inner[inner.index(after: quote)...]
                .replacingOccurrences(of: "\"", with: "")
                .split(separator: " ")
                .map { String($0).lowercased() }
        }
        guard !path.isEmpty, !path.contains(" ") else { return nil }

        var kind: ChangelogMedia.Kind?
        var collapsed = false
        var aspect: Double?
        var duration: String?
        for flag in flags {
            switch flag {
            case "image": kind = .image
            case "gif": kind = .gif
            case "video": kind = .video
            case "collapsed": collapsed = true
            default:
                if flag.hasPrefix("aspect=") {
                    aspect = parseAspect(String(flag.dropFirst("aspect=".count)))
                } else if flag.hasPrefix("duration=") {
                    let value = String(flag.dropFirst("duration=".count))
                    if !value.isEmpty { duration = value }
                }
            }
        }
        return ChangelogMedia(
            kind: kind ?? inferredKind(path: path),
            path: path,
            alt: alt,
            collapsed: collapsed,
            aspectRatio: aspect,
            duration: duration
        )
    }

    static func parseAspect(_ text: String) -> Double? {
        let parts = text.split(separator: ":")
        if parts.count == 2, let w = Double(parts[0]), let h = Double(parts[1]), w > 0, h > 0 { return w / h }
        if parts.count == 1, let value = Double(parts[0]), value > 0 { return value }
        return nil
    }

    static func inferredKind(path: String) -> ChangelogMedia.Kind {
        switch (path as NSString).pathExtension.lowercased() {
        case "mp4", "mov", "m4v": return .video
        case "gif": return .gif
        default: return .image
        }
    }

    // MARK: Display text

    /// Strips PR/issue refs such as ` (#452)` or ` (#414, #516)`, keeps link text without its URL,
    /// and removes inline-code backticks and `**bold**` markers.
    static func displayText(_ text: String) -> String {
        var result = text
        // [text](url) -> text
        result = result.replacingOccurrences(
            of: #"\[([^\]]*)\]\([^)\s]*\)"#, with: "$1", options: .regularExpression
        )
        // (#452), (#465, #471, #514), (PR #12)
        result = result.replacingOccurrences(
            of: #"\s*\((?:PR\s*)?#\d+(?:\s*,\s*(?:PR\s*)?#\d+)*\)"#, with: "", options: .regularExpression
        )
        result = result.replacingOccurrences(of: "**", with: "")
        result = result.replacingOccurrences(of: "`", with: "")
        result = result.replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
        return result.trimmingCharacters(in: .whitespaces)
    }

    // MARK: Builder

    private struct ReleaseBuilder {
        let version: String?
        let date: DateComponents?
        var sections: [(kind: ChangelogSection.Kind, title: String, entries: [EntryBuilder])] = []
        var openEntry: EntryBuilder?

        struct EntryBuilder {
            var text: String
            var media: ChangelogMedia?
        }

        init(heading: String) {
            let parsed = ChangelogParser.parseHeading(heading)
            version = parsed?.version
            date = parsed?.date
        }

        mutating func consume(line: String, trimmed: String) {
            guard version != nil else { return }  // Unreleased or unparseable heading: skip its body.
            if trimmed.hasPrefix("### ") {
                flushEntry()
                let title = String(trimmed.dropFirst(4)).trimmingCharacters(in: .whitespaces)
                sections.append((ChangelogParser.sectionKind(for: title), title, []))
                return
            }
            if trimmed.isEmpty { return }
            if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed == "-" || trimmed == "*" {
                flushEntry()
                openEntry = EntryBuilder(text: String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces))
                return
            }
            guard openEntry != nil else { return }  // Prose outside a bullet is ignored.
            if trimmed.hasPrefix("!["), line.first == " ", let media = ChangelogParser.parseMedia(trimmed) {
                // At most one media per entry; later ones are ignored.
                if openEntry?.media == nil { openEntry?.media = media }
                return
            }
            if line.first == " " {
                openEntry?.text += " " + trimmed  // Wrapped continuation line.
            }
        }

        mutating func flushEntry() {
            guard let entry = openEntry else { return }
            openEntry = nil
            if sections.isEmpty { sections.append((.other, "", [])) }
            sections[sections.count - 1].entries.append(entry)
        }

        mutating func build() -> ChangelogRelease? {
            flushEntry()
            guard let version else { return nil }
            var merged: [ChangelogSection] = []
            for section in sections {
                let entries = section.entries.compactMap { entry -> ChangelogEntry? in
                    let text = ChangelogParser.displayText(entry.text)
                    guard !text.isEmpty else { return nil }
                    return ChangelogEntry(text: text, media: entry.media)
                }
                guard !entries.isEmpty else { continue }
                if section.kind != .other, let index = merged.firstIndex(where: { $0.kind == section.kind }) {
                    let existing = merged[index]
                    merged[index] = ChangelogSection(kind: existing.kind, title: existing.title, entries: existing.entries + entries)
                } else if section.kind == .other,
                          let index = merged.firstIndex(where: { $0.kind == .other && $0.title == section.title }) {
                    let existing = merged[index]
                    merged[index] = ChangelogSection(kind: .other, title: existing.title, entries: existing.entries + entries)
                } else {
                    merged.append(ChangelogSection(kind: section.kind, title: section.title, entries: entries))
                }
            }
            guard !merged.isEmpty else { return nil }
            let order: [ChangelogSection.Kind] = [.added, .changed, .fixed, .removed, .security, .other]
            let sorted = merged.enumerated().sorted { lhs, rhs in
                let l = order.firstIndex(of: lhs.element.kind) ?? order.count
                let r = order.firstIndex(of: rhs.element.kind) ?? order.count
                return l == r ? lhs.offset < rhs.offset : l < r
            }.map(\.element)
            return ChangelogRelease(version: version, date: date, sections: sorted)
        }
    }
}

// MARK: - Versions

nonisolated enum ChangelogVersion {
    /// Numeric dotted comparison: "3.2" == "3.2.0" < "3.2.1" < "3.10".
    static func compare(_ lhs: String, _ rhs: String) -> ComparisonResult {
        let l = components(lhs), r = components(rhs)
        for index in 0..<max(l.count, r.count) {
            let a = index < l.count ? l[index] : 0
            let b = index < r.count ? r[index] : 0
            if a != b { return a < b ? .orderedAscending : .orderedDescending }
        }
        return .orderedSame
    }

    private static func components(_ version: String) -> [Int] {
        version.split(separator: ".").map { Int($0.prefix(while: \.isNumber)) ?? 0 }
    }
}

extension ChangelogVersion {
    /// Releases a person updating from `lastSeen` to `current` has not seen, newest first.
    /// Without a seen version only the running version's release qualifies.
    nonisolated static func unseen(in releases: [ChangelogRelease], lastSeen: String?, current: String) -> [ChangelogRelease] {
        releases.filter { release in
            guard ChangelogVersion.compare(release.version, current) != .orderedDescending else { return false }
            guard let lastSeen else { return ChangelogVersion.compare(release.version, current) == .orderedSame }
            return ChangelogVersion.compare(release.version, lastSeen) == .orderedDescending
        }
        .sorted { ChangelogVersion.compare($0.version, $1.version) == .orderedDescending }
    }

    /// Every release up to the running version, newest first; a later version is never shown.
    nonisolated static func history(in releases: [ChangelogRelease], current: String) -> [ChangelogRelease] {
        releases
            .filter { ChangelogVersion.compare($0.version, current) != .orderedDescending }
            .sorted { ChangelogVersion.compare($0.version, $1.version) == .orderedDescending }
    }
}

// MARK: - Loading

nonisolated enum ChangelogLoader {
    /// Resource names to try, most specific first: `CHANGELOG.pt-BR`, `CHANGELOG.pt`, …, then `CHANGELOG`.
    static func candidateNames(preferredLanguages: [String]) -> [String] {
        var names: [String] = []
        for language in preferredLanguages {
            let normalized = language.replacingOccurrences(of: "_", with: "-")
            var parts = normalized.split(separator: "-").map(String.init)
            // English is the base file; stop at the first English preference.
            if parts.first?.lowercased() == "en" { break }
            // Drop a region suffix progressively: zh-Hans-CN -> zh-Hans -> zh.
            while !parts.isEmpty {
                let candidate = parts.joined(separator: "-")
                if !names.contains("CHANGELOG.\(candidate)") { names.append("CHANGELOG.\(candidate)") }
                parts.removeLast()
            }
        }
        names.append("CHANGELOG")
        return names
    }

    /// The first bundled changelog that exists for the reader's languages, parsed.
    static func load(
        bundle: Bundle = .main,
        preferredLanguages: [String] = Locale.preferredLanguages
    ) -> [ChangelogRelease] {
        for name in candidateNames(preferredLanguages: preferredLanguages) {
            if let url = bundle.url(forResource: name, withExtension: "md"),
               let text = try? String(contentsOf: url, encoding: .utf8) {
                return ChangelogParser.parse(text)
            }
        }
        return []
    }

    /// Media paths are bundle resources; folders are flattened at build time, so look up the file name.
    static func mediaURL(for media: ChangelogMedia, bundle: Bundle = .main) -> URL? {
        let fileName = (media.path as NSString).lastPathComponent
        let base = (fileName as NSString).deletingPathExtension
        let ext = (fileName as NSString).pathExtension
        let directory = (media.path as NSString).deletingLastPathComponent
        if !directory.isEmpty, let url = bundle.url(forResource: base, withExtension: ext, subdirectory: directory) {
            return url
        }
        return bundle.url(forResource: base, withExtension: ext)
    }
}
