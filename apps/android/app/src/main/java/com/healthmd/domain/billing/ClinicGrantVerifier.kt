package com.healthmd.domain.billing

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Reviewed app configuration owns keys; tokens cannot supply new trust roots. */
class ClinicGrantVerifier(
    private val issuer: String,
    private val audience: String,
    trustedKeys: Map<String, ByteArray>,
) {
    private val keys = trustedKeys.mapValues { it.value.copyOf() }
    private val json = Json { ignoreUnknownKeys = false }

    @Serializable
    private data class Claims(
        val issuer: String,
        val audience: String,
        val installationID: String,
        val sponsorshipID: String,
        val clinicID: String,
        val destinationID: String,
        val policyVersion: Int,
        val endpoint: String,
        val issuedAtMilliseconds: Long,
        val expiresAtMilliseconds: Long,
    )

    /** v1.keyID.payload.signature; signature is P256 r||s over the first three components. */
    fun verify(token: String, installationID: String, nowMilliseconds: Long): ClinicExportGrant? = runCatching {
        require(installationID.isNotEmpty())
        val payload = ClinicSignedEnvelope.payload(token, "v1", keys)
        val c = json.decodeFromString<Claims>(payload.toString(Charsets.UTF_8))
        require(c.issuer == issuer && c.audience == audience && c.installationID == installationID && c.sponsorshipID.isNotEmpty())
        val grant = ClinicExportGrant(c.clinicID, c.destinationID, c.policyVersion, c.endpoint,
            c.issuedAtMilliseconds, c.expiresAtMilliseconds, false)
        val probe = ClinicExportRequest(true, c.clinicID, c.destinationID, c.policyVersion, c.endpoint, true)
        require(ClinicExportAuthorization.decide(false, grant, probe, nowMilliseconds) ==
            ClinicExportDecision.ALLOWED_CLINIC_DESTINATION)
        grant
    }.getOrNull()
}
