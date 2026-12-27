package com.healthmd.data.history

import androidx.room.Database
import androidx.room.RoomDatabase
import com.healthmd.data.automationrun.AutomationRunDao
import com.healthmd.data.automationrun.AutomationRunEntity

@Database(entities = [ExportHistoryEntity::class, AutomationRunEntity::class], version = 8, exportSchema = false)
abstract class ExportHistoryDatabase : RoomDatabase() {
    abstract fun exportHistoryDao(): ExportHistoryDao

    /** Recent runs per automation (automation-runs-v1), added in version 8. */
    abstract fun automationRunDao(): AutomationRunDao
}
