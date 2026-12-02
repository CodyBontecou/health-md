package com.healthmd.presentation.release

import android.content.res.AssetManager
import java.io.IOException
import java.time.LocalDate

// Kotlin port of Apple's `Changelog.swift` (apps/apple/HealthMd/Shared/Changelog). Android reads its
// own `apps/android/CHANGELOG.android.md` (Android versionName values) in the same Keep a Changelog
// shape; keep the parser rules in step with the Swift version.

/**
 * One version from `CHANGELOG.md` (Keep a Changelog shape). It may be newer than the running app
 * (notes written ahead); [ChangelogVersion] hides those.
 */
data class ChangelogRelease(
    val version: String,
    /** The `YYYY-MM-DD` date from the heading, when present and valid. */
    val date: LocalDate?,
    val sections: List<ChangelogSection>,
) {
    val hasMedia: Boolean get() = sections.any { section -> section.entries.any { it.media != null } }
}

data class ChangelogSection(
    val kind: Kind,
    /** The heading as written ("Added", "Mac companion", or "" for bullets without a heading). */
    val title: String,
    val entries: List<ChangelogEntry>,
) {
    enum class Kind { ADDED, CHANGED, FIXED, REMOVED, SECURITY, OTHER }
}

data class ChangelogEntry(
    /** Display text: PR refs, link URLs, inline-code backticks and bold markers removed. */
    val text: String,
    val media: ChangelogMedia?,
)

data class ChangelogMedia(
    val kind: Kind,
    /** The path as written; resolved against the bundled assets by its file name. */
    val path: String,
    val alt: String,
    /** The author's default: closed until the reader opens it. */
    val collapsed: Boolean,
    /** Width / height, when the author gave `aspect=W:H`. */
    val aspectRatio: Double?,
    /** Display duration such as `0:14`. */
    val duration: String?,
) {
    enum class Kind { IMAGE, GIF, VIDEO }
}

/**
 * A small, dependency-free parser for the Keep a Changelog subset Health.md writes.
 * It never throws: unknown lines are ignored, so malformed input yields fewer entries, not a crash.
 */
object ChangelogParser {
    /** Ends an entry that applies only to the Google Play build (purchases, subscriptions, paywall). */
    const val PLAY_ONLY_MARKER = "<!-- play -->"

    /**
     * [includePlayOnly] keeps entries marked [PLAY_ONLY_MARKER]; F-Droid builds pass false because
     * they have no paywall. Sections and releases left empty are omitted.
     */
    fun parse(markdown: String, includePlayOnly: Boolean = true): List<ChangelogRelease> {
        val releases = mutableListOf<ChangelogRelease>()
        var current: ReleaseBuilder? = null

        fun finishRelease() {
            current?.build()?.let(releases::add)
            current = null
        }

        for (rawLine in markdown.replace("\r\n", "\n").split("\n")) {
            val line = rawLine.replace("\t", "    ")
            val trimmed = line.trimSpaces()
            if (trimmed.startsWith("## ") && !trimmed.startsWith("### ")) {
                finishRelease()
                current = ReleaseBuilder(trimmed.removePrefix("## "), includePlayOnly)
                continue
            }
            if (current == null) continue
            if (trimmed.startsWith("# ")) {
                // A new top-level title ends the release list.
                finishRelease()
                continue
            }
            current?.consume(line, trimmed)
        }
        finishRelease()
        return releases
    }

    // Heading

    /** `[4.0.2] - 2026-11-30`, `4.0.2 - 2026-11-30`, `[4.0.2]`; null for `[Unreleased]` or junk. */
    fun parseHeading(heading: String): Pair<String, LocalDate?>? {
        var rest = heading.trimSpaces()
        var version: String
        val close = rest.indexOf(']')
        if (rest.startsWith("[") && close > 0) {
            version = rest.substring(1, close)
            rest = rest.substring(close + 1)
            // `[4.0.2](https://…)` compare links.
            val end = rest.indexOf(')')
            if (rest.startsWith("(") && end >= 0) rest = rest.substring(end + 1)
        } else {
            val parts = rest.split(' ', limit = 2).filter { it.isNotEmpty() }
            version = parts.firstOrNull() ?: return null
            rest = if (rest.contains(' ')) rest.substringAfter(' ') else ""
        }
        version = version.trimSpaces()
        if (version.length > 1 && version[0].lowercaseChar() == 'v' && version[1].isDigit()) {
            version = version.substring(1)
        }
        if (version.isEmpty() || version.lowercase() == "unreleased" || !version[0].isDigit()) return null
        val dateText = rest.trim(' ', '-', '–', '—')
        return version to parseDate(dateText)
    }

    fun parseDate(text: String): LocalDate? {
        if (text.length < 10) return null
        val parts = text.take(10).split("-")
        if (parts.size != 3) return null
        val year = parts[0].toIntOrNull() ?: return null
        val month = parts[1].toIntOrNull() ?: return null
        val day = parts[2].toIntOrNull() ?: return null
        if (month !in 1..12 || day !in 1..31 || year <= 1900) return null
        return runCatching { LocalDate.of(year, month, day) }.getOrNull()
    }

    // Sections

    fun sectionKind(title: String): ChangelogSection.Kind = when (title.trimSpaces().lowercase()) {
        "added", "new", "new features", "features" -> ChangelogSection.Kind.ADDED
        "changed", "improved", "improvements" -> ChangelogSection.Kind.CHANGED
        "fixed", "fixes", "bug fixes" -> ChangelogSection.Kind.FIXED
        "removed" -> ChangelogSection.Kind.REMOVED
        "security" -> ChangelogSection.Kind.SECURITY
        else -> ChangelogSection.Kind.OTHER
    }

    // Media

    /** `![alt](path "video collapsed aspect=9:16 duration=0:14")` */
    fun parseMedia(line: String): ChangelogMedia? {
        val text = line.trimSpaces()
        val altEnd = text.indexOf("](")
        if (!text.startsWith("![") || altEnd < 0 || !text.endsWith(")") || altEnd + 2 > text.length - 1) return null
        val alt = text.substring(2, altEnd)
        val inner = text.substring(altEnd + 2, text.length - 1).trimSpaces()

        var path = inner
        var flags: List<String> = emptyList()
        val quote = inner.indexOf('"')
        if (quote >= 0) {
            path = inner.substring(0, quote).trimSpaces()
            flags = inner.substring(quote + 1).replace("\"", "")
                .split(' ').filter { it.isNotEmpty() }.map { it.lowercase() }
        }
        if (path.isEmpty() || path.contains(' ')) return null

        var kind: ChangelogMedia.Kind? = null
        var collapsed = false
        var aspect: Double? = null
        var duration: String? = null
        for (flag in flags) {
            when {
                flag == "image" -> kind = ChangelogMedia.Kind.IMAGE
                flag == "gif" -> kind = ChangelogMedia.Kind.GIF
                flag == "video" -> kind = ChangelogMedia.Kind.VIDEO
                flag == "collapsed" -> collapsed = true
                flag.startsWith("aspect=") -> aspect = parseAspect(flag.removePrefix("aspect="))
                flag.startsWith("duration=") -> flag.removePrefix("duration=").takeIf { it.isNotEmpty() }?.let { duration = it }
            }
        }
        return ChangelogMedia(
            kind = kind ?: inferredKind(path),
            path = path,
            alt = alt,
            collapsed = collapsed,
            aspectRatio = aspect,
            duration = duration,
        )
    }

    fun parseAspect(text: String): Double? {
        val parts = text.split(":")
        if (parts.size == 2) {
            val w = parts[0].toDoubleOrNull()
            val h = parts[1].toDoubleOrNull()
            if (w != null && h != null && w > 0 && h > 0) return w / h
        }
        if (parts.size == 1) parts[0].toDoubleOrNull()?.takeIf { it > 0 }?.let { return it }
        return null
    }

    fun inferredKind(path: String): ChangelogMedia.Kind = when (path.substringAfterLast('.', "").lowercase()) {
        "mp4", "mov", "m4v" -> ChangelogMedia.Kind.VIDEO
        "gif" -> ChangelogMedia.Kind.GIF
        else -> ChangelogMedia.Kind.IMAGE
    }

    // Display text

    private val linkPattern = Regex("""\[([^\]]*)\]\([^)\s]*\)""")
    private val refPattern = Regex("""\s*\((?:PR\s*)?#\d+(?:\s*,\s*(?:PR\s*)?#\d+)*\)""")
    private val spacesPattern = Regex("""\s{2,}""")

    /**
     * Strips PR/issue refs such as ` (#452)` or ` (#414, #516)`, keeps link text without its URL,
     * and removes inline-code backticks and `**bold**` markers.
     */
    fun displayText(text: String): String = text
        .replace(PLAY_ONLY_MARKER, "")
        .replace(linkPattern, "$1")
        .replace(refPattern, "")
        .replace("**", "")
        .replace("`", "")
        .replace(spacesPattern, " ")
        .trimSpaces()

    /** Swift's `.whitespaces` trim: spaces and tabs only (a NUL or other control char stays). */
    private fun String.trimSpaces(): String = trim(' ', '\t')

    // Builder

    private class EntryBuilder(var text: String, var media: ChangelogMedia? = null)

    private class SectionBuilder(val kind: ChangelogSection.Kind, val title: String) {
        val entries = mutableListOf<EntryBuilder>()
    }

    private class ReleaseBuilder(heading: String, private val includePlayOnly: Boolean) {
        private val parsed = parseHeading(heading)
        private val sections = mutableListOf<SectionBuilder>()
        private var openEntry: EntryBuilder? = null

        fun consume(line: String, trimmed: String) {
            if (parsed == null) return // Unreleased or unparseable heading: skip its body.
            if (trimmed.startsWith("### ")) {
                flushEntry()
                val title = trimmed.removePrefix("### ").trimSpaces()
                sections += SectionBuilder(sectionKind(title), title)
                return
            }
            if (trimmed.isEmpty()) return
            if (trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed == "-" || trimmed == "*") {
                flushEntry()
                openEntry = EntryBuilder(trimmed.drop(1).trimSpaces())
                return
            }
            val entry = openEntry ?: return // Prose outside a bullet is ignored.
            if (trimmed.startsWith("![") && line.startsWith(" ")) {
                val media = parseMedia(trimmed)
                if (media != null) {
                    // At most one media per entry; later ones are ignored.
                    if (entry.media == null) entry.media = media
                    return
                }
            }
            if (line.startsWith(" ")) entry.text += " $trimmed" // Wrapped continuation line.
        }

        private fun flushEntry() {
            val entry = openEntry ?: return
            openEntry = null
            if (sections.isEmpty()) sections += SectionBuilder(ChangelogSection.Kind.OTHER, "")
            sections.last().entries += entry
        }

        fun build(): ChangelogRelease? {
            flushEntry()
            val (version, date) = parsed ?: return null
            val merged = mutableListOf<ChangelogSection>()
            for (section in sections) {
                val entries = section.entries.mapNotNull { entry ->
                    if (!includePlayOnly && entry.text.contains(PLAY_ONLY_MARKER)) return@mapNotNull null
                    val text = displayText(entry.text)
                    if (text.isEmpty()) null else ChangelogEntry(text, entry.media)
                }
                if (entries.isEmpty()) continue
                val index = if (section.kind != ChangelogSection.Kind.OTHER) {
                    merged.indexOfFirst { it.kind == section.kind }
                } else {
                    merged.indexOfFirst { it.kind == ChangelogSection.Kind.OTHER && it.title == section.title }
                }
                if (index >= 0) {
                    merged[index] = merged[index].copy(entries = merged[index].entries + entries)
                } else {
                    merged += ChangelogSection(section.kind, section.title, entries)
                }
            }
            if (merged.isEmpty()) return null
            // Stable sort: Added, Changed, Fixed, Removed, Security, then other headings as written.
            return ChangelogRelease(version, date, merged.sortedBy { it.kind.ordinal })
        }
    }
}

object ChangelogVersion {
    /** Numeric dotted comparison: "3.2" == "3.2.0" < "3.2.1" < "3.10". */
    fun compare(lhs: String, rhs: String): Int {
        val l = components(lhs)
        val r = components(rhs)
        for (index in 0 until maxOf(l.size, r.size)) {
            val a = l.getOrElse(index) { 0 }
            val b = r.getOrElse(index) { 0 }
            if (a != b) return a.compareTo(b)
        }
        return 0
    }

    private fun components(version: String): List<Int> =
        version.split('.').map { part -> part.takeWhile(Char::isDigit).toIntOrNull() ?: 0 }

    /**
     * Releases a person updating from [lastSeen] to [current] has not seen, newest first.
     * Without a seen version only the running version's release qualifies.
     */
    fun unseen(releases: List<ChangelogRelease>, lastSeen: String?, current: String): List<ChangelogRelease> =
        releases.filter { release ->
            when {
                compare(release.version, current) > 0 -> false
                lastSeen == null -> compare(release.version, current) == 0
                else -> compare(release.version, lastSeen) > 0
            }
        }.sortedWith { a, b -> compare(b.version, a.version) }

    /** Every release up to the running version, newest first; a later version is never shown. */
    fun history(releases: List<ChangelogRelease>, current: String): List<ChangelogRelease> =
        releases.filter { compare(it.version, current) <= 0 }.sortedWith { a, b -> compare(b.version, a.version) }

    /**
     * The version name inside the Android seen-version key (`versionName+versionCode`, e.g.
     * `3.5.8+54` or `3.5.8-e2e+54`), so the existing key can drive the changelog selection.
     */
    fun versionName(key: String?): String? =
        key?.substringBefore('+')?.substringBefore('-')?.trim()?.takeIf { it.isNotEmpty() }
}

object ChangelogLoader {
    /** Folder inside the APK's assets that the Gradle `changelogAssets` task fills. */
    const val ASSET_DIR = "changelog"

    /** Asset names to try, most specific first: `CHANGELOG.pt-BR`, `CHANGELOG.pt`, …, then `CHANGELOG`. */
    fun candidateNames(preferredLanguages: List<String>): List<String> {
        val names = mutableListOf<String>()
        for (language in preferredLanguages) {
            val parts = language.replace('_', '-').split('-').filter { it.isNotEmpty() }.toMutableList()
            // English is the base file; stop at the first English preference.
            if (parts.firstOrNull()?.lowercase() == "en") break
            // Drop a region suffix progressively: zh-Hans-CN -> zh-Hans -> zh.
            while (parts.isNotEmpty()) {
                val candidate = "CHANGELOG.${parts.joinToString("-")}"
                if (candidate !in names) names += candidate
                parts.removeAt(parts.lastIndex)
            }
        }
        names += "CHANGELOG"
        return names
    }

    /** The first bundled changelog that exists for the reader's languages, parsed; empty if none. */
    fun load(assets: AssetManager, preferredLanguages: List<String>, includePlayOnly: Boolean): List<ChangelogRelease> {
        for (name in candidateNames(preferredLanguages)) {
            val text = try {
                assets.open("$ASSET_DIR/$name.md").bufferedReader().use { it.readText() }
            } catch (_: IOException) {
                continue
            }
            return ChangelogParser.parse(text, includePlayOnly)
        }
        return emptyList()
    }

    /** Media are bundled flat under `changelog/media/`, looked up by the referenced file name. */
    fun mediaAssetPath(media: ChangelogMedia): String = "$ASSET_DIR/media/${media.path.substringAfterLast('/')}"
}
