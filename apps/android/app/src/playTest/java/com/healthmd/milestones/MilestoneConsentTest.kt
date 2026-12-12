package com.healthmd.milestones

import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import org.junit.Test

class MilestoneConsentTest {
    private data class Row(val rule: RegionRule?, val choice: SharingChoice, val basis: ConsentBasis?, val welcome: WelcomeConsent)

    @Test
    fun regionTimesChoiceTable() {
        val table = listOf(
            // Opt-out regions: on by default until turned off.
            Row(RegionRule.OPT_OUT, SharingChoice.UNSET, ConsentBasis.DEFAULT, WelcomeConsent.NOTICE),
            Row(RegionRule.OPT_OUT, SharingChoice.ALLOWED, ConsentBasis.EXPLICIT, WelcomeConsent.NOTICE),
            Row(RegionRule.OPT_OUT, SharingChoice.DECLINED, null, WelcomeConsent.NONE),
            // Opt-in regions: nothing until Allow.
            Row(RegionRule.OPT_IN, SharingChoice.UNSET, null, WelcomeConsent.PROMPT),
            Row(RegionRule.OPT_IN, SharingChoice.ALLOWED, ConsentBasis.EXPLICIT, WelcomeConsent.NOTICE),
            Row(RegionRule.OPT_IN, SharingChoice.DECLINED, null, WelcomeConsent.NONE),
            // No region answer: treated as opt-in.
            Row(null, SharingChoice.UNSET, null, WelcomeConsent.PROMPT),
            Row(null, SharingChoice.ALLOWED, ConsentBasis.EXPLICIT, WelcomeConsent.NOTICE),
            Row(null, SharingChoice.DECLINED, null, WelcomeConsent.NONE),
        )
        table.forEach { row ->
            val consent = MilestoneConsent(row.rule, row.choice)
            assertWithMessage("basis for $row").that(consent.basis).isEqualTo(row.basis)
            assertWithMessage("sharing for $row").that(consent.sharing).isEqualTo(row.basis != null)
            assertWithMessage("welcome for $row").that(consent.welcome).isEqualTo(row.welcome)
        }
    }

    @Test
    fun consentWireValuesMatchTheContract() {
        assertThat(ConsentBasis.DEFAULT.wire).isEqualTo("default")
        assertThat(ConsentBasis.EXPLICIT.wire).isEqualTo("explicit")
    }

    @Test
    fun regionResponseParsing() {
        assertThat(RegionRule.parseResponse("""{"rule":"opt-out"}""")).isEqualTo(RegionRule.OPT_OUT)
        assertThat(RegionRule.parseResponse("""{ "rule": "opt-in" }""")).isEqualTo(RegionRule.OPT_IN)
        assertThat(RegionRule.parseResponse("""{"rule":"maybe"}""")).isNull()
        assertThat(RegionRule.parseResponse("""{}""")).isNull()
        assertThat(RegionRule.parseResponse("<html>")).isNull()
    }
}
