package com.healthmd.milestones

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.milestones.MilestoneName
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PlayAppMilestonesTest {
    private class FakeStore : MilestoneStore {
        override var regionRule: RegionRule? = null
        override var choice: SharingChoice = SharingChoice.UNSET
        override var recorded: Set<String> = emptySet()
        override var queue: List<MilestoneEvent> = emptyList()
    }

    private class FakeTransport(var status: Int = 204, override val logsOnly: Boolean = false) : MilestoneTransport {
        val bodies = mutableListOf<String>()
        override suspend fun post(body: String): Int {
            bodies += body
            return status
        }
    }

    private class Harness(
        val store: FakeStore = FakeStore(),
        val transport: FakeTransport = FakeTransport(),
        var region: RegionRule? = RegionRule.OPT_OUT,
        val versionName: String = "3.5.9",
        var overrides: MilestoneTestOverrides? = null,
    ) {
        var regionCalls = 0

        fun recorder(scope: TestScope): PlayAppMilestones {
            val dispatcher = StandardTestDispatcher(scope.testScheduler)
            return PlayAppMilestones(
                store = store,
                region = { regionCalls++; region },
                transport = { transport },
                versionName = versionName,
                testOverrides = { overrides },
                // Not backgroundScope: advanceUntilIdle does not run background work.
                parentScope = CoroutineScope(SupervisorJob()),
                serial = dispatcher,
                io = dispatcher,
            )
        }
    }

    @Test
    fun onlyTheTestLabSettingMarksATestDevice() {
        assertThat(isTestLabDevice("true")).isTrue()
        assertThat(isTestLabDevice(null)).isFalse()
        assertThat(isTestLabDevice("false")).isFalse()
    }

    @Test
    fun optOutRegionRecordsByDefaultAndSendsOneBatch() = runTest {
        val h = Harness()
        val recorder = h.recorder(this)
        recorder.start(null)
        recorder.record(MilestoneName.ONBOARDING_STEP, "welcome")
        recorder.record(MilestoneName.ONBOARDING_STEP, "welcome")
        recorder.record(MilestoneName.FIRST_EXPORT)
        recorder.flush()
        advanceUntilIdle()
        assertThat(h.transport.bodies).containsExactly(
            """{"consent":"default","platform":"android","version":"3.5.9","events":[{"name":"onboarding_step","label":"welcome"},{"name":"first_export","label":""}]}""",
        )
        assertThat(h.store.queue).isEmpty()
        assertThat(h.store.regionRule).isEqualTo(RegionRule.OPT_OUT)
    }

    @Test
    fun oncePerInstallSurvivesARelaunchAndTheRegionIsAskedOnce() = runTest {
        val h = Harness()
        h.recorder(this).apply { start(null); record(MilestoneName.PAYWALL_VIEW, "export"); flush() }
        advanceUntilIdle()
        h.recorder(this).apply { start(null); record(MilestoneName.PAYWALL_VIEW, "export"); flush() }
        advanceUntilIdle()
        assertThat(h.transport.bodies).hasSize(1)
        assertThat(h.regionCalls).isEqualTo(1)
    }

    @Test
    fun optInRegionRecordsNothingUntilAllowed() = runTest {
        val h = Harness(region = RegionRule.OPT_IN)
        val recorder = h.recorder(this)
        recorder.record(MilestoneName.ONBOARDING_STEP, "welcome") // before the region answer
        recorder.start(null)
        recorder.record(MilestoneName.ONBOARDING_STEP, "packs")
        recorder.flush()
        advanceUntilIdle()
        assertThat(h.transport.bodies).isEmpty()
        assertThat(h.store.recorded).isEmpty()
        assertThat(recorder.consent.value?.welcome).isEqualTo(WelcomeConsent.PROMPT)

        recorder.allow()
        recorder.record(MilestoneName.ONBOARDING_STEP, "health")
        recorder.flush()
        advanceUntilIdle()
        assertThat(h.transport.bodies).containsExactly(
            """{"consent":"explicit","platform":"android","version":"3.5.9","events":[{"name":"onboarding_step","label":"health"}]}""",
        )
    }

    @Test
    fun regionFailureIsTreatedAsOptInAndRetriedNextLaunch() = runTest {
        val h = Harness(region = null)
        val recorder = h.recorder(this)
        recorder.start(null)
        recorder.record(MilestoneName.ONBOARDING_STEP, "welcome")
        advanceUntilIdle()
        assertThat(recorder.consent.value).isEqualTo(MilestoneConsent(null, SharingChoice.UNSET))
        assertThat(h.store.recorded).isEmpty()
        h.region = RegionRule.OPT_OUT
        h.recorder(this).start(null)
        advanceUntilIdle()
        assertThat(h.regionCalls).isEqualTo(2)
        assertThat(h.store.regionRule).isEqualTo(RegionRule.OPT_OUT)
    }

    @Test
    fun milestonesWaitingForTheRegionAreRecordedInOptOutRegions() = runTest {
        val h = Harness(region = RegionRule.OPT_OUT)
        val recorder = h.recorder(this)
        recorder.record(MilestoneName.ONBOARDING_STEP, "welcome")
        assertThat(recorder.consent.value).isNull()
        recorder.start(null)
        advanceUntilIdle()
        assertThat(h.transport.bodies.single()).contains(""""label":"welcome"""")
    }

    @Test
    fun turningSharingOffDeletesTheQueueAndStopsRecording() = runTest {
        val h = Harness(transport = FakeTransport(status = 503))
        val recorder = h.recorder(this)
        recorder.start(null)
        recorder.record(MilestoneName.ONBOARDING_STEP, "welcome")
        recorder.flush()
        advanceUntilIdle()
        assertThat(h.store.queue).hasSize(1) // 503 keeps it
        recorder.setSharing(false)
        recorder.record(MilestoneName.ONBOARDING_STEP, "packs")
        advanceUntilIdle()
        assertThat(h.store.queue).isEmpty()
        assertThat(h.store.choice).isEqualTo(SharingChoice.DECLINED)
        assertThat(recorder.consent.value?.welcome).isEqualTo(WelcomeConsent.NONE)
        assertThat(h.store.recorded).doesNotContain("onboarding_step|packs")
    }

    @Test
    fun failedSendKeepsTheQueueAndBadRequestDropsIt() = runTest {
        val h = Harness(transport = FakeTransport(status = MilestoneTransport.NETWORK_FAILURE))
        val recorder = h.recorder(this)
        recorder.start(null)
        recorder.record(MilestoneName.DAILY_OFFER, "loading")
        recorder.flush()
        advanceUntilIdle()
        assertThat(h.transport.bodies).hasSize(1) // no retry loop
        assertThat(h.store.queue).hasSize(1)
        h.transport.status = 400
        recorder.flush()
        advanceUntilIdle()
        assertThat(h.store.queue).isEmpty()
        assertThat(h.store.recorded).contains("daily_offer|loading")
    }

    @Test
    fun suffixedVersionIsNeverSentToProductionButIsLoggedInTestBuilds() = runTest {
        val production = Harness(versionName = "3.5.9-e2e")
        production.recorder(this).apply { start(null); record(MilestoneName.FIRST_EXPORT); flush() }
        advanceUntilIdle()
        assertThat(production.transport.bodies).isEmpty()
        assertThat(production.store.queue).hasSize(1)

        val logging = Harness(versionName = "3.5.9-e2e", transport = FakeTransport(logsOnly = true))
        logging.recorder(this).apply { start(null); record(MilestoneName.FIRST_EXPORT); flush() }
        advanceUntilIdle()
        assertThat(logging.transport.bodies.single()).contains(""""version":"3.5.9-e2e"""")
        assertThat(logging.store.queue).isEmpty()
    }

    @Test
    fun testModeOverridesForceTheRegionAndReset() = runTest {
        val h = Harness(region = RegionRule.OPT_OUT)
        h.store.choice = SharingChoice.DECLINED
        h.store.recorded = setOf("onboarding_step|welcome")
        h.overrides = MilestoneTestOverrides(region = RegionRule.OPT_IN, reset = true)
        val recorder = h.recorder(this)
        recorder.start(null)
        advanceUntilIdle()
        assertThat(recorder.consent.value).isEqualTo(MilestoneConsent(RegionRule.OPT_IN, SharingChoice.UNSET))
        assertThat(h.store.recorded).isEmpty()
        assertThat(h.regionCalls).isEqualTo(0)
    }

    @Test
    fun aFullQueueIsSentInBatchesOfTwenty() = runTest {
        val h = Harness()
        val recorder = h.recorder(this)
        recorder.start(null)
        advanceUntilIdle()
        // 46 distinct pairs is the whole contract table; use synthetic labels for volume.
        repeat(45) { recorder.record(MilestoneName.ONBOARDING_STEP, "l$it") }
        recorder.flush()
        advanceUntilIdle()
        assertThat(h.transport.bodies).hasSize(3)
        assertThat(h.store.queue).isEmpty()
    }
}
