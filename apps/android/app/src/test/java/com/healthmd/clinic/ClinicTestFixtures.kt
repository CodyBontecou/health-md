package com.healthmd.clinic

import com.healthmd.data.billing.ClinicLicensingAPI
import com.healthmd.data.billing.ClinicLicensingConfiguration
import com.healthmd.data.billing.ClinicLicensingException
import com.healthmd.data.billing.ClinicLicensingReply
import com.healthmd.data.billing.ClinicPreviewReply
import com.healthmd.data.billing.ClinicSponsorshipManager
import com.healthmd.domain.billing.ClinicDataChoice
import com.healthmd.domain.billing.ClinicDataRequest
import com.healthmd.domain.billing.ClinicSelectionReport
import com.healthmd.domain.billing.ClinicSponsorshipRecord
import com.healthmd.domain.billing.ClinicSponsorshipStorage
import com.healthmd.domain.repository.EntitlementRepository
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * A fictional clinic ("Example Clinic", *.clinic.example) signed with a key generated per test
 * run, plus a licensing API that redeems and refreshes with it. No network, no real data.
 */
class ClinicTestFixtures(
    val endpoint: String = "https://intake.clinic.example/upload",
    var now: Long = 1_000_000_000L,
) {
    private val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val issuer = "https://licensing.clinic.example"
    val installation = "fictional-installation"
    val refreshToken = "r".repeat(43)
    val configuration = ClinicLicensingConfiguration("https://licensing.clinic.example/", issuer, "healthmd-clinic-access",
        mapOf("k" to keys.public.encoded))

    class Storage(var value: String? = null) : ClinicSponsorshipStorage {
        override fun read() = value
        override fun write(value: String) { this.value = value }
    }

    fun sign(version: String, claims: JsonObject): String {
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

    fun grant(version: Int = 1, clinic: String = "c1", endpoint: String = this.endpoint, lifetime: Long = 86_400_000) =
        sign("v1", buildJsonObject {
            put("issuer", issuer); put("audience", "healthmd-clinic-access"); put("installationID", installation)
            put("sponsorshipID", "m"); put("clinicID", clinic); put("destinationID", "primary"); put("policyVersion", version)
            put("endpoint", endpoint); put("issuedAtMilliseconds", now - 1000); put("expiresAtMilliseconds", now + lifetime)
        })

    fun policy(version: Int = 1, clinic: String = "c1", refresh: Boolean = true, api: String? = null) =
        sign("p2", buildJsonObject {
            put("issuer", issuer); put("audience", "healthmd-clinic-policy"); put("clinicID", clinic); put("destinationID", "primary")
            put("policyVersion", version); put("refreshRequests", refresh); api?.let { put("api", it) }
        })

    val request = ClinicDataRequest(1, listOf("sleep_total", "steps"), "07:00")
    /** Everything asked for, as the review starts with. */
    val choice = ClinicDataChoice.answer(setOf("sleep_total", "steps"), "07:00", request)

    /** Joins as a patient who sends exactly what was asked. */
    suspend fun join(manager: ClinicSponsorshipManager, code: String = CODE) = manager.enroll(code, null, request, choice)

    /** Redeems and refreshes with this fixture's current grant and policy; records every redeem. */
    inner class API : ClinicLicensingAPI {
        var grantVersion = 1
        var policyToken: String? = policy()
        var clinic = "c1"
        var offline = false
        val redeemed = mutableListOf<String>()
        /** What licensing holds; null when the clinic's own server ([server]) holds it. */
        var held: ClinicDataRequest? = request
        var server: ClinicDataRequest? = null
        var reportFails = false
        val licensingReports = mutableListOf<ClinicSelectionReport>()
        val clinicReports = mutableListOf<Triple<ClinicSelectionReport, String, String>>()
        override suspend fun preview(code: String) =
            ClinicPreviewReply("Example Clinic", now + 1_000, policyToken, "intake.clinic.example", held)
        override suspend fun select(token: String, installationID: String, selection: ClinicSelectionReport) {
            if (reportFails) throw ClinicLicensingException(false)
            licensingReports += selection
        }
        override suspend fun clinicRequest(api: String, key: String) = server ?: throw ClinicLicensingException(false)
        override suspend fun report(selection: ClinicSelectionReport, api: String, key: String) {
            if (reportFails) throw ClinicLicensingException(false)
            clinicReports += Triple(selection, api, key)
        }
        override suspend fun redeem(code: String, installationID: String, enrollmentSecret: String, expectedPolicyVersion: Int?): ClinicLicensingReply {
            redeemed += code
            return ClinicLicensingReply(grant(grantVersion, clinic), "Example Clinic", "m", enrollmentSecret, policyToken, held)
        }
        override suspend fun refresh(token: String, installationID: String): ClinicLicensingReply {
            if (offline) throw ClinicLicensingException(false)
            return ClinicLicensingReply(grant(grantVersion, clinic), "Example Clinic", "m", null, policyToken, held)
        }
        override suspend fun disconnect(token: String, installationID: String) {}
    }

    fun manager(scope: CoroutineScope, api: ClinicLicensingAPI = API(), storage: Storage = Storage(
        Json.encodeToString(ClinicSponsorshipRecord(installation)))) =
        ClinicSponsorshipManager(storage, configuration, api, scope, dailyConnectionEnabled = true) { now }

    /** A personal plan the test controls. */
    class Personal(unlocked: Boolean) : EntitlementRepository {
        override val isUnlocked = MutableStateFlow(unlocked)
        override suspend fun verifyAccess() = isUnlocked.value
        override fun refresh() = Unit
        override fun debugSetUnlocked(unlocked: Boolean) { isUnlocked.value = unlocked }
        override fun debugReset() = Unit
    }

    companion object {
        val CODE = "a".repeat(43)
        val SECOND_CODE = "b".repeat(43)
    }
}
