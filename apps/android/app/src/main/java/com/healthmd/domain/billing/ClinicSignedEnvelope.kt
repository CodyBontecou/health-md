package com.healthmd.domain.billing

import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

/**
 * The licensing service's signed envelope: `<version>.<keyID>.<base64url(JSON)>.<base64url(P-256 r||s)>`,
 * signed over the first three components with a build-pinned key. Grants use `v1`, clinic
 * policies `p1`; the version prefix keeps one envelope from being accepted as the other.
 */
internal object ClinicSignedEnvelope {
    const val MAXIMUM_LENGTH = 8192

    /** The verified payload bytes, or an exception for anything malformed, unknown or unsigned. */
    fun payload(token: String, version: String, keys: Map<String, ByteArray>): ByteArray {
        require(token.length <= MAXIMUM_LENGTH)
        val parts = token.split('.')
        require(parts.size == 4 && parts[0] == version)
        val keyData = requireNotNull(keys[parts[1]])
        val payload = decode(parts[2])
        val signature = decode(parts[3])
        require(signature.size == 64)
        val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(keyData))
        val verifier = Signature.getInstance("SHA256withECDSA")
        verifier.initVerify(key)
        verifier.update(parts.take(3).joinToString(".").toByteArray(Charsets.US_ASCII))
        require(verifier.verify(derSignature(signature)))
        return payload
    }

    private fun decode(value: String): ByteArray {
        require(value.isNotEmpty() && value.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '-' || it == '_' })
        val bytes = Base64.getUrlDecoder().decode(value)
        require(Base64.getUrlEncoder().withoutPadding().encodeToString(bytes) == value)
        return bytes
    }

    private fun derSignature(raw: ByteArray): ByteArray {
        fun integer(bytes: ByteArray): ByteArray {
            val first = bytes.indexOfFirst { it != 0.toByte() }.let { if (it < 0) bytes.lastIndex else it }
            val significant = bytes.copyOfRange(first, bytes.size)
            val positive = if (significant[0].toInt() and 0x80 != 0) byteArrayOf(0) + significant else significant
            return byteArrayOf(2, positive.size.toByte()) + positive
        }
        val body = integer(raw.copyOfRange(0, 32)) + integer(raw.copyOfRange(32, 64))
        return byteArrayOf(0x30, body.size.toByte()) + body
    }
}
