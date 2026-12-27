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
            assertEquals(id, expected.getValue("refreshRequests").jsonPrimitive.boolean, actual.refreshRequests)
            assertEquals(id, expected["api"]?.jsonPrimitive?.content, actual.api)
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

    /** The phone's catalog and the contract's `data-types.json` name the same types, groups apart. */
    @Test
    fun theCatalogIsTheContractsAndroidTypes() {
        val contract = Json.parseToJsonElement(
            generateSequence(File(requireNotNull(System.getProperty("user.dir")))) { it.parentFile }
                .map { File(it, "packages/contracts/clinic-sponsorship/v1/data-types.json") }.first { it.isFile }.readText()).jsonObject
        fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.contentOrNull
        val phone = contract.getValue("types").jsonArray.map { it.jsonObject }.filter { it.text("android") != null }
        assertEquals(phone.associate { it.text("id") to it.text("android") }, ClinicDataCatalog.metrics.mapValues { it.value.id })
        val private = contract.getValue("groups").jsonArray.map { it.jsonObject }
            .filter { it.getValue("private").jsonPrimitive.boolean }.map { it.text("id") }
        assertEquals(phone.filter { it.text("group") in private }.map { it.text("id") }.toSet(),
            ClinicDataCatalog.ids.filter(ClinicDataCatalog::isPrivate).toSet())
    }
}
