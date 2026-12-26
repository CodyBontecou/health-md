package com.healthmd.di

import com.healthmd.data.automationrun.AutomationRunDao
import com.healthmd.data.automationrun.AutomationRunRepository
import com.healthmd.data.automationrun.RoomAutomationRunRepository
import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.room.Room
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import com.healthmd.data.history.ExportHistoryDao
import com.healthmd.data.history.ExportHistoryDatabase
import com.healthmd.data.history.ExportHistoryRepositoryImpl
import com.healthmd.widget.glance.ArchiveGlanceWidget
import com.healthmd.data.settings.SettingsRepositoryImpl
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.SettingsRepository
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object DatabaseModule {

    private val MIGRATION_1_2 = object : Migration(1, 2) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("ALTER TABLE export_history ADD COLUMN targetLabel TEXT")
            db.execSQL("ALTER TABLE export_history ADD COLUMN fileCount INTEGER NOT NULL DEFAULT 0")
            db.execSQL("ALTER TABLE export_history ADD COLUMN warningSummary TEXT")
        }
    }

    private val MIGRATION_2_3 = object : Migration(2, 3) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("ALTER TABLE export_history ADD COLUMN targetType TEXT NOT NULL DEFAULT 'DEVICE_FOLDER'")
        }
    }

    private val MIGRATION_3_4 = object : Migration(3, 4) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("ALTER TABLE export_history ADD COLUMN exportMode TEXT NOT NULL DEFAULT 'COMPATIBILITY'")
        }
    }

    private val MIGRATION_4_5 = object : Migration(4, 5) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("ALTER TABLE export_history ADD COLUMN reconciliationKey TEXT")
            db.execSQL(
                "CREATE UNIQUE INDEX IF NOT EXISTS " +
                    "index_export_history_reconciliationKey " +
                    "ON export_history(reconciliationKey)",
            )
        }
    }

    internal val MIGRATION_5_6 = object : Migration(5, 6) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("ALTER TABLE export_history ADD COLUMN profileName TEXT")
        }
    }

    internal val MIGRATION_6_7 = object : Migration(6, 7) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("ALTER TABLE export_history ADD COLUMN driveOperationId TEXT")
        }
    }

    /** Recent runs (automation-runs-v1): a new table; export history is untouched. */
    internal val MIGRATION_7_8 = object : Migration(7, 8) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL(
                "CREATE TABLE IF NOT EXISTS `automation_runs` (`automationId` TEXT NOT NULL, " +
                    "`runId` TEXT NOT NULL, `finishedAt` TEXT NOT NULL, `recordJson` TEXT NOT NULL, " +
                    "PRIMARY KEY(`automationId`, `runId`))",
            )
        }
    }

    @Provides
    @Singleton
    fun provideExportHistoryDatabase(@ApplicationContext context: Context): ExportHistoryDatabase =
        Room.databaseBuilder(
            context,
            ExportHistoryDatabase::class.java,
            "export_history.db",
        )
            .addMigrations(
                MIGRATION_1_2,
                MIGRATION_2_3,
                MIGRATION_3_4,
                MIGRATION_4_5,
                MIGRATION_5_6,
                MIGRATION_6_7,
                MIGRATION_7_8,
            )
            .build()

    @Provides
    fun provideExportHistoryDao(database: ExportHistoryDatabase): ExportHistoryDao =
        database.exportHistoryDao()

    @Provides
    fun provideAutomationRunDao(database: ExportHistoryDatabase): AutomationRunDao =
        database.automationRunDao()

    @Provides
    @Singleton
    fun provideAutomationRunRepository(dao: AutomationRunDao): AutomationRunRepository =
        RoomAutomationRunRepository(dao)

    @Provides
    @Singleton
    fun provideExportHistoryRepository(
        dao: ExportHistoryDao,
        @ApplicationContext context: Context,
    ): ExportHistoryRepository =
        ExportHistoryRepositoryImpl(dao) { ArchiveGlanceWidget.refresh(context) }

    @Provides
    @Singleton
    fun provideSettingsRepository(
        dataStore: DataStore<Preferences>,
        @ApplicationContext context: Context,
    ): SettingsRepository =
        SettingsRepositoryImpl(dataStore, context)
}
