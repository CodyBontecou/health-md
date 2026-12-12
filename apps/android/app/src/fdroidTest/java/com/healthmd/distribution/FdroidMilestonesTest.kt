package com.healthmd.distribution

import com.google.common.truth.Truth.assertThat
import com.healthmd.di.MilestonesModule
import com.healthmd.domain.milestones.AppMilestones
import java.io.File
import org.junit.Assert.assertThrows
import org.junit.Test

/** F-Droid has no analytics (`docs/analytics/app-milestones.md`, "Where it is off"). */
class FdroidMilestonesTest {
    @Test
    fun fdroidBindsTheNoOp() {
        assertThat(MilestonesModule.provideAppMilestones()).isSameInstanceAs(AppMilestones.None)
    }

    @Test
    fun recorderStateAndEndpointAreNotCompiledIn() {
        listOf(
            "com.healthmd.milestones.PlayAppMilestones",
            "com.healthmd.milestones.HttpMilestoneTransport",
            "com.healthmd.milestones.SharedPreferencesMilestoneStore",
            "com.healthmd.milestones.MilestoneConsentViewModel",
        ).forEach { name ->
            assertThrows(name, ClassNotFoundException::class.java) { Class.forName(name) }
        }
        val mainSources = File(appRoot(), "src/main").walkTopDown().filter { it.isFile }.map { it.readText() }
        assertThat(mainSources.none { "healthmd.app/_i/" in it }).isTrue()
        assertThat(File(appRoot(), "src/main/res/values/app_milestones.xml").exists()).isFalse()
    }

    private fun appRoot(): File = generateSequence(File("").absoluteFile) { it.parentFile }
        .first { File(it, "src/main/AndroidManifest.xml").isFile }
}
