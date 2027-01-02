package com.healthmd.data.export

import android.content.Context
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.clinic.ClinicLabOutcome
import com.healthmd.data.clinic.ClinicLabResultsSender
import com.healthmd.domain.billing.ClinicDataCatalog
import com.healthmd.domain.exportengine.ShadowExportDiagnosticSink
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HealthProviderCaptureAuthority
import com.healthmd.domain.model.HeartData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.RestorableHealthRepository
import com.healthmd.export.FakeHealthRepository
import io.mockk.every
import io.mockk.mockk
import java.io.File
import java.nio.file.Files
import java.time.LocalDate
import kotlin.time.Duration.Companion.hours
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Test

/** A stored clinic upload is resent only while it matches the patient's current choice. Synthetic data. */
class ClinicStoredUploadTest {
    private val day1 = LocalDate.of(2026, 7, 24)
    private val day2 = day1.plusDays(1)
    private val sleep = typeOf("sleep_total")
    private val heart = typeOf("resting_hr")
    private val root = Files.createTempDirectory("clinic-stored-upload-test").toFile()
    private val store = FileAPIExportOperationStore(mockk<Context> { every { noBackupFilesDir } returns root })
    private val uploads = mutableListOf<String>()
    private val reads = mutableListOf<LocalDate>()
    private var offline = false
    private var afterUpload: () -> Unit = {}
    private var chosen: Set<String>? = setOf(sleep, heart)

    /** The frozen settings of the profile: they still name both metrics after the choice changed. */
    private val settings = ExportSettings(
        exportTarget = ExportTarget.API_ENDPOINT,
        apiEndpointUrl = "https://clinic.example/healthmd",
        metricSelection = MetricSelectionState(setOf("sleep_total", "resting_hr")),
        executionEngineAuthorityIsFrozen = true,
    )

    @After fun cleanUp() { root.deleteRecursively() }

    private fun typeOf(metricId: String) = ClinicDataCatalog.metrics.entries.single { it.value.id == metricId }.key

    private val runner: APIEndpointExportRunner by lazy {
        val health = object : HealthRepository by FakeHealthRepository() {
            override suspend fun fetchHealthDataRange(
                dates: List<LocalDate>,
                dataTypes: com.healthmd.domain.model.DataTypeSelection,
                includeGranularData: Boolean,
                zoneId: java.time.ZoneId,
                pinnedCalendarDays: Boolean,
                sleepDayAttributionOverride: com.healthmd.domain.model.SleepDayAttributionOverride,
                detail: com.healthmd.domain.model.ExportDetailSelection,
            ): List<HealthData> = dates.map {
                reads += it
                HealthData(it, sleep = SleepData(totalDuration = 7.hours), heart = HeartData(restingHeartRate = 61.0))
                    .filtered(dataTypes)
            }
        }
        val pinned = object : HealthRepository by health, RestorableHealthRepository {
            override suspend fun captureProviderAuthority() = error("not used")
            override suspend fun restoreProviderAuthority(authority: HealthProviderCaptureAuthority) = health
        }
        APIEndpointExportRunner(
            healthRepository = pinned,
            envelopeBuilder = APIExportEnvelopeBuilder(JsonExporter()),
            jsonExporter = JsonExporter(),
            uploader = object : APIExportUploader {
                override suspend fun upload(endpointUrl: String, payload: String, authorizationHeader: String?,
                    requestHeaders: List<APIExportRequestHeader>): APIExportUploadResult {
                    if (offline) error("offline")
                    uploads += payload
                    afterUpload()
                    return APIExportUploadResult(202)
                }
            },
            credentialStore = object : APIExportCredentialStore {
                override suspend fun authorizationHeader(): String? = null
                override suspend fun hasAuthorization() = false
                override suspend fun saveAuthorization(value: String) = Unit
                override suspend fun clearAuthorization() = Unit
                override suspend fun requestHeaders(): List<APIExportRequestHeader> = emptyList()
            },
            operationStore = store,
            diagnosticSink = ShadowExportDiagnosticSink { },
            rawSnapshotService = mockk(relaxed = true),
            entitlements = mockk<EntitlementRepository> { every { clinicChosenTypes(any()) } answers { chosen } },
            labResults = mockk<ClinicLabResultsSender>(relaxed = true),
        ).also { it.clinicLabResults = { ClinicLabOutcome.SENT } }
    }

    private suspend fun export(vararg dates: LocalDate, id: String = ID, retry: Boolean = false): ExportResult =
        runner.exportDates(dates.toList(), settings, durableOperationId = id, durableSettingsSnapshotJson = "snapshot",
            requireExistingDurableOperation = retry)

    /** Prepares an upload that stays stored because the phone is offline. */
    private suspend fun prepareOffline(vararg dates: LocalDate, id: String = ID): DurableAPIExportOperation {
        offline = true
        val result = export(*dates, id = id)
        assertThat(result.retryOperationIds.keys).containsExactlyElementsIn(dates)
        offline = false
        reads.clear()
        return store.load(id)!!
    }

    /** One stored operation with a body per day, as the batching engine prepares them. */
    private suspend fun prepareTwoBatches(acknowledged: Int = 0, types: List<String>? = listOf(heart, sleep).sorted()) {
        val parts = listOf(day1, day2).map { prepareOffline(it, id = "part-$it") }
        store.create(parts[0].copy(operationId = ID, requestedDates = listOf(day1, day2), recordDates = setOf(day1, day2),
            batches = parts.mapIndexed { index, part -> part.batches.single().let {
                DurableAPIExportBatch(index, it.relativePath, it.ownerDates, it.bytes) } },
            clinicTypes = types, acknowledgedBatchCount = acknowledged))
        parts.forEach { store.delete(it.operationId) }
    }

    private fun record(body: String): JsonObject =
        Json.parseToJsonElement(body).jsonObject.getValue("records").jsonArray.single().jsonObject

    private fun storedBytes(): String =
        root.walkTopDown().filter { it.isFile && it.name.startsWith("body-") }.joinToString("") { it.readText() }

    @Test
    fun aNarrowedChoiceIsAppliedToAStoredUpload() = runTest {
        val stored = prepareOffline(day1)
        assertThat(stored.clinicTypes).containsExactlyElementsIn(listOf(sleep, heart).sorted()).inOrder()
        assertThat(record(stored.batches.single().bytes.decodeToString()).keys).containsAtLeast("sleep", "heart")
        assertThat(runner.needsFreshCapture(ID, settings)).isFalse()

        chosen = setOf(sleep)
        assertThat(runner.needsFreshCapture(ID, settings)).isTrue()
        val result = export(day1, retry = true)

        assertThat(result.isFullSuccess).isTrue()
        assertThat(record(uploads.single()).keys).contains("sleep")
        assertThat(record(uploads.single()).keys).doesNotContain("heart")
        // The replaced body is gone from disk too, and the new one is labelled with the new choice.
        assertThat(storedBytes()).isEqualTo(uploads.single())
        assertThat(store.load(ID)!!.clinicTypes).containsExactly(sleep)
    }

    @Test
    fun anUnchangedOrWiderChoiceResendsTheStoredBytes() = runTest {
        for (now in listOf(setOf(sleep, heart), setOf(sleep, heart, "steps"), setOf(sleep, heart, ClinicDataCatalog.LAB_RESULTS))) {
            chosen = setOf(sleep, heart)
            val stored = prepareOffline(day1).batches.single().bytes.decodeToString()
            chosen = now
            assertThat(export(day1, retry = true).isFullSuccess).isTrue()
            assertThat(uploads.single()).isEqualTo(stored)
            assertThat(reads).isEmpty()
            uploads.clear()
            store.delete(ID)
        }
    }

    @Test
    fun turningOffOnlyLabResultsKeepsTheStoredBytes() = runTest {
        chosen = setOf(sleep, ClinicDataCatalog.LAB_RESULTS)
        val stored = prepareOffline(day1).batches.single().bytes.decodeToString()
        chosen = setOf(sleep)
        assertThat(export(day1, retry = true).isFullSuccess).isTrue()
        assertThat(uploads.single()).isEqualTo(stored)
        assertThat(reads).isEmpty()
    }

    @Test
    fun anUploadStoredWithoutItsTypesIsCapturedAgainAndKeepsDeliveredDays() = runTest {
        prepareTwoBatches(acknowledged = 1, types = null)
        chosen = setOf(sleep)

        val result = export(day1, day2, retry = true)

        assertThat(reads).containsExactly(day2)
        assertThat(record(uploads.single()).keys).doesNotContain("heart")
        assertThat(result.successCount to result.totalCount).isEqualTo(2 to 2)
        assertThat(result.isFullSuccess).isTrue()
    }

    @Test
    fun aFailedNewCaptureLeavesOnlyTheUndeliveredDaysToRetry() = runTest {
        prepareTwoBatches(acknowledged = 1)
        chosen = setOf(sleep)
        offline = true

        val failed = export(day1, day2, retry = true)
        assertThat(failed.successCount to failed.totalCount).isEqualTo(1 to 2)
        assertThat(failed.retryOperationIds).containsExactly(day2, ID)
        assertThat(storedBytes()).doesNotContain("\"heart\"")

        offline = false
        assertThat(export(day2, retry = true).isFullSuccess).isTrue()
        assertThat(uploads).hasSize(1)
    }

    @Test
    fun aChoiceChangedBetweenTwoBatchesStopsTheRest() = runTest {
        prepareTwoBatches()
        afterUpload = { chosen = setOf(sleep) }

        val stopped = export(day1, day2, retry = true)

        assertThat(uploads).hasSize(1)
        assertThat(stopped.successCount).isEqualTo(1)
        assertThat(stopped.failedDateDetails.map { it.date to it.reason })
            .containsExactly(day2 to ExportFailureReason.ACCESS_DENIED)
        assertThat(stopped.retryOperationIds).isEmpty()
        assertThat(stopped.freshCaptureRetryDates).containsExactly(day2)
        assertThat(storedBytes()).isEmpty()

        // Even a retry that still names the removed operation reads the day again.
        assertThat(export(day2, retry = true).isFullSuccess).isTrue()
        assertThat(record(uploads.last()).keys).doesNotContain("heart")
    }

    @Test
    fun onlyLabResultsLeftRemovesTheStoredUpload() = runTest {
        prepareOffline(day1)
        chosen = setOf(ClinicDataCatalog.LAB_RESULTS)
        assertThat(export(day1, retry = true).isFullSuccess).isTrue()
        assertThat(uploads).isEmpty()
        assertThat(store.load(ID)).isNull()
    }

    @Test
    fun nothingChosenRemovesTheStoredUploadAndALaterChoiceCapturesAgain() = runTest {
        prepareOffline(day1)
        chosen = emptySet()
        val refused = export(day1, retry = true)
        assertThat(refused.failedDateDetails.map { it.reason }).containsExactly(ExportFailureReason.ACCESS_DENIED)
        assertThat(uploads).isEmpty()
        assertThat(storedBytes()).isEmpty()

        chosen = setOf(sleep)
        assertThat(export(day1, retry = true).isFullSuccess).isTrue()
        assertThat(record(uploads.single()).keys).doesNotContain("heart")
    }

    @Test
    fun aPersonalEndpointResendsTheExactStoredBytes() = runTest {
        chosen = null
        val stored = prepareOffline(day1)
        assertThat(stored.clinicTypes).isNull()
        assertThat(runner.needsFreshCapture(ID, settings)).isFalse()
        assertThat(File(root, "scheduled-api-export-v1").walkTopDown().single { it.name == "journal.json" }.readText())
            .doesNotContain("clinicTypes")

        assertThat(export(day1, retry = true).isFullSuccess).isTrue()
        assertThat(uploads.single()).isEqualTo(stored.batches.single().bytes.decodeToString())
        assertThat(reads).isEmpty()

        // A missing operation still never becomes a new capture.
        store.delete(ID)
        assertThat(export(day1, retry = true).successCount).isEqualTo(0)
        assertThat(reads).isEmpty()
    }

    private companion object {
        const val ID = "profile-api-clinic"
    }
}
