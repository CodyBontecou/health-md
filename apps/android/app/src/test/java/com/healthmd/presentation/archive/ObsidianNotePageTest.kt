package com.healthmd.presentation.archive

import androidx.compose.ui.graphics.Color
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The Archive day page's Obsidian tab (issue #578, port of the iOS tab from #560). */
class ObsidianNotePageTest {
    private val strings = ObsidianNotePage.Strings(
        subtitle = "Rendered by the plugin.",
        noData = "No data.",
        unavailable = "Unavailable.",
        rollupOnly = "Needs roll-ups.",
    )

    private fun file(name: String, source: String = "---\ndate: 2026-03-28\n---\n", mimeType: String? = null, bytes: Long = source.length.toLong()) =
        ArchiveDayFile(documentUri = "content://test/$name", name = name, mimeType = mimeType, source = source, byteCount = bytes)

    @Test
    fun offeredForMarkdownAndBasesNotesReadInFull() {
        assertTrue(ObsidianNotePage.supports(file("2026-03-28.md")))
        assertTrue(ObsidianNotePage.supports(file("2026-03-28-bases.MD")))
        assertTrue(ObsidianNotePage.supports(file("note", mimeType = "text/markdown")))
        assertFalse(ObsidianNotePage.supports(file("2026-03-28.json", "{}")))
        assertFalse(ObsidianNotePage.supports(file("2026-03-28.csv", "date\n")))
        // A truncated preview would draw a partial note, so the tab is not offered.
        assertFalse(ObsidianNotePage.supports(file("2026-03-28.md", bytes = ArchiveDayFile.MAXIMUM_BYTES + 1L)))
    }

    @Test
    fun onlyTheBundledPageAndItsFilesLoad() {
        assertTrue(ObsidianNotePage.isAllowed(ObsidianNotePage.PAGE_URL))
        assertTrue(ObsidianNotePage.isAllowed("file:///android_asset/obsidian-note-preview/healthmd-plugin-visualizations.js"))
        assertTrue(ObsidianNotePage.isAllowed("file:///android_asset/obsidian-note-preview/healthmd-plugin-styles.css"))
        assertFalse(ObsidianNotePage.isAllowed(null))
        assertFalse(ObsidianNotePage.isAllowed("https://tile.openstreetmap.org/1/1/1.png"))
        assertFalse(ObsidianNotePage.isAllowed("file:///android_asset/obsidian-note-preview/../app_icon.png"))
        assertFalse(ObsidianNotePage.isAllowed("file:///android_asset/obsidian-note-preview/%2e%2e/app_icon.png"))
        assertFalse(ObsidianNotePage.isAllowed("file:///android_asset/app_icon.png"))
        assertFalse(ObsidianNotePage.isAllowed("file:///data/data/com.healthmd.android/files/settings.json"))
        assertFalse(ObsidianNotePage.isAllowed("content://com.android.externalstorage.documents/document/x"))
    }

    @Test
    fun backgroundIsPassedAsHexOnlyWhenOpaque() {
        assertEquals("#fef7ff", ObsidianNotePage.hex(Color(0xFFFEF7FF)))
        assertEquals("#141218", ObsidianNotePage.hex(Color(0xFF141218)))
        assertNull(ObsidianNotePage.hex(Color(0x80FFFFFF)))
    }

    @Test
    fun renderScriptCarriesTheNoteVerbatimAsJson() {
        val source = "---\ntitle: \"a\" </script>\n---\n\n```health-viz\ntype: activity-rings\n```\n end\\"
        val script = ObsidianNotePage.renderScript(source, isDark = true, background = "#141218", strings = strings)
        val prefix = "window.renderHealthMdNote("
        assertTrue(script.startsWith(prefix))
        val json = script.removePrefix(prefix).substringBefore(");(function(){")
        val payload = Json.parseToJsonElement(json).jsonObject
        assertEquals(source, payload.getValue("source").jsonPrimitive.content)
        assertEquals("dark", payload.getValue("theme").jsonPrimitive.content)
        assertEquals("#141218", payload.getValue("background").jsonPrimitive.content)
        val pageStrings = payload.getValue("strings").jsonObject
        assertEquals(setOf("subtitle", "noData", "unavailable", "rollupOnly"), pageStrings.keys)
        assertEquals("Needs roll-ups.", pageStrings.getValue("rollupOnly").jsonPrimitive.content)
        assertTrue(script.contains("${ObsidianNotePage.HOST_NAME}.setHeight("))

        val light = ObsidianNotePage.renderScript("", isDark = false, background = null, strings = strings)
        val lightPayload = Json.parseToJsonElement(light.removePrefix(prefix).substringBefore(");(function(){")).jsonObject
        assertEquals("light", lightPayload.getValue("theme").jsonPrimitive.content)
        assertEquals("", lightPayload.getValue("background").jsonPrimitive.content)
    }

    @Test
    fun themeScriptOnlySwitchesTheme() {
        val script = ObsidianNotePage.themeScript(isDark = false, background = "#fef7ff")
        assertTrue(script.startsWith("window.setHealthMdNoteTheme(\"light\", \"#fef7ff\");"))
        assertFalse(script.contains("renderHealthMdNote"))
    }

    /** One copy of the page, bundle and styles serves both apps; `visualizations:sync` writes it. */
    @Test
    fun sharedPageAndBundleArePackagedFromTheSharedPackage() {
        val directory = File(repositoryRoot(), SHARED_DIRECTORY)
        val page = File(directory, "obsidian-note-preview.html").readText()
        assertTrue(page.contains("window.renderHealthMdNote"))
        assertTrue(page.contains("window.setHealthMdNoteTheme"))
        assertTrue(page.contains("<main id=\"note\""))
        assertTrue(page.contains("src=\"healthmd-plugin-visualizations.js\""))
        assertTrue(page.contains("href=\"healthmd-plugin-styles.css\""))
        assertTrue("the page stays offline", page.contains("default-src 'none'"))
        assertTrue(page.contains("mapTilesEnabled: false"))
        assertTrue(File(directory, "healthmd-plugin-visualizations.js").readText().contains("parseMarkdownNote"))
        assertTrue(File(directory, "healthmd-plugin-styles.css").isFile)

        val gradle = File(repositoryRoot(), "apps/android/app/build.gradle.kts").readText()
        assertTrue(gradle.contains("rootProject.file(\"../../$SHARED_DIRECTORY\")"))
        PACKAGED_FILES.forEach { assertTrue("$it is packaged", gradle.contains("\"$it\"")) }
        assertTrue(gradle.contains("resolve(\"${ObsidianNotePage.ASSET_DIRECTORY}\")"))

        // The sync script writes the generated files there, not into a per-app copy.
        val sync = File(repositoryRoot(), "apps/website/scripts/build-plugin-visualizations.mjs").readText()
        assertTrue(sync.contains("\"packages\",\n  \"obsidian-note-preview\""))
    }

    /**
     * The F-Droid recipe deletes some directories before it builds (`rm:`). The assets must
     * survive that, or `:app:assembleFdroidRelease` fails in obsidianNotePreviewAssets.
     */
    @Test
    fun fdroidRecipeKeepsTheSharedAssets() {
        val recipe = File(repositoryRoot(), "apps/android/fdroid/com.healthmd.android.yml").readLines()
        val removed = mutableListOf<String>()
        var inRm = false
        for (line in recipe) {
            when {
                line.trim() == "rm:" -> inRm = true
                inRm && line.trimStart().startsWith("- ") -> removed += line.trim().removePrefix("- ").trim().trimEnd('/')
                inRm -> inRm = false
            }
        }
        assertTrue("the recipe removes apps/apple", "apps/apple" in removed)
        PACKAGED_FILES.forEach { name ->
            val path = "$SHARED_DIRECTORY/$name"
            removed.forEach { gone ->
                assertFalse("$path is deleted by the F-Droid rm: $gone", path == gone || path.startsWith("$gone/"))
            }
            val file = File(repositoryRoot(), path)
            assertTrue("$path is a real file, not a link into a removed directory", file.isFile && !java.nio.file.Files.isSymbolicLink(file.toPath()))
        }
    }

    private companion object {
        const val SHARED_DIRECTORY = "packages/obsidian-note-preview"
        val PACKAGED_FILES = listOf("obsidian-note-preview.html", "healthmd-plugin-visualizations.js", "healthmd-plugin-styles.css")
    }

    private fun repositoryRoot(): File {
        var directory: File? = File(requireNotNull(System.getProperty("user.dir"))).absoluteFile
        while (directory != null) {
            if (File(directory, "packages/contracts/product-capabilities.json").isFile) return directory
            directory = directory.parentFile
        }
        error("Could not locate the repository root")
    }
}
