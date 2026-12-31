package com.healthmd.data.clinicsync

import com.healthmd.data.billing.ClinicSponsorshipStatus
import java.io.File
import java.security.MessageDigest
import java.util.Base64
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ClinicSyncDoorbellManagerTest {
    private val endpoint = "https://intake.clinic.example/upload"
    private var status = ClinicSponsorshipStatus(configured = true, active = true, clinicName = "Example clinic",
        endpoint = endpoint, sharingAuthorized = true)

    private class Storage : ClinicSyncDoorbellStorage {
        var doorbell: ClinicSyncDoorbell? = null
        override fun load() = doorbell
        override fun save(doorbell: ClinicSyncDoorbell) { this.doorbell = doorbell }
        override fun clear() { doorbell = null }
        override var pendingRevocation: String? = null
        override val wakeUserId = "wake-user-0123456789"
    }

    private class Wake : ClinicSyncWakeService {
        val registrations = mutableListOf<Triple<String, String, String?>>()
        val unregistered = mutableListOf<String>()
        var failUnregister = false
        override suspend fun register(userId: String, fcmToken: String, verificationHash: String, existingWakeId: String?): String {
            registrations += Triple(fcmToken, verificationHash, existingWakeId)
            return existingWakeId ?: "wake-0123456789abcdef"
        }
        override suspend fun unregister(userId: String, wakeId: String) {
            if (failUnregister) throw java.io.IOException("offline")
            unregistered += wakeId
        }
    }

    private class Sender : ClinicSyncControlSender {
        val sent = mutableListOf<Pair<String, JsonObject>>()
        var fail = false
        override suspend fun send(endpoint: String, body: String) {
            if (fail) throw java.io.IOException("unreachable")
            sent += endpoint to Json.parseToJsonElement(body).jsonObject
        }
    }

    private class Push(var token: String? = "fcm-token-1", override val available: Boolean = true) : ClinicSyncPushTransport {
        override suspend fun token() = token
    }

    private class Notifier(var allowed: Boolean = true) : ClinicSyncNotifier {
        val requests = mutableListOf<String>()
        val results = mutableListOf<ClinicSyncExportResult>()
        val names = mutableListOf<String?>()
        override fun canPostNotifications() = allowed
        override fun postRequest(wakeId: String, clinicName: String?) { requests += wakeId; names += clinicName }
        override fun postResult(result: ClinicSyncExportResult, clinicName: String?) { results += result; names += clinicName }
    }

    private val storage = Storage()
    private val wake = Wake()
    private val sender = Sender()
    private val push = Push()
    private val notifier = Notifier()
    private val exports = mutableListOf<String>()
    private val exportedProfiles = mutableListOf<String?>()
    private val backgroundRuns = mutableListOf<String>()
    private var renewals = 0
    private var renewed: ClinicSponsorshipStatus? = null
    private var exportResult = ClinicSyncExportResult.SENT

    private fun manager(available: Boolean = true) = ClinicSyncDoorbellManager(
        { status }, storage, wake, sender, if (available) push else Push(available = false),
        object : ClinicSyncExportLauncher {
            override suspend fun exportClinicProfile(endpoint: String, profileId: String?): ClinicSyncExportResult {
                exports += endpoint
                exportedProfiles += profileId
                return exportResult
            }
        }, notifier,
        { ByteArray(32) { 9 } },
        { wakeId -> backgroundRuns += wakeId },
        { 42L },
        { renewals++; renewed?.let { status = it } },
    )

    private fun policy(refreshRequests: Boolean) = com.healthmd.domain.billing.ClinicPolicy("example-clinic", "primary", 1,
        refreshRequests)

    private fun fixture(): JsonObject = Json.parseToJsonElement(
        generateSequence(File(requireNotNull(System.getProperty("user.dir")))) { it.parentFile }
            .map { File(it, "packages/contracts/clinic-sponsorship/v1/sync-doorbell-fixtures.json") }
            .first { it.isFile }.readText(),
    ).jsonObject

    @Test fun enableRequiresSharingAndContactsNothing() = runTest {
        status = status.copy(sharingAuthorized = false)
        val manager = manager()
        manager.enable()
        assertEquals(ClinicSyncState.Unavailable(ClinicSyncState.Reason.SHARING_REQUIRED), manager.state.value)
        assertTrue(wake.registrations.isEmpty())
        assertTrue(sender.sent.isEmpty())
    }

    @Test fun unavailablePushOrDeniedNotificationsNeverRegister() = runTest {
        manager(available = false).enable()
        notifier.allowed = false
        manager().enable()
        assertTrue(wake.registrations.isEmpty())
        assertNull(storage.doorbell)
    }

    @Test fun enableRegistersHashAndDeliversKeyOnlyToTheClinicEndpoint() = runTest {
        val manager = manager()
        manager.enable()
        assertEquals(ClinicSyncState.Enabled, manager.state.value)
        val doorbell = storage.doorbell!!
        assertEquals(endpoint, doorbell.endpoint)
        assertEquals("fcm-token-1", doorbell.deviceToken)
        val expectedHash = MessageDigest.getInstance("SHA-256").digest(ByteArray(32) { 9 })
            .joinToString("") { "%02x".format(it) }
        assertEquals(Triple("fcm-token-1", expectedHash, null), wake.registrations.single())
        val (sentTo, body) = sender.sent.single()
        assertEquals(endpoint, sentTo)
        assertEquals("enroll", body.getValue("action").jsonPrimitive.content)
        assertEquals(doorbell.wakeKey, body.getValue("wakeKey").jsonPrimitive.content)
    }

    @Test fun unreachableClinicLeavesNoDoorbellBehind() = runTest {
        sender.fail = true
        val manager = manager()
        manager.enable()
        assertEquals(listOf("wake-0123456789abcdef"), wake.unregistered)
        assertNull(storage.doorbell)
        assertEquals(ClinicSyncState.Unavailable(ClinicSyncState.Reason.CLINIC_UNREACHABLE), manager.state.value)
    }

    @Test fun changedBindingRevokesAndRetriesAFailedRevocation() = runTest {
        val manager = manager()
        manager.enable()
        wake.failUnregister = true
        manager.reconcile(status.copy(endpoint = "https://other.clinic.example/upload"))
        assertNull(storage.doorbell)
        assertEquals("wake-0123456789abcdef", storage.pendingRevocation)
        assertEquals("revoke", sender.sent.last().second.getValue("action").jsonPrimitive.content)
        assertFalse(sender.sent.last().second.containsKey("wakeKey"))

        wake.failUnregister = false
        manager.reconcile()
        assertEquals(listOf("wake-0123456789abcdef"), wake.unregistered)
        assertNull(storage.pendingRevocation)
    }

    @Test fun tokenRotationReRegistersTheSameDoorbellWithoutResendingTheKey() = runTest {
        val manager = manager()
        manager.enable()
        push.token = "fcm-token-2"
        manager.reconcile()
        assertEquals("wake-0123456789abcdef", wake.registrations.last().third)
        assertEquals("fcm-token-2", storage.doorbell!!.deviceToken)
        assertEquals(1, sender.sent.size)
    }

    @Test fun onlyTheHeldDoorbellNotifiesAndExports() = runTest {
        val manager = manager()
        manager.enable()
        manager.onSyncRequestReceived("someone-elses-doorbell")
        manager.handleSyncRequestTap("someone-elses-doorbell")
        assertTrue(notifier.requests.isEmpty())
        assertTrue(exports.isEmpty())

        manager.onSyncRequestReceived("wake-0123456789abcdef")
        manager.handleSyncRequestTap("wake-0123456789abcdef")
        assertEquals(listOf("wake-0123456789abcdef"), notifier.requests)
        assertEquals(listOf(endpoint), exports)
        assertEquals(listOf(ClinicSyncExportResult.SENT), notifier.results)
    }

    @Test fun tapAfterSharingWasRevokedSendsNothing() = runTest {
        val manager = manager()
        manager.enable()
        status = status.copy(sharingAuthorized = false)
        manager.handleSyncRequestTap("wake-0123456789abcdef")
        assertTrue(exports.isEmpty())
        assertNull(storage.doorbell)
    }

    @Test fun messagesAndPushDataMatchTheSharedContractFixture() {
        val f = fixture()
        val enroll = f.getValue("enrollMessage").jsonObject.getValue("body").jsonObject
        val revoke = f.getValue("revokeMessage").jsonObject.getValue("body").jsonObject
        val wakeId = enroll.getValue("wakeId").jsonPrimitive.content
        val key = ClinicSyncDoorbellMessages.base64url(ByteArray(32) { 9 })
        assertEquals(enroll, Json.parseToJsonElement(ClinicSyncDoorbellMessages.enroll(wakeId, key)))
        assertEquals(revoke, Json.parseToJsonElement(ClinicSyncDoorbellMessages.revoke(wakeId)))
        assertEquals(f.getValue("wakeRequest").jsonObject.getValue("wakeKeyVerificationHash").jsonPrimitive.content,
            ClinicSyncDoorbellMessages.verificationHash(key))
        val data = f.getValue("notification").jsonObject.getValue("fcmData").jsonObject
            .mapValues { it.value.jsonPrimitive.content }
        assertEquals(wakeId, ClinicSyncDoorbellMessages.requestedWakeId(data))
        assertNull(ClinicSyncDoorbellMessages.requestedWakeId(mapOf("kind" to "other", "wakeId" to wakeId)))
        assertEquals(key, Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32) { 9 }))
    }

    @Test fun allowedRefreshRequestsSendInTheBackgroundWhenThePolicyAllowsThem() = runTest {
        val manager = manager()
        manager.enable()
        // A v1 clinic without a policy keeps tap-to-send.
        manager.onSyncRequestReceived("wake-0123456789abcdef")
        assertEquals(listOf("wake-0123456789abcdef"), notifier.requests)
        assertTrue(backgroundRuns.isEmpty())

        status = status.copy(policy = policy(refreshRequests = true), policyIssued = true, managedProfileId = "clinic-profile")
        manager.onSyncRequestReceived("wake-0123456789abcdef")
        assertEquals(listOf("wake-0123456789abcdef"), backgroundRuns)
        assertEquals(1, notifier.requests.size)

        assertEquals(ClinicSyncExportResult.SENT, manager.runBackgroundSync("wake-0123456789abcdef"))
        assertEquals(listOf(endpoint), exports)
        assertEquals(listOf<String?>("clinic-profile"), exportedProfiles)
        assertEquals(listOf(ClinicSyncExportResult.SENT), notifier.results)
        assertEquals("Example clinic", notifier.names.last())
        // A background send never drives the foreground progress screens.
        assertEquals(ClinicSyncProgress.Idle, manager.progress.value)
    }

    @Test fun backgroundRunReauthorizesLikeATap() = runTest {
        val manager = manager()
        manager.enable()
        status = status.copy(policy = policy(refreshRequests = true), sharingAuthorized = false)
        assertEquals(ClinicSyncExportResult.FAILED, manager.runBackgroundSync("wake-0123456789abcdef"))
        assertTrue(exports.isEmpty())
        assertNull(storage.doorbell)
        // The policy lost refresh requests between ring and run: it falls back to the tap notification.
        val other = manager()
        status = status.copy(sharingAuthorized = true, policy = null)
        other.enable()
        assertEquals(ClinicSyncExportResult.FAILED, other.runBackgroundSync("wake-0123456789abcdef"))
        assertTrue(exports.isEmpty())
        assertEquals(listOf("wake-0123456789abcdef"), notifier.requests)
    }

    /** The phone was off for days: the switch stays on, and a ring renews the grant before sending. */
    @Test fun aLapsedGrantKeepsTheDoorbellAndARingRenewsIt() = runTest {
        val manager = manager()
        manager.enable()
        val active = status.copy(policy = policy(refreshRequests = true), policyIssued = true,
            managedProfileId = "clinic-profile", hasMembership = true)
        status = active.copy(active = false, sharingAuthorized = false, endpoint = null, policy = null)
        manager.reconcile()
        manager.onSyncRequestReceived("wake-0123456789abcdef")
        assertEquals(listOf("wake-0123456789abcdef"), backgroundRuns)

        assertEquals("not renewed", ClinicSyncExportResult.FAILED, manager.runBackgroundSync("wake-0123456789abcdef"))
        assertTrue(exports.isEmpty())
        assertEquals(ClinicSyncState.Enabled, manager.state.value)
        assertTrue(storage.doorbell != null && wake.unregistered.isEmpty())

        renewed = active
        assertEquals(ClinicSyncExportResult.SENT, manager.runBackgroundSync("wake-0123456789abcdef"))
        assertEquals(listOf(endpoint), exports)

        // Renewed with sharing off: revoked, nothing more sent.
        status = active.copy(active = false, sharingAuthorized = false, endpoint = null, policy = null)
        renewed = active.copy(sharingAuthorized = false)
        assertEquals(ClinicSyncExportResult.FAILED, manager.runBackgroundSync("wake-0123456789abcdef"))
        assertEquals(1, exports.size)
        assertNull(storage.doorbell)
    }

    @Test fun policyWithoutRefreshRequestsRevokesTheDoorbell() = runTest {
        val manager = manager()
        manager.enable()
        manager.reconcile(status.copy(policy = policy(refreshRequests = false)))
        assertNull(storage.doorbell)
        assertEquals(ClinicSyncState.Disabled, manager.state.value)
    }

    @Test fun tappedSendReportsProgressAndRetryRunsAgain() = runTest {
        val manager = manager()
        manager.enable()
        exportResult = ClinicSyncExportResult.FAILED
        manager.handleSyncRequestTap("wake-0123456789abcdef")
        assertEquals(ClinicSyncProgress.Failed(ClinicSyncExportResult.FAILED), manager.progress.value)
        exportResult = ClinicSyncExportResult.SENT
        manager.retry()
        assertEquals(ClinicSyncProgress.Sent(42L), manager.progress.value)
        manager.clearProgress()
        assertEquals(ClinicSyncProgress.Idle, manager.progress.value)
    }

    /** S3 (HIGH): with a policy, a refresh sends only the managed profile, never the first endpoint match. */
    @Test fun refreshSendsOnlyTheManagedProfile() = runTest {
        val manager = manager()
        manager.enable()
        status = status.copy(policy = policy(refreshRequests = true), policyIssued = true, managedProfileId = "clinic-profile")
        manager.handleSyncRequestTap("wake-0123456789abcdef")
        assertEquals(listOf<String?>("clinic-profile"), exportedProfiles)
        // The managed profile is gone (e.g. left and rejoined mid-way): nothing is sent instead.
        status = status.copy(managedProfileId = null)
        manager.handleSyncRequestTap("wake-0123456789abcdef")
        assertEquals(1, exports.size)
        assertEquals(ClinicSyncProgress.Failed(ClinicSyncExportResult.PROFILE_MISSING), manager.progress.value)
        // A revision-2 clinic whose policy no longer verifies sends nothing either.
        status = status.copy(policy = null, managedProfileId = "clinic-profile")
        manager.handleSyncRequestTap("wake-0123456789abcdef")
        assertEquals(1, exports.size)

        val personal = profile("personal", endpoint)
        val managed = profile("clinic-profile", endpoint)
        assertEquals("clinic-profile", clinicSyncProfile(listOf(personal, managed), endpoint, "clinic-profile")?.id)
        // A managed profile whose clinic endpoint was cleared never falls back to another profile.
        assertNull(clinicSyncProfile(listOf(personal, profile("clinic-profile", null)), endpoint, "clinic-profile"))
        // A v1 clinic (no managed profile) keeps the patient's own profile for that endpoint.
        assertEquals("personal", clinicSyncProfile(listOf(personal, managed), endpoint, null)?.id)
    }

    /** S6: refresh requests follow policy.refreshRequests in canEnable, enable and on tap. */
    @Test fun refreshRequestsFollowThePolicyEverywhere() = runTest {
        status = status.copy(policy = policy(refreshRequests = false), policyIssued = true, managedProfileId = "clinic-profile")
        val manager = manager()
        assertFalse(manager.canEnable())
        manager.enable()
        assertEquals(ClinicSyncState.Unavailable(ClinicSyncState.Reason.NOT_ALLOWED), manager.state.value)
        assertNull(storage.doorbell)
        // A doorbell held from before the policy changed: a ring is dropped and a tap sends nothing.
        status = status.copy(policy = policy(refreshRequests = true))
        manager.enable()
        status = status.copy(policy = policy(refreshRequests = false))
        manager.onSyncRequestReceived("wake-0123456789abcdef")
        assertTrue(backgroundRuns.isEmpty() && notifier.requests.isEmpty())
        manager.handleSyncRequestTap("wake-0123456789abcdef")
        assertTrue(exports.isEmpty())
        assertNull(storage.doorbell)
    }

    private fun profile(id: String, url: String?) = io.mockk.mockk<com.healthmd.domain.model.ExportProfile> {
        io.mockk.every { this@mockk.id } returns id
        io.mockk.every { target } returns com.healthmd.domain.model.ExportTarget.API_ENDPOINT
        io.mockk.every { apiEndpointUrl } returns url
    }
}
