package com.healthmd.export

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.resettingExportConfiguration
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Test

/** Optional filename prefix (#1115), matching Apple `AdvancedExportSettings.filenamePrefix`. */
class FilenamePrefixTest {
    private val date = LocalDate.of(2026, 12, 9)
    private val allFormats = ExportFormat.entries.toSet()

    private fun ExportSettings.paths() = ExportFormat.entries.map { aggregateRelativePath(date, it) }

    @Test
    fun sharedSanitizerCases_matchApple() {
        val cases = Json.parseToJsonElement(
            generateSequence(File(requireNotNull(System.getProperty("user.dir")))) { it.parentFile }
                .map { File(it, "packages/contracts/filename-prefix/cases.json") }
                .first { it.isFile }.readText(),
        ).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
        assertThat(cases).isNotEmpty()
        cases.forEach { case ->
            fun text(key: String) = case.getValue(key).jsonPrimitive.content
            val sanitized = ExportSettings.sanitizedFilenamePrefix(text("raw"))
            assertThat(sanitized).isEqualTo(text("expected"))
            assertThat(ExportSettings.sanitizedFilenamePrefix(sanitized)).isEqualTo(sanitized)
            assertThat(ExportSettings(subfolder = "", filenamePrefix = text("raw")).aggregateRelativePath(date, ExportFormat.MARKDOWN))
                .isEqualTo("${text("expected")}2026-12-09.md")
        }
    }

    @Test
    fun prefixAppliesToEveryFormatAndKeepsTheBasesSuffixRule() {
        val settings = ExportSettings(
            exportFormats = allFormats, folderStructure = "{year}", filenameFormat = "{date} {weekYear}", filenamePrefix = "hp-",
        )
        assertThat(settings.paths()).containsExactly(
            "health/2026/hp-2026-12-09 2026.md",
            "health/2026/hp-2026-12-09 2026-bases.md",
            "health/2026/hp-2026-12-09 2026.json",
            "health/2026/hp-2026-12-09 2026.csv",
        ).inOrder()
        assertThat(settings.copy(organizeFormatsIntoFolders = true).aggregateRelativePath(date, ExportFormat.OBSIDIAN_BASES))
            .isEqualTo("health/Bases/2026/hp-2026-12-09 2026.md")
    }

    @Test
    fun savedSettingsWithoutAPrefixKeepTheirNames() {
        val saved = Json.decodeFromString(ExportSettings.serializer(), """{"exportFormats":["MARKDOWN","OBSIDIAN_BASES","JSON","CSV"]}""")
        assertThat(saved.filenamePrefix).isEmpty()
        assertThat(saved.paths()).containsExactly(
            "health/2026-12-09.md", "health/2026-12-09-bases.md", "health/2026-12-09.json", "health/2026-12-09.csv",
        ).inOrder()
    }

    @Test
    fun profileSnapshotCarriesASanitizedPrefixAndOmitsAnEmptyOne() {
        fun encode(settings: ExportSettings) = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, pin = null, zone = ZoneId.of("UTC")),
        )
        val stored = encode(ExportSettings(filenamePrefix = " h/p- "))
        val snapshot = AndroidExportSettingsSnapshotCodec.decode(stored)
        assertThat(snapshot.filenamePrefix).isEqualTo("hp-")
        assertThat(snapshot.restoreOnto(ExportSettings()).filenamePrefix).isEqualTo("hp-")

        // Profiles without a prefix keep their bytes and never inherit the current settings' prefix.
        val withoutPrefix = encode(ExportSettings())
        assertThat(withoutPrefix).doesNotContain("filenamePrefix")
        assertThat(encode(ExportSettings(filenamePrefix = "/"))).isEqualTo(withoutPrefix)
        assertThat(AndroidExportSettingsSnapshotCodec.decode(withoutPrefix).restoreOnto(ExportSettings(filenamePrefix = "hp-")).filenamePrefix)
            .isEmpty()
        assertThat(AndroidExportSettingsSnapshotCodec.isStructurallyValid(snapshot.copy(filenamePrefix = ""))).isFalse()
    }

    @Test
    fun resetConfigurationClearsThePrefix() {
        assertThat(ExportSettings(filenamePrefix = "hp-").resettingExportConfiguration().filenamePrefix).isEmpty()
    }
}
