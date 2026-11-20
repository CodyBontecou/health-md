package com.healthmd.data.scheduler

/** Delivers a scheduled profile fallback without giving the Worker other scheduling authority. */
fun interface ProfileAlarmDelivery {
    suspend fun deliver(profileId: String, recoveryGeneration: Long)
}
