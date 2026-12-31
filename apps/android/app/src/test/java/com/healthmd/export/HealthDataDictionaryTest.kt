package com.healthmd.export

import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.HealthDataDictionary
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.CustomFrontmatterField
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.FrontmatterKeyStyle
import com.healthmd.domain.model.HealthDataFields
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitConverter
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.outputPlan
import com.healthmd.domain.registry.DataDictionaryFields
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.ExportMode
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.time.ZoneId
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Test

/** `_healthmd_data_dictionary.json`: the file Apple writes beside exports, with Android's own keys. */
class HealthDataDictionaryTest {
    private val dictionaryPath = "health/_healthmd_data_dictionary.json"
    private val written = mutableListOf<String>()
    private val settings = ExportSettings.newInstallDefaults().copy(
        exportFormats = setOf(ExportFormat.MARKDOWN),
        executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
        executionSleepCaptureAuthorityIsFrozen = true,
    )
    private val twoDays = listOf(ExportFixtures.fullDay, ExportFixtures.fullDay.copy(date = ExportFixtures.fullDay.date.plusDays(1)))

    private fun entries(settings: ExportSettings): List<JsonObject> =
        Json.parseToJsonElement(HealthDataDictionary.render(settings)).jsonArray.map { it.jsonObject }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content

    private fun ExportSettings.customized(change: FormatCustomization.() -> FormatCustomization) =
        copy(formatCustomization = formatCustomization.change())

    @Test
    fun newInstallFileMatchesTheGoldenFile() {
        val golden = checkNotNull(javaClass.getResource("/data-dictionary/new-install-v5.json")).readText()
        assertThat(HealthDataDictionary.render(settings)).isEqualTo(golden)
    }

    @Test
    fun everyKeyAnExportCanWriteHasExactlyOneEntry() {
        assertThat(DataDictionaryFields.all.map { it.key }).containsExactlyElementsIn(HealthDataFields.allKeys).inOrder()
        for (aliases in listOf(false, true)) for (native in listOf(false, true)) for (attribution in SleepDayAttribution.entries) {
            val chosen = settings.customized {
                copy(includeLegacyAndroidAliases = aliases, includeAndroidNativeFields = native)
            }.copy(executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), attribution))
            val extract = if (attribution == SleepDayAttribution.MORNING_ENDS) HealthDataFields::extractForWakeDate else HealthDataFields::extract
            val exported = extract(ExportFixtures.fullDay, UnitConverter(UnitPreference.METRIC),
                chosen.formatCustomization.timeFormat, aliases, native).map { it.key }
            assertWithMessage("aliases=$aliases native=$native $attribution")
                .that(entries(chosen).map { it.text("key") }).containsExactlyElementsIn(exported)
        }
    }

    @Test
    fun unitsAreTheOnesExportedValuesUse() {
        // Same unit, spelled as in the shared registry; one-value labels like "steps" are all counts.
        val spelling = mapOf("minutes" to "min", "%" to "percent", "µg" to "µg")
        val counts = setOf("count", "steps", "floors", "pushes", "strokes", "sessions")
        for (preference in UnitPreference.entries) {
            val converter = UnitConverter(preference)
            val units = entries(settings.customized {
                copy(unitPreference = preference, includeLegacyAndroidAliases = true)
            }).associate { it.text("canonicalKey") to it.text("unit") }
            for (field in HealthDataFields.extract(ExportFixtures.fullDay, converter, includeLegacyAndroidAliases = true, includeAndroidNativeFields = true)) {
                val unit = units.getValue(field.key)
                when {
                    field.key == "bmi" -> assertThat(unit).isEqualTo("kg/m²")
                    field.key == "height_m" -> assertThat(unit).isEqualTo(if (preference == UnitPreference.METRIC) "cm" else "in")
                    field.unit in counts -> assertThat(counts).contains(unit)
                    else -> assertWithMessage(field.key).that(unit).isEqualTo(spelling[field.unit] ?: field.unit)
                }
            }
        }
    }

    @Test
    fun schemaVersionIsTheDailyRecordsOne() {
        fun version(settings: ExportSettings) = entries(settings).map { it.getValue("schemaVersion").jsonPrimitive.int }.distinct().single()
        assertThat(version(settings)).isEqualTo(5)
        assertThat(version(settings.copy(formatCustomization = FormatCustomization()))).isEqualTo(4)
        val morning = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.MORNING_ENDS)
        assertThat(version(settings.copy(executionSleepCaptureContext = morning))).isEqualTo(6)
    }

    @Test
    fun renamedFieldsAndKeyStyleAreFollowed() {
        val config = FrontmatterConfiguration().withKeyStyle(FrontmatterKeyStyle.CAMEL_CASE).let { config ->
            config.copy(fields = config.fields.map { field: CustomFrontmatterField ->
                when (field.originalKey) {
                    "steps" -> field.copy(customKey = "daily/steps")
                    "weight_kg" -> field.copy(isEnabled = false)
                    else -> field
                }
            })
        }
        val renamed = settings.customized { copy(frontmatterConfig = config) }
        val keys = entries(renamed).associate { it.text("canonicalKey") to it.text("key") }
        assertThat(keys["steps"]).isEqualTo("daily/steps")
        assertThat(keys["resting_heart_rate"]).isEqualTo("restingHeartRate")
        assertThat(keys["weight_kg"]).isEqualTo("weightKg")
        assertThat(entries(renamed).map { it.text("key") }).isInStrictOrder()
        assertThat(HealthDataDictionary.render(renamed)).contains("\"daily\\/steps\"")
    }

    private fun repository(folder: FileExportManager): ExportRepositoryImpl {
        val settingsRepository = mockk<SettingsRepository>()
        coEvery { settingsRepository.getExportFolderUri() } returns "content://exports"
        return ExportRepositoryImpl(folder, MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter(), settingsRepository)
    }

    private suspend fun export(settings: ExportSettings, folder: FileExportManager = recordingFolder(written)) =
        ExportOrchestrator(FakeHealthRepository().apply { twoDays.forEach(::putData) }, repository(folder))
            .exportDates(twoDays.map { it.date }, settings)

    @Test
    fun aRunWritesTheFileOnceAtTheRootOfTheHealthSubfolder() = runTest {
        val foldered = settings.copy(folderStructure = "{year}", organizeFormatsIntoFolders = true)
        assertThat(export(foldered).isFullSuccess).isTrue()
        assertThat(written).containsExactly("aggregate", dictionaryPath, "aggregate").inOrder()
        assertThat(settings.copy(subfolder = "/").dataDictionaryRelativePath()).isEqualTo("_healthmd_data_dictionary.json")
    }

    @Test
    fun anUnchangedFileIsNotWrittenAgain() = runTest {
        val folder = recordingFolder(written)
        every { folder.readFileAtRelativePath(any(), dictionaryPath) } returns HealthDataDictionary.render(settings)
        assertThat(export(settings, folder).isFullSuccess).isTrue()
        assertThat(written).containsExactly("aggregate", "aggregate")

        written.clear()
        assertThat(export(settings.customized { copy(unitPreference = UnitPreference.IMPERIAL) }, folder).isFullSuccess).isTrue()
        assertThat(written).contains(dictionaryPath)
    }

    @Test
    fun aFailedWriteFailsThatDayAndTheNextDayTriesAgain() = runTest {
        val folder = recordingFolder(written)
        every { folder.writeFileAtRelativePath(any(), dictionaryPath, any(), any()) } returnsMany listOf(false, true)
        val result = export(settings, folder)
        assertThat(result.successCount).isEqualTo(1)
        assertThat(result.failedDateDetails.single().date).isEqualTo(twoDays.first().date)
        assertThat(result.failedDateDetails.single().reason).isEqualTo(ExportFailureReason.FILE_WRITE_ERROR)
    }

    @Test
    fun aDailyFileNeverTakesItsPlace() = runTest {
        val clashing = settings.copy(filenameFormat = "_healthmd_data_dictionary", exportFormats = setOf(ExportFormat.JSON))
        assertThat(export(clashing).successCount).isEqualTo(0)
        assertThat(written).isEmpty()
        assertThat(export(clashing.copy(includeDataDictionary = false)).isFullSuccess).isTrue()
    }

    @Test
    fun offDailyNotesOnlyAndRawRunsHaveNoDictionary() = runTest {
        assertThat(settings.outputPlan.dataDictionary).isTrue()
        assertThat(settings.copy(exportMode = ExportMode.RAW_SNAPSHOT).outputPlan.dataDictionary).isFalse()
        assertThat(ExportSettings().outputPlan.dataDictionary).isFalse()
        val notesOnly = settings.copy(dailyNoteInjection = DailyNoteInjectionSettings(enabled = true, dailyNotesOnly = true))
        assertThat(notesOnly.outputPlan.dataDictionary).isFalse()
        export(notesOnly)
        export(settings.copy(includeDataDictionary = false))
        assertThat(written).isNotEmpty()
        assertThat(written).doesNotContain(dictionaryPath)
    }
}
