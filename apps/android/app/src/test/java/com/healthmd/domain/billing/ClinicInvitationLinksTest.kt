package com.healthmd.domain.billing

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ClinicInvitationLinksTest {
    private val code = "Abc_-0123456789abcdefghijklmnopqrstuv"

    @Test
    fun bothLinkFormsYieldTheCode() {
        assertEquals(code, ClinicInvitationLinks.code("healthmd://clinic/join?code=$code"))
        assertEquals(code, ClinicInvitationLinks.code("https://healthmd.app/c/#$code"))
        assertEquals(code, ClinicInvitationLinks.code("HTTPS://HealthMD.app/c#$code"))
    }

    @Test
    fun anythingElseIsNotAnInvitation() {
        listOf(
            null, "", "healthmd://clinic/join?code=short",
            "healthmd://clinic/join?code=$code&next=x", "healthmd://clinic/join?other=$code",
            "healthmd://myself/claim?code=$code", "healthmd://clinic/join?code=$code#x",
            "https://healthmd.app/c/$code", "https://healthmd.app/c/?code=$code#$code",
            "https://evil.example/c/#$code", "https://healthmd.app.evil.example/c/#$code",
            "https://user@healthmd.app/c/#$code", "https://healthmd.app:8443/c/#$code",
            "http://healthmd.app/c/#$code", "https://healthmd.app/c/#$code%20",
            "https://healthmd.app/c/#" + "a".repeat(129),
        ).forEach { assertNull(it, ClinicInvitationLinks.code(it)) }
    }
}
