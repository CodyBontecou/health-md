package com.healthmd.domain.billing

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/**
 * The data a clinic policy may ask for (daily-connection contract, "Data types"). Wire values
 * are the contract's; nothing outside this list is ever read for a clinic.
 */
enum class ClinicDataType(val wireValue: String) {
    SLEEP("sleep"),
    HEART_RATE("heart_rate"),
    HEART_RATE_VARIABILITY("heart_rate_variability"),
    STEPS("steps"),
    WORKOUTS("workouts"),
    BODY_MASS("body_mass");

    companion object {
        fun fromWire(value: String): ClinicDataType? = entries.firstOrNull { it.wireValue == value }
    }
}

/** A verified clinic policy (`p1` envelope). Only [ClinicPolicyVerifier] constructs one from a token. */
data class ClinicPolicy(
    val clinicID: String,
    val destinationID: String,
    val policyVersion: Int,
    /** 1–6 unique types, in the clinic's order. */
    val data: List<ClinicDataType>,
    /** `HH:MM`, 24-hour, the patient's local time. */
    val sendAt: String,
    val patientMayChange: Boolean,
    val refreshRequests: Boolean,
    /** `en` or `pt-BR`: the preview language the clinic chose. The app UI follows the phone. */
    val locale: String,
    /** Optional https link back to the clinic, for "Back to <clinic>" after joining. */
    val returnURL: String? = null,
) {
    /** The consent digest of this policy's content ([ClinicPolicyDigest]). */
    val digest: String get() = ClinicPolicyDigest.of(this)

    val sendAtHour: Int get() = sendAt.substring(0, 2).toInt()
    val sendAtMinute: Int get() = sendAt.substring(3, 5).toInt()

    /** Whether this policy belongs to [grant]: same clinic, destination and policy version. */
    fun matches(grant: ClinicExportGrant): Boolean =
        clinicID == grant.clinicID && destinationID == grant.destinationID && policyVersion == grant.policyVersion

    companion object {
        val SEND_AT = Regex("^([01][0-9]|2[0-3]):[0-5][0-9]$")
        val LOCALES = setOf("en", "pt-BR")
    }
}

/**
 * Verifies `p1.<keyID>.<payload>.<signature>` clinic policies with the same build-pinned keys and
 * issuer as grants. The claim set is exact: a missing, extra or mistyped claim means no policy.
 */
class ClinicPolicyVerifier(
    private val issuer: String,
    trustedKeys: Map<String, ByteArray>,
) {
    private val keys = trustedKeys.mapValues { it.value.copyOf() }

    /** A policy that applies to the current verified grant, or null. */
    fun verify(token: String, grant: ClinicExportGrant): ClinicPolicy? =
        verifyForPreview(token)?.takeIf { it.matches(grant) }

    /**
     * A signed policy that is not bound to a grant yet. Display only: an invitation preview shows
     * it before any grant exists; it never authorizes reading or sending data.
     */
    fun verifyForPreview(token: String): ClinicPolicy? = runCatching {
        val payload = ClinicSignedEnvelope.payload(token, "p1", keys)
        val claims = Json.parseToJsonElement(payload.toString(Charsets.UTF_8)).jsonObject
        require(claims.keys == CLAIMS || claims.keys == CLAIMS + RETURN_URL)
        require(claims.string("issuer") == issuer && claims.string("audience") == AUDIENCE)
        val clinicID = claims.string("clinicID").also { require(it.isNotEmpty()) }
        val destinationID = claims.string("destinationID").also { require(it.isNotEmpty()) }
        val version = claims["policyVersion"] as JsonPrimitive
        require(!version.isString)
        val policyVersion = version.content.toInt()
        require(policyVersion >= 1 && version.content == policyVersion.toString())
        val names = (claims["data"] as JsonArray).map { item ->
            (item as JsonPrimitive).also { require(it.isString) }.content
        }
        require(names.size in 1..6 && names.toSet().size == names.size)
        val data = names.map { requireNotNull(ClinicDataType.fromWire(it)) }
        val sendAt = claims.string("sendAt").also { require(ClinicPolicy.SEND_AT.matches(it)) }
        val locale = claims.string("locale").also { require(it in ClinicPolicy.LOCALES) }
        // Same grammar as the endpoint (https, no user info, query or fragment); an invalid link
        // makes the whole policy invalid.
        val returnURL = if (RETURN_URL in claims) claims.string(RETURN_URL).also {
            require(it.length <= MAXIMUM_RETURN_URL && ClinicExportAuthorization.canonicalClinicEndpoint(it) != null)
        } else null
        ClinicPolicy(clinicID, destinationID, policyVersion, data, sendAt,
            claims.flag("patientMayChange"), claims.flag("refreshRequests"), locale, returnURL)
    }.getOrNull()

    private fun JsonObject.string(key: String): String =
        (getValue(key) as JsonPrimitive).also { require(it.isString) }.content

    private fun JsonObject.flag(key: String): Boolean {
        val value = getValue(key) as JsonPrimitive
        require(!value.isString && (value.content == "true" || value.content == "false"))
        return value.content == "true"
    }

    companion object {
        const val AUDIENCE = "healthmd-clinic-policy"
        private const val RETURN_URL = "returnURL"
        private const val MAXIMUM_RETURN_URL = 512
        private val CLAIMS = setOf("issuer", "audience", "clinicID", "destinationID", "policyVersion", "data",
            "sendAt", "patientMayChange", "refreshRequests", "locale")
    }
}

/**
 * What the managed clinic profile exports: the policy's types minus any the patient turned off
 * (only when the policy lets them), at the policy's time or the patient's (same rule).
 * The patient can never add a type, and the endpoint is always the grant's.
 */
data class ClinicManagedChoices(
    val disabled: Set<ClinicDataType> = emptySet(),
    val sendAt: String? = null,
) {
    fun effectiveTypes(policy: ClinicPolicy): List<ClinicDataType> =
        if (policy.patientMayChange) policy.data.filterNot { it in disabled } else policy.data

    fun effectiveSendAt(policy: ClinicPolicy): String =
        sendAt?.takeIf { policy.patientMayChange && ClinicPolicy.SEND_AT.matches(it) } ?: policy.sendAt
}

/**
 * Consent digest of a policy's content (daily-connection contract, "Redeem";
 * packages/contracts/clinic-sponsorship/v1/policy-digest-fixtures.json): SHA-256 hex of the UTF-8
 * canonical JSON `{"data":[ids sorted],"patientMayChange":bool,"refreshRequests":bool,"sendAt":"HH:MM"}`,
 * keys sorted, no whitespace. `locale` and `returnURL` are not part of it.
 */
object ClinicPolicyDigest {
    fun canonical(data: Collection<String>, patientMayChange: Boolean, refreshRequests: Boolean, sendAt: String): String {
        val ids = data.sorted().joinToString(",") { JsonPrimitive(it).toString() }
        return "{\"data\":[$ids],\"patientMayChange\":$patientMayChange,\"refreshRequests\":$refreshRequests," +
            "\"sendAt\":${JsonPrimitive(sendAt)}}"
    }

    fun of(policy: ClinicPolicy): String = sha256Hex(canonical(policy.data.map { it.wireValue }, policy.patientMayChange,
        policy.refreshRequests, policy.sendAt))

    fun sha256Hex(text: String): String = java.security.MessageDigest.getInstance("SHA-256")
        .digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
}

/** Contract table "Data types", Android column: the export metric ids each type selects. */
object ClinicPolicyMetrics {
    fun metricIds(type: ClinicDataType): Set<String> = when (type) {
        ClinicDataType.SLEEP -> setOf("sleep_total", "sleep_deep", "sleep_rem", "sleep_light", "sleep_awake", "sleep_in_bed")
        ClinicDataType.HEART_RATE -> setOf("avg_hr", "min_hr", "max_hr", "resting_hr")
        // Health Connect HRV is RMSSD (android.hrv_rmssd); it keeps its platform-distinct identity.
        ClinicDataType.HEART_RATE_VARIABILITY -> setOf("hrv")
        ClinicDataType.STEPS -> setOf("steps")
        ClinicDataType.WORKOUTS -> setOf("workouts")
        ClinicDataType.BODY_MASS -> setOf("weight")
    }

    fun metricIds(types: Collection<ClinicDataType>): Set<String> = types.flatMapTo(sortedSetOf()) { metricIds(it) }
}
