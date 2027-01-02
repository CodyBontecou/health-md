package com.healthmd.export

import android.app.Activity
import com.healthmd.domain.billing.FreemiumPolicy
import com.healthmd.domain.exportengine.RangeSummaryFile
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.SleepDayAttributionOverride
import com.healthmd.domain.review.ReviewPromptResult
import com.healthmd.domain.review.ReviewPrompter
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.ExportArchive
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import java.time.LocalDate
import java.time.ZoneId

class FakeHealthRepository : HealthRepository {
    private val dataByDate = mutableMapOf<LocalDate, HealthData>()

    val fetchedDates = mutableListOf<LocalDate>()
    var available: Boolean = true
    var permissionsGranted: Boolean = true
    var historicalReadPermissionGranted: Boolean = true
    var backgroundReadPermissionGranted: Boolean = true
    var earliestDataDate: LocalDate? = null
    var beforeFirstUnlock: Boolean = false
    var fetchBehavior: suspend (LocalDate) -> HealthData = { date ->
        dataByDate[date] ?: HealthData(date)
    }

    fun putData(data: HealthData) {
        dataByDate[data.date] = data
    }

    override suspend fun resolveCaptureContext(
        zoneId: ZoneId,
        sleepDayAttributionOverride: SleepDayAttributionOverride,
    ) = AndroidCaptureContext(
        zoneId,
        (sleepDayAttributionOverride as? SleepDayAttributionOverride.Value)?.attribution
            ?: SleepDayAttribution.DEFAULT,
    )

    override suspend fun fetchHealthData(date: LocalDate): HealthData {
        fetchedDates.add(date)
        return fetchBehavior(date)
    }

    override suspend fun isAvailable(): Boolean = available

    override suspend fun hasPermissions(): Boolean = permissionsGranted

    override suspend fun hasHistoricalReadPermission(): Boolean = historicalReadPermissionGranted

    override suspend fun hasBackgroundReadPermission(): Boolean = backgroundReadPermissionGranted

    override suspend fun getEarliestDataDate(): LocalDate? = earliestDataDate

    override fun isBeforeFirstUnlock(): Boolean = beforeFirstUnlock
}

class FakeExportRepository : ExportRepository {
    val exportedDates = mutableListOf<LocalDate>()
    val exportedData = mutableListOf<HealthData>()
    val exportSettings = mutableListOf<ExportSettings>()
    val resultsByDate = mutableMapOf<LocalDate, Boolean>()
    var defaultResult: Boolean = true
    var hasFolder: Boolean = true
    var folderName: String? = "Health.md"
    val resumableFolderOperationIds = mutableSetOf<String>()
    val discardedFolderOperationIds = mutableListOf<String>()
    var exportBehavior: suspend (HealthData, ExportSettings) -> Boolean = { data, _ ->
        resultsByDate[data.date] ?: defaultResult
    }

    override suspend fun exportHealthData(data: HealthData, settings: ExportSettings): Boolean {
        exportedDates.add(data.date)
        exportedData.add(data)
        exportSettings.add(settings)
        return exportBehavior(data, settings)
    }

    /** Every zip run's requested dates, and the ones whose zip was written. */
    val archiveRequests = mutableListOf<List<LocalDate>>()
    val publishedArchives = mutableListOf<List<LocalDate>>()

    override fun beginExportArchive(dates: List<LocalDate>, settings: ExportSettings): ExportArchive {
        archiveRequests += dates
        return object : ExportArchive {
            override val relativePath = settings.exportArchiveRelativePath(dates)
            override suspend fun addDay(data: HealthData, settings: ExportSettings) = exportHealthData(data, settings)
            override suspend fun addDataDictionary(settings: ExportSettings) = true
            override suspend fun addFile(relativePath: String, source: java.io.File) = true
            override suspend fun addRangeSummary(file: RangeSummaryFile) = writeRangeSummary(file)
            override suspend fun publish() = publishedArchives.add(dates)
            override suspend fun discard() = Unit
        }
    }

    val rangeSummaries = mutableListOf<RangeSummaryFile>()
    var rangeSummaryResult = true

    override suspend fun writeRangeSummary(file: RangeSummaryFile): Boolean {
        if (rangeSummaryResult) rangeSummaries += file
        return rangeSummaryResult
    }

    override suspend fun hasResumableDurableScheduledFolderOperation(
        operationId: String,
        dates: List<LocalDate>,
        settings: ExportSettings,
        settingsSnapshotJson: String,
    ): Boolean = operationId in resumableFolderOperationIds

    override suspend fun discardDurableScheduledFolderOperation(operationId: String) {
        discardedFolderOperationIds += operationId
    }

    override suspend fun hasExportFolder(): Boolean = hasFolder

    override fun getExportFolderName(): String? = folderName
}

class FakeSettingsRepository(
    initialSettings: ExportSettings = ExportSettings(),
    initialFolderUri: String? = "content://exports",
    initialFreeExportsRemaining: Int = FreemiumPolicy.FREE_EXPORT_LIMIT,
    initialPurchased: Boolean = false,
    initialFirstHealthPermissionGrantDate: LocalDate? = null,
) : SettingsRepository {
    private val exportSettingsState = MutableStateFlow(initialSettings)
    private val exportFolderUriState = MutableStateFlow(initialFolderUri)
    private val freeExportsUsedState = MutableStateFlow(
        FreemiumPolicy.sanitizedUsedCount(
            FreemiumPolicy.FREE_EXPORT_LIMIT - initialFreeExportsRemaining.coerceIn(
                0,
                FreemiumPolicy.FREE_EXPORT_LIMIT,
            )
        )
    )
    private val isPurchasedState = MutableStateFlow(initialPurchased)
    private val hasCompletedOnboardingState = MutableStateFlow(false)
    private val selectedHealthProviderIdState = MutableStateFlow("health_connect")
    private val connectedHealthProviderIdsState = MutableStateFlow(setOf("health_connect"))
    private val firstHealthPermissionGrantDateState = MutableStateFlow(initialFirstHealthPermissionGrantDate)
    private val lastPresentedReleaseVersionState = MutableStateFlow<String?>(null)

    var decrementFreeExportsCalls: Int = 0
        private set
    var successfulExportCount: Int = 0
        private set
    var lastReviewAttemptEpochMillis: Long? = null
        private set
    var lastReviewAttemptVersionCode: Long? = null
        private set
    var lastReviewFailureEpochMillis: Long? = null
        private set
    private val initialExtraSuccessDays = 0
    private val reviewSuccessDays = mutableSetOf<Long>()
    var successDayCount = 0
        private set

    override val exportSettings: Flow<ExportSettings> = exportSettingsState

    override suspend fun updateExportSettings(settings: ExportSettings) {
        exportSettingsState.value = settings
    }

    override suspend fun getExportSettings(): ExportSettings = exportSettingsState.value

    override val exportFolderUri: Flow<String?> = exportFolderUriState

    override suspend fun saveExportFolderUri(uri: String) {
        exportFolderUriState.value = uri
    }

    override suspend fun getExportFolderUri(): String? = exportFolderUriState.value

    override val freeExportsUsed: Flow<Int> = freeExportsUsedState

    override val freeExportsRemaining: Flow<Int> = freeExportsUsedState.map { used ->
        FreemiumPolicy.remainingExports(used)
    }

    override suspend fun recordFreeExportUse() {
        decrementFreeExportsCalls++
        freeExportsUsedState.value = FreemiumPolicy.sanitizedUsedCount(freeExportsUsedState.value + 1)
    }

    override suspend fun decrementFreeExports() {
        recordFreeExportUse()
    }

    override suspend fun resetFreeExports() {
        freeExportsUsedState.value = 0
    }

    override suspend fun getFreeExportsUsed(): Int = freeExportsUsedState.value

    override suspend fun getFreeExportsRemaining(): Int = FreemiumPolicy.remainingExports(freeExportsUsedState.value)

    override val isPurchased: Flow<Boolean> = isPurchasedState

    override suspend fun setPurchased(purchased: Boolean) {
        val wasPurchased = isPurchasedState.value
        isPurchasedState.value = purchased
        if (purchased && !wasPurchased) resetFreeExports()
    }

    override val hasCompletedOnboarding: Flow<Boolean> = hasCompletedOnboardingState

    override suspend fun resolveOnboardingCompletion(): Boolean =
        hasCompletedOnboardingState.value

    override suspend fun setOnboardingCompleted(completed: Boolean) {
        hasCompletedOnboardingState.value = completed
    }

    override suspend fun getSuccessfulExportCount(): Int = successfulExportCount

    private val successfulOperationIds = mutableSetOf<String>()
    override suspend fun recordSuccessfulExportOnce(operationId: String): Boolean {
        if (!successfulOperationIds.add(operationId)) return false
        recordReviewEligibleSuccess(java.time.LocalDate.now().toEpochDay())
        return true
    }

    var lastReviewSuccessEpochDay: Long? = null
        private set

    override suspend fun recordReviewEligibleSuccess(epochDay: Long) {
        successfulExportCount++
        lastReviewSuccessEpochDay = epochDay
        if (reviewSuccessDays.add(epochDay)) successDayCount = reviewSuccessDays.size + initialExtraSuccessDays
    }

    var scheduledReviewMomentPending: Boolean = false

    override suspend fun recordScheduledReviewSuccess(epochDay: Long) {
        recordReviewEligibleSuccess(epochDay)
        scheduledReviewMomentPending = true
    }

    override suspend fun takeScheduledReviewMoment(): Boolean =
        scheduledReviewMomentPending.also { scheduledReviewMomentPending = false }

    override suspend fun getReviewPromptState(migrationEpochMillis: Long) =
        com.healthmd.domain.export.ReviewPromptState(
            successfulExportCount = successfulExportCount,
            successDayCount = successDayCount,
            lastAttemptEpochMillis = lastReviewAttemptEpochMillis,
            lastAttemptAppVersionCode = lastReviewAttemptVersionCode,
            lastFailedRequestEpochMillis = lastReviewFailureEpochMillis,
            lastSuccessEpochDay = lastReviewSuccessEpochDay,
        )

    override suspend fun recordReviewAttempt(epochMillis: Long, appVersionCode: Long) {
        lastReviewAttemptEpochMillis = epochMillis
        lastReviewAttemptVersionCode = appVersionCode
        lastReviewFailureEpochMillis = null
    }

    override suspend fun recordReviewRequestFailure(epochMillis: Long) {
        lastReviewFailureEpochMillis = epochMillis
    }

    override val selectedHealthProviderId: Flow<String> = selectedHealthProviderIdState

    override val connectedHealthProviderIds: Flow<Set<String>> = connectedHealthProviderIdsState

    override suspend fun getSelectedHealthProviderId(): String = selectedHealthProviderIdState.value

    override suspend fun setSelectedHealthProviderId(providerId: String) {
        selectedHealthProviderIdState.value = providerId
    }

    override suspend fun getConnectedHealthProviderIds(): Set<String> = connectedHealthProviderIdsState.value

    override suspend fun setHealthProviderConnected(providerId: String, connected: Boolean) {
        connectedHealthProviderIdsState.value = if (connected) {
            connectedHealthProviderIdsState.value + providerId
        } else {
            connectedHealthProviderIdsState.value - providerId
        }
    }

    override val firstHealthPermissionGrantDate: Flow<LocalDate?> = firstHealthPermissionGrantDateState

    override suspend fun getFirstHealthPermissionGrantDate(): LocalDate? = firstHealthPermissionGrantDateState.value

    override suspend fun recordHealthPermissionGrantDateIfAbsent(date: LocalDate) {
        if (firstHealthPermissionGrantDateState.value == null) {
            firstHealthPermissionGrantDateState.value = date
        }
    }

    override val lastPresentedReleaseVersion: Flow<String?> = lastPresentedReleaseVersionState

    override suspend fun getLastPresentedReleaseVersion(): String? = lastPresentedReleaseVersionState.value

    override suspend fun setLastPresentedReleaseVersion(version: String) {
        lastPresentedReleaseVersionState.value = version
    }
}

class FakeExportHistoryRepository : ExportHistoryRepository {
    private val entriesState = MutableStateFlow<List<ExportHistoryEntry>>(emptyList())
    val entries = mutableListOf<ExportHistoryEntry>()

    override fun getAllEntries(): Flow<List<ExportHistoryEntry>> = entriesState

    override suspend fun insertEntry(entry: ExportHistoryEntry) {
        entries.add(entry)
        entriesState.value = entries.toList()
    }

    override suspend fun deleteEntry(id: Long) {
        entries.removeAll { it.id == id }
        entriesState.value = entries.toList()
    }

    override suspend fun clearAll() {
        entries.clear()
        entriesState.value = emptyList()
    }
}

class FakeReviewPrompter(
    override val isAvailable: Boolean = true,
) : ReviewPrompter {
    override suspend fun prompt(activity: Activity): ReviewPromptResult = ReviewPromptResult.Completed
}

class FakeBillingRepository(initialUnlocked: Boolean = false) : EntitlementRepository {
    override val isUnlocked = MutableStateFlow(initialUnlocked)

    var startConnectionCalls: Int = 0
        private set

    override fun refresh() {
        startConnectionCalls++
    }

    override fun debugSetUnlocked(unlocked: Boolean) {
        isUnlocked.value = unlocked
    }

    override fun debugReset() {
        isUnlocked.value = false
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class MainDispatcherRule(
    val testDispatcher: TestDispatcher = StandardTestDispatcher(),
) : TestWatcher() {
    override fun starting(description: Description) {
        Dispatchers.setMain(testDispatcher)
    }

    override fun finished(description: Description) {
        Dispatchers.resetMain()
    }
}
