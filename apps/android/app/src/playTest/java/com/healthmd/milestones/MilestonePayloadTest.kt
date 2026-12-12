package com.healthmd.milestones

import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertThrows
import org.junit.Test

class MilestonePayloadTest {
    @Test
    fun versionFilterAcceptsMarketingVersionsOnly() {
        listOf("3.5.9", "4.0", "10.20.30", "0.1.999").forEach {
            assertWithMessage(it).that(MilestonePayload.sanitizedVersion(it)).isEqualTo(it)
        }
        listOf("3.5.9-e2e", "3.5.9-debug", "3", "3.5.9.1", "1000.0.0", "v3.5.9", "3.5.x", "", " 3.5.9", null).forEach {
            assertWithMessage(it.toString()).that(MilestonePayload.sanitizedVersion(it)).isNull()
        }
    }

    @Test
    fun payloadHasExactlyTheContractKeys() {
        val body = MilestonePayload.json(
            ConsentBasis.DEFAULT,
            "3.5.9",
            listOf(MilestoneEvent("onboarding_step", "daily"), MilestoneEvent("first_export", "")),
        )
        assertThat(body).isEqualTo(
            """{"consent":"default","platform":"android","version":"3.5.9","events":[{"name":"onboarding_step","label":"daily"},{"name":"first_export","label":""}]}""",
        )
        val json = Json.parseToJsonElement(body).jsonObject
        assertThat(json.keys).containsExactly("consent", "platform", "version", "events")
        json.getValue("events").jsonArray.forEach { assertThat(it.jsonObject.keys).containsExactly("name", "label") }
        assertThat(
            Json.parseToJsonElement(MilestonePayload.json(ConsentBasis.EXPLICIT, "4.0", listOf(MilestoneEvent("a", "b"))))
                .jsonObject.getValue("consent").jsonPrimitive.content,
        ).isEqualTo("explicit")
    }

    @Test
    fun batchSizeIsOneToTwenty() {
        assertThrows(IllegalArgumentException::class.java) { MilestonePayload.json(ConsentBasis.DEFAULT, "1.0", emptyList()) }
        assertThrows(IllegalArgumentException::class.java) {
            MilestonePayload.json(ConsentBasis.DEFAULT, "1.0", (0..20).map { MilestoneEvent("n", "$it") })
        }
    }
}
