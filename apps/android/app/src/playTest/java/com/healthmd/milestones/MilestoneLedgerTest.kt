package com.healthmd.milestones

import com.google.common.truth.Truth.assertThat
import org.junit.Test

class MilestoneLedgerTest {
    private fun event(i: Int) = MilestoneEvent("onboarding_step", "label$i")

    @Test
    fun eachPairIsRecordedOncePerInstall() {
        val ledger = MilestoneLedger()
        assertThat(ledger.record(MilestoneEvent("daily_offer", "trial"), sharing = true)).isTrue()
        assertThat(ledger.record(MilestoneEvent("daily_offer", "trial"), sharing = true)).isFalse()
        // A different label of the same name is its own pair.
        assertThat(ledger.record(MilestoneEvent("daily_offer", "loading"), sharing = true)).isTrue()
        ledger.applyResult(ledger.nextBatch(), 204)
        // Still once per install after delivery: the recorded set outlives the queue.
        assertThat(ledger.record(MilestoneEvent("daily_offer", "trial"), sharing = true)).isFalse()
        val restored = MilestoneLedger(ledger.recorded, ledger.queue)
        assertThat(restored.record(MilestoneEvent("daily_offer", "loading"), sharing = true)).isFalse()
    }

    @Test
    fun nothingIsRecordedWhileSharingIsOff() {
        val ledger = MilestoneLedger()
        assertThat(ledger.record(event(1), sharing = false)).isFalse()
        assertThat(ledger.queue).isEmpty()
        // Not marked recorded: it can count once sharing is on.
        assertThat(ledger.record(event(1), sharing = true)).isTrue()
    }

    @Test
    fun queueIsCappedAtFiftyAndOverflowIsNotMarkedRecorded() {
        val ledger = MilestoneLedger()
        repeat(60) { ledger.record(event(it), sharing = true) }
        assertThat(ledger.queue).hasSize(MilestoneLedger.MAX_QUEUE)
        assertThat(ledger.queue.first()).isEqualTo(event(0))
        assertThat(ledger.recorded).doesNotContain(event(55).key)
        ledger.applyResult(ledger.nextBatch(), 204)
        assertThat(ledger.record(event(55), sharing = true)).isTrue()
        // A restored queue is capped too.
        assertThat(MilestoneLedger(queue = (0 until 70).map(::event)).queue).hasSize(50)
    }

    @Test
    fun batchesHoldAtMostTwentyOldestFirst() {
        val ledger = MilestoneLedger()
        repeat(45) { ledger.record(event(it), sharing = true) }
        assertThat(ledger.nextBatch()).isEqualTo((0 until 20).map(::event))
    }

    @Test
    fun deliveryResults() {
        val ledger = MilestoneLedger()
        repeat(3) { ledger.record(event(it), sharing = true) }
        val batch = ledger.nextBatch()
        assertThat(ledger.applyResult(batch, 500)).isFalse()
        assertThat(ledger.applyResult(batch, MilestoneTransport.NETWORK_FAILURE)).isFalse()
        assertThat(ledger.applyResult(batch, 429)).isFalse()
        assertThat(ledger.queue).hasSize(3)
        assertThat(ledger.applyResult(batch, 400)).isTrue()
        assertThat(ledger.queue).isEmpty()
        ledger.record(event(9), sharing = true)
        assertThat(ledger.applyResult(ledger.nextBatch(), 204)).isTrue()
        assertThat(ledger.queue).isEmpty()
    }

    @Test
    fun clearingTheQueueKeepsTheRecordedSet() {
        val ledger = MilestoneLedger()
        ledger.record(event(1), sharing = true)
        ledger.clearQueue()
        assertThat(ledger.queue).isEmpty()
        assertThat(ledger.record(event(1), sharing = true)).isFalse()
    }

    @Test
    fun keysRoundTripIncludingEmptyLabels() {
        assertThat(MilestoneEvent.fromKey(MilestoneEvent("first_export", "").key)).isEqualTo(MilestoneEvent("first_export", ""))
        assertThat(MilestoneEvent.fromKey("first_note|sample_no_data")).isEqualTo(MilestoneEvent("first_note", "sample_no_data"))
        assertThat(MilestoneEvent.fromKey("broken")).isNull()
    }
}
