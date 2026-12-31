package com.healthmd.domain.model

import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.DailyNoteInjector
import com.healthmd.data.export.IndividualEntryExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.export.ExportFixtures
import java.io.File
import java.time.LocalDate
import java.util.Locale
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Before
import org.junit.Test

/** The `date` value: custom placeholder patterns, their ISO 8601 fallback, and unchanged presets. */
class CustomDatePatternTest {
    private val originalLocale = Locale.getDefault()
    private val day = LocalDate.of(2026, 1, 13)

    @Before
    fun useEnglishNames() = Locale.setDefault(Locale.US)

    @After
    fun restoreLocale() = Locale.setDefault(originalLocale)

    private fun custom(pattern: String) =
        FormatCustomization(dateFormat = DateFormatPreference.CUSTOM, customDatePattern = pattern)

    /** Shared with Apple's DatePropertyFormatTests. */
    private val table: JsonObject by lazy {
        val file = generateSequence(File(requireNotNull(System.getProperty("user.dir")))) { it.parentFile }
            .map { File(it, "packages/contracts/date-property-patterns/cases.json") }
            .first { it.isFile }
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    private fun cases(key: String) = table.getValue(key).jsonArray.map { it.jsonObject }.also { assertThat(it).isNotEmpty() }
    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    @Test
    fun `shared table renders the same text as Apple`() {
        assertThat(CustomDatePattern.MAXIMUM_LENGTH).isEqualTo(table.getValue("maximumLength").jsonPrimitive.int)
        assertThat(CustomDatePattern.DEFAULT).isEqualTo(table.text("defaultPattern"))
        cases("valid").forEach { case ->
            assertWithMessage(case.text("pattern"))
                .that(custom(case.text("pattern")).formatDate(LocalDate.parse(case.text("date"))))
                .isEqualTo(case.text("expected"))
            assertThat(CustomDatePattern.isValid(case.text("pattern"))).isTrue()
        }
    }

    @Test
    fun `invalid patterns write ISO 8601`() {
        cases("invalid").forEach { case ->
            assertWithMessage(case.text("reason")).that(CustomDatePattern.isValid(case.text("pattern"))).isFalse()
            assertWithMessage(case.text("reason")).that(custom(case.text("pattern")).formatDate(day)).isEqualTo("2026-01-13")
        }
        assertThat(DateFormatPreference.CUSTOM.format(day)).isEqualTo("2026-01-13")
    }

    @Test
    fun `every pattern in the table leaves a plain one-line YAML scalar`() {
        (cases("valid") + cases("invalid")).forEach { case ->
            val value = custom(case.text("pattern")).formatDate(day)
            assertWithMessage(value).that(value).matches("""[\p{L}\p{N}][\p{L}\p{M}\p{N} ./_,-]*""")
            assertThat(value.last()).isNotEqualTo(' ')
        }
    }

    @Test
    fun `presets are unchanged and ignore a stored pattern`() {
        val expected = mapOf(
            DateFormatPreference.ISO8601 to "2026-01-13",
            DateFormatPreference.US_SHORT to "01/13/2026",
            DateFormatPreference.US_LONG to "January 13, 2026",
            DateFormatPreference.EU_DOT to "13.01.2026",
            DateFormatPreference.EU_SHORT to "13/01/2026",
            DateFormatPreference.EU_DASH to "13-01-2026",
            DateFormatPreference.EU_LONG to "13 January 2026",
            DateFormatPreference.COMPACT to "20260113",
            DateFormatPreference.FRIENDLY to "Tue, Jan 13, 2026",
        )
        assertThat(expected.keys).containsExactlyElementsIn(DateFormatPreference.entries - DateFormatPreference.CUSTOM)
        expected.forEach { (format, text) ->
            assertThat(FormatCustomization(dateFormat = format, customDatePattern = "{year}").formatDate(day)).isEqualTo(text)
        }
    }

    @Test
    fun `every export writes the custom date`() {
        val data = ExportFixtures.fullDay
        val customization = custom("{day}-{month}-{year}")
        assertThat(MarkdownExporter().export(data, customization = customization)).contains("\ndate: 15-03-2026\n")
        assertThat(ObsidianBasesExporter().export(data, customization)).contains("\ndate: 15-03-2026\n")
        val json = Json.parseToJsonElement(JsonExporter().export(data, customization)).jsonObject
        assertThat(json.text("date")).isEqualTo("15-03-2026")
        val rows = CsvExporter().export(data, customization).trim().lines().drop(1)
        assertThat(rows).isNotEmpty()
        rows.forEach { assertThat(it).startsWith("15-03-2026,") }
        // A comma in the pattern must not add a CSV column.
        assertThat(CsvExporter().export(data, custom("{monthName} {day}, {year}"))).contains("\n\"March 15, 2026\",")
        val injected = DailyNoteInjector().inject(
            null, data, DailyNoteInjectionSettings(enabled = true, createIfMissing = true), customization,
        ).second
        assertThat(injected).contains("15-03-2026")
    }

    @Test
    fun `individual entries write the custom date and keep their file names`() {
        val tracking = IndividualTrackingSettings(globalEnabled = true).enableAll(listOf("workouts"))
        val entries = IndividualEntryExporter().exportEntries(
            ExportFixtures.fullDay, tracking, customization = custom("{day}.{month}.{YR}"),
        )
        assertThat(entries).isNotEmpty()
        entries.forEach { assertThat(it.second).startsWith("---\ndate: 15.03.26\n") }
        assertThat(entries.map { it.first })
            .isEqualTo(IndividualEntryExporter().exportEntries(ExportFixtures.fullDay, tracking).map { it.first })
    }

    @Test
    fun `file names keep their own template`() {
        val settings = ExportSettings(formatCustomization = custom("{day}-{month}-{year}"))
        assertThat(settings.aggregateRelativePath(day, ExportFormat.MARKDOWN))
            .isEqualTo(ExportSettings().aggregateRelativePath(day, ExportFormat.MARKDOWN))
    }

    @Test
    fun `choosing Custom seeds the default pattern once`() {
        val seeded = FormatCustomization().withDateFormat(DateFormatPreference.CUSTOM)
        assertThat(seeded.customDatePattern).isEqualTo("{day}-{month}-{year}")
        val edited = seeded.copy(customDatePattern = "{year}")
        assertThat(edited.withDateFormat(DateFormatPreference.EU_DOT).withDateFormat(DateFormatPreference.CUSTOM))
            .isEqualTo(edited)
    }

    @Test
    fun `saved settings keep the pattern and older settings read as empty`() {
        val saved = custom("{day}/{month}/{year}")
        assertThat(Json.decodeFromString<FormatCustomization>(Json.encodeToString(saved))).isEqualTo(saved)
        assertThat(Json.decodeFromString<FormatCustomization>("""{"dateFormat":"EU_DASH"}""").customDatePattern).isEmpty()
        assertThat(Json.encodeToString(FormatCustomization())).doesNotContain("customDatePattern")
    }
}
