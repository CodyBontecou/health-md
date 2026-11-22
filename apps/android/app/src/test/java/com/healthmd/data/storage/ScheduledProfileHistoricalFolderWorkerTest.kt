package com.healthmd.data.storage

import android.app.Application
import android.content.Context
import android.os.UserManager
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.aggregate.AggregationResult
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeightRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.response.ReadRecordsResponse
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.health.connect.client.units.Length
import androidx.health.connect.client.units.Mass
import androidx.test.core.app.ApplicationProvider
import androidx.work.ListenableWorker
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.workDataOf
import com.google.common.util.concurrent.Futures
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.data.scheduler.ProfileFolderAdoptionScope
import com.healthmd.data.scheduler.ScheduledExportCancellationCoordinator
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileExportWorker
import com.healthmd.data.scheduler.ScheduledProfileOccurrenceMath
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.di.AppModule
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.exportengine.*
import com.healthmd.domain.model.*
import com.healthmd.domain.repository.DurableScheduledFolderOperationStart
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.FakeBillingRepository
import dagger.Lazy
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Base64
import java.util.TimeZone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.async
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** WorkManager host, temporary DataStore/journal, SDK and destination seams. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35])
class ScheduledProfileHistoricalFolderWorkerTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun freshFrozenV4WorkerResumesItsOwnReadyJournal(): Unit = runBlocking {
        exercise(ComparisonCase.INCUMBENT)
    }

    @Test
    fun freshFrozenV4WorkerComparesPackagedCandidateBeforeNativeWrite(): Unit = runBlocking {
        exercise(ComparisonCase.FRESH)
    }

    @Test
    fun firstWorkerOverExistingCurrentPinCapturingNeverStartsCandidate(): Unit = runBlocking {
        exercise(ComparisonCase.EXISTING_CAPTURE)
    }

    @Test
    fun freshWorkerWithUnavailableRustOracleNeverStartsCandidate(): Unit = runBlocking {
        exercise(ComparisonCase.RUST_FAILURE)
    }

    @Test
    fun freshFrozenV4WorkerCharacterizesTwoUtcStepOccurrencesAndExactReadyReplay(): Unit = runBlocking {
        assumeTrue("Explicit synthetic scheduled singleton family only",
            System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_SINGLETON_FAMILY") == "1")
        for (donor in singletonNativeDonors()) exercise(ComparisonCase.INCUMBENT, donor)
    }

    @Test
    fun freshSingletonFamilyComparesBothUtcDaysBeforeWriteAndReadyResume(): Unit = runBlocking {
        assumeTrue("Explicit synthetic scheduled singleton shadow only",
            System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_SINGLETON_SHADOW") == "1")
        for (donor in singletonNativeDonors()) exercise(ComparisonCase.FRESH, donor)
    }

    @Test
    fun existingSecondDayCapturingNeverStartsSingletonFamilyCandidate(): Unit = runBlocking {
        assumeTrue("Explicit synthetic scheduled singleton shadow only",
            System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_SINGLETON_SHADOW") == "1")
        exercise(ComparisonCase.EXISTING_CAPTURE, singletonNativeDonors().single { it.label == "march16" })
    }

    @Test
    fun freshMixedActivityBodyWorkerPreservesAllFourNativeFilesOnReadyRetry(): Unit = runBlocking {
        assumeTrue("Explicit synthetic mixed Activity and Body scheduled owner only",
            System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_MIXED_BODY") == "1")
        exercise(ComparisonCase.INCUMBENT, mixedBodyDonor(), mixedBody = true)
    }

    @Test
    fun freshMixedActivityBodyWorkerComparesBeforeAllFourWritesAndResumesReadyCsv(): Unit = runBlocking {
        assumeTrue("Explicit synthetic scheduled mixed-body shadow",
            System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_MIXED_BODY_SHADOW") == "1")
        exercise(ComparisonCase.FRESH, mixedBodyDonor(), mixedBody = true)
    }

    @Test
    fun freshMixedActivityBodyWorkerComparesSavedFormatSubsetsBeforeNativeWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic scheduled mixed-body shadow",
            System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_MIXED_BODY_SHADOW") == "1")
        val donor = mixedBodyDonor()
        val formats = donor.settings.selectedExportFormats.sortedBy(ExportFormat::ordinal)
        val allItems = donor.plan.getValue("items").jsonArray
        val fullMask = (1 shl formats.size) - 1
        for (mask in 1 until fullMask) {
            val indices = formats.indices.filter { mask and (1 shl it) != 0 }
            val selected = indices.mapTo(mutableSetOf(), formats::get)
            val items = indices.map { index ->
                val item = allItems[index].jsonObject
                if (formats[index] != ExportFormat.OBSIDIAN_BASES || ExportFormat.MARKDOWN in selected) {
                    item
                } else {
                    // The frozen filename adds the suffix only to disambiguate a Markdown sibling.
                    val path = "health/${donor.data.date}.md"
                    val artifactId = artifactIdHex(
                        donor.ids.requestId, donor.ids.sessionId, AndroidExportProfile.android_frozen_v4,
                        path, item.getValue("media_type").jsonPrimitive.content, ExportArtifactWriteMode.overwrite,
                        item.getValue("sha256").jsonPrimitive.content,
                    )
                    JsonObject(item + mapOf("relative_path" to JsonPrimitive(path), "artifact_id" to JsonPrimitive(artifactId)))
                }
            }
            val plan = buildJsonObject {
                donor.plan.forEach { (key, value) -> put(key, value) }
                put("items", JsonArray(items))
                put("total_byte_count", items.sumOf {
                    it.jsonObject.getValue("byte_count").jsonPrimitive.content.toLong()
                })
            }
            val primaryFormats = setOf(ExportFormat.MARKDOWN, formats[indices.first()])
            for (primaryFormat in primaryFormats) {
                // Settings save the first selected format alongside the explicit mask.
                val suffix = if (primaryFormat == ExportFormat.MARKDOWN) "" else "-primary"
                exercise(
                    ComparisonCase.FRESH,
                    donor.copy(label = "mixed-body-mask-$mask$suffix",
                        settings = donor.settings.copy(exportFormat = primaryFormat, exportFormats = selected), plan = plan),
                    mixedBody = true,
                )
            }
        }
    }

    @Test
    fun existingMixedActivityBodyCapturingDoesNotOpenCandidate(): Unit = runBlocking {
        assumeTrue("Explicit synthetic scheduled mixed-body shadow",
            System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_MIXED_BODY_SHADOW") == "1")
        exercise(ComparisonCase.EXISTING_CAPTURE, mixedBodyDonor(), mixedBody = true)
    }

    @Test
    fun mixedBodyCaptureClaimRejectsCrossedSettingsPinsAndUnsupportedData(): Unit = runBlocking {
        assumeTrue("Explicit synthetic scheduled mixed-body shadow",
            System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_MIXED_BODY_SHADOW") == "1")
        assertEquals("shadow", BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4)
        val donor = mixedBodyDonor()
        val date = donor.data.date
        val operation = "profile-folder-mixed-body-claim"
        val pin = testPin(ExportEngineMode.shadow).copy(ianaTimeZone = "UTC")
        val settings = donor.settings.copy(
            dataTypes = DataTypeSelection().deselectAll().copy(activity = true, body = true),
            executionEnginePin = pin, executionEngineAuthorityIsFrozen = true,
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
            executionSleepCaptureAuthorityIsFrozen = true,
        )

        suspend fun admits(
            workerSettings: ExportSettings = settings,
            preparedSettings: ExportSettings = workerSettings,
            dates: List<java.time.LocalDate> = listOf(date),
            firstAttempt: Boolean = true,
            ownerOperation: String = operation,
            persistedPin: String = ExportEnginePinCodec.encodeCanonical(checkNotNull(workerSettings.executionEnginePin)),
            data: HealthData = donor.data,
        ): Boolean {
            val request = FrozenDailyAggregateExportRequest.capture(
                data, preparedSettings, AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, donor.ids,
            )
            return QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operation, dates, workerSettings, firstAttempt) {
                QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(
                    ownerOperation, dates, date, persistedPin, preparedSettings,
                ) { QualifiedScheduledFolderTypeScriptShadow.admitsPinnedRequest(request) }
            }
        }

        assertTrue(admits())
        val markdownOnly = settings.copy(exportFormats = setOf(ExportFormat.MARKDOWN))
        assertTrue(admits(workerSettings = markdownOnly))
        assertFalse(admits(workerSettings = settings.copy(exportFormats = emptySet())))
        assertFalse(admits(workerSettings = markdownOnly, preparedSettings = settings))
        assertFalse(admits(workerSettings = markdownOnly,
            preparedSettings = settings.copy(exportFormats = setOf(ExportFormat.JSON))))
        for (primaryFormat in ExportFormat.entries) {
            val updated = settings.copy(exportFormat = primaryFormat)
            assertTrue(admits(workerSettings = updated))
            if (primaryFormat != settings.exportFormat) {
                assertFalse(admits(workerSettings = updated, preparedSettings = settings))
            }
        }
        assertFalse(admits(workerSettings = settings.copy(includeMetadata = false)))
        assertFalse(admits(workerSettings = settings.copy(folderOrganization = FolderOrganization.BY_YEAR)))
        assertFalse(admits(workerSettings = settings.copy(writeMode = WriteMode.UPDATE)))
        assertFalse(admits(workerSettings = settings.copy(dataTypes = settings.dataTypes.copy(heart = true))))
        assertFalse(admits(workerSettings = settings.copy(detailOverrides = mapOf("body" to "detailed"))))
        assertFalse(admits(preparedSettings = settings.copy(dataTypes = settings.dataTypes.copy(body = false))))
        assertFalse(admits(persistedPin = "crossed-native-pin"))
        assertFalse(admits(ownerOperation = "profile-folder-other-owner"))
        assertTrue(admits(dates = listOf(date, date.plusDays(1))))
        assertFalse(admits(dates = listOf(date, date.plusDays(2))))
        val threeDays = (0L..2L).map(date::plusDays)
        val threeDayPair = settings.copy(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON))
        assertTrue(admits(workerSettings = threeDayPair, dates = threeDays))
        assertFalse(admits(workerSettings = threeDayPair,
            preparedSettings = threeDayPair.copy(exportFormat = ExportFormat.MARKDOWN), dates = threeDays))
        assertFalse(admits(dates = threeDays))
        assertFalse(admits(workerSettings = threeDayPair, dates = (0L..3L).map(date::plusDays)))
        assertFalse(admits(firstAttempt = false))
        val oldPin = pin.copy(registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256, renderProfileRevision = 1u)
        assertFalse(admits(workerSettings = settings.copy(executionEnginePin = oldPin)))
        assertFalse(admits(data = donor.data.copy(date = date.plusDays(1))))
        assertFalse(admits(data = donor.data.copy(body = donor.data.body.copy(weight = 81.5))))
        assertFalse(admits(data = HealthData(date, activity = donor.data.activity)))
    }

    private fun mixedBodyDonor(): SingletonNativeDonor {
        val capture = TypeScriptDailyShadowTestSupport.cases().single { it.id == "steps-body-bmi" }
        assertEquals("ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            sha256Hex(capture.text("capture_utf8").encodeToByteArray()))
        assertEquals("8886f0e5a0a6d7e53107e88fbcf85445d8985fc530bf212ecc508fb3dd176f99",
            sha256Hex(capture.text("artifact_plan_utf8").encodeToByteArray()))
        assertEquals(java.time.LocalDate.of(2026, 3, 15), capture.data().date)
        val settings = capture.settings()
        assertEquals(listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV),
            settings.selectedExportFormats.sortedBy(ExportFormat::ordinal))
        val plan = capture.plan()
        assertEquals(listOf("231", "97", "213", "172"), plan.getValue("items").jsonArray.map {
            it.jsonObject.getValue("byte_count").jsonPrimitive.content
        })
        return SingletonNativeDonor("mixed-body", capture.data(), settings,
            capture.ids(), plan, capture.text("capture_utf8"))
    }

    /** Native-only baseline remains separate from the newly admitted diagnostic. */
    @Test
    fun freshTwoDayLookbackKeepsOneNativeJournalAndResumesOnlySecondDay(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.NATIVE_ONLY)
    }

    @Test
    fun freshThreeDayMarkdownJsonWorkerWritesFrozenNativePlans(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.NATIVE_ONLY, threeDays = true)
    }

    @Test
    fun qualifiedThreeDayMarkdownJsonWorkerComparesEveryOriginalDayBeforeNativeWrites(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.COMPARE, threeDays = true)
    }

    @Test
    fun existingThreeDayMarkdownJsonCaptureNeverCreatesComparisonClaims(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.EXISTING_CAPTURE, threeDays = true)
    }

    @Test
    fun freshTwoDayRangeComparesEachOriginalDayBeforeWriteAndReadyRetry(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.COMPARE)
    }

    @Test
    fun freshTwoDayMixedBodyComparesBothDaysBeforeNativeWriteAndRetry(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.COMPARE, mixedBodyFormats = ExportFormat.entries.toSet())
        exerciseTwoDayRange(RangeComparison.COMPARE, mixedBodyFormats = setOf(ExportFormat.JSON, ExportFormat.CSV))
    }

    @Test
    fun existingTwoDayMixedBodyCapturingDoesNotOpenCandidate(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.EXISTING_CAPTURE, mixedBodyFormats = setOf(ExportFormat.JSON, ExportFormat.CSV))
    }

    @Test
    fun freshThreeDayMixedBodyComparesEachOriginalDayBeforeNativeWrites(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.COMPARE, threeDays = true,
            mixedBodyFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON))
    }

    @Test
    fun existingThreeDayMixedBodyCaptureNeverCreatesComparisonClaims(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.EXISTING_CAPTURE, threeDays = true,
            mixedBodyFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON))
    }

    @Test
    fun freshTwoDayRangeAcknowledgesAlreadyPublishedResidualWithoutWritingAgain(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.PUBLISHED_REPLY_LOST)
    }

    @Test
    fun actualParentCancelAfterFirstDatePublicationResumesOriginalReadyRange(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.PARENT_CANCEL_AFTER_FIRST_DATE_PUBLISH)
    }

    @Test
    fun openedFirstDayHostFailureKeepsBothNativePlansAndSecondDayComparison(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.HOST_FAILURE_FIRST)
    }

    @Test
    fun existingTwoDayCapturingNeverCreatesComparisonClaims(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.EXISTING_CAPTURE)
    }

    @Test
    fun actualParentCancelAtFirstRangeHostPreservesCapturingWithoutDestinationAccess(): Unit = runBlocking {
        exerciseTwoDayRange(RangeComparison.PARENT_CANCEL)
    }

    @Test
    fun threeDayMarkdownJsonClaimRejectsOtherMasksDatesPinsAndAttempts(): Unit = runBlocking {
        assumeTrue(System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_THREE_DAY_PAIR") == "1")
        assertEquals("shadow", BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4)
        val donors = threeDayMarkdownJsonDonors()
        val dates = donors.map { it.data.date }
        val donor = donors.first()
        val profile = AndroidExportProfile.android_frozen_v4
        val pin = testPin(ExportEngineMode.shadow).copy(ianaTimeZone = "UTC")
        val settings = donor.settings.copy(
            dataTypes = DataTypeSelection().deselectAll().copy(activity = true),
            executionEnginePin = pin, executionEngineAuthorityIsFrozen = true,
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
            executionSleepCaptureAuthorityIsFrozen = true,
        )
        val operation = "profile-folder-pure-three-day"
        suspend fun admits(scope: List<java.time.LocalDate>, supplied: ExportSettings, first: Boolean = true): Boolean {
            val frozen = FrozenDailyAggregateExportRequest.capture(donor.data, supplied, profile, ExportEngineMode.shadow, donor.ids)
            return QualifiedScheduledFolderTypeScriptShadow.withFreshWorker(operation, scope, supplied, first) {
                QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(operation, scope, donor.data.date,
                    ExportEnginePinCodec.encodeCanonical(checkNotNull(supplied.executionEnginePin)), supplied) {
                    QualifiedScheduledFolderTypeScriptShadow.admitsPinnedRequest(frozen)
                }
            }
        }
        assertTrue(admits(dates, settings))
        assertFalse(admits(dates.reversed(), settings))
        assertFalse(admits(listOf(dates[0], dates[1], dates[1]), settings))
        assertFalse(admits(listOf(dates[0], dates[1], dates[2].plusDays(1)), settings))
        assertFalse(admits(dates + dates[2].plusDays(1), settings))
        assertFalse(admits(dates, settings.copy(exportFormats = ExportFormat.entries.toSet())))
        assertFalse(admits(dates, settings.copy(exportFormats = setOf(ExportFormat.MARKDOWN))))
        assertFalse(admits(dates, settings.copy(includeMetadata = false)))
        assertFalse(admits(dates, settings, first = false))
        val oldPin = pin.copy(registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256, renderProfileRevision = 1u)
        assertFalse(admits(dates, settings.copy(executionEnginePin = oldPin)))
    }

    /** Pure capability tests: no concurrent native planning or writer safety claim. */
    @Test
    fun rangeComparisonClaimsAreOneShotAndNestedRefusalsMaskAncestorAuthority(): Unit = runBlocking {
        assumeTrue(System.getenv("HEALTHMD_CHARACTERIZE_SCHEDULED_TWO_DAY_SHADOW") == "1")
        assertEquals("shadow", BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4)
        val donors = singletonNativeDonors()
        val dates = donors.map { it.data.date }
        val pin = testPin(ExportEngineMode.shadow).copy(ianaTimeZone = "UTC")
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = donors.first().settings.copy(
            dataTypes = DataTypeSelection().deselectAll().copy(activity = true),
            executionEnginePin = pin, executionEngineAuthorityIsFrozen = true,
            executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true,
        )
        val requests = donors.map { FrozenDailyAggregateExportRequest.capture(it.data, settings,
            AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, it.ids) }
        val plans = requests.map { TypeScriptDailyShadowTestSupport.nativePlanner().plan(it) }
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val evidence = java.util.concurrent.CopyOnWriteArrayList<TypeScriptDailyShadowEvidence>()
        val observer = checkNotNull(QualifiedScheduledFolderTypeScriptShadow.observer(enabled = true,
            candidate = {
                calls.incrementAndGet()
                DailyAggregateTypeScriptCandidatePlanner { supplied -> plans[dates.indexOf(supplied.data.date)] }
            }, evidence = TypeScriptDailyShadowEvidenceSink(evidence::add)))
        suspend fun observe(index: Int) { observer.observe(requests[index], plans[index]) }
        suspend fun created(index: Int, body: suspend () -> Unit) {
            QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture("profile-folder-pure-range", dates,
                dates[index], ExportEnginePinCodec.encodeCanonical(pin), settings, body)
        }
        QualifiedScheduledFolderTypeScriptShadow.withFreshWorker("profile-folder-pure-range", dates, settings, true) {
            created(0) {
                // Invalid inner role must shadow, not inherit, the admitted outer role.
                QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture("profile-folder-wrong", dates,
                    dates.first(), ExportEnginePinCodec.encodeCanonical(pin), settings) {
                    assertFalse(QualifiedScheduledFolderTypeScriptShadow.admitsPinnedRequest(requests[0]))
                    observe(0)
                }
                // A valid-looking nested fresh scope cannot reset original day claims.
                QualifiedScheduledFolderTypeScriptShadow.withFreshWorker("profile-folder-pure-range", dates, settings, true) {
                    created(0) {
                        assertFalse(QualifiedScheduledFolderTypeScriptShadow.admitsPinnedRequest(requests[0]))
                        observe(0)
                    }
                }
                assertEquals(0, calls.get())
                // Pure repeated inspection must not consume the actual comparison claim.
                assertTrue(QualifiedScheduledFolderTypeScriptShadow.admitsPinnedRequest(requests[0]))
                assertTrue(QualifiedScheduledFolderTypeScriptShadow.admitsPinnedRequest(requests[0]))
                observe(0); observe(0)
                assertEquals(1, calls.get())
            }
            created(0) { observe(0) } // day attempt cannot be retried after its scope ends
            assertEquals(1, calls.get())
            created(1) { observe(1); observe(1) }
            assertEquals(2, calls.get())
        }
        assertEquals(2, evidence.size)
        assertTrue(evidence.all { it is TypeScriptDailyShadowEvidence.Compared && it.comparison.matches })
        // Two coroutines share one fresh operation's day-claim object. Only compare eligibility
        // races here; the production native repository/planner remains sequentially scoped.
        calls.set(0); evidence.clear()
        QualifiedScheduledFolderTypeScriptShadow.withFreshWorker("profile-folder-pure-range", dates, settings, true) {
            kotlinx.coroutines.coroutineScope {
                val start = kotlinx.coroutines.CompletableDeferred<Unit>()
                val claims = List(2) {
                    async(Dispatchers.Default) { start.await(); created(0) { observe(0) } }
                }
                start.complete(Unit)
                claims.forEach { it.await() }
            }
            assertEquals(1, calls.get())
            created(1) { observe(1) }
            assertEquals(2, calls.get())
        }
        assertEquals(2, evidence.size)
        calls.set(0); evidence.clear()
        QualifiedScheduledFolderTypeScriptShadow.withFreshWorker("profile-folder-pure-range", dates, settings, true) {
            try { created(0) { throw IllegalStateException("fixed synthetic pre-comparison abort") } }
            catch (_: IllegalStateException) { }
            created(0) { observe(0) }
            assertEquals(0, calls.get())
            created(1) { observe(1) }
            assertEquals(1, calls.get())
        }
        val beforeRefusals = calls.get()
        for (scope in listOf(dates.reversed(), listOf(dates.first(), dates.first()),
                listOf(dates.first(), dates.last().plusDays(1)), dates + dates.last().plusDays(1))) {
            QualifiedScheduledFolderTypeScriptShadow.withFreshWorker("profile-folder-pure-range", scope, settings, true) {
                created(0) { observe(0) }
            }
        }
        QualifiedScheduledFolderTypeScriptShadow.withFreshWorker("profile-folder-pure-range", dates, settings, false) {
            created(0) { observe(0) }
        }
        val oldPin = pin.copy(registrySha256 = ExportEnginePin.HISTORICAL_REGISTRY_SHA256, renderProfileRevision = 1u)
        val oldSettings = settings.copy(executionEnginePin = oldPin)
        QualifiedScheduledFolderTypeScriptShadow.withFreshWorker("profile-folder-pure-range", dates, oldSettings, true) {
            QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture("profile-folder-pure-range", dates,
                dates.first(), ExportEnginePinCodec.encodeCanonical(oldPin), oldSettings) { observe(0) }
        }
        assertEquals(beforeRefusals, calls.get())
    }

    private enum class RangeComparison {
        NATIVE_ONLY, COMPARE, HOST_FAILURE_FIRST, EXISTING_CAPTURE, PARENT_CANCEL, PUBLISHED_REPLY_LOST,
        PARENT_CANCEL_AFTER_FIRST_DATE_PUBLISH,
    }

    private suspend fun exerciseTwoDayRange(
        comparison: RangeComparison, threeDays: Boolean = false, mixedBodyFormats: Set<ExportFormat>? = null,
    ) {
        require(!threeDays || comparison in setOf(RangeComparison.NATIVE_ONLY, RangeComparison.COMPARE,
            RangeComparison.EXISTING_CAPTURE))
        val losesPublishedReply = comparison == RangeComparison.PUBLISHED_REPLY_LOST
        val cancelsAfterPublication = comparison == RangeComparison.PARENT_CANCEL_AFTER_FIRST_DATE_PUBLISH
        val requestedGate = if (threeDays && mixedBodyFormats != null) "HEALTHMD_CHARACTERIZE_SCHEDULED_THREE_DAY_MIXED"
            else if (mixedBodyFormats != null) "HEALTHMD_CHARACTERIZE_SCHEDULED_TWO_DAY_MIXED"
            else if (threeDays) "HEALTHMD_CHARACTERIZE_SCHEDULED_THREE_DAY_PAIR"
        else when (comparison) {
            RangeComparison.NATIVE_ONLY -> "HEALTHMD_CHARACTERIZE_SCHEDULED_TWO_DAY_CATCHUP"
            RangeComparison.PUBLISHED_REPLY_LOST -> "HEALTHMD_CHARACTERIZE_SCHEDULED_TWO_DAY_PUBLISHED_REPLY_LOST"
            RangeComparison.PARENT_CANCEL_AFTER_FIRST_DATE_PUBLISH ->
                "HEALTHMD_CHARACTERIZE_SCHEDULED_TWO_DAY_PARENT_CANCEL_AFTER_PUBLICATION"
            else -> "HEALTHMD_CHARACTERIZE_SCHEDULED_TWO_DAY_SHADOW"
        }
        assumeTrue("Explicit synthetic current-pin Worker range", System.getenv(requestedGate) == "1")
        val outputEnv = if (threeDays) "HEALTHMD_SCHEDULED_THREE_DAY_OUTPUT" else "HEALTHMD_SCHEDULED_TWO_DAY_OUTPUT"
        val outputParent = Path.of(requireNotNull(System.getenv(outputEnv)))
        require(Files.isDirectory(outputParent))
        val modeName = comparison.name.lowercase().replace('_', '-')
        val caseName = if (mixedBodyFormats != null) {
            val range = if (threeDays) "three-day" else "two-day"
            "$range-mixed-${mixedBodyFormats.size}-$modeName"
        }
            else if (threeDays) "three-day-$modeName"
            else if (comparison == RangeComparison.NATIVE_ONLY) "native-two-day" else modeName
        val output = Files.createDirectory(outputParent.resolve(caseName))
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        assertEquals("shadow", BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4)
        val property = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val oldLibrary = System.getProperty(property)
        val oldZone = TimeZone.getDefault()
        var scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val context = ApplicationProvider.getApplicationContext<Context>()
        val state = temporary.newFolder(caseName)
        val preferenceFile = state.resolve("schedule.preferences_pb")
        fun openPreferences() = PreferenceDataStoreFactory.create(scope = scope) { preferenceFile }
        val json = Json { encodeDefaults = true; explicitNulls = true }
        fun save(name: String, bytes: ByteArray) { Files.write(output.resolve(name), bytes, CREATE_NEW) }
        val failures = mutableListOf<Throwable>()
        fun <T> checked(block: () -> T): T = try { block() } catch (error: Throwable) {
            failures += error
            throw error
        }
        ScheduledExportCancellationCoordinator.resetForTests()
        try {
            System.setProperty(property, library.toString())
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            val donors = when {
                mixedBodyFormats != null -> mixedBodyRangeDonors(mixedBodyFormats, if (threeDays) 3 else 2)
                threeDays -> threeDayMarkdownJsonDonors()
                else -> singletonNativeDonors()
            }
            val artifactsPerDay = donors.first().plan.getValue("items").jsonArray.size
            val dates = donors.map { it.data.date }
            val expectedDates = when {
                threeDays && mixedBodyFormats == null -> (27..29).map { java.time.LocalDate.of(2026, 7, it) }
                threeDays -> (15..17).map { java.time.LocalDate.of(2026, 3, it) }
                else -> (15..16).map { java.time.LocalDate.of(2026, 3, it) }
            }
            assertEquals(expectedDates, dates)
            val byDate = donors.associateBy { it.data.date }
            val zone = ZoneId.of("UTC")
            val fire = dates.last().plusDays(1).atTime(8, 0).atZone(zone).toInstant().toEpochMilli()
            val sourceSettings = donors.first().settings.copy(
                dataTypes = DataTypeSelection().deselectAll().copy(activity = true, body = mixedBodyFormats != null),
                executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false)
            var liveSettings = sourceSettings
            var folder = LIVE_FOLDER
            var attribution = SleepDayAttribution.NIGHT_BEGINS
            val settings = mockk<SettingsRepository>()
            coEvery { settings.getExportSettings() } coAnswers { liveSettings }
            coEvery { settings.getExportFolderUri() } coAnswers { folder }
            coEvery { settings.saveExportFolderUri(any()) } coAnswers { folder = firstArg() }
            coEvery { settings.getSleepDayAttribution() } coAnswers { attribution }
            coEvery { settings.getSelectedHealthProviderId() } returns "health_connect"
            val snapshotFactory = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settings)
            val snapshotJson = snapshotFactory.captureFromCurrent(sourceSettings, ExportTarget.DEVICE_FOLDER)
            val snapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(snapshotJson)
            val pin = requireNotNull(snapshot.enginePin)
            assertEquals(snapshotJson, AndroidExportSettingsSnapshotCodec.encodeCanonical(snapshot))
            assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS), snapshot.sleepCaptureContext)
            save("settings-snapshot.json", snapshotJson.encodeToByteArray())
            save("native-engine-pin.json", ExportEnginePinCodec.encodeCanonical(pin).encodeToByteArray())
            save("source-donors.json", JsonArray(donors.map { donor -> buildJsonObject {
                put("label", donor.label); put("capture_utf8", donor.captureUtf8)
                put("native_expected_plan_utf8", donor.plan.toString())
            } }).toString().encodeToByteArray())
            val preferences = openPreferences()
            val profiles = ExportProfileRepository(preferences, context)
            val profileName = "Synthetic ${dates.size}-day scheduled lookback"
            val saved = profiles.add(profileName, snapshotJson, ExportTarget.DEVICE_FOLDER,
                folderUri = PROFILE_FOLDER, folderDisplayName = "Synthetic schedule folder")
            val entries = ScheduledProfileEntryStore(preferences, context)
            val entry = ScheduledProfileEntry(profileId = saved.id, isEnabled = true,
                anchorEpochDay = dates.last().plusDays(1).toEpochDay(), zoneId = zone.id,
                cadenceUnit = ScheduledProfileCadenceUnit.MONTH, cadenceValue = 365, lookbackDays = dates.size)
            val due = requireNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(entry, System.currentTimeMillis()))
            assertEquals(fire, due.fireAtMillis); assertEquals(dates, due.exportDates); assertNull(due.pendingExport)
            assertNull(due.refreshSlotMillis)
            assertTrue(entries.upsert(entry))
            val admittedEntryBytes = if (cancelsAfterPublication) preferenceFile.readBytes() else null
            val operationId = "profile-folder-${saved.id}-$fire"
            val directory = state.resolve("journal").also { check(it.mkdir()) }
            val store = ScheduledFolderExportJournalStore(directory)
            assertEquals(ScheduledFolderJournalLoad.Missing, store.load(operationId))
            val csvPath = "health/${dates.last()}.csv"
            // Reuse the exact existing destination custody seam, not a second provider implementation.
            val destination = ScheduledFolderExportDurabilityTest.InMemoryDurableDestination(
                failFirstWriteFor = csvPath.takeUnless { threeDays || losesPublishedReply || cancelsAfterPublication },
                loseRenameReplyAfterPublishFor = csvPath.takeIf { losesPublishedReply },
            )
            val expected = donors.flatMap { donor -> donor.plan.getValue("items").jsonArray.map { value ->
                val item = value.jsonObject
                item.getValue("relative_path").jsonPrimitive.content to
                    Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content)
            } }
            assertEquals(dates.size * artifactsPerDay, expected.size)
            var capturing: ScheduledFolderExportJournal? = null
            val sdkDates = mutableListOf<java.time.LocalDate>()
            val permissions = mockk<PermissionController>()
            coEvery { permissions.getGrantedPermissions() } returns
                setOf(HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND)
            val features = mockk<HealthConnectFeatures>()
            every { features.getFeatureStatus(any()) } answers {
                if (firstArg<Int>() == HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND)
                    HealthConnectFeatures.FEATURE_STATUS_AVAILABLE else HealthConnectFeatures.FEATURE_STATUS_UNAVAILABLE
            }
            val client = mockk<HealthConnectClient>()
            every { client.permissionController } returns permissions
            every { client.features } returns features
            coEvery { client.aggregate(any()) } coAnswers {
                checked {
                    val request = firstArg<AggregateRequest>()
                    assertEquals(setOf(StepsRecord.COUNT_TOTAL), requestField(request, "metrics"))
                    val range = requestField(request, "timeRangeFilter") as TimeRangeFilter
                    val date = requireNotNull(range.startTime).atZone(zone).toLocalDate()
                    val donor = requireNotNull(byDate[date])
                    assertEquals(date.atStartOfDay(zone).toInstant(), range.startTime)
                    assertEquals(date.plusDays(1).atStartOfDay(zone).toInstant(), range.endTime)
                    assertFalse(date in sdkDates); sdkDates += date
                    val header = runBlocking { journal(store, operationId) }
                    assertEquals(ScheduledFolderJournalPhase.CAPTURING, header.phase)
                    assertEquals(dates.map { it.toString() }, header.ownerDates)
                    assertEquals(ExportEnginePinCodec.encodeCanonical(pin), header.enginePinJson)
                    assertEquals(sha256Hex(snapshotJson.encodeToByteArray()), header.settingsSnapshotSha256)
                    assertEquals(PROFILE_FOLDER, header.folderUri)
                    assertTrue(header.days.isEmpty() && header.captureFailures.isEmpty()); assertNull(header.planSha256)
                    assertEquals(0, destination.totalSuccessfulWrites()); assertTrue(destination.events.isEmpty())
                    if (capturing == null) {
                        capturing = header
                        save("capturing-before-sdk.json", json.encodeToString(ScheduledFolderExportJournal.serializer(), header).encodeToByteArray())
                    } else assertEquals(capturing, header)
                    save("sdk-${sdkDates.size - 1}.json", buildJsonObject {
                        put("owner_date", date.toString()); put("start", range.startTime.toString())
                        put("end", range.endTime.toString()); put("steps", requireNotNull(donor.data.activity.steps))
                    }.toString().encodeToByteArray())
                    mockk<AggregationResult>().also { result ->
                        every { result[StepsRecord.COUNT_TOTAL] } returns requireNotNull(donor.data.activity.steps).toLong()
                    }
                }
            }
            coEvery { client.aggregateGroupByPeriod(any<AggregateGroupByPeriodRequest>()) } returns emptyList()
            coEvery { client.readRecords(any<ReadRecordsRequest<ExerciseSessionRecord>>()) } returns ReadRecordsResponse(emptyList(), null)
            if (mixedBodyFormats != null) {
                coEvery { client.readRecords(any<ReadRecordsRequest<Record>>()) } answers {
                    val request = firstArg<ReadRecordsRequest<*>>()
                    if (request.recordType == WeightRecord::class || request.recordType == HeightRecord::class) {
                        assertEquals(dates.first().atStartOfDay(zone).toInstant(), request.timeRangeFilter.startTime)
                        assertEquals(dates.last().plusDays(1).atStartOfDay(zone).toInstant(), request.timeRangeFilter.endTime)
                    }
                    val records = donors.mapNotNull { donor ->
                        val time = donor.data.date.atTime(12, 0).atZone(zone).toInstant()
                        when (request.recordType) {
                            WeightRecord::class -> WeightRecord(time, ZoneOffset.UTC,
                                Mass.kilograms(requireNotNull(donor.data.body.weight)), Metadata.manualEntry("synthetic-range-weight"))
                            HeightRecord::class -> HeightRecord(time, ZoneOffset.UTC,
                                Length.meters(requireNotNull(donor.data.body.height)), Metadata.manualEntry("synthetic-range-height"))
                            else -> null
                        }
                    }
                    ReadRecordsResponse(records, null)
                }
            }
            val sdkContext = mockk<Context>()
            val userManager = mockk<UserManager>()
            every { sdkContext.getSystemService(Context.USER_SERVICE) } returns userManager
            every { userManager.isUserUnlocked } returns true
            var rangeCalls = 0
            // Capture operations derive a new repository. The actual Health Connect adapter is
            // retained by that scoped registry, so record its delegated range instead.
            val provider = io.mockk.spyk(HealthConnectDataProvider(HealthConnectManager(sdkContext, client)))
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), settings)
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                checked {
                    rangeCalls++
                    val supplied = firstArg<List<java.time.LocalDate>>()
                    save("actual-range-$rangeCalls.json", JsonArray(supplied.map { JsonPrimitive(it.toString()) }).toString().encodeToByteArray())
                    assertEquals(dates, supplied)
                }
                callOriginal()
            }
            val semanticConfigurations = mutableListOf<ByteArray>()
            val semanticBatches = mutableListOf<ByteArray>()
            val renderInputs = mutableListOf<ExportRenderInput>()
            val actualCore = io.mockk.spyk(HealthMdCoreService())
            every { actualCore.createSemanticSession(any()) } answers {
                val index = semanticConfigurations.size
                val bytes = firstArg<ByteArray>().copyOf(); semanticConfigurations += bytes
                save("semantic-configuration-$index.json", bytes)
                val session: com.healthmd.core.HealthMdCoreSemanticSession = callOriginal()
                io.mockk.spyk(session).also { spy -> every { spy.processBatch(any()) } answers {
                    val batch = firstArg<ByteArray>().copyOf(); val batchIndex = semanticBatches.size
                    semanticBatches += batch; save("semantic-batch-$batchIndex.json", batch)
                    val result: ByteArray = callOriginal()
                    save("semantic-result-$batchIndex.json", result)
                    result
                } }
            }
            val profile = AndroidExportProfile.android_frozen_v4
            val registry = actualCore.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
            assertEquals(pin, ExportEnginePin.create(ExportEngineMode.shadow, profile, zone.id, actualCore.checkReadiness(), registry))
            val engine = io.mockk.spyk(RustExportEngine(actualCore))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                val input = firstArg<ExportRenderInput>(); val index = renderInputs.size
                renderInputs += input
                save("render-configuration-$index.json", input.configurationBytes())
                save("render-own-semantic-$index.json", input.semanticResultBytes())
                input.renderBatches().forEachIndexed { batchIndex, bytes -> save("render-batch-$index-$batchIndex.json", bytes) }
                callOriginal()
            }
            val nativePlanner = TypeScriptDailyShadowTestSupport.nativePlanner()
            val rustPlanner = HealthMdRustDailyAggregatePlanner(coreService = actualCore, rustEngine = engine,
                zoneIdProvider = { error("Accepted native clock must be used") })
            val nativePlans = linkedMapOf<java.time.LocalDate, ExportArtifactPlan>()
            val rustPlans = linkedMapOf<java.time.LocalDate, ExportArtifactPlan>()
            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val ordinaryEvidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val scheduledEvidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var idCalls = 0
            var candidateCalls = 0
            var candidateRegistryReads = 0
            val candidatePlans = linkedMapOf<java.time.LocalDate, ExportArtifactPlan>()
            val hosts = linkedMapOf<java.time.LocalDate, TypeScriptDailyShadowProcessHost>()
            val frames = linkedMapOf<java.time.LocalDate, MutableList<JsonObject>>()
            val openedHost = kotlinx.coroutines.CompletableDeferred<Unit>()
            val scheduledObserver = QualifiedScheduledFolderTypeScriptShadow.observer(
                enabled = comparison != RangeComparison.NATIVE_ONLY,
                candidate = { acceptedPin ->
                    candidateCalls++
                    checked { assertEquals(pin, acceptedPin) }
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        checked {
                            assertTrue(comparison in setOf(RangeComparison.COMPARE, RangeComparison.HOST_FAILURE_FIRST,
                                RangeComparison.PARENT_CANCEL, RangeComparison.PUBLISHED_REPLY_LOST,
                                RangeComparison.PARENT_CANCEL_AFTER_FIRST_DATE_PUBLISH))
                            assertNull(request.suppliedPin)
                            assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS, profile.publicProfileId), request.captureContext)
                            assertEquals(requireNotNull(byDate[request.data.date]).data, request.data)
                            assertEquals(0, destination.totalSuccessfulWrites()); assertTrue(destination.events.isEmpty())
                            assertEquals(capturing, runBlocking { journal(store, operationId) })
                            assertNotNull(nativePlans[request.data.date]); assertNotNull(rustPlans[request.data.date])
                        }
                        val day = request.data.date
                        val acceptedFrames = mutableListOf<JsonObject>().also { checked { assertNull(frames.put(day, it)) } }
                        val candidate = NativeTypeScriptDailyShadowPlanner(
                            registryProvider = {
                                candidateRegistryReads++
                                actualCore.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                            },
                            hostFactory = {
                                val process = TypeScriptDailyShadowProcessHost(TypeScriptDailyShadowTestSupport.root())
                                checked { assertNull(hosts.put(day, process)) }
                                object : TypeScriptDailyShadowHostClient by process {
                                    override fun execute(controlJSON: String, chunkBase64: String): String {
                                        val ordinal = acceptedFrames.size
                                        save("candidate-$day-control-$ordinal.json", controlJSON.encodeToByteArray())
                                        save("candidate-$day-chunk-$ordinal.txt", chunkBase64.encodeToByteArray())
                                        val response = process.execute(controlJSON, chunkBase64)
                                        save("candidate-$day-response-$ordinal.json", response.encodeToByteArray())
                                        acceptedFrames += buildJsonObject {
                                            put("control_utf8", controlJSON); put("chunk_base64", chunkBase64); put("response_utf8", response)
                                        }
                                        if (day == dates.first() && Json.parseToJsonElement(controlJSON).jsonObject
                                                .getValue("op").jsonPrimitive.content == "beginInput") {
                                            if (comparison == RangeComparison.HOST_FAILURE_FIRST) {
                                                throw IllegalStateException("fixed synthetic first-day opened-host failure")
                                            }
                                            if (comparison == RangeComparison.PARENT_CANCEL) {
                                                openedHost.complete(Unit)
                                                java.util.concurrent.CountDownLatch(1).await()
                                            }
                                        }
                                        return response
                                    }
                                }
                            },
                        )
                        candidate.plan(request).also { plan ->
                            candidatePlans[day] = plan
                            save("candidate-plan-$day.json", singletonPlanJson(plan).toString().encodeToByteArray())
                        }
                    }
                }, evidence = TypeScriptDailyShadowEvidenceSink(scheduledEvidence::add),
            )
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request -> checked {
                    val donor = requireNotNull(byDate[request.data.date])
                    assertFalse(nativePlans.containsKey(request.data.date))
                    save("actual-capture-${request.data.date}.json", Json.encodeToString(HealthData.serializer(), request.data).encodeToByteArray())
                    assertEquals(donor.data, request.data); assertEquals(pin, request.suppliedPin)
                    nativePlanner.plan(request).also { plan ->
                        nativePlans[request.data.date] = plan
                        save("native-plan-${request.data.date}.json", singletonPlanJson(plan).toString().encodeToByteArray())
                    }
                } },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    try { rustPlanner.plan(request).also { result -> checked {
                        assertEquals(pin, result.pin); assertFalse(rustPlans.containsKey(request.data.date))
                        rustPlans[request.data.date] = result.plan
                        save("rust-plan-${request.data.date}.json", singletonPlanJson(result.plan).toString().encodeToByteArray())
                    } } } catch (error: Throwable) { failures += error; throw error }
                },
                idSource = DailyAggregateExportIdSource { checked { donors[idCalls++].ids } },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                typeScriptShadowObserver = ComparingTypeScriptDailyShadowObserver(
                    candidate = DailyAggregateTypeScriptCandidatePlanner { candidateCalls++; error("Pinned range has no ordinary TS authority") },
                    evidenceSink = TypeScriptDailyShadowEvidenceSink(ordinaryEvidence::add)),
                scheduledFolderTypeScriptShadowObserver = scheduledObserver,
            )
            val selected = linkedMapOf<java.time.LocalDate, LocalDailyAggregatePlanningResult>()
            val owningPlanner = LocalDailyAggregateExportPlanner { captured, options ->
                planner.plan(captured, options).also { result -> checked {
                    selected[captured.date] = result
                    assertTrue(result is LocalDailyAggregatePlanningResult.Planned)
                    assertSame(nativePlans[captured.date], (result as LocalDailyAggregatePlanningResult.Planned).plan)
                } }
            }
            val history = mutableListOf<ExportHistoryEntry>()
            val historyRepository = mockk<ExportHistoryRepository>()
            coEvery { historyRepository.insertEntry(capture(history)) } returns Unit
            val scheduler = mockk<ScheduledProfileScheduler>(relaxed = true)
            fun repository(journalStore: ScheduledFolderExportJournalStore, daily: LocalDailyAggregateExportPlanner) =
                ExportRepositoryImpl(destination.manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
                    ObsidianBasesExporter(), settings, journalStore, dailyAggregatePlanner = daily)
            fun worker(
                profileStore: ExportProfileRepository,
                entryStore: ScheduledProfileEntryStore,
                source: HealthRepository,
                output: ExportRepositoryImpl,
                attempt: Int,
            ): ScheduledProfileExportWorker {
                val workerFactory = object : WorkerFactory() {
                    override fun createWorker(
                        appContext: Context,
                        workerClassName: String,
                        workerParameters: WorkerParameters,
                    ) = ScheduledProfileExportWorker(
                        appContext, workerParameters, settings, source, output, historyRepository,
                        apiExports = AppModule.provideScheduledProfileApiExports(mockk()),
                        agentDataExports = AppModule.provideScheduledProfileAgentDataExports(mockk()),
                        rawSnapshotExportRunner = mockk(),
                        profileRepository = profileStore,
                        entryStore = entryStore,
                        snapshotFactory = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settings),
                        folderAdoption = ProfileFolderAdoptionScope(settings, profileStore),
                        profileReconciliation = AppModule.provideScheduledProfileReconciliation(Lazy { scheduler }),
                        driveExports = AppModule.provideScheduledProfileDriveExports(appContext, mockk()),
                        entitlementRepository = FakeBillingRepository(initialUnlocked = true),
                        distributionPolicy = DistributionPolicy.play(),
                        notifications = AppModule.provideScheduledProfileWorkerNotifications(),
                        receiverCoverage = AppModule.provideScheduledProfileReceiverCoverage(appContext, mockk(), mockk()),
                    )
                }
                return TestListenableWorkerBuilder<ScheduledProfileExportWorker>(context)
                    .setWorkerFactory(workerFactory)
                    .setForegroundUpdater { _, _, _ -> Futures.immediateFuture(null) }
                    .setRunAttemptCount(attempt)
                    .setInputData(workDataOf(ScheduledProfileExportWorker.INPUT_PROFILE_ID to saved.id))
                    .build()
            }
            fun saveCandidateTraces() {
                for ((date, host) in hosts) {
                    save("candidate-$date-trace.json", buildJsonObject {
                        put("owner_date", date.toString()); put("frames", JsonArray(frames.getValue(date)))
                        put("candidate_plan", candidatePlans[date]?.let(::singletonPlanJson) ?: kotlinx.serialization.json.JsonNull)
                        put("native_plan", singletonPlanJson(checkNotNull(nativePlans[date])))
                        put("uploads", JsonArray(host.uploads.mapIndexed { index, (kind, bytes) -> buildJsonObject {
                            put("ordinal", index); put("kind", kind); put("utf8", TypeScriptDailyShadowTestSupport.strictUtf8(bytes))
                        } }))
                        put("semantic_reads", JsonArray(host.semanticReads.map { (offset, bytes) -> buildJsonObject {
                            put("offset", offset); put("chunk_base64", Base64.getEncoder().encodeToString(bytes))
                        } }))
                        put("close_calls", host.closeCalls); put("cancel_calls", host.cancelCalls)
                    }.toString().encodeToByteArray())
                }
            }
            suspend fun record(
                name: String,
                result: ListenableWorker.Result?,
                journalStore: ScheduledFolderExportJournalStore,
                entryStore: ScheduledProfileEntryStore,
            ) {
                val loaded = journalStore.load(operationId)
                val recordedEntry = checkNotNull(entryStore.entry(saved.id))
                save("$name.json", buildJsonObject {
                    put("operation_id", operationId); put("settings_snapshot_utf8", snapshotJson)
                    put("worker_result", result?.toString()); put("range_calls", rangeCalls)
                    put("history", JsonArray(history.map { item -> buildJsonObject {
                        put("reconciliation_key", item.reconciliationKey)
                        put("success_count", item.successCount); put("file_count", item.fileCount)
                        put("date_range_start", item.dateRangeStart.toString()); put("failure_reason", item.failureReason?.name)
                    } }))
                    put("live_folder", folder); put("sdk_dates", JsonArray(sdkDates.map { JsonPrimitive(it.toString()) }))
                    put("native_id_calls", idCalls); put("candidate_calls", candidateCalls)
                    put("candidate_registry_reads", candidateRegistryReads); put("candidate_hosts", hosts.size)
                    put("candidate_plans", JsonArray(candidatePlans.values.map(::singletonPlanJson)))
                    put("candidate_evidence_count", scheduledEvidence.size)
                    put("candidate_frames", JsonArray(frames.map { (date, values) -> buildJsonObject {
                        put("owner_date", date.toString()); put("frames", JsonArray(values))
                    } }))
                    put("native_plans", JsonArray(nativePlans.values.map(::singletonPlanJson)))
                    put("rust_plans", JsonArray(rustPlans.values.map(::singletonPlanJson)))
                    put("native_failure_classes", JsonArray(failures.map { JsonPrimitive(it.javaClass.name) }))
                    put("destination_events", JsonArray(destination.events.map(::JsonPrimitive)))
                    put("journal_utf8", if (loaded is ScheduledFolderJournalLoad.Found)
                        json.encodeToString(ScheduledFolderExportJournal.serializer(), loaded.journal) else null)
                    put("entry_utf8", json.encodeToString(ScheduledProfileEntry.serializer(), recordedEntry))
                    put("documents", JsonArray(expected.map { (path, _) -> buildJsonObject {
                        put("relative_path", path)
                        put("content_base64", destination.content(path)?.let { Base64.getEncoder().encodeToString(it) })
                        put("successful_writes", destination.successfulWriteCount(path))
                    } }))
                }.toString().encodeToByteArray())
            }
            var readyBeforeFirstBind = false
            var readyBeforeFirstInspection: ScheduledFolderExportJournal? = null
            if (threeDays) destination.onInspect = { selectedFolder, path ->
                checked {
                    assertEquals(PROFILE_FOLDER, selectedFolder)
                    assertEquals(expected.first().first, path)
                    val ready = runBlocking { journal(store, operationId) }
                    val rows = ready.days.flatMap { it.artifacts }
                    assertEquals(List(expected.size) { ScheduledFolderArtifactState.PREPARED }, rows.map { it.state })
                    assertTrue(rows.all { it.documentId == null })
                    assertTrue(destination.events.isEmpty())
                    save("ready-before-first-inspection.json",
                        json.encodeToString(ScheduledFolderExportJournal.serializer(), ready).encodeToByteArray())
                    readyBeforeFirstInspection = ready
                    destination.onInspect = null
                }
            }
            destination.onBind = {
                checked {
                    val beforeBind = runBlocking { journal(store, operationId) }
                    save("ready-before-first-bind.json", json.encodeToString(ScheduledFolderExportJournal.serializer(), beforeBind).encodeToByteArray())
                    assertEquals(ScheduledFolderJournalPhase.READY, beforeBind.phase)
                    assertEquals(dates.map { it.toString() }, beforeBind.ownerDates)
                    assertEquals(dates.map { it.toString() }, beforeBind.days.map { it.ownerDate })
                    assertEquals(scheduledFolderImmutablePlanSha256(beforeBind), beforeBind.planSha256)
                    assertEquals(dates.size, nativePlans.size); assertEquals(dates.size, rustPlans.size)
                    if (threeDays) {
                        assertEquals(if (comparison == RangeComparison.COMPARE) dates else emptyList<java.time.LocalDate>(),
                            candidatePlans.keys.toList())
                        val beforeInspection = checkNotNull(readyBeforeFirstInspection)
                        val firstDay = beforeInspection.days.first()
                        val firstArtifact = firstDay.artifacts.first().copy(state = ScheduledFolderArtifactState.BINDING)
                        val bindingDay = firstDay.copy(artifacts = listOf(firstArtifact) + firstDay.artifacts.drop(1))
                        assertEquals(beforeInspection.copy(days = listOf(bindingDay) + beforeInspection.days.drop(1)),
                            beforeBind)
                        assertTrue(destination.events.isEmpty())
                        assertEquals(0, destination.totalSuccessfulWrites())
                    }
                    readyBeforeFirstBind = true
                }
            }
            if (comparison == RangeComparison.EXISTING_CAPTURE) {
                val accepted = requireNotNull(snapshotFactory.restoreForRun(saved, liveSettings, lookbackDays = dates.size))
                val prior = repository(ScheduledFolderExportJournalStore(directory),
                    LocalDailyAggregateExportPlanner { _, _ -> error("Initial CAPTURING owner must not plan") })
                val started = ProfileFolderAdoptionScope(settings, profiles).withProfileFolder(saved) {
                    prior.beginDurableScheduledFolderOperation(operationId, dates, accepted, snapshotJson, false)
                }
                assertEquals(DurableScheduledFolderOperationStart.New, started)
                save("existing-capturing.json", json.encodeToString(ScheduledFolderExportJournal.serializer(), journal(store, operationId)).encodeToByteArray())
            }
            if (comparison == RangeComparison.PARENT_CANCEL) {
                kotlinx.coroutines.coroutineScope {
                    val job = async(Dispatchers.Default) {
                        worker(profiles, entries, health, repository(store, owningPlanner), 0).doWork()
                    }
                    try {
                        kotlinx.coroutines.withTimeout(20_000) { openedHost.await() }
                        job.cancel()
                        try { job.await(); fail("Actual parent cancellation must propagate") }
                        catch (_: kotlinx.coroutines.CancellationException) { }
                        assertTrue(job.isCancelled); assertTrue(job.isCompleted)
                    } finally { job.cancelAndJoin() }
                }
                // Actual stage/observer cancellation bypasses the normal finalizeResult path.
                // This is a characterization of retained CAPTURING, not API frontier-0 or READY replay.
                val after = store.load(operationId)
                save("parent-cancel-observation.json", buildJsonObject {
                    put("candidate_calls", candidateCalls); put("registry_reads", candidateRegistryReads)
                    put("host_count", hosts.size); put("sdk_calls", sdkDates.size)
                    put("load_class", after.javaClass.name)
                    put("journal_utf8", if (after is ScheduledFolderJournalLoad.Found)
                        json.encodeToString(ScheduledFolderExportJournal.serializer(), after.journal) else null)
                    put("destination_events", JsonArray(destination.events.map(::JsonPrimitive)))
                    put("host_close_calls", hosts.values.sumOf { it.closeCalls })
                    put("host_cancel_calls", hosts.values.sumOf { it.cancelCalls })
                }.toString().encodeToByteArray())
                failures.firstOrNull()?.let { throw it }
                assertEquals(0, destination.totalSuccessfulWrites()); assertTrue(destination.events.isEmpty())
                assertEquals(1, candidateCalls); assertEquals(1, candidateRegistryReads)
                val host = hosts.values.single()
                assertEquals(1, host.closeCalls); assertEquals(1, host.cancelCalls); assertFalse(host.isProcessAlive)
                assertTrue(candidatePlans.isEmpty()); assertTrue(scheduledEvidence.isEmpty())
                assertTrue(after is ScheduledFolderJournalLoad.Found)
                assertEquals(capturing, (after as ScheduledFolderJournalLoad.Found).journal)
                assertEquals(ScheduledFolderJournalPhase.CAPTURING, after.journal.phase)
                return
            }
            val firstDateCsv = "health/${dates.first()}.csv"
            var publishedThenCancelledId: String? = null
            var journalAtPublication: ScheduledFolderExportJournal? = null
            val first = if (cancelsAfterPublication) {
                kotlinx.coroutines.coroutineScope {
                    var workerReturned = false
                    val job = async(Dispatchers.Default, start = CoroutineStart.LAZY) {
                        worker(profiles, entries, health, repository(store, owningPlanner), 0).doWork()
                            .also { workerReturned = true }
                    }
                    destination.afterRename = { path, id ->
                        if (path == firstDateCsv) checked {
                            assertNull(publishedThenCancelledId)
                            publishedThenCancelledId = id
                            val current = runBlocking { journal(store, operationId) }
                            journalAtPublication = current
                            val csv = current.days.first().artifacts.last()
                            assertEquals(firstDateCsv, csv.relativePath)
                            assertEquals(id, csv.documentId)
                            assertEquals(id, destination.documentId(firstDateCsv))
                            assertArrayEquals(Base64.getDecoder().decode(csv.contentBase64), destination.content(firstDateCsv))
                            assertEquals(4, destination.totalSuccessfulWrites())
                            val disk = directory.resolve(sha256Hex(operationId.encodeToByteArray()) + ".json")
                            val midPublicationBytes = disk.readBytes()
                            assertArrayEquals(json.encodeToString(ScheduledFolderExportJournal.serializer(), current)
                                .encodeToByteArray(), midPublicationBytes)
                            save("journal-at-publication.json", midPublicationBytes)
                            job.cancel()
                        }
                    }
                    try {
                        kotlinx.coroutines.withTimeout(60_000) { job.await() }
                    } catch (error: kotlinx.coroutines.CancellationException) {
                        if (error is kotlinx.coroutines.TimeoutCancellationException || !job.isCancelled) throw error
                        null
                    } finally {
                        job.cancelAndJoin()
                        destination.afterRename = null
                        assertFalse("The parent-cancelled Worker returned a result", workerReturned)
                    }
                }
            } else worker(profiles, entries, health, repository(store, owningPlanner), 0).doWork()
            saveCandidateTraces()
            record("first-worker", first, store, entries) // Preserve actual frontier before assertions or callback failures escape isolation.
            failures.firstOrNull()?.let { throw it }
            if (cancelsAfterPublication) {
                assertNull("The cancelled Worker must propagate cancellation before returning a result", first)
                assertNotNull("The cancellation must have followed the first date's final publication", publishedThenCancelledId)
            } else {
                assertEquals(if (threeDays) ListenableWorker.Result.success() else ListenableWorker.Result.retry(), first)
            }
            assertEquals(LIVE_FOLDER, folder)
            assertEquals(dates, sdkDates); assertEquals(1, rangeCalls); assertTrue(readyBeforeFirstBind)
            assertEquals(dates.size, idCalls); assertEquals(dates, nativePlans.keys.toList()); assertEquals(dates, rustPlans.keys.toList())
            assertEquals(dates.size, selected.size)
            assertEquals(dates.size, semanticConfigurations.size)
            assertEquals(dates.size, renderInputs.size)
            assertEquals(dates.size, semanticBatches.size)
            for (donor in donors) {
                TypeScriptDailyShadowTestSupport.assertPlan(donor.plan, checkNotNull(nativePlans[donor.data.date]),
                    artifactCount = artifactsPerDay)
                TypeScriptDailyShadowTestSupport.assertPlan(donor.plan, checkNotNull(rustPlans[donor.data.date]),
                    artifactCount = artifactsPerDay)
            }
            assertEquals(dates.size, diagnostics.size)
            assertTrue(diagnostics.all { it is ShadowComparisonDiagnostic && it.comparison.matches })
            assertEquals(dates.size, ordinaryEvidence.size)
            assertTrue(ordinaryEvidence.all { it is TypeScriptDailyShadowEvidence.Skipped })
            val expectedCandidates = if (comparison in setOf(RangeComparison.COMPARE, RangeComparison.HOST_FAILURE_FIRST,
                    RangeComparison.PUBLISHED_REPLY_LOST, RangeComparison.PARENT_CANCEL_AFTER_FIRST_DATE_PUBLISH)) dates.size else 0
            assertEquals(expectedCandidates, candidateCalls); assertEquals(expectedCandidates, candidateRegistryReads)
            assertEquals(expectedCandidates, hosts.size); assertEquals(expectedCandidates, scheduledEvidence.size)
            if (expectedCandidates > 0) {
                for ((date, host) in hosts) {
                    assertEquals(1, host.closeCalls); assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                    if (comparison == RangeComparison.HOST_FAILURE_FIRST && date == dates.first()) {
                        assertEquals(1, host.cancelCalls); assertFalse(candidatePlans.containsKey(date))
                        assertEquals(2, frames.getValue(date).size)
                        assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE,
                            (scheduledEvidence.first() as TypeScriptDailyShadowEvidence.Failed).reason)
                    } else {
                        assertEquals(0, host.cancelCalls)
                        TypeScriptDailyShadowTestSupport.assertPlan(requireNotNull(byDate[date]).plan,
                            checkNotNull(candidatePlans[date]), artifactCount = artifactsPerDay)
                        val index = dates.indexOf(date)
                        val input = renderInputs[index]
                        val uploadBytes = listOf(semanticConfigurations[index], semanticBatches[index], input.configurationBytes()) + input.renderBatches()
                        assertEquals(listOf("semantic_configuration", "semantic_batch", "render_configuration", "render_batch"), host.uploads.map { it.first })
                        assertEquals(uploadBytes.size, host.uploads.size)
                        uploadBytes.zip(host.uploads).forEach { (bytes, upload) -> assertArrayEquals(bytes, upload.second) }
                        val semanticRead = ByteArrayOutputStream()
                        host.semanticReads.forEach { (offset, bytes) -> assertEquals(semanticRead.size(), offset); semanticRead.write(bytes) }
                        assertArrayEquals(input.semanticResultBytes(), semanticRead.toByteArray())
                        val dailyEvidence = scheduledEvidence[index] as TypeScriptDailyShadowEvidence.Compared
                        assertTrue(dailyEvidence.comparison.matches)
                        assertEquals(17 + 2 * artifactsPerDay, frames.getValue(date).size)
                    }
                }
            }

            val partial = journal(store, operationId)
            fun assertRangeJournal(value: ScheduledFolderExportJournal, states: List<ScheduledFolderArtifactState>) {
                assertEquals(ScheduledFolderJournalPhase.READY, value.phase)
                assertEquals(capturing, value.copy(phase = ScheduledFolderJournalPhase.CAPTURING, days = emptyList(), planSha256 = null))
                assertEquals(dates.map { it.toString() }, value.ownerDates)
                assertEquals(scheduledFolderImmutablePlanSha256(value), value.planSha256)
                assertTrue(value.captureFailures.isEmpty())
                assertEquals(dates.map { it.toString() }, value.days.map { it.ownerDate })
                val artifacts = value.days.flatMap { it.artifacts }
                assertEquals(states, artifacts.map { it.state })
                val items = nativePlans.values.flatMap { it.items }
                assertEquals(expected.size, artifacts.size)
                items.zip(artifacts).forEach { (item, savedArtifact) ->
                    assertEquals(item.artifactId, savedArtifact.artifactId)
                    assertEquals(item.relativePath, savedArtifact.relativePath)
                    assertEquals(item.mediaType, savedArtifact.mediaType)
                    assertEquals(item.writeMode.name, savedArtifact.writeMode)
                    assertEquals(item.byteCount, savedArtifact.byteCount.toULong())
                    assertEquals(item.sha256, savedArtifact.sha256)
                    assertArrayEquals(item.content, Base64.getDecoder().decode(savedArtifact.contentBase64))
                }
            }
            if (threeDays) {
                assertRangeJournal(partial, List(6) { ScheduledFolderArtifactState.ACKNOWLEDGED })
                val artifacts = partial.days.flatMap { it.artifacts }
                val ids = (1..6).map { "document-$it" }
                assertEquals(ids, artifacts.map { it.documentId })
                var totalBytes = 0
                for ((artifact, expectedFile) in artifacts.zip(expected)) {
                    val (path, bytes) = expectedFile
                    assertEquals(path, artifact.relativePath)
                    assertEquals(artifact.documentId, destination.documentId(path))
                    assertArrayEquals(bytes, destination.content(path))
                    assertEquals(1, destination.successfulWriteCount(path))
                    assertNull(destination.documentId(artifact.stagingRelativePath))
                    totalBytes += bytes.size
                }
                assertEquals(if (mixedBodyFormats == null) 708 else expected.sumOf { it.second.size }, totalBytes)
                assertEquals(6, destination.totalSuccessfulWrites())
                assertEquals(0, destination.lostRenameReplies)
                assertEquals(artifacts.flatMap { row ->
                    listOf("bind:${row.stagingRelativePath}", "write:${row.stagingRelativePath}",
                        "rename:${row.stagingRelativePath}->${row.relativePath}")
                }, destination.events)
                assertEquals(entry.copy(lastSuccessEpochMillis = fire), entries.entry(saved.id))
                assertEquals(saved, profiles.profileById(saved.id))
                val completed = history.single()
                assertEquals("profile-$operationId", completed.reconciliationKey)
                assertEquals(dates.first(), completed.dateRangeStart)
                assertEquals(dates.last(), completed.dateRangeEnd)
                assertEquals(3, completed.successCount)
                assertEquals(6, completed.fileCount)
                assertNull(completed.failureReason)
                coVerify(exactly = 3) { client.aggregate(any()) }
                coVerify(exactly = 1) { permissions.getGrantedPermissions() }
                coVerify(exactly = 1) { scheduler.reconcile() }
                val disk = requireNotNull(directory.listFiles { file -> file.extension == "json" }).single()
                val raw = disk.readBytes()
                assertArrayEquals(json.encodeToString(ScheduledFolderExportJournal.serializer(), partial).encodeToByteArray(), raw)
                save("committed-on-disk.json", raw)
                save("passed.json", buildJsonObject {
                    put("operation_id", operationId)
                    put("owner_dates", JsonArray(dates.map { JsonPrimitive(it.toString()) }))
                    put("candidate_calls", candidateCalls)
                    put("sdk_calls", sdkDates.size)
                    put("immutable_plan_sha256", partial.planSha256)
                    put("total_bytes", totalBytes)
                }.toString().encodeToByteArray())
                return
            }
            if (cancelsAfterPublication) {
                val publicationStates = List(3) { ScheduledFolderArtifactState.ACKNOWLEDGED } +
                    ScheduledFolderArtifactState.STAGING_WRITTEN + List(4) { ScheduledFolderArtifactState.PREPARED }
                val acknowledged = List(8) { ScheduledFolderArtifactState.ACKNOWLEDGED }
                val publication = requireNotNull(journalAtPublication)
                assertRangeJournal(publication, publicationStates)
                // READY commit has a deliberate NonCancellable boundary. Only Worker bookkeeping stops.
                assertRangeJournal(partial, acknowledged)
                assertEquals(publication.planSha256, partial.planSha256)
                assertEquals(0, destination.lostRenameReplies)
                assertTrue(history.isEmpty())
                coVerify(exactly = 0) { scheduler.reconcile() }
                val sourceDisk = directory.resolve(sha256Hex(operationId.encodeToByteArray()) + ".json")
                val cancelledJournalBytes = sourceDisk.readBytes()
                save("cancelled-journal-on-disk.json", cancelledJournalBytes)
                assertArrayEquals(json.encodeToString(ScheduledFolderExportJournal.serializer(), partial)
                    .encodeToByteArray(), cancelledJournalBytes)
                assertEquals(listOf(sourceDisk), requireNotNull(directory.listFiles { it.extension == "json" }).toList())
                val cancelledEntry = requireNotNull(entries.entry(saved.id))
                save("cancelled-entry.json", json.encodeToString(ScheduledProfileEntry.serializer(), cancelledEntry)
                    .encodeToByteArray())
                assertEquals(entry, cancelledEntry)
                assertEquals(saved, profiles.profileById(saved.id))
                assertArrayEquals(requireNotNull(admittedEntryBytes), preferenceFile.readBytes())
                val rows = partial.days.flatMap { it.artifacts }
                val publicationRows = publication.days.flatMap { it.artifacts }
                assertEquals(firstDateCsv, publicationRows[3].relativePath)
                assertEquals(publishedThenCancelledId, publicationRows[3].documentId)
                assertEquals(rows.take(3), publicationRows.take(3))
                assertEquals(rows[3], publicationRows[3].copy(state = ScheduledFolderArtifactState.ACKNOWLEDGED))
                rows.drop(4).zip(publicationRows.drop(4)).forEach { (done, before) ->
                    assertNull(before.documentId)
                    assertEquals(done, before.copy(state = ScheduledFolderArtifactState.ACKNOWLEDGED, documentId = done.documentId))
                }
                assertEquals(8, destination.totalSuccessfulWrites())
                val oldDocumentIds = rows.map { row ->
                    assertNull(destination.documentId(row.stagingRelativePath))
                    assertNull(destination.content(row.stagingRelativePath))
                    assertArrayEquals(Base64.getDecoder().decode(row.contentBase64), destination.content(row.relativePath))
                    assertEquals(1, destination.successfulWriteCount(row.relativePath))
                    requireNotNull(destination.documentId(row.relativePath)).also { assertEquals(row.documentId, it) }
                }
                assertEquals(8, oldDocumentIds.distinct().size)
                val initialEvents = rows.flatMap { row ->
                    listOf("bind:${row.stagingRelativePath}", "write:${row.stagingRelativePath}",
                        "rename:${row.stagingRelativePath}->${row.relativePath}")
                }
                assertEquals(initialEvents, destination.events)

                scope.coroutineContext.job.cancelAndJoin()
                scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
                val reopened = openPreferences()
                val reopenedProfiles = ExportProfileRepository(reopened, context)
                val reopenedEntries = ScheduledProfileEntryStore(reopened, context)
                val reopenedStore = ScheduledFolderExportJournalStore(directory)
                assertEquals(saved, reopenedProfiles.profileById(saved.id))
                assertEquals(entry, reopenedEntries.entry(saved.id))
                assertArrayEquals(cancelledJournalBytes, sourceDisk.readBytes())
                assertEquals(partial, journal(reopenedStore, operationId))
                val dueAgain = requireNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(entry, System.currentTimeMillis()))
                assertEquals(fire, dueAgain.fireAtMillis)
                assertEquals(dates, dueAgain.exportDates)
                assertNull(dueAgain.pendingExport)
                val permissionOnly = mockk<HealthRepository>()
                // Without a pending entry, the ordinary permission check still precedes READY reopening.
                coEvery { permissionOnly.hasBackgroundReadPermission() } returns true
                val reads = mutableListOf<String>()
                destination.onInspect = { selectedFolder, path ->
                    assertEquals(PROFILE_FOLDER, selectedFolder)
                    reads += path
                }
                val noRender = LocalDailyAggregateExportPlanner { _, _ -> error("Cancelled READY range must not render") }
                val second = worker(reopenedProfiles, reopenedEntries, permissionOnly, repository(reopenedStore, noRender), 1)
                    .doWork()
                destination.onInspect = null
                record("reopened-worker", second, reopenedStore, reopenedEntries)
                assertEquals(ListenableWorker.Result.success(), second)
                assertEquals(LIVE_FOLDER, folder)
                val finished = journal(reopenedStore, operationId)
                assertEquals(partial, finished)
                assertArrayEquals(cancelledJournalBytes, sourceDisk.readBytes())
                assertEquals(listOf(sourceDisk), requireNotNull(directory.listFiles { it.extension == "json" }).toList())
                assertEquals(oldDocumentIds, rows.map { destination.documentId(it.relativePath) })
                assertEquals(8, destination.totalSuccessfulWrites())
                assertEquals(0, destination.lostRenameReplies)
                assertEquals(initialEvents, destination.events)
                assertEquals(rows.map { it.relativePath }, reads)
                rows.zip(expected).forEach { (row, file) ->
                    assertEquals(file.first, row.relativePath)
                    assertEquals(row.documentId, destination.documentId(file.first))
                    assertArrayEquals(file.second, destination.content(file.first))
                    assertEquals(1, destination.successfulWriteCount(file.first))
                    assertNull(destination.documentId(row.stagingRelativePath))
                }
                assertEquals(entry.copy(lastSuccessEpochMillis = fire), reopenedEntries.entry(saved.id))
                assertEquals("profile-$operationId", history.single().reconciliationKey)
                assertEquals(dates.first(), history.single().dateRangeStart)
                assertEquals(dates.last(), history.single().dateRangeEnd)
                assertEquals(2, history.single().successCount)
                assertEquals(8, history.single().fileCount)
                assertNull(history.single().failureReason)
                assertEquals(dates, sdkDates)
                assertEquals(1, rangeCalls)
                assertEquals(2, idCalls)
                assertEquals(2, nativePlans.size)
                assertEquals(2, rustPlans.size)
                assertEquals(2, candidateCalls)
                assertEquals(2, candidateRegistryReads)
                assertEquals(2, hosts.size)
                assertEquals(2, scheduledEvidence.size)
                coVerify(exactly = 2) { client.aggregate(any()) }
                coVerify(exactly = 1) { permissions.getGrantedPermissions() }
                coVerify(exactly = 1) { permissionOnly.hasBackgroundReadPermission() }
                coVerify(exactly = 0) { permissionOnly.isBeforeFirstUnlock() }
                coVerify(exactly = 0) { permissionOnly.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
                coVerify(exactly = 1) { scheduler.reconcile() }
                save("committed-on-disk.json", sourceDisk.readBytes())
                save("passed.json", buildJsonObject {
                    put("status", "parent_cancel_after_first_date_publication_drains_ready_then_reads_without_mutation")
                    put("operation_id", operationId)
                    put("immutable_plan_sha256", finished.planSha256)
                    put("completed_before_retry_document_ids", JsonArray(oldDocumentIds.map(::JsonPrimitive)))
                    put("resume_inspections", JsonArray(reads.map(::JsonPrimitive)))
                    put("resume_mutations", JsonArray(destination.events.drop(initialEvents.size).map(::JsonPrimitive)))
                    put("candidate_calls", candidateCalls)
                    put("sdk_calls", sdkDates.size)
                    put("native_background_permission_checks_on_resume", 1)
                }.toString().encodeToByteArray())
                return
            }
            val finalOutstandingState = if (losesPublishedReply) ScheduledFolderArtifactState.STAGING_WRITTEN
                else ScheduledFolderArtifactState.STAGING_BOUND
            assertRangeJournal(partial, List(expected.size - 1) { ScheduledFolderArtifactState.ACKNOWLEDGED } + finalOutstandingState)
            val publishedPaths = if (losesPublishedReply) expected else expected.dropLast(1)
            publishedPaths.forEach { (path, bytes) ->
                assertArrayEquals(bytes, destination.content(path)); assertEquals(1, destination.successfulWriteCount(path))
            }
            assertEquals(publishedPaths.size, destination.totalSuccessfulWrites())
            var publishedDocumentIds: List<String>? = null
            if (losesPublishedReply) {
                val last = partial.days.last().artifacts.last()
                assertEquals(csvPath, last.relativePath)
                assertEquals(1, destination.lostRenameReplies)
                assertNull(destination.content(last.stagingRelativePath))
                assertNull(destination.documentId(last.stagingRelativePath))
                assertEquals("rename:${last.stagingRelativePath}->$csvPath", destination.events.last())
                publishedDocumentIds = expected.map { (path, _) -> requireNotNull(destination.documentId(path)) }
                assertEquals(8, publishedDocumentIds.distinct().size)
                assertEquals(partial.days.flatMap { it.artifacts }.map { it.documentId }, publishedDocumentIds)
            } else {
                assertNull(destination.content(csvPath))
            }
            val pendingEntry = checkNotNull(entries.entry(saved.id))
            val residual = pendingEntry.pendingExports.single()
            assertEquals(fire, pendingEntry.lastSuccessEpochMillis)
            assertEquals(listOf(dates.last()), residual.ownerDates)
            assertEquals(operationId, residual.durableOperationId)
            assertEquals(snapshotJson, residual.settingsSnapshotJson); assertEquals(PROFILE_FOLDER, residual.folderUri)
            assertEquals(1, history.single().successCount)
            assertEquals(ExportFailureReason.FILE_WRITE_ERROR, history.single().failureReason)
            save("partial-journal.json", json.encodeToString(ScheduledFolderExportJournal.serializer(), partial).encodeToByteArray())
            save("pending-entry.json", json.encodeToString(ScheduledProfileEntry.serializer(), pendingEntry).encodeToByteArray())
            // Persist a different live profile, then cold-reopen the SAME accepted native state.
            liveSettings = sourceSettings.copy(exportFormats = setOf(ExportFormat.MARKDOWN), includeMetadata = false)
            val editedSnapshot = snapshotFactory.captureFromCurrent(liveSettings, ExportTarget.DEVICE_FOLDER)
            assertNotEquals(snapshotJson, editedSnapshot)
            assertTrue(profiles.updateProfile(saved.id, settingsSnapshotJson = editedSnapshot))
            save("edited-live-snapshot.json", editedSnapshot.encodeToByteArray())
            attribution = SleepDayAttribution.MORNING_ENDS
            TimeZone.setDefault(TimeZone.getTimeZone("Pacific/Chatham"))
            scope.coroutineContext.job.cancelAndJoin()
            scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val reopened = openPreferences()
            val reopenedProfiles = ExportProfileRepository(reopened, context)
            val reopenedEntries = ScheduledProfileEntryStore(reopened, context)
            assertEquals(editedSnapshot, reopenedProfiles.profileById(saved.id)?.settingsSnapshotJson)
            assertEquals(pendingEntry, reopenedEntries.entry(saved.id))
            val reopenedStore = ScheduledFolderExportJournalStore(directory)
            assertEquals(partial, journal(reopenedStore, operationId))
            val noRender = LocalDailyAggregateExportPlanner { _, _ -> error("READY retry must not render") }
            val noHealth = mockk<HealthRepository>()
            val eventsBeforeRetry = destination.events.size
            val retryInspections = mutableListOf<String>()
            if (losesPublishedReply) destination.onInspect = { folderUri, path ->
                assertEquals(PROFILE_FOLDER, folderUri)
                retryInspections += path
            }
            val second = worker(reopenedProfiles, reopenedEntries, noHealth, repository(reopenedStore, noRender), 1).doWork()
            // Read the reopened entry directly; the original DataStore has been explicitly closed.
            val completed = journal(reopenedStore, operationId)
            if (losesPublishedReply) {
                val completionDocumentIds = expected.map { (path, _) -> destination.documentId(path) }
                save("published-reply-recovery.json", buildJsonObject {
                    put("lost_replies", destination.lostRenameReplies)
                    put("writes_before_retry", publishedPaths.size)
                    put("writes_after_retry", destination.totalSuccessfulWrites())
                    put("read_paths", JsonArray(retryInspections.map(::JsonPrimitive)))
                    put("mutation_events", JsonArray(destination.events.drop(eventsBeforeRetry).map(::JsonPrimitive)))
                    put("before_ids", JsonArray(checkNotNull(publishedDocumentIds).map(::JsonPrimitive)))
                    put("after_ids", JsonArray(completionDocumentIds.map(::JsonPrimitive)))
                }.toString().encodeToByteArray())
                // Native recovery verifies all ACKed documents and reads the final CSV again
                // when transitioning from its persisted staging identity to ACK.
                assertEquals(expected.map { it.first } + csvPath, retryInspections)
                assertEquals(eventsBeforeRetry, destination.events.size)
                assertEquals(1, destination.lostRenameReplies)
                assertEquals(publishedDocumentIds, completionDocumentIds)
                assertEquals(8, destination.totalSuccessfulWrites())
                val last = partial.days.last().artifacts.last()
                assertNull(destination.documentId(last.stagingRelativePath))
            }
            save("completed-journal.json", json.encodeToString(ScheduledFolderExportJournal.serializer(), completed).encodeToByteArray())
            save("reopened-entry.json", json.encodeToString(ScheduledProfileEntry.serializer(), checkNotNull(reopenedEntries.entry(saved.id))).encodeToByteArray())
            save("retry-witness.json", buildJsonObject {
                put("operation_id", operationId); put("sdk_calls", sdkDates.size); put("native_id_calls", idCalls)
                put("candidate_calls", candidateCalls); put("live_folder", folder)
                put("retry_events", JsonArray(destination.events.drop(eventsBeforeRetry).map(::JsonPrimitive)))
                put("history", JsonArray(history.map { item -> buildJsonObject {
                    put("reconciliation_key", item.reconciliationKey)
                    put("success_count", item.successCount); put("file_count", item.fileCount)
                    put("date_range_start", item.dateRangeStart.toString())
                    put("failure_reason", item.failureReason?.name)
                } }))
                put("documents", JsonArray(expected.map { (path, _) -> buildJsonObject {
                    put("relative_path", path); put("successful_writes", destination.successfulWriteCount(path))
                    put("content_base64", destination.content(path)?.let { Base64.getEncoder().encodeToString(it) })
                } }))
            }.toString().encodeToByteArray())
            assertEquals(ListenableWorker.Result.success(), second)
            assertEquals(LIVE_FOLDER, folder)
            assertRangeJournal(completed, List(expected.size) { ScheduledFolderArtifactState.ACKNOWLEDGED })
            assertEquals(partial.planSha256, completed.planSha256)
            val beforeArtifacts = partial.days.flatMap { it.artifacts }
            val afterArtifacts = completed.days.flatMap { it.artifacts }
            assertEquals(beforeArtifacts.dropLast(1), afterArtifacts.dropLast(1))
            assertEquals(beforeArtifacts.last().documentId, afterArtifacts.last().documentId)
            assertEquals(ExportEnginePinCodec.encodeCanonical(pin), completed.enginePinJson)
            assertEquals(expected.size, destination.totalSuccessfulWrites())
            expected.forEach { (path, bytes) ->
                assertArrayEquals(bytes, destination.content(path)); assertEquals(1, destination.successfulWriteCount(path))
            }
            assertEquals(entry.copy(lastSuccessEpochMillis = fire), reopenedEntries.entry(saved.id))
            assertEquals(listOf("profile-$operationId", "profile-$operationId"), history.map { it.reconciliationKey })
            assertEquals(listOf(1, 1), history.map { it.successCount })
            assertEquals(listOf(dates.first(), dates.last()), history.map { it.dateRangeStart })
            assertEquals(artifactsPerDay, history.last().fileCount); assertNull(history.last().failureReason)
            assertEquals(dates, sdkDates); assertEquals(2, idCalls); assertEquals(1, rangeCalls)
            assertEquals(2, semanticConfigurations.size); assertEquals(2, renderInputs.size)
            assertEquals(expectedCandidates, candidateCalls); assertEquals(expectedCandidates, candidateRegistryReads)
            assertEquals(expectedCandidates, hosts.size); assertEquals(expectedCandidates, scheduledEvidence.size)
            coVerify(exactly = 2) { client.aggregate(any()) }
            coVerify(exactly = 1) { permissions.getGrantedPermissions() }
            coVerify(exactly = 0) { noHealth.hasBackgroundReadPermission() }
            coVerify(exactly = 0) { noHealth.isBeforeFirstUnlock() }
            coVerify(exactly = 0) { noHealth.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            coVerify(exactly = 2) { scheduler.reconcile() }
            val disk = requireNotNull(directory.listFiles { file -> file.extension == "json" }).single()
            save("committed-on-disk.json", disk.readBytes())
            save("passed.json", buildJsonObject {
                put("status", when (comparison) {
                    RangeComparison.NATIVE_ONLY -> "native_owner_passed_awaiting_independent_Rust_replay"
                    RangeComparison.PUBLISHED_REPLY_LOST -> "published_reply_recovery_passed_awaiting_independent_Rust_replay"
                    else -> "range_shadow_owner_passed_awaiting_independent_Rust_replay"
                })
                put("operation_id", operationId); put("owner_dates", JsonArray(dates.map { JsonPrimitive(it.toString()) }))
                put("candidate_calls", candidateCalls); put("sdk_calls", sdkDates.size)
                put("immutable_plan_sha256", completed.planSha256)
            }.toString().encodeToByteArray())
        } catch (error: Throwable) {
            save("failure.txt", error.stackTraceToString().encodeToByteArray())
            throw error
        } finally {
            scope.coroutineContext.job.cancelAndJoin()
            TimeZone.setDefault(oldZone)
            if (oldLibrary == null) System.clearProperty(property) else System.setProperty(property, oldLibrary)
            ScheduledExportCancellationCoordinator.resetForTests()
        }
    }

    private fun mixedBodyRangeDonors(formats: Set<ExportFormat>, dayCount: Int): List<SingletonNativeDonor> {
        val donor = mixedBodyDonor()
        val allFormats = donor.settings.selectedExportFormats.sortedBy(ExportFormat::ordinal)
        val sourceItems = donor.plan.getValue("items").jsonArray
        val oldDay = donor.data.date.toString()
        val primary = if (dayCount == 3) ExportFormat.JSON else formats.minBy(ExportFormat::ordinal)
        check(primary in formats)
        val settings = donor.settings.copy(exportFormat = primary, exportFormats = formats)
        return (0 until dayCount).map { offset ->
            val date = donor.data.date.plusDays(offset.toLong())
            val data = donor.data.copy(date = date)
            val suffix = listOf("", "-second-day", "-third-day")[offset]
            val ids = DailyAggregateExportIds(donor.ids.requestId + suffix, donor.ids.sessionId + suffix)
            // The frozen donor differs only by ISO owner date. Keep its presentation bytes otherwise exact.
            val items = allFormats.indices.filter { allFormats[it] in formats }.map { index ->
                val item = sourceItems[index].jsonObject
                val path = item.getValue("relative_path").jsonPrimitive.content.replace(oldDay, date.toString())
                val bytes = Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content)
                val content = TypeScriptDailyShadowTestSupport.strictUtf8(bytes)
                assertTrue(oldDay in content)
                val body = content.replace(oldDay, date.toString()).encodeToByteArray()
                val digest = sha256Hex(body)
                buildJsonObject {
                    item.forEach { (key, value) -> put(key, value) }
                    put("relative_path", path)
                    put("content_base64", Base64.getEncoder().encodeToString(body))
                    put("sha256", digest)
                    put("byte_count", body.size)
                    put("artifact_id", artifactIdHex(ids.requestId, ids.sessionId, AndroidExportProfile.android_frozen_v4,
                        path, item.getValue("media_type").jsonPrimitive.content, ExportArtifactWriteMode.overwrite, digest))
                }
            }
            val plan = buildJsonObject {
                donor.plan.forEach { (key, value) -> put(key, value) }
                put("request_id", ids.requestId)
                put("session_id", ids.sessionId)
                put("items", JsonArray(items))
                put("total_byte_count", items.sumOf { it.getValue("byte_count").jsonPrimitive.content.toInt() })
            }
            SingletonNativeDonor(date.toString(), data, settings, ids, plan, Json.encodeToString(HealthData.serializer(), data))
        }
    }

    private fun threeDayMarkdownJsonDonors(): List<SingletonNativeDonor> {
        val root = TypeScriptDailyShadowTestSupport.root()
        val raw = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-foreground-three-day-steps-host-frames-v1.json"))
        assertEquals("0c8eb5f7d08c6c0901fb70ff7a90faba51a8499af9ab2248af7a7c78f000a695", sha256Hex(raw))
        val frozen = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(raw)).jsonObject
        val allSuccess = frozen.getValue("cases").jsonArray.map { it.jsonObject }
            .single { it.getValue("id").jsonPrimitive.content == "all-success" }
        return allSuccess.getValue("days").jsonArray.map { row ->
            val day = row.jsonObject
            val capture = day.getValue("capture_utf8").jsonPrimitive.content
            val data = Json.decodeFromString(HealthData.serializer(), capture)
            val steps = requireNotNull(data.activity.steps)
            assertTrue(steps > 0)
            assertEquals(HealthData(data.date, activity = ActivityData(steps = steps)), data)
            val settings = Json.decodeFromString(ExportSettings.serializer(), day.getValue("settings_utf8").jsonPrimitive.content)
            assertEquals(ExportSettings(exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON)), settings)
            val plan = Json.parseToJsonElement(day.getValue("artifact_plan_utf8").jsonPrimitive.content).jsonObject
            assertEquals(236, plan.getValue("total_byte_count").jsonPrimitive.content.toInt())
            assertEquals(21, day.getValue("accepted_candidate_frames").jsonArray.size)
            val ids = DailyAggregateExportIds(plan.getValue("request_id").jsonPrimitive.content,
                plan.getValue("session_id").jsonPrimitive.content)
            SingletonNativeDonor(data.date.toString(), data, settings, ids, plan, capture)
        }
    }

    private fun singletonNativeDonors(): List<SingletonNativeDonor> {
        val root = TypeScriptDailyShadowTestSupport.root()
        val first = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val secondBytes = Files.readAllBytes(root.resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-local-second-day-native-capture-v1.json"))
        assertEquals(2255, secondBytes.size)
        assertEquals("cab724f7751572970810b613ab47ab76fe33cbb6b4cefbef8c1125ca5ce6640e", sha256Hex(secondBytes))
        val second = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(secondBytes)).jsonObject
        val inputs = second.getValue("inputs").jsonObject
        assertEquals("UTC", inputs.getValue("calendar_time_zone").jsonPrimitive.content)
        assertEquals("NIGHT_BEGINS", inputs.getValue("sleep_day_attribution").jsonPrimitive.content)
        val capture = inputs.getValue("capture_utf8").jsonPrimitive.content
        val secondPlan = second.getValue("plan").jsonObject
        val donors = listOf(
            SingletonNativeDonor("march15", first.data(), first.settings(), first.ids(), first.plan(), first.text("capture_utf8")),
            SingletonNativeDonor("march16", Json.decodeFromString(HealthData.serializer(), capture),
                Json.decodeFromString(ExportSettings.serializer(), inputs.getValue("settings_utf8").jsonPrimitive.content),
                DailyAggregateExportIds(secondPlan.getValue("request_id").jsonPrimitive.content,
                    secondPlan.getValue("session_id").jsonPrimitive.content), secondPlan, capture),
        )
        assertEquals(listOf(1234, 2345), donors.map { it.data.activity.steps })
        return donors
    }

    private data class SingletonNativeDonor(
        val label: String,
        val data: HealthData,
        val settings: ExportSettings,
        val ids: DailyAggregateExportIds,
        val plan: JsonObject,
        val captureUtf8: String,
    )

    private enum class ComparisonCase {
        INCUMBENT, FRESH, EXISTING_CAPTURE, RUST_FAILURE,
    }

    private suspend fun exercise(
        comparison: ComparisonCase,
        donor: SingletonNativeDonor? = null,
        mixedBody: Boolean = false,
    ) {
        require(!mixedBody || (comparison != ComparisonCase.RUST_FAILURE && donor != null))
        require(donor == null || comparison in setOf(ComparisonCase.INCUMBENT, ComparisonCase.FRESH,
            ComparisonCase.EXISTING_CAPTURE))
        val trialBase = System.getenv(if (comparison == ComparisonCase.INCUMBENT) {
            "HEALTHMD_FRESH_SCHEDULED_V4_TRIAL"
        } else {
            "HEALTHMD_SCHEDULED_V4_SHADOW_TRIAL"
        })
        assumeTrue("Explicit synthetic fresh scheduled v4 characterization", trialBase != null)
        val trial = requireNotNull(trialBase) + if (donor == null) "" else
            "-${donor.label}" + if (comparison == ComparisonCase.INCUMBENT) "" else "-${comparison.name.lowercase().replace('_', '-')}"
        require(trial.matches(Regex("[a-z0-9][a-z0-9-]{0,63}")))
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        assertEquals("shadow", BuildConfig.EXPORT_ENGINE_ANDROID_FROZEN_V4)

        val libraryKey = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val previousLibrary = System.getProperty(libraryKey)
        val previousZone = TimeZone.getDefault()
        val context = ApplicationProvider.getApplicationContext<Context>()
        val stateDirectory = if (donor == null) temporary.root else temporary.newFolder("singleton-${donor.label}")
        val preferencesFile = stateDirectory.resolve("fresh-schedule.preferences_pb")
        var dataScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        fun openPreferences() = PreferenceDataStoreFactory.create(scope = dataScope) { preferencesFile }
        ScheduledExportCancellationCoordinator.resetForTests()
        var nativeOutput: Path? = null
        try {
            System.setProperty(libraryKey, library.toString())
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            val root = TypeScriptDailyShadowTestSupport.root()
            val sample = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
            val ownerData = donor?.data ?: sample.data()
            val ownerSettings = donor?.settings ?: sample.settings()
            val ownerIds = donor?.ids ?: sample.ids()
            val ownerPlan = donor?.plan ?: sample.plan()
            val ownerCaptureUtf8 = donor?.captureUtf8 ?: sample.text("capture_utf8")
            if (donor != null) {
                val raw = root.resolve(if (mixedBody) {
                    if (comparison == ComparisonCase.INCUMBENT) {
                        ".pi/rn-migration/M2/android-v4-scheduled-mixed-body-native-ef3fbba-next/raw-runs"
                    } else ".pi/rn-migration/M2/android-v4-scheduled-mixed-body-native-ef3fbba-next/shadow-next/raw-runs"
                } else ".pi/rn-migration/M2/android-v4-profile-closure/scheduled-singleton-family-native-stage/raw-runs")
                Files.createDirectories(raw)
                nativeOutput = Files.createDirectory(raw.resolve(trial))
                Files.write(checkNotNull(nativeOutput).resolve("source-capture.json"), ownerCaptureUtf8.encodeToByteArray(), CREATE_NEW)
                Files.write(checkNotNull(nativeOutput).resolve("source-plan.json"), ownerPlan.toString().encodeToByteArray(), CREATE_NEW)
            }
            val expected = TypeScriptDailyShadowTestSupport.run {
                ownerPlan.getValue("items").jsonArray.map {
                    val item = it.jsonObject
                    item.string("relative_path") to Base64.getDecoder().decode(item.string("content_base64"))
                }
            }
            val date = ownerData.date
            val retryPath = expected.last().first
            val zone = ZoneId.of("UTC")
            val fire = if (donor == null) Instant.parse("2026-03-16T08:00:00Z").toEpochMilli()
                else date.plusDays(1).atTime(8, 0).atZone(zone).toInstant().toEpochMilli()
            val sourceSettings = ownerSettings.copy(
                dataTypes = DataTypeSelection().deselectAll().copy(activity = true, body = mixedBody),
                executionSleepCaptureContext = null,
                executionSleepCaptureAuthorityIsFrozen = false,
            )
            assertEquals(CompatibilitySchemaProfile.IOS_V4_FROZEN,
                sourceSettings.formatCustomization.compatibilitySchemaProfile)
            var liveSettings = sourceSettings
            var folder = LIVE_FOLDER
            var attribution = SleepDayAttribution.NIGHT_BEGINS
            val settings = mockk<SettingsRepository>()
            coEvery { settings.getExportSettings() } coAnswers { liveSettings }
            coEvery { settings.getExportFolderUri() } coAnswers { folder }
            coEvery { settings.saveExportFolderUri(any()) } coAnswers { folder = firstArg() }
            coEvery { settings.getSleepDayAttribution() } coAnswers { attribution }
            coEvery { settings.getSelectedHealthProviderId() } returns "health_connect"

            val factory = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settings)
            val snapshotJson = factory.captureFromCurrent(sourceSettings, ExportTarget.DEVICE_FOLDER)
            val snapshot = AndroidExportSettingsSnapshotCodec.decodeScheduled(snapshotJson)
            assertEquals(snapshotJson, AndroidExportSettingsSnapshotCodec.encodeCanonical(snapshot))
            assertEquals(sourceSettings.exportFormat, snapshot.exportFormat)
            assertEquals(sourceSettings.selectedExportFormats, snapshot.exportFormats)
            val pin = requireNotNull(snapshot.enginePin)
            val semanticConfigurations = mutableListOf<ByteArray>()
            val semanticBatches = mutableListOf<ByteArray>()
            val renderInputs = mutableListOf<ExportRenderInput>()
            val nativeFailures = mutableListOf<Throwable>()
            val core = if (donor == null) HealthMdCoreService() else io.mockk.spyk(HealthMdCoreService()).also { actualCore ->
                every { actualCore.createSemanticSession(any()) } answers {
                    semanticConfigurations += firstArg<ByteArray>().copyOf()
                    val actual: com.healthmd.core.HealthMdCoreSemanticSession = callOriginal()
                    io.mockk.spyk(actual).also { session ->
                        every { session.processBatch(any()) } answers {
                            semanticBatches += firstArg<ByteArray>().copyOf()
                            callOriginal()
                        }
                    }
                }
            }
            val profile = AndroidExportProfile.android_frozen_v4
            val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
            assertEquals(ExportEnginePin.create(ExportEngineMode.shadow, profile, zone.id,
                core.checkReadiness(), registry), pin)
            assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS),
                snapshot.sleepCaptureContext)

            val preferences = openPreferences()
            val profiles = ExportProfileRepository(preferences, context)
            val saved = profiles.add("Synthetic scheduled steps", snapshotJson, ExportTarget.DEVICE_FOLDER,
                folderUri = PROFILE_FOLDER, folderDisplayName = "Synthetic schedule folder")
            val entries = ScheduledProfileEntryStore(preferences, context)
            // An allowed long custom cadence keeps the fixture boundary due without replacing
            // System.currentTimeMillis, fabricating a pending row, or moving the fixture date.
            val entry = ScheduledProfileEntry(profileId = saved.id, isEnabled = true,
                anchorEpochDay = date.plusDays(1).toEpochDay(), zoneId = zone.id,
                cadenceUnit = ScheduledProfileCadenceUnit.MONTH, cadenceValue = 365)
            val due = requireNotNull(ScheduledProfileOccurrenceMath.dueOccurrence(entry, System.currentTimeMillis()))
            assertEquals(fire, due.fireAtMillis)
            assertEquals(listOf(date), due.exportDates)
            assertNull(due.pendingExport)
            assertTrue(entries.upsert(entry))
            assertEquals(entry, entries.entry(saved.id))
            val operationId = "profile-folder-${saved.id}-$fire"
            val directory = if (donor == null) temporary.newFolder("journal") else
                stateDirectory.resolve("journal").also { check(it.mkdir()) }
            val store = ScheduledFolderExportJournalStore(directory)
            assertEquals(ScheduledFolderJournalLoad.Missing, store.load(operationId))
            val destination = ScheduledFolderExportDurabilityTest.InMemoryDurableDestination(failFirstWriteFor = retryPath)

            var capturing: ScheduledFolderExportJournal? = null
            val permissions = mockk<PermissionController>()
            coEvery { permissions.getGrantedPermissions() } returns
                setOf(HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND)
            val features = mockk<HealthConnectFeatures>()
            every { features.getFeatureStatus(any()) } answers {
                if (firstArg<Int>() == HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND) {
                    HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
                } else {
                    HealthConnectFeatures.FEATURE_STATUS_UNAVAILABLE
                }
            }
            val client = mockk<HealthConnectClient>()
            every { client.permissionController } returns permissions
            every { client.features } returns features
            var sdkAggregateReads = 0
            suspend fun auditSteps(request: AggregateRequest) {
                sdkAggregateReads++
                assertEquals(setOf(StepsRecord.COUNT_TOTAL), requestField(request, "metrics"))
                val range = requestField(request, "timeRangeFilter") as TimeRangeFilter
                assertEquals(date.atStartOfDay(zone).toInstant(), range.startTime)
                assertEquals(date.plusDays(1).atStartOfDay(zone).toInstant(), range.endTime)
                val header = journal(store, operationId)
                assertEquals(ScheduledFolderJournalPhase.CAPTURING, header.phase)
                assertEquals(ExportEnginePinCodec.encodeCanonical(pin), header.enginePinJson)
                assertEquals(sha256Hex(snapshotJson.encodeToByteArray()), header.settingsSnapshotSha256)
                assertEquals(PROFILE_FOLDER, header.folderUri)
                assertEquals(listOf(date.toString()), header.ownerDates)
                assertTrue(header.days.isEmpty() && header.captureFailures.isEmpty())
                assertNull(header.planSha256)
                assertEquals(0, destination.totalSuccessfulWrites())
                assertNull(capturing)
                capturing = header
            }
            val mixedSdk = if (mixedBody) FrozenMixedBodySdkCapture(client, date, ::auditSteps) else null
            if (mixedSdk == null) {
                val aggregates = mockk<AggregationResult>()
                val sourceSteps = requireNotNull(ownerData.activity.steps)
                assertEquals(HealthData(date, activity = ActivityData(steps = sourceSteps)), ownerData)
                every { aggregates[StepsRecord.COUNT_TOTAL] } returns sourceSteps.toLong()
                coEvery { client.aggregate(any()) } coAnswers {
                    auditSteps(firstArg<AggregateRequest>())
                    aggregates
                }
                coEvery { client.aggregateGroupByPeriod(any<AggregateGroupByPeriodRequest>()) } returns emptyList()
                coEvery { client.readRecords(any<ReadRecordsRequest<ExerciseSessionRecord>>()) } returns
                    ReadRecordsResponse(emptyList(), null)
            }
            val sdkContext = mockk<Context>()
            val userManager = mockk<UserManager>()
            every { sdkContext.getSystemService(Context.USER_SERVICE) } returns userManager
            every { userManager.isUserUnlocked } returns true
            val health = HealthRepositoryImpl(
                HealthProviderRegistry(HealthConnectDataProvider(HealthConnectManager(sdkContext, client))), settings)

            val diagnostics = mutableListOf<ShadowExportDiagnostic>()
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val engine = if (donor == null) RustExportEngine(core) else io.mockk.spyk(RustExportEngine(core)).also { actualEngine ->
                every { actualEngine.render(any<ExportRenderInput>(), any(), any()) } answers {
                    renderInputs += firstArg<ExportRenderInput>()
                    callOriginal()
                }
            }
            val rust = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = engine,
                zoneIdProvider = { error("Scheduled export must use the accepted clock") })
            var nativePlan: ExportArtifactPlan? = null
            var rustPlan: ExportArtifactPlan? = null
            var candidatePlan: ExportArtifactPlan? = null
            var nativeSelection: LocalDailyAggregatePlanningResult? = null
            var candidateCalls = 0
            var registryReads = 0
            val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val attempts = mutableListOf<JsonObject>()
            val acceptedFrames = mutableListOf<JsonObject>()
            var comparedRequest: FrozenDailyAggregateExportRequest? = null
            val scheduledEvidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val scheduledObserver = QualifiedScheduledFolderTypeScriptShadow.observer(
                enabled = comparison != ComparisonCase.INCUMBENT,
                candidate = { acceptedPin ->
                    candidateCalls++
                    assertEquals(ComparisonCase.FRESH, comparison)
                    assertEquals(pin, acceptedPin)
                    NativeTypeScriptDailyShadowPlanner(
                        registryProvider = {
                            registryReads++
                            core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                        },
                        hostFactory = {
                            val host = TypeScriptDailyShadowProcessHost(root).also(hosts::add)
                            object : TypeScriptDailyShadowHostClient by host {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    attempts += buildJsonObject {
                                        put("control_utf8", controlJSON)
                                        put("chunk_base64", chunkBase64)
                                    }
                                    val responseJSON = host.execute(controlJSON, chunkBase64)
                                    if (donor != null && Json.parseToJsonElement(responseJSON).jsonObject
                                            .getValue("ok").jsonPrimitive.content == "true") {
                                        acceptedFrames += buildJsonObject {
                                            put("control_utf8", controlJSON); put("chunk_base64", chunkBase64)
                                            put("response_utf8", responseJSON)
                                        }
                                    }
                                    return responseJSON
                                }
                            }
                        },
                    ).let { candidate ->
                        DailyAggregateTypeScriptCandidatePlanner { request ->
                            assertNull(request.suppliedPin)
                            assertEquals(profile.publicProfileId, request.captureContext?.exportProfileID)
                            assertEquals(ownerIds, request.ids)
                            comparedRequest = request
                            if (donor != null) {
                                assertEquals(ownerData, request.data)
                                assertEquals(ownerData.date, request.data.date)
                                assertEquals(1, sdkAggregateReads)
                                assertEquals(ExportEngineMode.shadow, pin.engine)
                                assertEquals(ExportEnginePinCodec.encodeCanonical(pin),
                                    checkNotNull(capturing).enginePinJson)
                            }
                            assertEquals(0, destination.totalSuccessfulWrites())
                            assertTrue(destination.events.isEmpty())
                            assertEquals(checkNotNull(capturing), journal(store, operationId))
                            assertNotNull(nativePlan)
                            assertNotNull(rustPlan)
                            candidate.plan(request).also { candidatePlan = it }
                        }
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(scheduledEvidence::add),
            )
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    assertNull(nativePlan)
                    assertEquals(ownerCaptureUtf8, Json.encodeToString(HealthData.serializer(), request.data))
                    assertEquals(pin, request.suppliedPin)
                    try { native.plan(request).also { nativePlan = it } }
                    catch (error: Throwable) { nativeFailures += error; throw error }
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    assertNull(rustPlan)
                    if (comparison == ComparisonCase.RUST_FAILURE) {
                        error("Synthetic Rust comparison failure")
                    }
                    try {
                        rust.plan(request).also {
                            assertEquals(pin, it.pin)
                            rustPlan = it.plan
                        }
                    } catch (error: Throwable) { nativeFailures += error; throw error }
                },
                idSource = DailyAggregateExportIdSource { ownerIds },
                diagnosticSink = ShadowExportDiagnosticSink(diagnostics::add),
                typeScriptShadowObserver = ComparingTypeScriptDailyShadowObserver(
                    candidate = DailyAggregateTypeScriptCandidatePlanner { error("Scheduled pin cannot use TypeScript") },
                    evidenceSink = TypeScriptDailyShadowEvidenceSink(evidence::add),
                ),
                scheduledFolderTypeScriptShadowObserver = scheduledObserver,
            )
            val owningPlanner: LocalDailyAggregateExportPlanner = if (donor == null) planner else LocalDailyAggregateExportPlanner { captured, options ->
                planner.plan(captured, options).also { nativeSelection = it }
            }
            val history = mutableListOf<ExportHistoryEntry>()
            val historyRepository = mockk<ExportHistoryRepository>()
            coEvery { historyRepository.insertEntry(capture(history)) } returns Unit
            val scheduler = mockk<ScheduledProfileScheduler>(relaxed = true)
            fun repository(journalStore: ScheduledFolderExportJournalStore, daily: LocalDailyAggregateExportPlanner) =
                ExportRepositoryImpl(destination.manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
                    ObsidianBasesExporter(), settings, journalStore, dailyAggregatePlanner = daily)
            fun worker(
                profileStore: ExportProfileRepository,
                entryStore: ScheduledProfileEntryStore,
                source: HealthRepository,
                output: ExportRepositoryImpl,
                attempt: Int,
            ): ScheduledProfileExportWorker {
                val workerFactory = object : WorkerFactory() {
                    override fun createWorker(
                        appContext: Context,
                        workerClassName: String,
                        workerParameters: WorkerParameters,
                    ) = ScheduledProfileExportWorker(
                        appContext, workerParameters, settings, source, output, historyRepository,
                        apiExports = AppModule.provideScheduledProfileApiExports(mockk()),
                        agentDataExports = AppModule.provideScheduledProfileAgentDataExports(mockk()),
                        rawSnapshotExportRunner = mockk(),
                        profileRepository = profileStore,
                        entryStore = entryStore,
                        snapshotFactory = ScheduledProfileSnapshotFactory(ExportEnginePinPlanner(), settings),
                        folderAdoption = ProfileFolderAdoptionScope(settings, profileStore),
                        profileReconciliation = AppModule.provideScheduledProfileReconciliation(Lazy { scheduler }),
                        driveExports = AppModule.provideScheduledProfileDriveExports(appContext, mockk()),
                        entitlementRepository = FakeBillingRepository(initialUnlocked = true),
                        distributionPolicy = DistributionPolicy.play(),
                        notifications = AppModule.provideScheduledProfileWorkerNotifications(),
                        receiverCoverage = AppModule.provideScheduledProfileReceiverCoverage(appContext, mockk(), mockk()),
                    )
                }
                return TestListenableWorkerBuilder<ScheduledProfileExportWorker>(context)
                    .setWorkerFactory(workerFactory)
                    .setForegroundUpdater { _, _, _ -> Futures.immediateFuture(null) }
                    .setRunAttemptCount(attempt)
                    .setInputData(workDataOf(ScheduledProfileExportWorker.INPUT_PROFILE_ID to saved.id))
                    .build()
            }

            suspend fun recordNativeObservation(name: String) {
                val target = nativeOutput ?: return
                val loaded = store.load(operationId)
                val json = Json { encodeDefaults = true; explicitNulls = true }
                val observation = buildJsonObject {
                    put("schema", "healthmd.migration.scheduled-singleton-native-observation")
                    put("source_label", checkNotNull(donor).label)
                    put("owner_date", date.toString()); put("fire_at_millis", fire)
                    put("operation_id", operationId); put("profile_folder", PROFILE_FOLDER); put("live_folder", folder)
                    put("settings_snapshot_utf8", snapshotJson)
                    put("accepted_pin_utf8", ExportEnginePinCodec.encodeCanonical(pin))
                    put("source_capture_utf8", ownerCaptureUtf8)
                    put("native_plan_utf8", nativePlan?.let { singletonPlanJson(it).toString() })
                    put("rust_plan_utf8", rustPlan?.let { singletonPlanJson(it).toString() })
                    put("semantic_configurations_utf8", JsonArray(semanticConfigurations.map {
                        JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it))
                    }))
                    put("semantic_batches_utf8", JsonArray(semanticBatches.map {
                        JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it))
                    }))
                    put("render_inputs", JsonArray(renderInputs.map { input -> buildJsonObject {
                        put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(input.configurationBytes()))
                        put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(input.semanticResultBytes()))
                        put("render_batches_utf8", JsonArray(input.renderBatches().map {
                            JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it))
                        }))
                    } }))
                    if (mixedSdk != null) {
                        put("sdk_transcript", JsonArray(mixedSdk.transcript.map(::JsonPrimitive)))
                        put("rust_diagnostics", JsonArray(diagnostics.map { diagnostic -> buildJsonObject {
                            put("type", diagnostic.javaClass.simpleName)
                            put("profile", diagnostic.profile.name)
                            when (diagnostic) {
                                is ShadowComparisonDiagnostic -> {
                                    put("matched", diagnostic.comparison.matches)
                                    put("dimensions", JsonArray(diagnostic.comparison.dimensions.map { it.name }
                                        .sorted().map(::JsonPrimitive)))
                                }
                                is ShadowRustFailureDiagnostic -> put("code", diagnostic.code.name)
                            }
                        } }))
                    }
                    put("native_failure_classes", JsonArray(nativeFailures.map { JsonPrimitive(it.javaClass.name) }))
                    put("sdk_aggregate_reads", sdkAggregateReads)
                    put("native_selection_type", nativeSelection?.javaClass?.name)
                    put("native_selected_same_plan", nativePlan != null &&
                        (nativeSelection as? LocalDailyAggregatePlanningResult.Planned)?.plan === nativePlan)
                    put("candidate_calls", candidateCalls); put("candidate_registry_reads", registryReads)
                    put("candidate_hosts", hosts.size); put("destination_successful_writes", destination.totalSuccessfulWrites())
                    put("accepted_candidate_frames", JsonArray(acceptedFrames))
                    put("candidate_plan_utf8", candidatePlan?.let { singletonPlanJson(it).toString() })
                    put("candidate_own_semantic_reads", JsonArray(hosts.flatMap { host -> host.semanticReads.map { (offset, bytes) ->
                        buildJsonObject {
                            put("offset", offset); put("chunk_base64", Base64.getEncoder().encodeToString(bytes))
                        }
                    } }))
                    put("candidate_uploads", JsonArray(hosts.flatMap { host -> host.uploads.map { (kind, bytes) ->
                        buildJsonObject {
                            put("kind", kind); put("bytes_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(bytes))
                        }
                    } }))
                    put("candidate_closed", hosts.count { it.closeCalls == 1 && !it.isProcessAlive })
                    put("candidate_cancel_calls", hosts.sumOf { it.cancelCalls })
                    put("destination_events", JsonArray(destination.events.map(::JsonPrimitive)))
                    put("journal_utf8", if (loaded is ScheduledFolderJournalLoad.Found)
                        json.encodeToString(ScheduledFolderExportJournal.serializer(), loaded.journal) else null)
                    put("documents", JsonArray(expected.map { (path, _) -> buildJsonObject {
                        put("relative_path", path)
                        put("content_base64", destination.content(path)?.let { Base64.getEncoder().encodeToString(it) })
                        put("successful_writes", destination.successfulWriteCount(path))
                    } }))
                }
                Files.write(target.resolve("$name.json"), observation.toString().encodeToByteArray(), CREATE_NEW)
            }

            if (comparison == ComparisonCase.EXISTING_CAPTURE) {
                val admitted = requireNotNull(factory.restoreForRun(saved, liveSettings, lookbackDays = 1))
                val previousStore = ScheduledFolderExportJournalStore(directory)
                val previousOwner = repository(previousStore,
                    LocalDailyAggregateExportPlanner { _, _ -> error("CAPTURING admission must not render") })
                val started = ProfileFolderAdoptionScope(settings, profiles).withProfileFolder(saved) {
                    previousOwner.beginDurableScheduledFolderOperation(
                        operationId, listOf(date), admitted, snapshotJson, requireExistingJournal = false,
                    )
                }
                assertEquals(DurableScheduledFolderOperationStart.New, started)
                val header = journal(previousStore, operationId)
                assertEquals(ExportEnginePinCodec.encodeCanonical(pin), header.enginePinJson)
                assertEquals(PROFILE_FOLDER, header.folderUri)
                assertEquals(LIVE_FOLDER, folder)
                assertEquals(ScheduledFolderJournalPhase.CAPTURING, header.phase)
            }
            val firstResult = worker(profiles, entries, health, repository(store, owningPlanner), 0).doWork()
            recordNativeObservation("first-worker")
            if (donor != null) {
                if (!mixedBody) nativeFailures.firstOrNull()?.let { throw it }
                assertEquals(1, sdkAggregateReads)
                assertTrue(nativeSelection is LocalDailyAggregatePlanningResult.Planned)
                assertSame(nativePlan, (nativeSelection as LocalDailyAggregatePlanningResult.Planned).plan)
                if (!mixedBody) {
                    assertEquals(1, semanticConfigurations.size); assertEquals(1, renderInputs.size)
                }
            }
            mixedSdk?.assertExactReadScope()
            val firstSemanticCalls = semanticConfigurations.size
            val firstRenderCalls = renderInputs.size
            assertEquals(ListenableWorker.Result.retry(), firstResult)
            assertEquals(LIVE_FOLDER, folder)
            assertNotNull(capturing)
            TypeScriptDailyShadowTestSupport.assertPlan(ownerPlan, checkNotNull(nativePlan), expected.size)
            if (comparison == ComparisonCase.RUST_FAILURE) {
                assertNull(rustPlan)
                assertTrue(diagnostics.single() is ShadowRustFailureDiagnostic)
            } else if (mixedBody) {
                when (val diagnostic = diagnostics.single()) {
                    is ShadowComparisonDiagnostic -> {
                        val direct = ExportArtifactPlanComparator().compare(checkNotNull(nativePlan), checkNotNull(rustPlan))
                        assertEquals(direct.matches, diagnostic.comparison.matches)
                        assertEquals(direct.dimensions, diagnostic.comparison.dimensions)
                        assertEquals(1, firstSemanticCalls); assertEquals(1, firstRenderCalls)
                        if (comparison == ComparisonCase.FRESH) assertTrue(direct.matches)
                        if (direct.matches) TypeScriptDailyShadowTestSupport.assertPlan(ownerPlan, checkNotNull(rustPlan), expected.size)
                    }
                    is ShadowRustFailureDiagnostic -> assertTrue(nativeFailures.isNotEmpty())
                }
            } else {
                TypeScriptDailyShadowTestSupport.assertPlan(ownerPlan, checkNotNull(rustPlan), expected.size)
                assertTrue((diagnostics.single() as ShadowComparisonDiagnostic).comparison.matches)
            }
            assertTrue(evidence.single() is TypeScriptDailyShadowEvidence.Skipped)
            val expectedCandidates = if (comparison == ComparisonCase.FRESH) 1 else 0
            assertEquals(expectedCandidates, candidateCalls)
            assertEquals(expectedCandidates, registryReads)
            assertEquals(expectedCandidates, hosts.size)
            if (comparison == ComparisonCase.FRESH) {
                TypeScriptDailyShadowTestSupport.assertPlan(ownerPlan, checkNotNull(candidatePlan), expected.size)
                val compared = scheduledEvidence.single() as TypeScriptDailyShadowEvidence.Compared
                assertTrue(compared.comparison.matches)
                val host = hosts.single()
                assertEquals(1, host.closeCalls)
                assertEquals(0, host.cancelCalls)
                assertFalse(host.isProcessAlive)
                if (donor == null) {
                    assertExactCandidateFrames(sample, host)
                } else {
                    val request = checkNotNull(comparedRequest)
                    assertNull(request.suppliedPin)
                    assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS,
                        profile.publicProfileId), request.captureContext)
                    val input = renderInputs.single()
                    val expectedUploads = listOf(semanticConfigurations.single()) + semanticBatches +
                        listOf(input.configurationBytes()) + input.renderBatches()
                    val kinds = listOf("semantic_configuration") + List(semanticBatches.size) { "semantic_batch" } +
                        listOf("render_configuration") + List(input.renderBatches().size) { "render_batch" }
                    assertEquals(kinds, host.uploads.map { it.first })
                    assertEquals(expectedUploads.size, host.uploads.size)
                    expectedUploads.zip(host.uploads).forEach { (bytes, upload) -> assertArrayEquals(bytes, upload.second) }
                    val semantic = ByteArrayOutputStream()
                    host.semanticReads.forEach { (offset, bytes) ->
                        assertEquals(semantic.size(), offset); semantic.write(bytes)
                    }
                    assertArrayEquals(input.semanticResultBytes(), semantic.toByteArray())
                    assertTrue(acceptedFrames.isNotEmpty())
                    val ops = acceptedFrames.map { Json.parseToJsonElement(it.getValue("control_utf8")
                        .jsonPrimitive.content).jsonObject.getValue("op").jsonPrimitive.content }
                    assertEquals("open", ops.first()); assertEquals("disposeSession", ops.last())
                    assertEquals(0L, host.diagnosticBytes)
                }
            } else {
                assertTrue(scheduledEvidence.isEmpty() && attempts.isEmpty())
                if (donor != null) {
                    assertTrue(acceptedFrames.isEmpty()); assertNull(comparedRequest)
                }
            }

            val partial = journal(store, operationId)
            val pendingEntry = checkNotNull(entries.entry(saved.id))
            val residual = pendingEntry.pendingExports.single()
            assertEquals(fire, pendingEntry.lastSuccessEpochMillis)
            assertEquals(listOf(date), residual.ownerDates)
            assertEquals(operationId, residual.durableOperationId)
            assertEquals(snapshotJson, residual.settingsSnapshotJson)
            assertEquals(PROFILE_FOLDER, residual.folderUri)
            assertEquals(ExportFailureReason.FILE_WRITE_ERROR, history.single().failureReason)
            val acknowledgements = List(expected.size - 1) { ScheduledFolderArtifactState.ACKNOWLEDGED }
            assertJournal(partial, checkNotNull(capturing), checkNotNull(nativePlan),
                acknowledgements + ScheduledFolderArtifactState.STAGING_BOUND)
            expected.dropLast(1).forEach { (path, bytes) ->
                assertArrayEquals(bytes, destination.content(path))
                assertEquals(1, destination.successfulWriteCount(path))
            }
            assertNull(destination.content(retryPath))

            // Persist a different profile version and then reopen the same private DataStore.
            liveSettings = sourceSettings.copy(exportFormats = setOf(ExportFormat.MARKDOWN), includeMetadata = false)
            val editedSnapshot = factory.captureFromCurrent(liveSettings, ExportTarget.DEVICE_FOLDER)
            assertNotEquals(snapshotJson, editedSnapshot)
            assertTrue(profiles.updateProfile(saved.id, settingsSnapshotJson = editedSnapshot))
            attribution = SleepDayAttribution.MORNING_ENDS
            TimeZone.setDefault(TimeZone.getTimeZone("Pacific/Chatham"))
            dataScope.coroutineContext.job.cancelAndJoin()
            dataScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val reopened = openPreferences()
            val reopenedProfiles = ExportProfileRepository(reopened, context)
            val reopenedEntries = ScheduledProfileEntryStore(reopened, context)
            assertEquals(editedSnapshot, reopenedProfiles.profileById(saved.id)?.settingsSnapshotJson)
            assertEquals(pendingEntry, reopenedEntries.entry(saved.id))

            val reopenedStore = ScheduledFolderExportJournalStore(directory)
            val noRender = LocalDailyAggregateExportPlanner { _, _ -> error("READY retry attempted rendering") }
            val noHealth = mockk<HealthRepository>()
            val retryResult = worker(reopenedProfiles, reopenedEntries, noHealth, repository(reopenedStore, noRender), 1).doWork()
            recordNativeObservation("after-ready-retry")
            assertEquals(ListenableWorker.Result.success(), retryResult)
            if (donor != null) {
                assertEquals(1, sdkAggregateReads)
                assertEquals(firstSemanticCalls, semanticConfigurations.size)
                assertEquals(firstRenderCalls, renderInputs.size)
            }
            mixedSdk?.assertExactReadScope()
            if (mixedBody) io.mockk.confirmVerified(noHealth)
            assertEquals(LIVE_FOLDER, folder)
            val completed = journal(reopenedStore, operationId)
            assertJournal(completed, checkNotNull(capturing), checkNotNull(nativePlan),
                acknowledgements + ScheduledFolderArtifactState.ACKNOWLEDGED)
            assertEquals(partial.planSha256, completed.planSha256)
            expected.forEach { (path, bytes) ->
                assertArrayEquals(bytes, destination.content(path))
                assertEquals(1, destination.successfulWriteCount(path))
            }
            assertEquals(entry.copy(lastSuccessEpochMillis = fire), reopenedEntries.entry(saved.id))
            assertEquals(listOf(operationId, operationId).map { "profile-$it" }, history.map { it.reconciliationKey })
            assertEquals(listOf(0, 1), history.map { it.successCount })
            assertEquals(listOf(date, date), history.map { it.dateRangeStart })
            assertEquals(listOf("Synthetic schedule folder", "Synthetic schedule folder"), history.map { it.targetLabel })
            assertEquals(expected.size, history.last().fileCount)
            assertNull(history.last().failureReason)
            coVerify(exactly = 1) { client.aggregate(any()) }
            coVerify(exactly = 1) { permissions.getGrantedPermissions() }
            coVerify(exactly = 0) { noHealth.hasBackgroundReadPermission() }
            coVerify(exactly = 2) { scheduler.reconcile() }
            assertEquals(expectedCandidates, candidateCalls)
            assertEquals(expectedCandidates, registryReads)
            assertEquals(expectedCandidates, hosts.size)
            assertEquals(expectedCandidates, scheduledEvidence.size)

            val lane = if (comparison == ComparisonCase.INCUMBENT) {
                "android-v4-scheduled-fresh-next"
            } else {
                "android-v4-scheduled-fresh-shadow-next"
            }
            val base = root.resolve(".pi/rn-migration/M2/$lane/raw-runs")
            Files.createDirectories(base)
            val output = nativeOutput ?: Files.createDirectory(base.resolve(trial))
            Files.write(output.resolve("settings-snapshot.json"), snapshotJson.encodeToByteArray())
            Files.write(output.resolve("edited-settings-snapshot.json"), editedSnapshot.encodeToByteArray())
            val json = Json { encodeDefaults = true; explicitNulls = true }
            val stages = listOf("capturing" to checkNotNull(capturing), "partial" to partial, "completed" to completed)
            stages.forEach { (name, value) ->
                Files.write(output.resolve("$name.json"),
                    json.encodeToString(ScheduledFolderExportJournal.serializer(), value).encodeToByteArray())
            }
            val diskJournal = requireNotNull(directory.listFiles { file -> file.extension == "json" }).single()
            diskJournal.copyTo(output.resolve("committed-on-disk.json").toFile())
            if (donor != null) {
                Files.write(output.resolve("accepted-candidate-transport.json"),
                    JsonArray(acceptedFrames).toString().encodeToByteArray(), CREATE_NEW)
                assertEquals(if (comparison == ComparisonCase.FRESH) 1 else 0,
                    hosts.count { it.closeCalls == 1 && !it.isProcessAlive })
                assertTrue(hosts.all { it.cancelCalls == 0 })
            }
            if (comparison != ComparisonCase.INCUMBENT) {
                Files.write(output.resolve("candidate-transport.json"),
                    JsonArray(attempts).toString().encodeToByteArray())
                val result = buildJsonObject {
                    put("case", comparison.name)
                    put("candidate_calls", candidateCalls)
                    put("registry_reads", registryReads)
                    put("hosts", hosts.size)
                    put("closed_hosts", hosts.count { it.closeCalls == 1 && !it.isProcessAlive })
                    put("exact_matches", scheduledEvidence.count {
                        it is TypeScriptDailyShadowEvidence.Compared && it.comparison.matches
                    })
                }
                Files.write(output.resolve("candidate-evidence.json"), result.toString().encodeToByteArray())
            }
        } catch (error: Throwable) {
            nativeOutput?.let { target ->
                Files.write(target.resolve("failure.txt"), error.stackTraceToString().encodeToByteArray(), CREATE_NEW)
            }
            throw error
        } finally {
            dataScope.coroutineContext.job.cancelAndJoin()
            TimeZone.setDefault(previousZone)
            if (previousLibrary == null) System.clearProperty(libraryKey) else System.setProperty(libraryKey, previousLibrary)
            ScheduledExportCancellationCoordinator.resetForTests()
        }
    }

    private fun singletonPlanJson(plan: ExportArtifactPlan): JsonObject = buildJsonObject {
        put("schema", plan.schema); put("artifact_plan_version", plan.artifactPlanVersion.toLong())
        put("request_id", plan.requestId); put("session_id", plan.sessionId); put("profile", plan.profile.name)
        put("total_byte_count", plan.totalByteCount.toLong())
        put("items", JsonArray(plan.items.map { item -> buildJsonObject {
            put("artifact_id", item.artifactId); put("relative_path", item.relativePath)
            put("media_type", item.mediaType); put("write_mode", item.writeMode.name)
            put("byte_count", item.byteCount.toLong()); put("sha256", item.sha256)
            put("content_base64", Base64.getEncoder().encodeToString(item.content))
        } }))
    }

    private fun assertExactCandidateFrames(sample: TypeScriptDailyShadowCapturedCase, host: TypeScriptDailyShadowProcessHost) {
        val inputs = listOf("semantic_configuration" to sample.text("semantic_configuration_utf8")) +
            sample.texts("semantic_batches_utf8").map { "semantic_batch" to it } +
            listOf("render_configuration" to sample.text("render_configuration_utf8")) +
            sample.texts("render_batches_utf8").map { "render_batch" to it }
        assertEquals(inputs.size, host.uploads.size)
        inputs.zip(host.uploads).forEach { (expected, actual) ->
            assertEquals(expected.first, actual.first)
            assertArrayEquals(expected.second.encodeToByteArray(), actual.second)
        }
        val result = ByteArrayOutputStream()
        host.semanticReads.forEach { (offset, bytes) ->
            assertEquals(result.size(), offset)
            result.write(bytes)
        }
        assertArrayEquals(sample.text("semantic_result_utf8").encodeToByteArray(), result.toByteArray())
    }

    private fun requestField(request: AggregateRequest, name: String): Any =
        AggregateRequest::class.java.getDeclaredField(name).let {
            it.isAccessible = true
            requireNotNull(it.get(request))
        }

    private suspend fun journal(store: ScheduledFolderExportJournalStore, id: String) =
        (store.load(id) as ScheduledFolderJournalLoad.Found).journal

    private fun assertJournal(
        journal: ScheduledFolderExportJournal,
        capturing: ScheduledFolderExportJournal,
        plan: ExportArtifactPlan,
        states: List<ScheduledFolderArtifactState>,
    ) {
        assertEquals(ScheduledFolderJournalPhase.READY, journal.phase)
        assertEquals(capturing, journal.copy(phase = ScheduledFolderJournalPhase.CAPTURING,
            days = emptyList(), planSha256 = null))
        assertEquals(scheduledFolderImmutablePlanSha256(journal), journal.planSha256)
        val artifacts = journal.days.single().artifacts
        assertEquals(states, artifacts.map { it.state })
        assertEquals(plan.items.size, artifacts.size)
        plan.items.zip(artifacts).forEach { (expected, saved) ->
            assertEquals(expected.artifactId, saved.artifactId)
            assertEquals(expected.relativePath, saved.relativePath)
            assertEquals(expected.mediaType, saved.mediaType)
            assertEquals(expected.writeMode.name, saved.writeMode)
            assertEquals(expected.byteCount, saved.byteCount.toULong())
            assertEquals(expected.sha256, saved.sha256)
            assertArrayEquals(expected.content, Base64.getDecoder().decode(saved.contentBase64))
        }
    }

    private companion object {
        const val PROFILE_FOLDER = "content://synthetic/fresh-schedule"
        const val LIVE_FOLDER = "content://synthetic/live-folder"
    }
}
