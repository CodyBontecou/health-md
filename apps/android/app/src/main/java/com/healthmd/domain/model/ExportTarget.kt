package com.healthmd.domain.model

import com.healthmd.rawexport.ExportMode
import kotlinx.serialization.Serializable
import java.net.URI
import java.security.MessageDigest

/** A destination that can receive a manual or scheduled Health.md export. */
@Serializable
enum class ExportTarget {
    DEVICE_FOLDER,
    API_ENDPOINT,
    GOOGLE_DRIVE,
    AGENT_DATA_GATEWAY,
    /**
     * myself.md Cloud: the Agent Data v1 upload path with a per-automation upload credential.
     * Play only (F-Droid hides it); bound to this device and automation, so never shared.
     */
    MYSELF_MD,
}

/** Validation and privacy-safe display helpers for user-configured API destinations. */
object APIExportEndpoint {
    fun normalizedOrNull(value: String): String? {
        val trimmed = value.trim()
        if (trimmed.isEmpty() || trimmed.contains('\r') || trimmed.contains('\n')) return null

        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        if (!uri.scheme.equals("https", ignoreCase = true) &&
            !uri.scheme.equals("http", ignoreCase = true)
        ) return null
        if (uri.host.isNullOrBlank()) return null
        if (uri.rawUserInfo != null || uri.rawFragment != null) return null

        return uri.normalize().toASCIIString()
    }

    fun isConfigured(value: String): Boolean = normalizedOrNull(value) != null

    fun displayName(value: String): String =
        normalizedOrNull(value)?.let { URI(it).host } ?: "Configure endpoint"

    /** Stable comparison value that never persists the endpoint or its query parameters. */
    fun fingerprint(value: String): String? = normalizedOrNull(value)?.let { normalized ->
        MessageDigest.getInstance("SHA-256")
            .digest(normalized.toByteArray(Charsets.UTF_8))
            .joinToString("") { byte -> "%02x".format(byte) }
    }

    /** Removes query parameters and fragments so secrets embedded in URLs are never shown or logged. */
    fun redactedDescription(value: String): String {
        val normalized = normalizedOrNull(value) ?: return "No endpoint configured"
        val uri = URI(normalized)
        return runCatching {
            URI(uri.scheme, null, uri.host, uri.port, uri.path.ifBlank { null }, null, null).toASCIIString()
        }.getOrDefault("${uri.scheme}://${uri.host}")
    }
}

/**
 * Validation and privacy-safe display helpers for the user-configured Agent Data gateway
 * destination. Mirrors the [APIExportEndpoint] discipline exactly: non-empty, no CR/LF, an
 * http/https scheme, a host, and no userinfo/fragment; secrets embedded in query parameters
 * are never displayed or logged.
 */
object AgentDataGatewayEndpoint {
    fun normalizedOrNull(value: String): String? {
        val trimmed = value.trim()
        if (trimmed.isEmpty() || trimmed.contains('\r') || trimmed.contains('\n')) return null

        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        if (!uri.scheme.equals("https", ignoreCase = true) &&
            !uri.scheme.equals("http", ignoreCase = true)
        ) return null
        if (uri.host.isNullOrBlank()) return null
        if (uri.rawUserInfo != null || uri.rawFragment != null) return null

        return uri.normalize().toASCIIString()
    }

    fun isConfigured(value: String): Boolean = normalizedOrNull(value) != null

    fun displayName(value: String): String =
        normalizedOrNull(value)?.let { URI(it).host } ?: "Configure endpoint"

    /** Stable comparison value that never persists the endpoint or its query parameters. */
    fun fingerprint(value: String): String? = normalizedOrNull(value)?.let { normalized ->
        MessageDigest.getInstance("SHA-256")
            .digest(normalized.toByteArray(Charsets.UTF_8))
            .joinToString("") { byte -> "%02x".format(byte) }
    }

    /** Removes query parameters and fragments so secrets embedded in URLs are never shown or logged. */
    fun redactedDescription(value: String): String {
        val normalized = normalizedOrNull(value) ?: return "No endpoint configured"
        val uri = URI(normalized)
        return runCatching {
            URI(uri.scheme, null, uri.host, uri.port, uri.path.ifBlank { null }, null, null).toASCIIString()
        }.getOrDefault("${uri.scheme}://${uri.host}")
    }
}

object ExportTargetReadiness {
    fun canExport(
        hasHealthPermissions: Boolean,
        historicalPermissionNeeded: Boolean,
        hasSelectedFormat: Boolean,
        target: ExportTarget,
        hasExportFolder: Boolean,
        apiEndpointConfigured: Boolean,
        googleDriveReady: Boolean = false,
        exportMode: ExportMode = ExportMode.COMPATIBILITY,
        rawProviderSupported: Boolean = true,
        rawSelectionReady: Boolean = true,
        agentDataGatewayConfigured: Boolean = false,
        myselfMdConnected: Boolean = false,
    ): Boolean {
        if (!hasHealthPermissions || historicalPermissionNeeded || !hasSelectedFormat) return false
        // myself.md always takes the records path, so raw-mode readiness doesn't apply to it.
        if (target != ExportTarget.MYSELF_MD && exportMode == ExportMode.RAW_SNAPSHOT &&
            (!rawProviderSupported || !rawSelectionReady)
        ) return false
        return when (target) {
            ExportTarget.DEVICE_FOLDER -> hasExportFolder
            ExportTarget.API_ENDPOINT -> apiEndpointConfigured
            ExportTarget.GOOGLE_DRIVE -> googleDriveReady
            ExportTarget.AGENT_DATA_GATEWAY -> agentDataGatewayConfigured
            ExportTarget.MYSELF_MD -> myselfMdConnected
        }
    }
}
