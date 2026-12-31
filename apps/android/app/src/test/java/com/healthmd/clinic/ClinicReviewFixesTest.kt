package com.healthmd.clinic

import com.healthmd.data.billing.ClinicAwareEntitlementRepository
import com.healthmd.data.billing.ClinicLicensingClient
import com.healthmd.data.billing.ClinicLicensingException
import com.healthmd.data.billing.ClinicLicensingReply
import com.healthmd.data.clinic.ClinicConnectionCoordinator
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.billing.ClinicEndedNotice
import com.healthmd.domain.billing.ClinicExportDecision
import com.healthmd.domain.billing.ClinicGrace
import com.healthmd.domain.billing.ClinicPolicyChangedException
import com.healthmd.domain.billing.ClinicPolicyDigest
import com.healthmd.domain.billing.ClinicPolicyVerifier
import com.healthmd.domain.billing.ClinicRequestKey
import com.healthmd.domain.billing.ClinicSendScope
import com.healthmd.domain.billing.ClinicSponsorshipRecord
import com.healthmd.domain.billing.ClinicSponsorshipSession
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.IndividualTrackingSettings
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.rawexport.ExportMode
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import io.mockk.slot
import java.io.File
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Fix spec S2, S4, S5, S7 on Android. Fictional clinic, synthetic keys. */
class ClinicReviewFixesTest {
    private fun contract(name: String): JsonObject = Json.parseToJsonElement(
        generateSequence(File(requireNotNull(System.getProperty("user.dir")))) { it.parentFile }
            .map { File(it, "packages/contracts/clinic-sponsorship/v1/$name") }.first { it.isFile }.readText(),
    ).jsonObject

    /** S5: the consent digest matches the shared contract fixtures byte for byte. */
    @Test fun consentDigestMatchesTheSharedFixtures() {
        for (case in contract("policy-digest-fixtures.json").getValue("cases").jsonArray.map { it.jsonObject }) {
            val policy = case.getValue("policy").jsonObject
            val canonical = ClinicPolicyDigest.canonical(policy["api"]?.jsonPrimitive?.content,
                policy.getValue("refreshRequests").jsonPrimitive.boolean)
            val id = case.getValue("id").jsonPrimitive.content
            assertEquals(id, case.getValue("canonical").jsonPrimitive.content, canonical)
            assertEquals(id, case.getValue("digest").jsonPrimitive.content, ClinicPolicyDigest.sha256Hex(canonical))
        }
        val keys = contract("policy-digest-fixtures.json").getValue("request_keys").jsonArray.map { it.jsonObject }
        assertTrue(keys.isNotEmpty())
        for (key in keys) assertEquals(key.getValue("requestKey").jsonPrimitive.content,
            ClinicRequestKey.derive(key.getValue("invitationCode").jsonPrimitive.content))
        val uploadKeys = contract("policy-digest-fixtures.json").getValue("upload_keys").jsonArray.map { it.jsonObject }
        assertTrue(uploadKeys.isNotEmpty())
        for (key in uploadKeys) assertEquals(key.getValue("uploadKey").jsonPrimitive.content,
            ClinicRequestKey.deriveUpload(key.getValue("invitationCode").jsonPrimitive.content))
    }

    /** S5: consent binds the policy content: a same-version change needs a new consent. */
    @Test fun consentBindsThePolicyContentNotOnlyItsVersion() {
        val f = ClinicTestFixtures()
        val storage = ClinicTestFixtures.Storage(Json.encodeToString(ClinicSponsorshipRecord(f.installation)))
        val session = ClinicSponsorshipSession(storage, f.configuration.verifier(), ClinicPolicyVerifier(f.issuer,
            mapOf("k" to f.configuration.trustedKeys.getValue("k")))) { f.now }
        session.accept(f.grant(), f.refreshToken, "Example Clinic", policyToken = f.policy(), request = f.request)
        session.choose(setOf("steps"), "07:00", f.request)
        val shown = session.policy()!!
        // Consent to a policy other than the one applied is refused and records nothing.
        assertThrows(ClinicPolicyChangedException::class.java) {
            session.setSharingAuthorized(true, ClinicPolicyDigest.of(shown.copy(api = "https://api.clinic.example/")))
        }
        assertEquals(ClinicExportDecision.BLOCKED_SHARING_NOT_AUTHORIZED, session.authorize(f.endpoint))
        session.setSharingAuthorized(true, shown.digest)
        assertEquals(ClinicExportDecision.ALLOWED_CLINIC_DESTINATION, session.authorize(f.endpoint))
        // Same version, new content (a server bug or replay): consent no longer holds.
        session.accept(f.grant(), null, "Example Clinic", policyToken = f.policy(api = "https://api.clinic.example/"))
        assertEquals(ClinicExportDecision.BLOCKED_SHARING_NOT_AUTHORIZED, session.authorize(f.endpoint))
        // A v1 clinic (no policy) keeps the v1 binding.
        val v1 = ClinicSponsorshipSession(ClinicTestFixtures.Storage(Json.encodeToString(ClinicSponsorshipRecord(f.installation))),
            f.configuration.verifier()) { f.now }
        v1.accept(f.grant(), f.refreshToken, "Example Clinic")
        v1.setSharingAuthorized(true)
        assertEquals(ClinicExportDecision.ALLOWED_CLINIC_DESTINATION, v1.authorize(f.endpoint))
    }

    /** S5: the redeem carries the previewed version; 409 policy_changed creates and keeps nothing. */
    @Test fun redeemSendsTheReviewedVersionAndPolicyChangedKeepsNothing() = runTest {
        val f = ClinicTestFixtures()
        val versions = mutableListOf<Int?>()
        val api = object : com.healthmd.data.billing.ClinicLicensingAPI {
            var current = 2
            override suspend fun redeem(code: String, installationID: String, enrollmentSecret: String,
                expectedPolicyVersion: Int?): ClinicLicensingReply {
                versions += expectedPolicyVersion
                if (expectedPolicyVersion != current) throw ClinicLicensingException(false, "policy_changed", f.policy(version = current))
                return ClinicLicensingReply(f.grant(current), "Example Clinic", "m", enrollmentSecret, f.policy(version = current))
            }
            override suspend fun refresh(token: String, installationID: String) = error("not used")
            override suspend fun disconnect(token: String, installationID: String) {}
        }
        val manager = f.manager(backgroundScope, api)
        val previewed = manager.previewPolicy(f.policy(version = 1))!!
        try { manager.enroll(ClinicTestFixtures.CODE, previewed); fail("Expected policy_changed") }
        catch (error: ClinicLicensingException) {
            assertEquals("policy_changed", error.denial)
            assertEquals(2, manager.previewPolicy(error.policy)?.policyVersion)
        }
        assertFalse(manager.status.value.enrollmentPending)
        assertFalse(manager.status.value.hasMembership)
        manager.enroll(ClinicTestFixtures.CODE, manager.previewPolicy(f.policy(version = 2)))
        assertEquals(listOf<Int?>(1, 2), versions)
        assertTrue(manager.status.value.active)
        assertFalse(manager.status.value.sharingAuthorized)

        // The real client puts it on the wire as an integer, and parses the 409 with its policy.
        val body = java.util.concurrent.atomic.AtomicReference("")
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            body.set(Buffer().also { chain.request().body!!.writeTo(it) }.readUtf8())
            okhttp3.Response.Builder().request(chain.request()).protocol(okhttp3.Protocol.HTTP_1_1).code(409).message("x")
                .body("""{"error":"policy_changed","policy":"p2.k.x.y"}""".toResponseBody()).build()
        }.build()
        try {
            // Real time: the client's timeout must not run on the test's virtual clock.
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                ClinicLicensingClient(f.configuration, transport).redeem("i".repeat(43), "fictional-installation", "s".repeat(43), 3)
            }
            fail("Expected policy_changed")
        } catch (error: ClinicLicensingException) {
            assertEquals("policy_changed", error.denial)
            assertEquals("p2.k.x.y", error.policy)
            assertFalse(error.inactive)
        } finally { transport.dispatcher.executorService.shutdown() }
        assertEquals(3, Json.parseToJsonElement(body.get()).jsonObject.getValue("expectedPolicyVersion").jsonPrimitive.content.toInt())
        assertFalse(Json.parseToJsonElement(body.get()).jsonObject.getValue("expectedPolicyVersion").jsonPrimitive.isString)
    }

    /** S4: a clinic-bound send carries only the chosen data from Health Connect, no extras. */
    @Test fun clinicSendsAreLimitedToTheChoice() {
        val personal = ExportSettings().copy(
            exportMode = ExportMode.RAW_SNAPSHOT, exportFormats = setOf(ExportFormat.MARKDOWN, ExportFormat.JSON),
            metricSelection = MetricSelectionState(enabledMetrics = setOf("steps", "weight", "blood_glucose", "sleep_total"),
                nativeDetailMetricIds = setOf("steps")),
            includeMetadata = true, includeGranularData = true, detailOverrides = mapOf("steps" to "samples"),
            individualTracking = IndividualTrackingSettings(globalEnabled = true),
        )
        val scoped = ClinicSendScope.restrict(personal, listOf("steps", "sleep_total", "heart_rate_avg"))
        assertEquals(setOf("steps", "sleep_total"), scoped.metricSelection.enabledMetrics)
        assertTrue(scoped.metricSelection.nativeDetailMetricIds.isEmpty())
        assertEquals(ExportMode.COMPATIBILITY, scoped.exportMode)
        assertEquals(setOf(ExportFormat.JSON), scoped.exportFormats)
        assertFalse(scoped.includeMetadata || scoped.includeGranularData || scoped.individualTracking.globalEnabled)
        assertTrue(scoped.detailOverrides.isEmpty())
        assertTrue(scoped.dataTypes.sleep && scoped.dataTypes.activity)
        assertFalse(scoped.dataTypes.body || scoped.dataTypes.nutrition || scoped.dataTypes.heart || scoped.dataTypes.vitals)
        // Health Connect only: connected apps (WHOOP etc.) are never read for a clinic.
        assertEquals(listOf("health_connect"), scoped.executionProviderCaptureAuthority?.providerIds)
        assertTrue(scoped.executionProviderCaptureAuthorityIsFrozen)
        scoped.executionProviderCaptureAuthority!!.validatedCopy()
    }

    /**
     * Owner decision 2026-12-27 (reverses S7): a sponsorship pays only for sending to the clinic.
     * Neither an active sponsorship nor the 14-day notice after it unlocks the patient's own exports.
     */
    @Test fun aSponsorshipNeverUnlocksThePatientsOwnExports() = runTest {
        val f = ClinicTestFixtures()
        val active = f.manager(backgroundScope)
        active.enroll(ClinicTestFixtures.CODE)
        active.setSharingAuthorized(true)
        assertTrue(active.status.value.active)
        val whileActive = ClinicAwareEntitlementRepository(ClinicTestFixtures.Personal(unlocked = false), active)
        assertFalse(whileActive.verifyAccess())
        assertFalse(whileActive.isUnlocked.value)
        assertFalse(whileActive.verifyExportAccess(ExportTarget.DEVICE_FOLDER, null))
        assertFalse(whileActive.verifyExportAccess(ExportTarget.API_ENDPOINT, "https://own.example.org/health"))

        val storage = ClinicTestFixtures.Storage(Json.encodeToString(ClinicSponsorshipRecord(f.installation,
            grace = ClinicGrace.startingAt("Example Clinic", f.now), ended = ClinicEndedNotice("Example Clinic", f.now))))
        val ended = f.manager(backgroundScope, storage = storage)
        assertEquals("the notice is shown", "Example Clinic", ended.status.value.grace?.clinicName)
        val duringNotice = ClinicAwareEntitlementRepository(ClinicTestFixtures.Personal(unlocked = false), ended)
        assertFalse(duringNotice.verifyAccess())
        assertFalse(duringNotice.isUnlocked.value)
        assertFalse(duringNotice.canEnterApp.value)
        assertFalse(duringNotice.verifyExportAccess(ExportTarget.DEVICE_FOLDER, null))
        assertFalse(duringNotice.verifyExportAccess(ExportTarget.API_ENDPOINT, "https://own.example.org/health"))
    }

    /**
     * A grant that ran out while the phone was off keeps the schedule: pausing it would cancel the
     * alarm whose send renews the grant, and nothing would be sent until the app was opened.
     */
    @Test fun aLapsedGrantKeepsTheScheduleAndLeavingDetachesTheManagedProfile() = runTest {
        val f = ClinicTestFixtures()
        val manager = f.manager(backgroundScope)
        f.join(manager)
        manager.setSharingAuthorized(true)
        manager.setManagedProfileId("clinic-profile")
        val profile = mockk<ExportProfile>(relaxed = true) {
            io.mockk.every { id } returns "clinic-profile"
            io.mockk.every { apiEndpointUrl } returns f.endpoint
        }
        val profiles = mockk<ExportProfileRepository>(relaxed = true) {
            coEvery { profileById("clinic-profile") } returns profile
            coEvery { delete(any()) } returns false
        }
        val entries = mockk<ScheduledProfileEntryStore>(relaxed = true) {
            coEvery { entry("clinic-profile") } returns ScheduledProfileEntry(profileId = "clinic-profile", isEnabled = true,
                anchorEpochDay = 0, hour = 7, minute = 0)
        }
        val history = mockk<com.healthmd.domain.repository.ExportHistoryRepository>(relaxed = true) {
            io.mockk.every { getAllEntries() } returns flowOf(emptyList())
        }
        val coordinator = ClinicConnectionCoordinator(manager, profiles, mockk(relaxed = true), entries, mockk(relaxed = true),
            mockk(relaxed = true), history)
        f.now += 2 * 86_400_000L
        manager.authorizeCached(f.endpoint) // republishes: the grant has expired
        assertFalse(manager.status.value.active)
        assertTrue(manager.status.value.hasMembership)
        coordinator.reconcile()
        coVerify(exactly = 0) { entries.upsert(any()) }
        coVerify(exactly = 0) { profiles.clearApiEndpoint(any()) }
        assertTrue(ClinicAwareEntitlementRepository(ClinicTestFixtures.Personal(unlocked = false), manager).clinicGrantLapsed())
        assertTrue("the next send renews it", manager.authorizeClinicBoundSend(f.endpoint))

        // Leaving with the managed profile as the only one: it stays, paused and detached.
        manager.disconnect()
        coordinator.reconcile()
        coVerify(exactly = 1) { profiles.clearApiEndpoint("clinic-profile") }
        assertNull(manager.status.value.managedProfileId)
    }

    /** Missed days are caught up only from the day sharing was last turned on. */
    @Test fun theClinicScheduleCatchesUpOnlyFromWhenSharingWasTurnedOn() = runTest {
        val f = ClinicTestFixtures()
        val manager = f.manager(backgroundScope)
        f.join(manager)
        manager.setSharingAuthorized(true)
        manager.setManagedProfileId("clinic-profile")
        val today = java.time.LocalDate.now().toEpochDay()
        var stored = ScheduledProfileEntry(profileId = "clinic-profile", isEnabled = true, anchorEpochDay = 0, hour = 7,
            catchUpFromEpochDay = today - 20)
        val entries = mockk<ScheduledProfileEntryStore>(relaxed = true) {
            coEvery { entry("clinic-profile") } answers { stored }
            coEvery { upsert(any()) } answers { stored = firstArg(); true }
        }
        val history = mockk<com.healthmd.domain.repository.ExportHistoryRepository>(relaxed = true) {
            io.mockk.every { getAllEntries() } returns flowOf(emptyList())
        }
        val profile = mockk<ExportProfile>(relaxed = true) { io.mockk.every { id } returns "clinic-profile" }
        val profiles = mockk<ExportProfileRepository>(relaxed = true) { coEvery { profileById("clinic-profile") } returns profile }
        val coordinator = ClinicConnectionCoordinator(manager, profiles, mockk(relaxed = true), entries,
            mockk(relaxed = true), mockk(relaxed = true), history)
        coordinator.reconcile()
        assertEquals("kept while sharing stays on", today - 20, stored.catchUpFromEpochDay)
        manager.setSharingAuthorized(false)
        coordinator.reconcile()
        assertFalse(stored.isEnabled); assertNull(stored.catchUpFromEpochDay)
        manager.setSharingAuthorized(true)
        coordinator.reconcile()
        assertTrue(stored.isEnabled); assertEquals(today, stored.catchUpFromEpochDay)
    }

    @Suppress("unused") private fun unused() = runBlocking { }

    /** A renewal after the grant ran out keeps consent; a changed clinic policy still asks again. */
    @Test fun aRenewalAfterALapseKeepsConsentOnlyForTheSameBinding() = runTest {
        val f = ClinicTestFixtures()
        val api = f.API()
        val manager = f.manager(backgroundScope, api)
        f.join(manager)
        manager.setSharingAuthorized(true)
        manager.setUploadAuthorization("Bearer clinic-issued")
        f.now += 2 * 86_400_000L
        manager.refresh()
        assertTrue(manager.status.value.sharingAuthorized)
        assertEquals("Bearer clinic-issued", manager.uploadAuthorization(f.endpoint))

        f.now += 2 * 86_400_000L
        api.grantVersion = 2; api.policyToken = f.policy(version = 2)
        manager.refresh()
        assertTrue(manager.status.value.active)
        assertFalse("a new policy needs fresh consent", manager.status.value.sharingAuthorized)
    }
}
