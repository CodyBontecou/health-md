package com.healthmd.data.automationrun

import androidx.room.Entity

/**
 * One automation-runs-v1 record (`healthmd.automation_run`) in the history database. The record
 * travels as its contract JSON so unknown later fields survive; [finishedAt] is copied out only to
 * order and prune. Health-free by contract.
 */
@Entity(tableName = "automation_runs", primaryKeys = ["automationId", "runId"])
data class AutomationRunEntity(
    val automationId: String,
    val runId: String,
    val finishedAt: String,
    val recordJson: String,
)
