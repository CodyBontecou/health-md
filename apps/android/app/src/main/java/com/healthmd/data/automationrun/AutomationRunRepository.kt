package com.healthmd.data.automationrun

import com.healthmd.domain.automationrun.AutomationRun
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/**
 * Each automation's Recent runs (automation-runs-v1). Local to the device: never uploaded, synced
 * or exported. Deleting an automation deletes its runs; changing its destination keeps them.
 */
interface AutomationRunRepository {
    /** Newest first; records that fail a contract rule are dropped, never shown. */
    fun recent(automationId: String, limit: Int = AutomationRun.MAX_RUNS_PER_AUTOMATION): Flow<List<AutomationRun>>

    suspend fun record(run: AutomationRun)

    suspend fun deleteAutomation(automationId: String)
}

@Singleton
class RoomAutomationRunRepository @Inject constructor(
    private val dao: AutomationRunDao,
) : AutomationRunRepository {
    override fun recent(automationId: String, limit: Int): Flow<List<AutomationRun>> =
        dao.observe(automationId, limit.coerceIn(1, AutomationRun.MAX_RUNS_PER_AUTOMATION)).map { rows ->
            rows.mapNotNull { AutomationRun.fromJsonString(it.recordJson) }
        }

    override suspend fun record(run: AutomationRun) {
        require(run.violation() == null) { "invalid automation run: ${run.violation()}" }
        dao.put(
            AutomationRunEntity(
                automationId = run.automationId,
                runId = run.runId,
                finishedAt = run.finishedAt,
                recordJson = run.toJson().toString(),
            ),
        )
    }

    override suspend fun deleteAutomation(automationId: String) = dao.deleteAutomation(automationId)
}
