package com.healthmd.data.clinic

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.billing.ClinicSponsorshipStatus
import com.healthmd.data.myselfmd.MyselfMdApiClient
import com.healthmd.data.myselfmd.MyselfMdConnectionRecord
import com.healthmd.data.myselfmd.MyselfMdConnectionStore
import com.healthmd.domain.billing.ClinicDataType
import com.healthmd.domain.billing.ClinicGrace
import com.healthmd.domain.billing.ClinicManagedChoices
import com.healthmd.domain.billing.ClinicPolicy
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Before
import org.junit.Test

/** The cloud clinic report (myself.md docs/cloud/clinic-connections.md): its body and when it is sent. */
class ClinicCloudReporterTest {
    private lateinit var server: MockWebServer
    private val connections = FakeConnections()
    private val storage = MemoryStorage()
    private val zone = ZoneId.of("America/Sao_Paulo")
    private var now = Instant.parse("2026-12-21T12:34:56Z").toEpochMilli()

    @Before fun setUp() { server = MockWebServer().apply { start() } }
    @After fun tearDown() = server.shutdown()

    private fun reporter() = ClinicCloudReporter(connections, MyselfMdApiClient(OkHttpClient(), server.url("/")),
        storage, { zone }, { now }, emptyList())

    private val policy = ClinicPolicy("clinic_example", "primary", 2,
        listOf(ClinicDataType.SLEEP, ClinicDataType.HEART_RATE, ClinicDataType.STEPS, ClinicDataType.WORKOUTS),
        "07:00", patientMayChange = true, refreshRequests = true, locale = "en",
        returnURL = "https://App.Clinic.example")

    private fun active(sharing: Boolean = true) = ClinicSponsorshipStatus(
        configured = true, active = true, clinicName = " Example Clinic ",
        endpoint = "https://Intake.Clinic.example:8443/healthmd/v1?ignored", sharingAuthorized = sharing,
        policy = policy, choices = ClinicManagedChoices(disabled = setOf(ClinicDataType.WORKOUTS)),
        managedProfileId = "managed", hasMembership = true, clinicId = "clinic_example")

    private fun facts(status: ClinicSponsorshipStatus = active(), refresh: Boolean = true, lastSent: Long? = null) =
        ClinicCloudReportFacts(status, refresh, lastSent, Instant.parse("2026-12-02T02:00:00Z").toEpochMilli())

    private fun connect(profileId: String = "cloud-1", connectedAt: Long = 1L) = connections.save(profileId,
        MyselfMdConnectionRecord("conn-$profileId", "owner", connectedAt), "mup_synthetic_$profileId")

    private fun take(): RecordedRequest = requireNotNull(server.takeRequest(1, java.util.concurrent.TimeUnit.SECONDS))

    @Test fun bodyCarriesOnlyConnectionFactsInTheStrictSchema() = runTest {
        connect()
        server.enqueue(MockResponse().setBody("""{"connection_id":"conn-cloud-1","clinics":1}"""))
        assertThat(reporter().report(facts(lastSent = Instant.parse("2026-12-21T07:42:10Z").toEpochMilli()))).isTrue()

        val request = take()
        assertThat(request.method).isEqualTo("PUT")
        assertThat(request.path).isEqualTo("/v1/connection/clinics")
        assertThat(request.getHeader("Authorization")).isEqualTo("Bearer mup_synthetic_cloud-1")
        val body = request.body.readUtf8()
        assertThat(body).isEqualTo(
            """{"clinics":[{"clinic_id":"clinic_example","clinic_name":"Example Clinic",""" +
                """"endpoint_host":"intake.clinic.example","joined_on":"2026-12-01",""" +
                """"data":["sleep","heart_rate","steps"],"send_at":"07:00","sharing":"on",""" +
                """"fresh_data_on_request":true,"last_sent_hour":"2026-12-21T07:00:00Z",""" +
                """"grace_ends_on":null,"return_url":"https://app.clinic.example/"}]}""",
        )
        val entry = Json.parseToJsonElement(body).jsonObject["clinics"]!!.jsonArray.single().jsonObject
        assertThat(entry.keys).hasSize(11)
        assertThat(body.length).isLessThan(16 * 1024)
    }

    @Test fun nothingIsSentWithoutACloudConnectionOrAfterSignOut() = runTest {
        assertThat(reporter().report(facts())).isTrue()
        connect()
        connections.update("cloud-1") { it.copy(signedOutAtMillis = 5L) }
        assertThat(reporter().report(facts())).isTrue()
        assertThat(server.requestCount).isEqualTo(0)
    }

    @Test fun sendsOnceAfterConnectingThenOnlyWhenSomethingChanges() = runTest {
        val reporter = reporter()
        assertThat(reporter.report(facts())).isTrue()
        connect()
        repeat(4) { server.enqueue(MockResponse().setBody("{}")) }
        reporter.report(facts())
        reporter.report(facts())
        assertThat(server.requestCount).isEqualTo(1)

        // Sharing off, refresh requests off, a new send: each is reported.
        reporter.report(facts(active(sharing = false)))
        reporter.report(facts(active(sharing = false), refresh = false))
        reporter.report(facts(active(sharing = false), refresh = false, lastSent = now))
        assertThat(server.requestCount).isEqualTo(4)
        val bodies = (1..4).map { take().body.readUtf8() }
        assertThat(bodies[1]).contains("\"sharing\":\"paused\"")
        assertThat(bodies[2]).contains("\"fresh_data_on_request\":false")
        assertThat(bodies[3]).contains("\"last_sent_hour\":\"2026-12-21T12:00:00Z\"")
    }

    @Test fun clinicEndingReportsTheGracePeriodThenClears() = runTest {
        connect()
        repeat(3) { server.enqueue(MockResponse().setBody("{}")) }
        val reporter = reporter()
        reporter.report(facts())
        val ended = ClinicSponsorshipStatus(configured = true,
            grace = ClinicGrace.startingAt("Example Clinic", now))
        reporter.report(facts(ended))
        now += ClinicGrace.PERIOD_MILLISECONDS
        reporter.report(facts(ended))

        take()
        val grace = take().body.readUtf8()
        assertThat(grace).contains("\"sharing\":\"paused\"")
        assertThat(grace).contains("\"fresh_data_on_request\":false")
        assertThat(grace).contains("\"grace_ends_on\":\"2027-01-04\"")
        assertThat(take().body.readUtf8()).isEqualTo("""{"clinics":[]}""")
    }

    @Test fun disconnectClearsAtOnceWithoutGrace() = runTest {
        connect()
        repeat(2) { server.enqueue(MockResponse().setBody("{}")) }
        val reporter = reporter()
        reporter.report(facts())
        reporter.report(facts(ClinicSponsorshipStatus(configured = true)))
        take()
        assertThat(take().body.readUtf8()).isEqualTo("""{"clinics":[]}""")
    }

    @Test fun lapsedGrantWhileStillAMemberKeepsTheEntryPaused() = runTest {
        connect()
        repeat(2) { server.enqueue(MockResponse().setBody("{}")) }
        val reporter = reporter()
        reporter.report(facts())
        // The grant expired (no renewal yet): still a member, so not an empty list.
        val lapsed = active().copy(active = false, policy = null)
        reporter.report(facts(lapsed))
        take()
        val paused = take().body.readUtf8()
        assertThat(paused).contains("\"clinic_id\":\"clinic_example\"")
        assertThat(paused).contains("\"sharing\":\"paused\"")
        assertThat(paused).contains("\"fresh_data_on_request\":false")
        assertThat(paused).contains("\"grace_ends_on\":null")
        // Renewed: on again, same joined_on.
        server.enqueue(MockResponse().setBody("{}"))
        reporter.report(facts())
        assertThat(take().body.readUtf8()).contains("\"sharing\":\"on\"")
    }

    @Test fun leavingSendsTheEmptyListOnceEvenIfTheLastReportFailed() = runTest {
        connect()
        server.enqueue(MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AT_START))
        server.enqueue(MockResponse().setBody("{}"))
        val reporter = reporter()
        assertThat(reporter.report(facts())).isFalse()
        // Left before the retry: nothing was stored, the empty list still goes once.
        assertThat(reporter.report(facts(ClinicSponsorshipStatus(configured = true)))).isTrue()
        assertThat(reporter.report(facts(ClinicSponsorshipStatus(configured = true)))).isTrue()
        assertThat(server.requestCount).isEqualTo(2)
        take()
        assertThat(take().body.readUtf8()).isEqualTo("""{"clinics":[]}""")
    }

    @Test fun joinedOnStaysWhenTheManagedProfileIsRecreatedAndResetsForANewClinic() = runTest {
        connect()
        repeat(2) { server.enqueue(MockResponse().setBody("{}")) }
        val reporter = reporter()
        reporter.report(facts())
        assertThat(take().body.readUtf8()).contains("\"joined_on\":\"2026-12-01\"")
        val recreated = ClinicCloudReportFacts(active(sharing = false), true, null,
            Instant.parse("2026-12-20T15:00:00Z").toEpochMilli())
        reporter.report(recreated)
        assertThat(take().body.readUtf8()).contains("\"joined_on\":\"2026-12-01\"")
        // Another clinic: its own joined_on.
        server.enqueue(MockResponse().setBody("{}"))
        reporter.report(recreated.copy(status = active().copy(clinicId = "clinic_other")))
        assertThat(take().body.readUtf8()).contains("\"joined_on\":\"2026-12-20\"")
    }

    @Test fun v1ClinicWithoutAPolicyIsNotReported() = runTest {
        connect()
        reporter().report(facts(active().copy(policy = null)))
        assertThat(server.requestCount).isEqualTo(0)
    }

    @Test fun refusedBodyIsNotSentAgain() = runTest {
        connect()
        server.enqueue(MockResponse().setResponseCode(400).setBody("""{"error":"invalid_request","message":"clinic_name"}"""))
        server.enqueue(MockResponse().setBody("{}"))
        val reporter = reporter()
        assertThat(reporter.report(facts())).isTrue()
        assertThat(reporter.report(facts())).isTrue()
        assertThat(server.requestCount).isEqualTo(1)
        // A changed body is sent.
        reporter.report(facts(active(sharing = false)))
        assertThat(server.requestCount).isEqualTo(2)
    }

    @Test fun unauthorizedStopsReportingUntilTheyConnectAgain() = runTest {
        connect()
        server.enqueue(MockResponse().setResponseCode(401).setBody("{}"))
        val reporter = reporter()
        reporter.report(facts())
        assertThat(connections.records.value.getValue("cloud-1").isSignedOut).isTrue()
        reporter.report(facts(active(sharing = false)))
        assertThat(server.requestCount).isEqualTo(1)
    }

    @Test fun networkFailureAsksForARetryOfTheSameBody() = runTest {
        connect()
        server.enqueue(MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AT_START))
        server.enqueue(MockResponse().setBody("{}"))
        val reporter = reporter()
        assertThat(reporter.report(facts())).isFalse()
        assertThat(reporter.report(facts())).isTrue()
        assertThat(server.requestCount).isEqualTo(2)
        take() // dropped at the start: MockWebServer records no body for it
        assertThat(take().body.readUtf8()).isEqualTo(ClinicCloudReporter.encode(ClinicCloudReportBody(listOf(
            requireNotNull(reporter.activeEntry(facts(), null))))))
    }

    @Test fun reportMovesToTheNextConnectionAndClearsTheOldOne() = runTest {
        connect("cloud-1", connectedAt = 1L)
        connect("cloud-2", connectedAt = 2L)
        repeat(3) { server.enqueue(MockResponse().setBody("{}")) }
        val reporter = reporter()
        reporter.report(facts())
        assertThat(take().getHeader("Authorization")).isEqualTo("Bearer mup_synthetic_cloud-1")
        // cloud-1 still exists but now a newer, older-dated connection leads: simulate by signing
        // cloud-1 out; the report moves to cloud-2.
        connections.update("cloud-1") { it.copy(signedOutAtMillis = 9L) }
        reporter.report(facts())
        assertThat(take().getHeader("Authorization")).isEqualTo("Bearer mup_synthetic_cloud-2")
    }

    @Test fun returnUrlAndHostFollowTheServerRules() {
        assertThat(ClinicCloudReporter.returnUrl("https://app.clinic.example")).isEqualTo("https://app.clinic.example/")
        assertThat(ClinicCloudReporter.returnUrl("http://app.clinic.example/")).isNull()
        assertThat(ClinicCloudReporter.returnUrl("https://user:pw@app.clinic.example/")).isNull()
        assertThat(ClinicCloudReporter.returnUrl(null)).isNull()
        assertThat(ClinicCloudReporter.endpointHost("https://INTAKE.clinic.example/a?b=c")).isEqualTo("intake.clinic.example")
        assertThat(ClinicCloudReporter.clinicName("  Clinic\u0007 One ")).isEqualTo("Clinic One")
        assertThat(ClinicCloudReporter.utcHour(Instant.parse("2026-12-21T23:59:59Z").toEpochMilli()))
            .isEqualTo("2026-12-21T23:00:00Z")
    }

    private class MemoryStorage : ClinicCloudReportStorage {
        var value: String? = null
        override fun read() = value
        override fun write(value: String) { this.value = value }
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
}
