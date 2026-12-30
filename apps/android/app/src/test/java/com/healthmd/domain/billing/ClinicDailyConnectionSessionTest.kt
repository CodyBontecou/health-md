package com.healthmd.domain.billing

import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Revision 2 session rules: policy binding, patient choices, ended notice. Synthetic keys only. */
class ClinicDailyConnectionSessionTest {
    private class Storage(var value: String? = null) : ClinicSponsorshipStorage {
        override fun read() = value
        override fun write(value: String) { this.value = value }
    }

    private val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    private val issuer = "https://licensing.clinic.example"
    private val trusted = mapOf("k" to keys.public.encoded)
    private val now = 1_000_000_000L
    private val installation = "fictional-installation"
    private val endpoint = "https://intake.clinic.example/upload"

    private fun sign(version: String, claims: JsonObject): String {
        val enc = Base64.getUrlEncoder().withoutPadding()
        val message = "$version.k.${enc.encodeToString(claims.toString().toByteArray())}"
        val der = Signature.getInstance("SHA256withECDSA").run { initSign(keys.private); update(message.toByteArray()); sign() }
        var i = 2
        fun int(): ByteArray {
            val len = der[i + 1].toInt(); val v = der.copyOfRange(i + 2, i + 2 + len); i += 2 + len
            val t = v.dropWhile { it == 0.toByte() }.toByteArray(); return ByteArray(32 - t.size) + t
        }
        return "$message.${enc.encodeToString(int() + int())}"
    }

    private fun grant(version: Int = 1, clinic: String = "c1") = sign("v1", buildJsonObject {
        put("issuer", issuer); put("audience", "healthmd-clinic-access"); put("installationID", installation)
        put("sponsorshipID", "m"); put("clinicID", clinic); put("destinationID", "primary"); put("policyVersion", version)
        put("endpoint", endpoint); put("issuedAtMilliseconds", now - 1000); put("expiresAtMilliseconds", now + 86_400_000)
    })

    private fun policy(version: Int = 1, clinic: String = "c1") = sign("p2", buildJsonObject {
        put("issuer", issuer); put("audience", "healthmd-clinic-policy"); put("clinicID", clinic); put("destinationID", "primary")
        put("policyVersion", version); put("refreshRequests", true)
    })

    private fun session(storage: Storage) = ClinicSponsorshipSession(storage, ClinicGrantVerifier(issuer, "healthmd-clinic-access", trusted),
        ClinicPolicyVerifier(issuer, trusted)) { now }

    private val refresh = "r".repeat(43)

    @Test
    fun policyAppliesOnlyWhenBoundToTheVerifiedGrant() {
        val storage = Storage(Json.encodeToString(ClinicSponsorshipRecord(installation)))
        val session = session(storage)
        session.accept(grant(), refresh, "Example Clinic", policyToken = policy(clinic = "other"))
        assertNull(session.policy())
        session.accept(grant(), refresh, "Example Clinic", policyToken = policy())
        assertEquals(1, session.policy()!!.policyVersion)
        // A refresh without a policy keeps the last applied one while it still matches.
        session.accept(grant(), null, "Example Clinic")
        assertNotNull(session.policy())
        // A new policy version is a new binding: the old policy no longer applies, consent is asked again.
        session.setSharingAuthorized(true)
        session.accept(grant(version = 2), null, "Example Clinic")
        assertNull(session.policy())
        assertEquals(ClinicExportDecision.BLOCKED_SHARING_NOT_AUTHORIZED, session.authorize(endpoint))
        // A restart re-verifies the stored policy; nothing is trusted from storage alone.
        session.accept(grant(version = 2), null, "Example Clinic", policyToken = policy(version = 2))
        assertEquals(2, session(storage).policy()!!.policyVersion)
    }

    @Test
    fun onlyThePatientsChoiceAllowsSendingAndItFollowsTheClinicsRequests() {
        val storage = Storage(Json.encodeToString(ClinicSponsorshipRecord(installation)))
        val session = session(storage)
        val first = ClinicDataRequest(1, listOf("sleep_total", "steps"), "07:00")
        session.accept(grant(), refresh, "Example Clinic", policyToken = policy(), request = first)
        session.setSharingAuthorized(true)
        // Asked for is not agreed to: without a choice nothing may be sent.
        assertFalse(session.authorize(endpoint).isAllowed)
        assertEquals(listOf("sleep_total", "steps"), session.pendingRequest?.newTypes)
        session.choose(setOf("steps", "weight"), "06:15", first)
        assertTrue(session.authorize(endpoint).isAllowed)
        assertNull(session.pendingRequest)
        assertEquals(ClinicSelectionReport(1, listOf("steps", "weight"), listOf("sleep_total"), "06:15", "android"),
            session.unreportedSelection)
        session.markReported(session.unreportedSelection!!)
        assertNull(session.unreportedSelection)

        // More, less and another time: approved types go on, dropped ones stop, new ones wait.
        val second = ClinicDataRequest(2, listOf("sleep_total", "android.hrv_rmssd", "menstrual_flow"), "08:00")
        session.accept(grant(), null, "Example Clinic", policyToken = policy(), request = second)
        assertEquals(listOf("weight"), session.choice?.types)
        assertEquals("06:15", session.choice?.sendAt)
        assertEquals(ClinicPendingRequest(second, listOf("android.hrv_rmssd", "menstrual_flow"), "08:00"), session.pendingRequest)
        assertEquals(1, session.unreportedSelection?.requestRevision)
        // An unrelated edit does not answer it, and nothing not yet decided reads as turned off.
        session.choose(setOf("weight", "steps"), "06:15")
        assertEquals(listOf("sleep_total"), session.choice?.declined)
        assertNotNull(session.pendingRequest)
        session.choose(setOf("weight", "steps", "android.hrv_rmssd"), "08:00", second)
        assertNull(session.pendingRequest)
        assertEquals(listOf("menstrual_flow", "sleep_total"), session.choice?.declined)
        assertEquals(2, session.unreportedSelection?.requestRevision)

        // Everything off stops sending; the consent itself stays.
        session.choose(emptySet(), "08:00")
        assertFalse(session.authorize(endpoint).isAllowed)
        assertTrue(session.sharingAuthorized())
        // Another clinic starts from nothing.
        session.accept(grant(clinic = "c2"), null, "Other", policyToken = policy(clinic = "c2"), request = first)
        assertNull(session.choice)
    }

    @Test
    fun malformedRequestsAreRefusedAndTheReviewNeverPreselectsPrivateTypes() {
        listOf<() -> ClinicDataRequest>({ ClinicDataRequest(0, listOf("steps"), "07:00") }, { ClinicDataRequest(1, emptyList(), "07:00") },
            { ClinicDataRequest(1, listOf("steps", "steps"), "07:00") }, { ClinicDataRequest(1, listOf("Steps!"), "07:00") },
            { ClinicDataRequest(1, listOf("steps"), "24:00") },
        ).forEach { make -> assertThrows(IllegalArgumentException::class.java) { make() } }
        val asked = ClinicDataRequest(1, listOf("steps", "menstrual_flow", "electrocardiograms"), "07:00")
        assertEquals(setOf("steps"), ClinicDataChoice.suggested(asked))
        // Types this phone lacks never read as turned off.
        assertEquals(listOf("menstrual_flow"), ClinicDataChoice.answer(setOf("steps"), "07:00", asked).declined)
        assertTrue(ClinicDataCatalog.isPrivate("something_new"))
    }

    @Test
    fun endingKeepsIdentityAndTheManagedProfileForRemoval() {
        val storage = Storage(Json.encodeToString(ClinicSponsorshipRecord(installation)))
        val session = session(storage)
        session.accept(grant(), refresh, "Example Clinic", policyToken = policy())
        session.setManagedProfileId("profile-1")
        session.disconnect(ClinicEndedNotice("Example Clinic", now), ClinicGrace.startingAt("Example Clinic", now))
        assertNull(session.grant())
        assertNull(session.refreshToken)
        assertNull(session.policy())
        assertEquals("profile-1", session.managedProfileId)
        assertEquals("Example Clinic", session.ended?.clinicName)
        assertEquals(installation, session.installationID)
        session.clearEnded()
        assertNull(session(storage).ended)
        // Dismissing the notice keeps the grace period.
        assertEquals("Example Clinic", session(storage).grace(now)?.clinicName)
    }

    @Test
    fun graceLastsFourteenDaysFromWhenThePhoneLearnedAndNeverForAPatientDisconnect() {
        val day = 24L * 60 * 60 * 1_000
        val grace = ClinicGrace.startingAt("Example Clinic", now)
        assertTrue(grace.activeAt(now))
        assertTrue(grace.activeAt(now + 14 * day - 1))
        assertFalse(grace.activeAt(now + 14 * day))
        // A clock set back before the phone learned it counts as ended.
        assertFalse(grace.activeAt(now - 1))
        // A stored end beyond 14 days is capped.
        assertFalse(grace.copy(endsAtMilliseconds = now + 60 * day).activeAt(now + 15 * day))

        val storage = Storage(Json.encodeToString(ClinicSponsorshipRecord(installation)))
        val session = session(storage)
        session.accept(grant(), refresh, "Example Clinic", policyToken = policy())
        session.disconnect()
        assertNull(session.grace(now))
        // Joining again ends any grace period.
        session.disconnect(ClinicEndedNotice("Example Clinic", now), grace)
        session.accept(grant(), refresh, "Example Clinic", policyToken = policy())
        assertNull(session.grace(now))
    }

    @Test
    fun anOldRecordWithTheRetiredBackgroundSwitchStillDecodes() {
        val storage = Storage("""{"installationID":"$installation","backgroundRefresh":true}""")
        assertEquals(installation, session(storage).installationID)
    }
}
