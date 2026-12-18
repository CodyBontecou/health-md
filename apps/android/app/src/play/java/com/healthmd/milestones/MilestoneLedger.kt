package com.healthmd.milestones

/** One milestone: a contract name and label (`""` when it has none). */
data class MilestoneEvent(val name: String, val label: String) {
    /** Storage key; names and labels never contain `|`. */
    val key: String get() = "$name|$label"

    companion object {
        fun fromKey(key: String): MilestoneEvent? {
            val separator = key.indexOf('|')
            if (separator <= 0) return null
            return MilestoneEvent(key.substring(0, separator), key.substring(separator + 1))
        }
    }
}

/**
 * The once-per-install set and the pending queue. Pure; [PlayAppMilestones] persists it.
 *
 * A pair is recorded at most once per install. A pair that arrives while the queue is full is
 * dropped without being marked recorded, so it can still count later.
 */
class MilestoneLedger(
    recorded: Set<String> = emptySet(),
    queue: List<MilestoneEvent> = emptyList(),
) {
    private val recordedKeys = recorded.toMutableSet()
    private val pending = queue.distinctBy { it.key }.take(MAX_QUEUE).toMutableList()

    val recorded: Set<String> get() = recordedKeys.toSet()
    val queue: List<MilestoneEvent> get() = pending.toList()

    /** Returns true when [event] was queued. */
    fun record(event: MilestoneEvent, sharing: Boolean): Boolean {
        if (!sharing || event.key in recordedKeys || pending.size >= MAX_QUEUE) return false
        recordedKeys += event.key
        pending += event
        return true
    }

    /** The next batch to send: up to [MAX_BATCH] pairs, oldest first. */
    fun nextBatch(): List<MilestoneEvent> = pending.take(MAX_BATCH)

    /**
     * Applies a send result for [batch]: `204` and `400` remove it (delivered, or a batch that
     * can never succeed); anything else keeps it. Returns true when the queue changed.
     */
    fun applyResult(batch: List<MilestoneEvent>, status: Int): Boolean {
        if (status != 204 && status != 400) return false
        val keys = batch.mapTo(HashSet()) { it.key }
        return pending.removeAll { it.key in keys }
    }

    /** Sharing turned off: the pending queue is deleted at once. The recorded set stays. */
    fun clearQueue() = pending.clear()

    companion object {
        const val MAX_QUEUE = 50
        const val MAX_BATCH = 20
    }
}
