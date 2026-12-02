package com.healthmd.presentation.release

import com.google.common.truth.Truth.assertThat
import com.healthmd.testing.ChangelogUITestFixture
import com.healthmd.testing.TestMode
import java.io.File
import java.time.LocalDate
import org.junit.Test

/** Same cases as Apple's `ChangelogParserTests`: both parsers read the same Keep a Changelog shape. */
class ChangelogParserTest {
    private val sample = """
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
    """.trimIndent()

    @Test
    fun `versions and dates skip Unreleased`() {
        val releases = ChangelogParser.parse(sample)
        assertThat(releases.map { it.version }).containsExactly("4.0.2", "3.5.0").inOrder()
        assertThat(releases[0].date).isEqualTo(LocalDate.of(2026, 11, 30))
    }

    @Test
    fun `sections render Added Changed Fixed then others`() {
        val releases = ChangelogParser.parse(sample)
        assertThat(releases[0].sections.map { it.kind }).containsExactly(
            ChangelogSection.Kind.ADDED, ChangelogSection.Kind.CHANGED, ChangelogSection.Kind.FIXED,
        ).inOrder()
        assertThat(releases[0].sections[0].entries).hasSize(2) // New Features merges into Added
        assertThat(releases[1].sections.map { it.kind }).containsExactly(
            ChangelogSection.Kind.REMOVED, ChangelogSection.Kind.SECURITY, ChangelogSection.Kind.OTHER,
        ).inOrder()
        assertThat(releases[1].sections[2].title).isEqualTo("Mac companion")
    }

    @Test
    fun `wrapped lines join and refs links code and bold are stripped`() {
        val release = ChangelogParser.parse(sample)[0]
        assertThat(release.sections[0].entries[0].text).isEqualTo(
            "Date property format: a {day}-{month}-{year} pattern with a live preview. Existing settings don't change.",
        )
        assertThat(release.sections[1].entries[0].text).isEqualTo("See the guide for Detailed exports.")
        assertThat(release.sections[2].entries[0].text).isEqualTo("Paid owners no longer see the limit, and Shortcuts agree.")
    }

    @Test
    fun `media flags`() {
        val media = ChangelogParser.parse(sample)[0].sections[0].entries[0].media!!
        assertThat(media.kind).isEqualTo(ChangelogMedia.Kind.GIF)
        assertThat(media.path).isEqualTo("changelog-media/4.0.2-date.mp4")
        assertThat(media.alt).isEqualTo("Typing a custom pattern")
        assertThat(media.collapsed).isTrue()
        assertThat(media.aspectRatio!!).isWithin(0.0001).of(1.6)
        assertThat(media.duration).isNull()

        val video = ChangelogParser.parseMedia("""![Clip](a/b.mov "duration=0:14 aspect=9:16")""")!!
        assertThat(video.kind).isEqualTo(ChangelogMedia.Kind.VIDEO) // inferred from the extension
        assertThat(video.collapsed).isFalse()
        assertThat(video.duration).isEqualTo("0:14")
        assertThat(video.aspectRatio!!).isWithin(0.0001).of(9.0 / 16.0)

        assertThat(ChangelogParser.parseMedia("![Shot](shot.png)")?.kind).isEqualTo(ChangelogMedia.Kind.IMAGE)
        assertThat(ChangelogParser.parseMedia("![Loop](loop.gif)")?.kind).isEqualTo(ChangelogMedia.Kind.GIF)
        assertThat(ChangelogParser.parseMedia("![broken](no closing paren")).isNull()
        assertThat(ChangelogLoader.mediaAssetPath(media)).isEqualTo("changelog/media/4.0.2-date.mp4")
    }

    @Test
    fun `only one media per entry and unindented images are not media`() {
        val releases = ChangelogParser.parse(
            """
            ## [1.0.0] - 2026-01-01
            ### Added
            - First.
              ![One](one.png)
              ![Two](two.png)
            - Second.
            ![Not indented](three.png)
            """.trimIndent(),
        )
        val entries = releases[0].sections[0].entries
        assertThat(entries[0].media?.path).isEqualTo("one.png")
        assertThat(entries[1].media).isNull()
        assertThat(entries[1].text).isEqualTo("Second.")
    }

    @Test
    fun `malformed input does not crash`() {
        val inputs = listOf(
            "", "##", "## ", "## []", "## [", "### Added\n- orphan", "## [1.0] - not-a-date\n- loose bullet",
            "## [2.0.0] - 2026-13-45\n### Fixed\n-\n- \n  ![](\n  ![x]( \"\")",
            "## [9.9.9]\n### Added\n- x\n".repeat(200),
            "\u0000\r\n## [1.0.0]\r\n### Added\r\n- CRLF\r\n",
            "## [3.0.0] - 2026-02-30\n- impossible date",
        )
        inputs.forEach { ChangelogParser.parse(it) }

        val loose = ChangelogParser.parse("## [1.0] - not-a-date\n- loose bullet")
        assertThat(loose.first().version).isEqualTo("1.0")
        assertThat(loose.first().date).isNull()
        assertThat(loose.first().sections.first().kind).isEqualTo(ChangelogSection.Kind.OTHER)
        assertThat(ChangelogParser.parse("\u0000\r\n## [1.0.0]\r\n### Added\r\n- CRLF\r\n").first().sections.first().entries.first().text)
            .isEqualTo("CRLF")
        assertThat(ChangelogParser.parse("## [Unreleased]\n### Added\n- hidden")).isEmpty()
        assertThat(ChangelogParser.parse("## [3.0.0] - 2026-02-30\n- impossible date").first().date).isNull()
    }

    @Test
    fun `version ordering and unseen selection`() {
        assertThat(ChangelogVersion.compare("3.2", "3.2.0")).isEqualTo(0)
        assertThat(ChangelogVersion.compare("3.2.1", "3.10")).isLessThan(0)
        val releases = ChangelogParser.parse(sample)
        assertThat(ChangelogVersion.unseen(releases, lastSeen = "3.4.0", current = "4.1.0").map { it.version })
            .containsExactly("4.0.2", "3.5.0").inOrder()
        assertThat(ChangelogVersion.unseen(releases, lastSeen = "3.5.0", current = "4.0.1")).isEmpty()
        assertThat(ChangelogVersion.unseen(releases, lastSeen = null, current = "4.0.2").map { it.version })
            .containsExactly("4.0.2")
        // The launch sheet never lists a version newer than the running one, even after a downgrade.
        assertThat(ChangelogVersion.unseen(releases, lastSeen = "3.4.0", current = "3.5.0").map { it.version })
            .containsExactly("3.5.0")
        assertThat(ChangelogVersion.unseen(releases, lastSeen = "4.0.2", current = "4.0.1")).isEmpty()
        // Settings history never lists a version newer than the running one.
        assertThat(ChangelogVersion.history(releases, current = "4.0.1").map { it.version }).containsExactly("3.5.0")
        assertThat(ChangelogVersion.history(releases, current = "4.1.0").map { it.version })
            .containsExactly("4.0.2", "3.5.0").inOrder()
        assertThat(ChangelogVersion.history(releases, current = "3.0.0")).isEmpty()
    }

    @Test
    fun `notes written ahead stay hidden until that version runs`() {
        // Next release's notes sit undated under their own version, above the running one.
        val releases = ChangelogParser.parse(
            """
            ## [3.6.0]
            ### Added
            - Next.

            ## [3.5.8] - 2026-11-30
            ### Fixed
            - Eight.

            ## [3.5.7] - 2026-11-21
            ### Fixed
            - Seven.
            """.trimIndent(),
        )
        assertThat(releases.map { it.version }).containsExactly("3.6.0", "3.5.8", "3.5.7").inOrder()
        assertThat(releases.first().date).isNull()
        assertThat(ChangelogVersion.unseen(releases, lastSeen = "3.5.6", current = "3.5.8").map { it.version })
            .containsExactly("3.5.8", "3.5.7").inOrder()
        assertThat(ChangelogVersion.history(releases, current = "3.5.8").map { it.version })
            .containsExactly("3.5.8", "3.5.7").inOrder()
        assertThat(ChangelogVersion.unseen(releases, lastSeen = "3.5.8", current = "3.6.0").map { it.version })
            .containsExactly("3.6.0")
    }

    @Test
    fun `android seen key maps to its version name`() {
        assertThat(ChangelogVersion.versionName("3.5.8+54")).isEqualTo("3.5.8")
        assertThat(ChangelogVersion.versionName("3.5.8-e2e+54")).isEqualTo("3.5.8")
        assertThat(ChangelogVersion.versionName("4.0.0+0")).isEqualTo("4.0.0")
        assertThat(ChangelogVersion.versionName("")).isNull()
        assertThat(ChangelogVersion.versionName(null)).isNull()

        val notes = AndroidReleaseNotes(versionName = "4.0.2", versionKey = "3.5.8-e2e+54")
        val releases = ChangelogParser.parse(sample)
        assertThat(AppChangelog.whatsNew(releases, notes, "4.0.0+0").map { it.version }).containsExactly("4.0.2")
        assertThat(AppChangelog.whatsNew(releases, notes, "").map { it.version }).containsExactly("4.0.2")
        assertThat(AppChangelog.whatsNew(releases, notes, "4.0.2+60")).isEmpty()
    }

    @Test
    fun `localized changelog names fall back to English`() {
        assertThat(ChangelogLoader.candidateNames(listOf("pt-BR", "de-DE", "en-US", "fr"))).containsExactly(
            "CHANGELOG.pt-BR", "CHANGELOG.pt", "CHANGELOG.de-DE", "CHANGELOG.de", "CHANGELOG",
        ).inOrder()
        assertThat(ChangelogLoader.candidateNames(listOf("en-GB", "de"))).containsExactly("CHANGELOG")
        assertThat(ChangelogLoader.candidateNames(emptyList())).containsExactly("CHANGELOG")
    }

    @Test
    fun `shipped changelog parses`() {
        val text = shippedChangelog().readText()
        val releases = ChangelogParser.parse(text)
        assertThat(releases.size).isAtLeast(5)
        assertThat(releases.all { it.sections.isNotEmpty() }).isTrue()
        assertThat(releases.none { release -> release.sections.any { s -> s.entries.any { it.text.contains("(#") } } }).isTrue()
        // Android's own history: no Apple-only items.
        val entries = releases.flatMap { release -> release.sections.flatMap { it.entries } }
        assertThat(entries.none { entry -> listOf("iPhone", "iPad", "Mac", "Apple Watch", "HealthKit").any { it in entry.text } }).isTrue()
    }

    @Test
    fun `shipped changelog has the running Android version`() {
        // Without it the launch sheet never shows after an update and Settings stops at an older version.
        val gradle = File(shippedChangelog().parentFile, "app/build.gradle.kts").readText()
        val versionName = requireNotNull(Regex("""versionName = "([^"]+)"""").find(gradle)).groupValues[1]
        val text = shippedChangelog().readText()
        assertThat(text).doesNotContain("## [Unreleased]")
        val releases = ChangelogParser.parse(text)
        // Notes for a newer version may be written ahead (hidden until it runs).
        assertThat(releases.map { it.version }).contains(versionName)
        assertThat(ChangelogVersion.unseen(releases, lastSeen = null, current = versionName).map { it.version })
            .containsExactly(versionName)
    }

    @Test
    fun `play-only entries are hidden outside the Play build`() {
        val markdown = """
            ## [2.0.0] - 2026-02-01

            ### Added
            - Shared feature.
            - Restore your purchase. <!-- play -->

            ## [1.0.0] - 2026-01-01

            ### Added
            - Subscriptions with a free trial. <!-- play -->
        """.trimIndent()

        val play = ChangelogParser.parse(markdown)
        assertThat(play.map { it.version }).containsExactly("2.0.0", "1.0.0").inOrder()
        assertThat(play[0].sections[0].entries.map { it.text })
            .containsExactly("Shared feature.", "Restore your purchase.").inOrder()

        // A release left with no entries is omitted.
        val fdroid = ChangelogParser.parse(markdown, includePlayOnly = false)
        assertThat(fdroid.map { it.version }).containsExactly("2.0.0")
        assertThat(fdroid[0].sections[0].entries.map { it.text }).containsExactly("Shared feature.")
    }

    @Test
    fun `shipped changelog has no purchase or subscription notes for F-Droid`() {
        // F-Droid has full access with no paywall or purchase code (REVIEW.md).
        val text = shippedChangelog().readText()
        val purchaseWords = listOf(
            "purchase", "paywall", "subscription", "trial", "lifetime", "grandfathered", "renewal",
            "free export", "first export is free", "active access", "revoked-access", "plan choices",
        )
        fun entries(includePlayOnly: Boolean) = ChangelogParser.parse(text, includePlayOnly)
            .flatMap { release -> release.sections.flatMap { it.entries } }
            .map { it.text }

        val fdroid = entries(includePlayOnly = false)
        assertThat(fdroid).isNotEmpty()
        val leaked = fdroid.filter { entry -> purchaseWords.any { entry.contains(it, ignoreCase = true) } }
        assertThat(leaked).isEmpty()

        // Play keeps them, with the marker removed from the display text.
        val play = entries(includePlayOnly = true)
        assertThat(play.any { it.contains("paywall", ignoreCase = true) }).isTrue()
        assertThat(play.none { it.contains("<!--") }).isTrue()

        // The F-Droid launch sheet still has the running version.
        val gradle = File(shippedChangelog().parentFile, "app/build.gradle.kts").readText()
        val versionName = requireNotNull(Regex("""versionName = "([^"]+)"""").find(gradle)).groupValues[1]
        assertThat(ChangelogParser.parse(text, includePlayOnly = false).map { it.version }).contains(versionName)
    }

    @Test
    fun `ui test fixture has every media kind and test mode reads its keys`() {
        val fixture = ChangelogParser.parse(ChangelogUITestFixture.MARKDOWN)
        assertThat(fixture.map { it.version }).containsExactly("4.0.2", "4.0.1").inOrder()
        assertThat(fixture[0].sections.flatMap { it.entries }.mapNotNull { it.media?.kind }).containsExactly(
            ChangelogMedia.Kind.VIDEO, ChangelogMedia.Kind.GIF, ChangelogMedia.Kind.IMAGE,
        )

        val scenario = TestMode.parse(
            mapOf(
                TestMode.EXTRA_ENABLED to "true",
                TestMode.KEY_SHOW_RELEASE_NOTES to "true",
                TestMode.KEY_RELEASE_NOTES_LAST_SEEN to "4.0.0",
                TestMode.KEY_RELEASE_NOTES_CURRENT_VERSION to "4.0.2",
                TestMode.KEY_CHANGELOG_FIXTURE to "media",
                TestMode.KEY_COLOR_SCHEME to "dark",
            ),
        )!!
        assertThat(scenario.showsReleaseNotes).isTrue()
        assertThat(scenario.releaseNotesLastSeenVersion).isEqualTo("4.0.0")
        assertThat(scenario.releaseNotesCurrentVersion).isEqualTo("4.0.2")
        assertThat(scenario.resetsChangelogMediaPreference).isTrue()
        assertThat(scenario.usesChangelogFixture).isTrue()
        assertThat(scenario.changelogColorScheme).isEqualTo("dark")
        assertThat(TestMode.parse(mapOf(TestMode.EXTRA_ENABLED to "1", TestMode.KEY_COLOR_SCHEME to "sepia"))!!.changelogColorScheme)
            .isNull()
    }

    /** The Android CHANGELOG.android.md the Gradle `changelogAssets*` tasks bundle. */
    private fun shippedChangelog(): File {
        var directory: File? = File(requireNotNull(System.getProperty("user.dir"))).absoluteFile
        while (directory != null) {
            val candidate = File(directory, "CHANGELOG.android.md").takeIf { it.isFile }
                ?: File(directory, "apps/android/CHANGELOG.android.md").takeIf { it.isFile }
            if (candidate != null) return candidate
            directory = directory.parentFile
        }
        error("Could not locate apps/android/CHANGELOG.android.md")
    }
}
