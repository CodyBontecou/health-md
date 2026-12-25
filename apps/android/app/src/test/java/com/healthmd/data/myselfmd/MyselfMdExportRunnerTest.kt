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
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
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

    /** Synthetic days without Health data. */
    private val emptyDays = mutableSetOf<LocalDate>()
    private var firstRecord: LocalDate? = null

    private fun runner(policy: DistributionPolicy = DistributionPolicy.play()): MyselfMdExportRunner {
        val gateway = AgentDataGatewayExportRunner(
            captureSource = object : AgentDataGatewayCaptureSource {
                override fun isBeforeFirstUnlock() = false
                override suspend fun capture(date: LocalDate, settings: ExportSettings) =
                    if (date in emptyDays) HealthData(date) else HealthData(date, activity = ActivityData(steps = 100))
            },
            gatewayClient = AgentDataGatewayUploadClient(client = OkHttpClient(), maxAttempts = 1, backoffMillis = { 0 }),
            jsonExporter = JsonExporter(),
            dailyAggregatePlanner = LocalDailyAggregateExportPlanner { _, _ -> LocalDailyAggregatePlanningResult.Legacy },
        )
        val api = MyselfMdApiClient(OkHttpClient(), server.url("/"))
        // "Today" is the day after the run's last day, so yesterday is 2026-03-17.
        gateway.clock = Clock.fixed(Instant.parse("2026-03-18T12:00:00Z"), ZoneOffset.UTC)
        return MyselfMdExportRunner(gateway, connections, runs, policy, api) { firstRecord }.also {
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

    private fun connectWithHistory(range: MyselfMdHistoryRange) = connections.save(
        profileId,
        MyselfMdConnectionRecord(
            connectionId = "conn_synthetic", accountLabel = "a•••@example.com", connectedAtMillis = 0, historyRange = range,
        ),
        credential,
    )

    /** Answers every request; `refuse` picks the ingest answer for a request body. */
    private fun serve(earliestDate: String? = null, refuse: (String) -> MockResponse? = { null }) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.method == "GET" && request.path == "/v1/connection" -> MockResponse().setResponseCode(200).setBody(
                    """{"account":{"email":"a•••@example.com"},"backfill":{"earliest_date":""" +
                        (earliestDate?.let { "\"$it\"" } ?: "null") + "}}",
                )
                request.path == "/v1/ingest" -> refuse(request.body.snapshot().utf8()) ?: accepted()
                else -> MockResponse().setResponseCode(404)
            }
        }
    }

    /** The ingest requests in order: owner date found in the body, and the upload purpose. */
    private var taken = 0

    private fun ingests(): List<Pair<String, String?>> = (taken until server.requestCount).mapNotNull {
        taken++
        val request = server.takeRequest(1, TimeUnit.SECONDS)!!
        if (request.path != "/v1/ingest") return@mapNotNull null
        val body = request.body.readUtf8()
        val day = Regex("""20\d\d-\d\d-\d\d""").find(body)!!.value
        day to request.getHeader("Myselfmd-Upload")
    }

    @Test
    fun historySendsNewestFirstAsBackfillAfterTheRunsOwnDays() = runTest {
        connectWithHistory(MyselfMdHistoryRange.MONTH)
        serve()

        val ownDay = listOf(LocalDate.of(2026, 3, 17))
        runner().exportDates(ownDay, settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        val sent = ingests()
        assertThat(sent.first()).isEqualTo("2026-03-17" to "scheduled")
        // Yesterday was the run's own day: history starts the day before, newest first.
        assertThat(sent.drop(1).take(3)).containsExactly(
            "2026-03-16" to "backfill", "2026-03-15" to "backfill", "2026-03-14" to "backfill",
        ).inOrder()
        assertThat(sent).hasSize(30)
        assertThat(sent.last()).isEqualTo("2026-02-16" to "backfill")
        val record = connections.records.value.getValue(profileId)
        assertThat(record.historyFrom).isEqualTo("2026-02-16")
        assertThat(record.historyNext).isNull()
        // One Recent runs row counts the run's day and its history days.
        assertThat(runs.recorded.single().sentDayCount).isEqualTo(30)
    }

    @Test
    fun progressIsOneBarForTheRunsOwnDayAndItsHistory() = runTest {
        connectWithHistory(MyselfMdHistoryRange.MONTH)
        serve()
        val progress = mutableListOf<Pair<Int, Int>>()

        runner().exportDates(
            listOf(LocalDate.of(2026, 3, 17)), settings, profileId, AutomationRun.Trigger.MANUAL,
            onProgress = { current, total, _ -> progress += current to total }, now = { now },
        )

        // The run's own day doesn't fill the bar while history may follow; history counts on after
        // it, and the own day heading the plan is counted once (1 + 29 days).
        assertThat(progress.first()).isEqualTo(1 to 2)
        assertThat(progress.drop(1).first()).isEqualTo(2 to 30)
        assertThat(progress.last()).isEqualTo(30 to 30)
        assertThat(progress.map { it.first }).isInOrder()
    }

    @Test
    fun withoutHistoryTheRunsOwnDaysFillTheBar() = runTest {
        connect()
        serve()
        val progress = mutableListOf<Pair<Int, Int>>()

        runner().exportDates(
            listOf(LocalDate.of(2026, 3, 17)), settings, profileId, AutomationRun.Trigger.MANUAL,
            onProgress = { current, total, _ -> progress += current to total }, now = { now },
        )

        assertThat(progress).containsExactly(1 to 1)
    }

    @Test
    fun backgroundRunsSendAtMostAMonthOfHistory() = runTest {
        connectWithHistory(MyselfMdHistoryRange.YEAR)
        serve()

        runner().exportDates(listOf(LocalDate.of(2026, 3, 17)), settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        // 31 history days were planned through; one was the run's own day.
        assertThat(ingests()).hasSize(31)
        assertThat(connections.records.value.getValue(profileId).historyNext).isEqualTo("2026-02-14")
    }

    @Test
    fun historyStopsAtStorageFullAndTheNextRunResumes() = runTest {
        connectWithHistory(MyselfMdHistoryRange.MONTH)
        val fullDay = "2026-03-14"
        var full = true
        serve { body ->
            if (full && fullDay in body) MockResponse().setResponseCode(403).setBody("""{"error":"quota_exceeded"}""") else null
        }

        runner().exportDates(listOf(LocalDate.of(2026, 3, 17)), settings, profileId, AutomationRun.Trigger.MANUAL, now = { now })

        assertThat(connections.records.value.getValue(profileId).historyNext).isEqualTo(fullDay)
        assertThat(runs.recorded.single().outcome).isEqualTo(AutomationRun.Outcome.STORAGE_FULL)
        ingests()

        full = false
        runner().exportDates(listOf(LocalDate.of(2026, 3, 17)), settings, profileId, AutomationRun.Trigger.MANUAL, now = { now })

        val resumed = ingests()
        assertThat(resumed[0]).isEqualTo("2026-03-17" to "manual")
        assertThat(resumed[1]).isEqualTo(fullDay to "backfill")
        assertThat(connections.records.value.getValue(profileId).historyNext).isNull()
        assertThat(runs.recorded.last().outcome).isEqualTo(AutomationRun.Outcome.SENT)
    }

    @Test
    fun historySkipsDaysWithoutHealthDataAndHonorsThePlansEarliestDate() = runTest {
        connectWithHistory(MyselfMdHistoryRange.EVERYTHING)
        firstRecord = LocalDate.of(2025, 1, 1)
        emptyDays += LocalDate.of(2026, 3, 15)
        serve(earliestDate = "2026-03-13")

        runner().exportDates(listOf(LocalDate.of(2026, 3, 17)), settings, profileId, AutomationRun.Trigger.MANUAL, now = { now })

        assertThat(ingests().map { it.first })
            .containsExactly("2026-03-17", "2026-03-16", "2026-03-14", "2026-03-13").inOrder()
        val record = connections.records.value.getValue(profileId)
        assertThat(record.historyFrom).isEqualTo("2026-03-13")
        assertThat(record.historyNext).isNull()
    }

    @Test
    fun theHistoryLimitStopsTheRunAndEndsHistoryAtTheRefusedDay() = runTest {
        connectWithHistory(MyselfMdHistoryRange.MONTH)
        val refused = "2026-03-14"
        serve { body ->
            if (refused in body) {
                MockResponse().setResponseCode(403).setBody(
                    """{"schema":"myselfmd.transport_error","schema_version":1,"error":"history_limit",""" +
                        """"reason":"history_limit","fix_url":"https://myself.md/cloud/apps"}""",
                )
            } else {
                null
            }
        }

        val result = runner().exportDates(
            listOf(LocalDate.of(2026, 3, 17)), settings, profileId, AutomationRun.Trigger.MANUAL, now = { now },
        )

        // No automatic retry: nothing older than the refused day is asked for.
        assertThat(ingests().map { it.first }).containsExactly("2026-03-17", "2026-03-16", "2026-03-15", refused).inOrder()
        assertThat(result.failedDateDetails.map { it.reason })
            .containsExactly(ExportFailureReason.MYSELFMD_HISTORY_LIMIT)
        val run = runs.recorded.single()
        assertThat(run.outcome).isEqualTo(AutomationRun.Outcome.HISTORY_LIMIT)
        assertThat(run.fix).isEqualTo(AutomationRun.Fix.OPEN_APPS_AND_STORAGE)
        assertThat(run.sentDayCount).isEqualTo(3)
        assertThat(run.unsentDates).containsExactly(refused)
        val record = connections.records.value.getValue(profileId)
        assertThat(record.historyNext).isNull()
        assertThat(record.historyFrom).isEqualTo("2026-03-15")
        assertThat(record.isSignedOut).isFalse()

        // The next run sends only its own day: history is over.
        runner().exportDates(listOf(LocalDate.of(2026, 3, 17)), settings, profileId, AutomationRun.Trigger.MANUAL, now = { now })
        assertThat(ingests()).containsExactly("2026-03-17" to "manual")
    }

    @Test
    fun anyOther403IsStillStorageFullEvenWithAHistoryLimitReason() = runTest {
        connect()
        server.enqueue(MockResponse().setResponseCode(403).setBody("""{"reason":"history_limit"}"""))

        runner().exportDates(days, settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        assertThat(runs.recorded.single().outcome).isEqualTo(AutomationRun.Outcome.STORAGE_FULL)
    }

    @Test
    fun historyWaitsWhileTheRunsOwnDaysAreRefused() = runTest {
        connectWithHistory(MyselfMdHistoryRange.MONTH)
        serve { MockResponse().setResponseCode(403).setBody("""{"error":"quota_exceeded"}""") }

        runner().exportDates(listOf(LocalDate.of(2026, 3, 17)), settings, profileId, AutomationRun.Trigger.SCHEDULED, now = { now })

        assertThat(ingests()).hasSize(1)
        // Not planned yet: the first run that can send plans it.
        assertThat(connections.records.value.getValue(profileId).historyQueuedAtMillis).isNull()
    }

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
