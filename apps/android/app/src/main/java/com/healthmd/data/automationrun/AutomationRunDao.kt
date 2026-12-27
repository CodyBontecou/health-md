package com.healthmd.data.automationrun

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import com.healthmd.domain.automationrun.AutomationRun
import kotlinx.coroutines.flow.Flow

@Dao
interface AutomationRunDao {
    @Query("SELECT * FROM automation_runs WHERE automationId = :automationId ORDER BY finishedAt DESC, runId DESC LIMIT :limit")
    fun observe(automationId: String, limit: Int): Flow<List<AutomationRunEntity>>

    @Query("SELECT * FROM automation_runs WHERE automationId = :automationId ORDER BY finishedAt DESC, runId DESC")
    suspend fun all(automationId: String): List<AutomationRunEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: AutomationRunEntity)

    @Query(
        "DELETE FROM automation_runs WHERE automationId = :automationId AND runId NOT IN (" +
            "SELECT runId FROM automation_runs WHERE automationId = :automationId " +
            "ORDER BY finishedAt DESC, runId DESC LIMIT :keep)",
    )
    suspend fun prune(automationId: String, keep: Int)

    /** Replaces a run with the same id, then keeps the newest runs (contract "Store"). */
    @Transaction
    suspend fun put(entity: AutomationRunEntity) {
        upsert(entity)
        prune(entity.automationId, AutomationRun.MAX_RUNS_PER_AUTOMATION)
    }

    @Query("DELETE FROM automation_runs WHERE automationId = :automationId")
    suspend fun deleteAutomation(automationId: String)
}
