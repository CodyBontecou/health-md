package com.healthmd.milestones

import android.app.Activity
import android.app.Application
import android.os.Bundle
import com.healthmd.domain.milestones.AppMilestones
import com.healthmd.domain.milestones.MilestoneName
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Test-mode overrides read from [com.healthmd.testing.TestMode] once test mode is active. */
data class MilestoneTestOverrides(val region: RegionRule?, val reset: Boolean)

/**
 * Google Play recorder for anonymous onboarding milestones (`docs/analytics/app-milestones.md`).
 *
 * - Records a name/label pair at most once per install, only while sharing is on.
 * - Until the region answer is known (or failed this launch), milestones wait in memory; then
 *   they are recorded if sharing is on and dropped otherwise, so nothing is kept before a
 *   decision in opt-in regions.
 * - Sends batches when onboarding changes step ([flush]), when the app goes to the background,
 *   and on the next launch ([start]). No retry loop, no background job.
 *
 * All state is touched on one serial dispatcher; only the network calls leave it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PlayAppMilestones(
    private val store: MilestoneStore,
    private val region: RegionSource,
    /** Chosen per send: test mode can switch on after the process started. */
    private val transport: () -> MilestoneTransport,
    private val versionName: String,
    private val testOverrides: () -> MilestoneTestOverrides? = { null },
    parentScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    serial: CoroutineDispatcher = Dispatchers.IO.limitedParallelism(1),
    private val io: CoroutineDispatcher = Dispatchers.IO,
) : AppMilestones {
    private val scope = CoroutineScope(parentScope.coroutineContext + serial)

    private var loaded = false
    private var ledger = MilestoneLedger()
    private var storedRule: RegionRule? = null
    private var regionOverride: RegionRule? = null
    private var choice = SharingChoice.UNSET
    private var regionAttemptFinished = false
    private var testModeApplied = false
    private val unresolved = mutableListOf<MilestoneEvent>()
    private var flushing = false
    private var flushAgain = false

    private val _consent = MutableStateFlow<MilestoneConsent?>(null)

    /** Null until the stored state is loaded and the region rule is known or could not be fetched. */
    val consent: StateFlow<MilestoneConsent?> = _consent.asStateFlow()

    /** Application start: load, ask the region once, send what the last session left. */
    fun start(application: Application?): Job {
        application?.registerActivityLifecycleCallbacks(BackgroundFlush())
        return scope.launch {
            prepare()
            if (storedRule == null && regionOverride == null) {
                val answer = region.fetch()
                if (answer != null) {
                    storedRule = answer
                    store.regionRule = answer
                }
            }
            regionAttemptFinished = true
            resolve()
            flushNow()
        }
    }

    /** Reload and apply test-mode overrides (the consent UI calls this when it appears). */
    fun refresh(): Job = scope.launch { prepare(); resolve() }

    override fun record(name: MilestoneName, label: String) {
        val event = MilestoneEvent(name.wire, label)
        scope.launch {
            prepare()
            if (!isResolved()) {
                if (unresolved.none { it.key == event.key }) unresolved += event
            } else if (ledger.record(event, currentConsent().sharing)) {
                persistLedger()
            }
        }
    }

    override fun flush() {
        scope.launch { flushNow() }
    }

    /** The Welcome prompt's Allow, or the Settings switch turned on. */
    fun allow(): Job = setChoice(SharingChoice.ALLOWED)

    /** The Welcome prompt's No thanks, or the Settings switch turned off: the queue is deleted at once. */
    fun decline(): Job = setChoice(SharingChoice.DECLINED)

    fun setSharing(enabled: Boolean): Job = if (enabled) allow() else decline()

    private fun setChoice(value: SharingChoice): Job = scope.launch {
        prepare()
        choice = value
        store.choice = value
        if (value == SharingChoice.DECLINED) {
            ledger.clearQueue()
            unresolved.clear()
            persistLedger()
        }
        publish()
    }

    private fun prepare() {
        if (!loaded) {
            loaded = true
            storedRule = store.regionRule
            choice = store.choice
            ledger = MilestoneLedger(store.recorded, store.queue)
        }
        if (!testModeApplied) {
            testOverrides()?.let { overrides ->
                testModeApplied = true
                if (overrides.reset) {
                    choice = SharingChoice.UNSET
                    store.choice = SharingChoice.UNSET
                    ledger = MilestoneLedger()
                    unresolved.clear()
                    persistLedger()
                }
                regionOverride = overrides.region
            }
        }
        publish()
    }

    private fun isResolved(): Boolean = regionOverride != null || storedRule != null || regionAttemptFinished

    private fun currentConsent() = MilestoneConsent(regionOverride ?: storedRule, choice)

    /** Records what waited for the region answer, if sharing turned out to be on. */
    private fun resolve() {
        if (!isResolved() || unresolved.isEmpty()) return publish()
        val sharing = currentConsent().sharing
        var changed = false
        unresolved.forEach { changed = ledger.record(it, sharing) || changed }
        unresolved.clear()
        if (changed) persistLedger()
        publish()
    }

    private fun publish() {
        _consent.value = if (loaded && isResolved()) currentConsent() else null
    }

    private fun persistLedger() {
        store.recorded = ledger.recorded
        store.queue = ledger.queue
    }

    private suspend fun flushNow() {
        prepare()
        if (flushing) {
            flushAgain = true
            return
        }
        flushing = true
        try {
            do {
                flushAgain = false
                while (sendNextBatch()) Unit
            } while (flushAgain)
        } finally {
            flushing = false
        }
    }

    /** Sends one batch. Returns true when the queue moved on and another batch may follow. */
    private suspend fun sendNextBatch(): Boolean {
        val basis = currentConsent().basis ?: return false
        val batch = ledger.nextBatch().takeIf { it.isNotEmpty() } ?: return false
        val sender = transport()
        val version = MilestonePayload.sanitizedVersion(versionName)
            ?: if (sender.logsOnly) versionName else return false // A suffixed version is never sent.
        val body = MilestonePayload.json(basis, version, batch)
        val status = withContext(io) { sender.post(body) }
        if (!ledger.applyResult(batch, status)) return false
        persistLedger()
        return true
    }

    /** Sends the queue when the last activity stops (the app went to the background). */
    private inner class BackgroundFlush : Application.ActivityLifecycleCallbacks {
        private var started = 0
        override fun onActivityStarted(activity: Activity) { started++ }
        override fun onActivityStopped(activity: Activity) {
            started = (started - 1).coerceAtLeast(0)
            if (started == 0 && !activity.isChangingConfigurations) flush()
        }
        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
        override fun onActivityResumed(activity: Activity) = Unit
        override fun onActivityPaused(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
        override fun onActivityDestroyed(activity: Activity) = Unit
    }
}
