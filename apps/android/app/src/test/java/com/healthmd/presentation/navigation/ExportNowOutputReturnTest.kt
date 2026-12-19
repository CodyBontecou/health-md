package com.healthmd.presentation.navigation

import com.google.common.truth.Truth.assertThat
import com.healthmd.presentation.navigation.ExportNowOutputReturn.Step
import com.healthmd.presentation.schedule.AutomationRoutes
import org.junit.Test

class ExportNowOutputReturnTest {
    @Test
    fun waitsUntilTheOutputPageHasShown() {
        assertThat(ExportNowOutputReturn.next(false, SubRoutes.EXPORT_NOW)).isEqualTo(Step.WAIT)
        assertThat(ExportNowOutputReturn.next(false, null)).isEqualTo(Step.WAIT)
    }

    @Test
    fun marksTheOutputPageAsShown() {
        assertThat(ExportNowOutputReturn.next(false, AutomationRoutes.PAGE)).isEqualTo(Step.OUTPUT_SHOWN)
        assertThat(ExportNowOutputReturn.next(true, AutomationRoutes.PAGE)).isEqualTo(Step.OUTPUT_SHOWN)
    }

    @Test
    fun reopensTheSheetOnceTheOutputPageIsLeft() {
        assertThat(ExportNowOutputReturn.next(true, SubRoutes.AUTOMATION_DETAIL)).isEqualTo(Step.REOPEN)
        assertThat(ExportNowOutputReturn.next(true, null)).isEqualTo(Step.WAIT)
    }
}
