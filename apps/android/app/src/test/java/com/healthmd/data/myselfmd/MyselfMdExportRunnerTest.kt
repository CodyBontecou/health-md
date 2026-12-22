package com.healthmd.data.myselfmd

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.automationrun.AutomationRunRepository
import com.healthmd.data.export.AgentDataGatewayCaptureSource
import com.healthmd.data.export.AgentDataGatewayExportRunner
import com.healthmd.data.export.AgentDataGatewayUploadClient
import com.healthmd.data.export.JsonExporter
import com.healthmd.domain.automationrun.AutomationRun
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import java.time.LocalDate
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Before
import org.junit.Test

/** Synthetic data only: one step count per day, a made-up credential, a local server. */
class MyselfMdExportRunnerTest {

    private lateinit var server: MockWebServer
    private val days = listOf(LocalDate.of(2026, 3, 15), LocalDate.of(2026, 3, 16), LocalDate.of(2026, 3, 17))
    private val profileId = "6f1c2b3a-0000-4000-8000-000000000001"
    private val credential = "mup_synthetic_credential_0001"
    private val now = 1_773_600_000_000L

    private val connections = FakeConnections()
    private val runs = FakeRuns()

    // Markdown only, raw mode: the runner must still send JSON records.
    private val settings = ExportSettings(
        exportFormats = setOf(ExportFormat.MARKDOWN),
        exportFormat = ExportFormat.MARKDOWN,
    )

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() = server.shutdown()

    private fun runner(policy: DistributionPolicy = DistributionPolicy.play()): MyselfMdExportRunner {
        val gateway = AgentDataGatewayExportRunner(
            captureSource = object : AgentDataGatewayCaptureSource {
                override fun isBeforeFirstUnlock() = false
                override suspend fun capture(date: LocalDate, settings: ExportSettings) =
                    HealthData(date, activity = ActivityData(steps = 100))
            },
            gatewayClient = AgentDataGatewayUploadClient(client = OkHttpClient(), maxAttempts = 1, backoffMillis = { 0 }),
            jsonExporter = JsonExporter(),
            dailyAggregatePlanner = LocalDailyAggregateExportPlanner { _, _ -> LocalDailyAggregatePlanningResult.Legacy },
        )
        val api = MyselfMdApiClient(OkHttpClient(), server.url("/"))
        return MyselfMdExportRunner(gateway, connections, runs, policy, api).also {
            it.baseUrlOverride = server.url("/").toString()
        }
    }

    private fun connect() = connections.save(
        profileId,
        MyselfMdConnectionRecord(connectionId = "conn_synthetic", accountLabel = "a•••@example.com", connectedAtMillis = 0),
        credential,
    )

    private fun accepted() = MockResponse().setResponseCode(200).setBody(
        """{"schema":"healthmd.agent_ingest_response","schema_version":1,"outcome":"accepted",
            "stored":{"revision_id":"0000000000000000000000000000000000000000000000000000000000000000",
                      "byte_count":1,"completeness":{"type":"complete"}}}""",
    )

    @Test
    fun sendsRecordsWithTheUploadCredentialAndRecordsASentRun() = runTest {
        connect()
        repeat(days.size) { server.enqueue(accepted()) }

        val result = runner().exportDates(days, settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        assertThat(result.target).isEqualTo(ExportTarget.MYSELF_MD)
        assertThat(result.successCount).isEqualTo(3)
        val request = server.takeRequest(1, TimeUnit.SECONDS)!!
        assertThat(request.path).isEqualTo("/v1/ingest")
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer $credential")
        assertThat(request.getHeader("Myselfmd-Upload")).isEqualTo("scheduled")
        val run = runs.recorded.single()
        assertThat(run.automationId).isEqualTo(profileId)
        assertThat(run.destination).isEqualTo(AutomationRun.Destination.MYSELF_MD)
        assertThat(run.outcome).isEqualTo(AutomationRun.Outcome.SENT)
        assertThat(run.sentDayCount).isEqualTo(3)
    }

    @Test
    fun storageFullStopsTheRunAndKeepsTheRestForTheNextRun() = runTest {
        connect()
        server.enqueue(accepted())
        server.enqueue(MockResponse().setResponseCode(403).setBody("""{"error":"quota_exceeded"}"""))

        val result = runner().exportDates(days, settings, profileId, AutomationRun.Trigger.MANUAL, now = { now })

        // Two requests: no retry after 403, nothing sent after the stop.
        assertThat(server.requestCount).isEqualTo(2)
        assertThat(result.failedDateDetails.map { it.reason }.toSet())
            .containsExactly(ExportFailureReason.MYSELFMD_STORAGE_FULL)
        val run = runs.recorded.single()
        assertThat(run.outcome).isEqualTo(AutomationRun.Outcome.STORAGE_FULL)
        assertThat(run.fix).isEqualTo(AutomationRun.Fix.MANAGE_STORAGE)
        assertThat(run.unsentDates).containsExactly("2026-03-16", "2026-03-17").inOrder()
        assertThat(connections.records.value.getValue(profileId).isSignedOut).isFalse()
    }

    @Test
    fun guardianConsentIsItsOwnStopKeyedOffTheErrorField() = runTest {
        connect()
        server.enqueue(
            MockResponse().setResponseCode(403).setBody(
                """{"schema":"myselfmd.transport_error","error":"consent_required",""" +
                    """"reason":"guardian_consent_required","fix_url":"https://myself.md/cloud/family"}""",
            ),
        )

        val result = runner().exportDates(days, settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        assertThat(server.requestCount).isEqualTo(1)
        assertThat(result.failedDateDetails.map { it.reason }.toSet())
            .containsExactly(ExportFailureReason.MYSELFMD_CONSENT_REQUIRED)
        val run = runs.recorded.single()
        assertThat(run.outcome).isEqualTo(AutomationRun.Outcome.CONSENT_REQUIRED)
        assertThat(run.fix).isEqualTo(AutomationRun.Fix.ASK_GUARDIAN)
        assertThat(run.unsentDayCount).isEqualTo(3)
        // Consent isn't a sign-in problem: the connection stays signed in.
        assertThat(connections.records.value.getValue(profileId).isSignedOut).isFalse()
    }

    @Test
    fun aForbiddenWithAnotherErrorIsStillStorageFull() = runTest {
        connect()
        server.enqueue(MockResponse().setResponseCode(403).setBody("""{"reason":"consent_required"}"""))

        runner().exportDates(days, settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        assertThat(runs.recorded.single().outcome).isEqualTo(AutomationRun.Outcome.STORAGE_FULL)
    }

    @Test
    fun unauthorizedMarksTheConnectionSignedOut() = runTest {
        connect()
        server.enqueue(MockResponse().setResponseCode(401))

        runner().exportDates(days, settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        assertThat(server.requestCount).isEqualTo(1)
        assertThat(runs.recorded.single().outcome).isEqualTo(AutomationRun.Outcome.SIGNED_OUT)
        assertThat(connections.records.value.getValue(profileId).signedOutAtMillis).isEqualTo(now)
    }

    @Test
    fun signedOutConnectionSendsNothingAndRecordsASignedOutRun() = runTest {
        connect()
        connections.update(profileId) { it.copy(signedOutAtMillis = 1) }

        val result = runner().exportDates(days, settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        assertThat(server.requestCount).isEqualTo(0)
        assertThat(result.failedDateDetails.map { it.reason }.toSet())
            .containsExactly(ExportFailureReason.MYSELFMD_SIGNED_OUT)
        val run = runs.recorded.single()
        assertThat(run.outcome).isEqualTo(AutomationRun.Outcome.SIGNED_OUT)
        assertThat(run.fix).isEqualTo(AutomationRun.Fix.SIGN_IN)
        assertThat(run.unsentDayCount).isEqualTo(3)
    }

    @Test
    fun fdroidNeverSends() = runTest {
        connect()

        val result = runner(DistributionPolicy.fdroid())
            .exportDates(days, settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        assertThat(server.requestCount).isEqualTo(0)
        assertThat(result.successCount).isEqualTo(0)
        assertThat(runs.recorded).isEmpty()
    }

    @Test
    fun forgettingAnAutomationRevokesItAndDeletesItsRuns() = runTest {
        connect()
        server.enqueue(MockResponse().setResponseCode(204))

        runner().forgetAutomation(profileId)

        val request = server.takeRequest(1, TimeUnit.SECONDS)!!
        assertThat(request.method).isEqualTo("DELETE")
        assertThat(request.path).isEqualTo("/v1/connection")
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer $credential")
        assertThat(connections.credential(profileId)).isNull()
        assertThat(runs.deleted).containsExactly(profileId)
    }

    @Test
    fun forgettingStillRemovesTheConnectionWhenRevokeFails() = runTest {
        connect()
        server.enqueue(MockResponse().setResponseCode(500))

        runner().forgetAutomation(profileId)

        assertThat(connections.credential(profileId)).isNull()
        assertThat(connections.records.value).isEmpty()
    }

    private class FakeConnections : MyselfMdConnectionStore {
        private val credentials = mutableMapOf<String, String>()
        override val records: MutableStateFlow<Map<String, MyselfMdConnectionRecord>> = MutableStateFlow(emptyMap())
        override fun deviceId() = "device-synthetic"
        override fun credential(profileId: String) = credentials[profileId]
        override fun save(profileId: String, record: MyselfMdConnectionRecord, credential: String) {
            credentials[profileId] = credential
            records.value = records.value + (profileId to record)
        }
        override fun update(profileId: String, transform: (MyselfMdConnectionRecord) -> MyselfMdConnectionRecord) {
            val record = records.value[profileId] ?: return
            records.value = records.value + (profileId to transform(record))
        }
        override fun remove(profileId: String) {
            credentials -= profileId
            records.value = records.value - profileId
        }
    }

    private class FakeRuns : AutomationRunRepository {
        val recorded = mutableListOf<AutomationRun>()
        val deleted = mutableListOf<String>()
        override fun recent(automationId: String, limit: Int): Flow<List<AutomationRun>> = flowOf(recorded)
        override suspend fun record(run: AutomationRun) { recorded += run }
        override suspend fun deleteAutomation(automationId: String) { deleted += automationId }
    }
}
