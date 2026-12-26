package com.healthmd.domain.billing

import java.io.File
import java.util.Base64
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** Shared contract fixtures: packages/contracts/clinic-sponsorship/v1/policy-fixtures.json. */
class ClinicPolicyVerifierTest {
    private val fixtures: JsonObject = Json.parseToJsonElement(
        generateSequence(File(requireNotNull(System.getProperty("user.dir")))) { it.parentFile }
            .map { File(it, "packages/contracts/clinic-sponsorship/v1/policy-fixtures.json") }
            .first { it.isFile }.readText(),
    ).jsonObject

    private fun text(key: String) = fixtures.getValue(key).jsonPrimitive.content
    private val verifier = ClinicPolicyVerifier(text("issuer"),
        mapOf(text("key_id") to Base64.getDecoder().decode(text("public_key_der"))))
    private val grant = fixtures.getValue("grant").jsonObject.let {
        ClinicExportGrant(it.getValue("clinicID").jsonPrimitive.content, it.getValue("destinationID").jsonPrimitive.content,
            it.getValue("policyVersion").jsonPrimitive.int, "https://intake.clinic.example/upload", 0, 1, false)
    }

    @Test
    fun everyFixtureVerifiesExactlyAsTheContractExpects() {
        assertEquals(ClinicPolicyVerifier.AUDIENCE, text("audience"))
        for (entry in fixtures.getValue("cases").jsonArray) {
            val case = entry.jsonObject
            val id = case.getValue("id").jsonPrimitive.content
            val actual = verifier.verify(case.getValue("token").jsonPrimitive.content, grant)
            val expected = case["expected"]?.takeIf { it !is JsonNull }?.jsonObject
            if (expected == null) {
                assertNull(id, actual)
                continue
            }
            assertNotNull(id, actual)
            actual!!
            assertEquals(id, expected.getValue("clinicID").jsonPrimitive.content, actual.clinicID)
            assertEquals(id, expected.getValue("destinationID").jsonPrimitive.content, actual.destinationID)
            assertEquals(id, expected.getValue("policyVersion").jsonPrimitive.int, actual.policyVersion)
            assertEquals(id, expected.getValue("data").jsonArray.map { it.jsonPrimitive.content }, actual.data.map { it.wireValue })
            assertEquals(id, expected.getValue("sendAt").jsonPrimitive.content, actual.sendAt)
            assertEquals(id, expected.getValue("patientMayChange").jsonPrimitive.boolean, actual.patientMayChange)
            assertEquals(id, expected.getValue("refreshRequests").jsonPrimitive.boolean, actual.refreshRequests)
            assertEquals(id, expected.getValue("locale").jsonPrimitive.content, actual.locale)
            assertEquals(id, expected["returnURL"]?.jsonPrimitive?.content, actual.returnURL)
        }
    }

    @Test
    fun previewSkipsOnlyTheGrantBinding() {
        val cases = fixtures.getValue("cases").jsonArray.associate {
            it.jsonObject.getValue("id").jsonPrimitive.content to it.jsonObject.getValue("token").jsonPrimitive.content
        }
        // Display-only: a policy for another clinic still shows in a preview, never applies to a grant.
        assertNotNull(verifier.verifyForPreview(cases.getValue("other-clinic")))
        assertNull(verifier.verify(cases.getValue("other-clinic"), grant))
        for (id in listOf("http-return-link", "userinfo-return-link", "query-return-link", "number-return-link",
            "long-return-link", "wrong-issuer", "grant-audience", "unknown-field", "tampered-payload", "grant-envelope", "unknown-key", "oversized")) {
            assertNull(id, verifier.verifyForPreview(cases.getValue(id)))
        }
    }

    @Test
    fun patientChoicesOnlyRemoveTypesAndOnlyWhenAllowed() {
        val editable = ClinicPolicy("c", "d", 1, listOf(ClinicDataType.SLEEP, ClinicDataType.STEPS), "07:00", true, true, "en")
        val choices = ClinicManagedChoices(setOf(ClinicDataType.STEPS, ClinicDataType.BODY_MASS), "06:30")
        assertEquals(listOf(ClinicDataType.SLEEP), choices.effectiveTypes(editable))
        assertEquals("06:30", choices.effectiveSendAt(editable))
        val locked = editable.copy(patientMayChange = false)
        assertEquals(editable.data, choices.effectiveTypes(locked))
        assertEquals("07:00", choices.effectiveSendAt(locked))
    }

    @Test
    fun dataTypesMapToTheContractsAndroidMetrics() {
        assertEquals(setOf("hrv"), ClinicPolicyMetrics.metricIds(ClinicDataType.HEART_RATE_VARIABILITY))
        assertEquals(setOf("weight"), ClinicPolicyMetrics.metricIds(ClinicDataType.BODY_MASS))
        assertEquals(setOf("workouts"), ClinicPolicyMetrics.metricIds(ClinicDataType.WORKOUTS))
        assertEquals(setOf("avg_hr", "min_hr", "max_hr", "resting_hr"), ClinicPolicyMetrics.metricIds(ClinicDataType.HEART_RATE))
        val known = com.healthmd.domain.model.HealthMetrics.allMetrics.map { it.id }.toSet()
        ClinicDataType.entries.forEach { type -> assert(known.containsAll(ClinicPolicyMetrics.metricIds(type))) { type.name } }
    }
}
