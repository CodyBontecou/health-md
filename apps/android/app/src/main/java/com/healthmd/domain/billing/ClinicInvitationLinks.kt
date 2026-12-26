package com.healthmd.domain.billing

import java.net.URI

/**
 * Clinic invitation links (daily-connection contract, "Invitation links"):
 *
 * ```
 * https://healthmd.app/c/#<invitationCode>
 * healthmd://clinic/join?code=<invitationCode>
 * ```
 *
 * The https form keeps the code in the fragment so it never reaches the website. A link only fills
 * in the code for the preview; it never redeems or shares anything by itself.
 */
object ClinicInvitationLinks {
    private val CODE = Regex("^[A-Za-z0-9_-]{32,128}$")

    fun isCode(value: String): Boolean = CODE.matches(value)

    /** The invitation code in [link], or null when it is not exactly one of the two link forms. */
    fun code(link: String?): String? = runCatching {
        if (link == null || link.length > 512) return null
        val uri = URI(link)
        val code = when (uri.scheme?.lowercase()) {
            "healthmd" -> {
                require(uri.host?.lowercase() == "clinic" && uri.rawPath == "/join" && uri.rawFragment == null &&
                    uri.rawUserInfo == null && uri.port == -1)
                val query = requireNotNull(uri.rawQuery)
                require(query.startsWith("code=") && '&' !in query)
                query.removePrefix("code=")
            }
            "https" -> {
                require(uri.host?.lowercase() == "healthmd.app" && (uri.rawPath == "/c/" || uri.rawPath == "/c") &&
                    uri.rawQuery == null && uri.rawUserInfo == null && uri.port == -1)
                requireNotNull(uri.rawFragment)
            }
            else -> return null
        }
        code.takeIf(::isCode)
    }.getOrNull()
}
