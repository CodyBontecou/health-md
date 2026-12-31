package com.healthmd.clinic

import com.healthmd.automation.AutomationReceiver
import com.healthmd.data.clinic.ClinicLabOutcome
import com.healthmd.data.clinic.ClinicLabResultsSender
import com.healthmd.data.clinicsync.ClinicSyncExportResult
import com.healthmd.data.clinicsync.clinicSyncResult
import com.healthmd.domain.billing.ClinicDataCatalog
import com.healthmd.domain.billing.ClinicDataChoice
import com.healthmd.domain.billing.ClinicSendScope
import com.healthmd.domain.billing.ClinicSponsorshipRecord
import com.healthmd.domain.labs.LabRecordsRead
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthMetrics
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.testing.TestModeHealthFixtures
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Daily-connection contract, "Lab results". */
class ClinicLabResultsTest {
    private val labs = ClinicDataCatalog.LAB_RESULTS
    private val today = LocalDate.of(2026, 12, 30)
    private val sent = mutableListOf<Pair<String, String>>()

    private fun sender(read: LabRecordsRead, deliver: suspend (String, String) -> Unit = { to, body -> sent += to to body }) =
        ClinicLabResultsSender({ read }, deliver, { Instant.parse("2026-12-30T12:00:00Z") }, { ZoneId.of("UTC") })

    @Test fun labResultsAreAPrivateTypeOfTheirOwnAndNeverInTheDailyExport() {
        assertTrue(labs in ClinicDataCatalog.ids && ClinicDataCatalog.isPrivate(labs))
        assertFalse("android.medical_resources" in ClinicDataCatalog.ids)
        assertTrue(ClinicDataCatalog.categories.none { labs in ClinicDataCatalog.inCategory(it) })
        assertEquals(emptySet<String>(), ClinicDataCatalog.metricIds(listOf(labs)))
        assertEquals(setOf("steps"), ClinicDataCatalog.metricIds(listOf("steps", labs, "android.medical_resources")))
        val everything = ExportSettings(metricSelection = MetricSelectionState(enabledMetrics = HealthMetrics.allMetrics.map { it.id }.toSet()))
        val scoped = ClinicSendScope.restrict(everything, ClinicDataCatalog.ids)
        assertFalse(scoped.dataTypes.medicalResources)
        assertFalse("medical_resources" in scoped.metricSelection.enabledMetrics)
    }

    @Test fun aStoredChoiceOfWholeMedicalRecordsIsDroppedAndTheClinicTold() = runTest {
        val f = ClinicTestFixtures()
        val api = f.API()
        val storage = ClinicTestFixtures.Storage(Json.encodeToString(ClinicSponsorshipRecord.serializer(), ClinicSponsorshipRecord(f.installation)))
        f.manager(backgroundScope, api, storage).let { f.join(it); it.setSharingAuthorized(true) }
        val before = Json.decodeFromString<ClinicSponsorshipRecord>(requireNotNull(storage.value))
        storage.value = Json.encodeToString(ClinicSponsorshipRecord.serializer(), before.copy(selectionReportPending = false,
            choice = before.choice?.copy(types = listOf("android.medical_resources", "steps"), added = listOf("android.medical_resources"))))

        val manager = f.manager(backgroundScope, api, storage)
        assertEquals(listOf("steps"), manager.status.value.choice?.types)
        assertEquals(emptyList<String>(), manager.status.value.choice?.added)
        manager.setManagedProfileId("p") // Any write keeps the dropped type out of storage.
        val after = Json.decodeFromString<ClinicSponsorshipRecord>(requireNotNull(storage.value))
        assertTrue(after.selectionReportPending)
        assertFalse("android.medical_resources" in requireNotNull(storage.value))
        assertEquals("nothing else changes", ClinicDataChoice(types = listOf("steps")), ClinicDataChoice(types = listOf("steps")).withoutRetired())
    }

    @Test fun sendsTheLast90DaysAsItsOwnMessage() = runTest {
        val outcome = sender(LabRecordsRead.Records(TestModeHealthFixtures.labRecords(today))).send("https://intake.clinic.example/upload")
        assertEquals(ClinicLabOutcome.SENT, outcome)
        val (endpoint, body) = sent.single()
        assertEquals("https://intake.clinic.example/upload", endpoint)
        val message = Json.parseToJsonElement(body).jsonObject
        assertEquals("2026-10-02", message.getValue("window").jsonObject.getValue("start").jsonPrimitive.content)
        assertEquals(4, message.getValue("results").jsonArray.size)
    }

    @Test fun nothingToSendIsNotAFailureAndFailuresAreNotHidden() = runTest {
        assertEquals(ClinicLabOutcome.NOTHING_TO_SEND, sender(LabRecordsRead.Records(emptyList())).send("e"))
        assertEquals(ClinicLabOutcome.NOTHING_TO_SEND, sender(LabRecordsRead.Unavailable).send("e"))
        assertEquals(ClinicLabOutcome.NOTHING_TO_SEND, sender(LabRecordsRead.NotAllowed).send("e"))
        assertEquals(ClinicLabOutcome.FAILED, sender(LabRecordsRead.Failed).send("e"))
        assertTrue(sent.isEmpty())
        val records = LabRecordsRead.Records(TestModeHealthFixtures.labRecords(today))
        var attempts = 0
        assertEquals(ClinicLabOutcome.FAILED, sender(records) { _, _ -> attempts++; throw java.io.IOException("synthetic") }.send("e"))
        assertEquals("never retried by itself", 1, attempts)
        assertTrue(runCatching { sender(records) { _, _ -> throw CancellationException() }.send("e") }.exceptionOrNull() is CancellationException)
    }

    @Test fun aRefreshWithoutItsLabResultsIsNotReportedAsSent() {
        val ok = AutomationReceiver.RESULT_SUCCESS
        val failed = AutomationReceiver.RESULT_FAILURE
        assertEquals(ClinicSyncExportResult.SENT, clinicSyncResult(ok, null, false))
        assertEquals(ClinicSyncExportResult.SENT_WITHOUT_LABS, clinicSyncResult(ok, ExportFailureReason.LAB_RESULTS_NOT_SENT.name, true))
        assertEquals(ClinicSyncExportResult.SENT_WITHOUT_LABS, clinicSyncResult(ok, ExportFailureReason.NO_HEALTH_DATA.name, true))
        assertEquals(ClinicSyncExportResult.FAILED, clinicSyncResult(failed, ExportFailureReason.LAB_RESULTS_NOT_SENT.name, true))
        assertEquals(ClinicSyncExportResult.NO_LAB_RESULTS, clinicSyncResult(failed, ExportFailureReason.LAB_RESULTS_NONE.name, false))
    }
}
