package com.healthmd.data.scheduler

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import androidx.test.core.app.ApplicationProvider
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.APIExportRequestConfiguration
import com.healthmd.data.receivercoverage.ReceiverCoverageConfiguration
import com.healthmd.data.receivercoverage.ReceiverCoverageEvidence
import com.healthmd.data.receivercoverage.ReceiverCoverageOutcome
import com.healthmd.data.receivercoverage.ReceiverCoverageSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthProviderCaptureAuthority
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.repository.EntitlementRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class ScheduledProfileReceiverCoverageTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test
    fun realAdapterRetainsBindingPartialAcknowledgementAndGenerationFence() = runTest {
        val base = ApplicationProvider.getApplicationContext<Context>()
        val owned = temporary.newFolder("scheduled-receiver")
        val context = object : ContextWrapper(base) {
            override fun getFilesDir(): File = owned
        }
        val profileId = "synthetic-receiver"
        val planId = "synthetic-plan"
        val endpoint = "https://example.test/upload"
        val zone = ZoneId.of("UTC")
        val configuration = ReceiverCoverageConfiguration("https://example.test/coverage", "synthetic", 0)
        val credential = mockk<APIExportCredentialStore>()
        val fingerprint = "b".repeat(64)
        var header = "Bearer synthetic"
        coEvery { credential.receiverCoverageKey(any()) } answers { ByteArray(32) { 1 } }
        coEvery { credential.requestConfiguration(endpoint) } answers {
            APIExportRequestConfiguration(endpoint, header, emptyList(), fingerprint)
        }
        val entitlements = mockk<EntitlementRepository>()
        every { entitlements.sponsoredEndpoint } returns MutableStateFlow<String?>(null)
        coEvery { entitlements.verifyAccess() } returns true
        coEvery { entitlements.clinicUploadAuthorization(endpoint) } returns null

        val capture = AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS)
        val settings = ExportSettings(
            exportTarget = ExportTarget.API_ENDPOINT,
            scheduledExportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = endpoint,
            executionProviderCaptureAuthority = HealthProviderCaptureAuthority(
                selectedProviderId = "whoop", providerIds = listOf("whoop"),
                connectionIds = mapOf("whoop" to "11111111-1111-4111-8111-111111111111"),
            ),
        )
        val snapshot = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, null, zone, capture),
        )
        val dates = listOf("2026-03-06", "2026-03-07", "2026-03-08").map(LocalDate::parse)
        val fire = Instant.parse("2026-03-09T08:00:00Z").toEpochMilli()
        var queries = 0
        val adapter = AndroidScheduledProfileReceiverCoverage(context, credential, entitlements) { request ->
            queries++
            assertEquals(configuration.preflightUrl, request.url.toASCIIString())
            val fields = Json.parseToJsonElement(request.body().decodeToString()).jsonObject.toMutableMap()
            fields["schema"] = JsonPrimitive("healthmd.receiver_coverage.response")
            fields["completed_dates"] = JsonArray(listOf(JsonPrimitive("2026-03-06")))
            ReceiverCoverageOutcome.Valid(
                ReceiverCoverageEvidence.parse(JsonObject(fields).toString().encodeToByteArray(), request),
            )
        }
        assertNull(adapter.readConfiguration(profileId))
        ReceiverCoverageRuntime.save(context, profileId, configuration, endpoint, credential)
        val configurationJson = requireNotNull(adapter.readConfiguration(profileId))
        assertEquals(configuration.json(), configurationJson)
        val binding = requireNotNull(adapter.prepareBinding(configurationJson, endpoint, snapshot, zone.id))
        assertEquals(fingerprint, binding.fingerprint)
        val wrapped = ReceiverCoverageSnapshot.wrap(
            snapshot, configurationJson, planId, binding.destinationBinding, binding.fingerprint,
        )
        assertEquals(snapshot, ReceiverCoverageSnapshot.outputSettings(wrapped))
        fun occurrence(workId: UUID) = ScheduledProfileReceiverOccurrence(
            workId = workId, profileId = profileId, recoveryGeneration = 7L, planId = planId,
            fireAtMillis = fire, nowMillis = fire, configurationJson = configurationJson, endpoint = endpoint,
            settingsSnapshotJson = wrapped, expectedBinding = binding.destinationBinding,
            expectedFingerprint = binding.fingerprint, ownerDates = dates, hasRefreshSlot = false,
        )
        val initial = occurrence(UUID.fromString("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
        val lease = requireNotNull(adapter.openAdmitted(initial) { true })
        assertEquals(dates.drop(1).map(LocalDate::toString), lease.residual)
        assertEquals("2026-03-09", lease.today)
        assertEquals(fingerprint, lease.fingerprint)
        assertEquals(1, queries)
        lease.acknowledge(listOf(dates[1]))

        val journal = owned.resolve("receiver-coverage/plans/$planId.json")
        val partiallyAcknowledged = journal.readBytes()
        val restarted = AndroidScheduledProfileReceiverCoverage(context, credential, entitlements) {
            error("A reopened receiver lease must not query again")
        }
        val retained = occurrence(UUID.fromString("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"))
        assertEquals(listOf(dates.last().toString()), requireNotNull(restarted.openAdmitted(retained) { true }).residual)
        assertArrayEquals(partiallyAcknowledged, journal.readBytes())

        val stale = runCatching { restarted.openAdmitted(retained) { false } }.exceptionOrNull()
        assertTrue(stale is CancellationException)
        assertArrayEquals(partiallyAcknowledged, journal.readBytes())
        header = "Bearer synthetic-rebound"
        val rebound = runCatching { restarted.openAdmitted(retained) { true } }.exceptionOrNull()
        assertTrue(rebound is IllegalStateException)
        assertArrayEquals(partiallyAcknowledged, journal.readBytes())
        assertEquals(1, queries)
    }
}
