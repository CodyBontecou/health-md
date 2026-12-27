package com.healthmd.domain.billing

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/**
 * A verified clinic policy (`p2` envelope): where the clinic's connection goes and what the phone
 * may do for it. What to send is never here: the clinic asks per patient ([ClinicDataRequest]) and
 * the patient chooses ([ClinicDataChoice]). Only [ClinicPolicyVerifier] constructs one from a token.
 */
data class ClinicPolicy(
    val clinicID: String,
    val destinationID: String,
    val policyVersion: Int,
    val refreshRequests: Boolean,
    /** The clinic's own server for requests and selections: canonical https ending in `/`. */
    val api: String? = null,
    /** Optional https link back to the clinic, for "Back to <clinic>" after joining. */
    val returnURL: String? = null,
) {
    /** The consent digest of this policy's content ([ClinicPolicyDigest]). */
    val digest: String get() = ClinicPolicyDigest.of(this)

    /** Whether this policy belongs to [grant]: same clinic, destination and policy version. */
    fun matches(grant: ClinicExportGrant): Boolean =
        clinicID == grant.clinicID && destinationID == grant.destinationID && policyVersion == grant.policyVersion
}

/**
 * Verifies `p2.<keyID>.<payload>.<signature>` clinic policies with the same build-pinned keys and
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
        val payload = ClinicSignedEnvelope.payload(token, "p2", keys)
        val claims = Json.parseToJsonElement(payload.toString(Charsets.UTF_8)).jsonObject
        require(claims.keys - OPTIONAL == CLAIMS)
        require(claims.string("issuer") == issuer && claims.string("audience") == AUDIENCE)
        val clinicID = claims.string("clinicID").also { require(it.isNotEmpty()) }
        val destinationID = claims.string("destinationID").also { require(it.isNotEmpty()) }
        val version = claims["policyVersion"] as JsonPrimitive
        require(!version.isString)
        val policyVersion = version.content.toInt()
        require(policyVersion >= 1 && version.content == policyVersion.toString())
        // Same grammar as the endpoint (https, no user info, query or fragment); an invalid link
        // makes the whole policy invalid.
        val returnURL = if (RETURN_URL in claims) claims.string(RETURN_URL).also {
            require(it.length <= MAXIMUM_URL && ClinicExportAuthorization.canonicalClinicEndpoint(it) != null)
        } else null
        // The clinic's server is used exactly as signed: already canonical, ending in "/".
        val api = if (API in claims) claims.string(API).also {
            require(it.length <= MAXIMUM_URL && it.endsWith("/") && ClinicExportAuthorization.canonicalClinicEndpoint(it) == it)
        } else null
        ClinicPolicy(clinicID, destinationID, policyVersion, claims.flag("refreshRequests"), api, returnURL)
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
        private const val API = "api"
        private const val MAXIMUM_URL = 512
        private val OPTIONAL = setOf(API, RETURN_URL)
        private val CLAIMS = setOf("issuer", "audience", "clinicID", "destinationID", "policyVersion", "refreshRequests")
    }
}

/**
 * Consent digest of a policy's content (daily-connection contract, "Redeem";
 * packages/contracts/clinic-sponsorship/v1/policy-digest-fixtures.json): SHA-256 hex of the UTF-8
 * canonical JSON `{"api":"<url or empty>","refreshRequests":bool}`. `returnURL` is not part of it.
 */
object ClinicPolicyDigest {
    fun canonical(api: String?, refreshRequests: Boolean): String =
        "{\"api\":${JsonPrimitive(api.orEmpty())},\"refreshRequests\":$refreshRequests}"

    fun of(policy: ClinicPolicy): String = sha256Hex(canonical(policy.api, policy.refreshRequests))

    fun sha256Hex(text: String): String = java.security.MessageDigest.getInstance("SHA-256")
        .digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
}
