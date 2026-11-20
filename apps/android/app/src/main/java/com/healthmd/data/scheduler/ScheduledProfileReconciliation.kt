package com.healthmd.data.scheduler

/** Re-arms scheduled profile work through the owning native scheduler after a Worker outcome. */
fun interface ScheduledProfileReconciliation {
    suspend fun reconcile()
}
