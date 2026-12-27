package com.healthmd.clinic

import com.healthmd.data.billing.ClinicLicensingAPI
import com.healthmd.data.billing.ClinicLicensingConfiguration
import com.healthmd.data.billing.ClinicLicensingReply
import com.healthmd.data.billing.ClinicSponsorshipManager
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
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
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

    fun policy(
        version: Int = 1,
        clinic: String = "c1",
        data: List<String> = listOf("sleep", "steps"),
        sendAt: String = "07:00",
        mayChange: Boolean = true,
        refresh: Boolean = true,
    ) = sign("p1", buildJsonObject {
        put("issuer", issuer); put("audience", "healthmd-clinic-policy"); put("clinicID", clinic); put("destinationID", "primary")
        put("policyVersion", version); put("data", buildJsonArray { data.forEach { add(JsonPrimitive(it)) } }); put("sendAt", sendAt)
        put("patientMayChange", mayChange); put("refreshRequests", refresh); put("locale", "en")
    })

    /** Redeems and refreshes with this fixture's current grant and policy; records every redeem. */
    inner class API : ClinicLicensingAPI {
        var grantVersion = 1
        var policyToken: String? = policy()
        var clinic = "c1"
        val redeemed = mutableListOf<String>()
        override suspend fun redeem(code: String, installationID: String, enrollmentSecret: String, expectedPolicyVersion: Int?): ClinicLicensingReply {
            redeemed += code
            return ClinicLicensingReply(grant(grantVersion, clinic), "Example Clinic", "m", enrollmentSecret, policyToken)
        }
        override suspend fun refresh(token: String, installationID: String) =
            ClinicLicensingReply(grant(grantVersion, clinic), "Example Clinic", "m", null, policyToken)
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
