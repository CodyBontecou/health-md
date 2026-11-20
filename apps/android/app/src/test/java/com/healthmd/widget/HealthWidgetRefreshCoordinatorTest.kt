package com.healthmd.widget

import android.content.Context
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.StepsRecord
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.health.HealthConnectFeatureAvailability
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.HealthConnectPermissionPlan
import com.healthmd.data.health.HealthConnectWidgetReadSelection
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HeartData
import com.healthmd.domain.model.SleepData
import com.healthmd.widget.data.HealthWidgetSnapshotMapper
import com.healthmd.widget.data.HealthWidgetSnapshotRepository
import com.healthmd.widget.data.NoBackupHealthWidgetSnapshotStore
import com.healthmd.widget.data.WidgetHealthDataSource
import com.healthmd.widget.data.WidgetHealthPermissionManager
import com.healthmd.widget.data.WidgetHealthPermissionPolicy
import com.healthmd.widget.data.WidgetHealthPermissionStatus
import com.healthmd.widget.model.HealthWidgetDay
import com.healthmd.widget.model.HealthWidgetKind
import com.healthmd.widget.model.HealthWidgetSnapshot
import com.healthmd.widget.model.WidgetDataRequirements
import com.healthmd.widget.model.WidgetRefreshOutcome
import com.healthmd.widget.refresh.HealthWidgetInstanceRegistry
import com.healthmd.widget.refresh.HealthWidgetRefreshCoordinator
import com.healthmd.widget.refresh.HealthWidgetRefreshOrigin
import com.healthmd.widget.refresh.HealthWidgetRefreshResult
import com.healthmd.widget.refresh.HealthWidgetUpdater
import io.mockk.Runs
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import kotlin.time.Duration.Companion.hours

class HealthWidgetRefreshCoordinatorTest {
    private val now = Instant.parse("2026-08-02T12:00:00Z")
    private val zone = ZoneId.of("UTC")
    private val activityPermissions = WidgetHealthPermissionPolicy.foregroundPermissions(
        com.healthmd.widget.model.WidgetDataRequirements(activity = true),
    )

    @Test
    fun `removing final widget deletes cache and performs no update`() = runTest {
        val snapshots = mockk<HealthWidgetSnapshotRepository>()
        coEvery { snapshots.delete() } just Runs
        val updater = CountingUpdater()
        val coordinator = coordinator(emptySet(), snapshots, mockk(), updater)

        val result = coordinator.refresh(HealthWidgetRefreshOrigin.BACKGROUND, now, zone)

        assertThat(result).isEqualTo(HealthWidgetRefreshResult.NO_WIDGETS)
        coVerify(exactly = 1) { snapshots.delete() }
        assertThat(updater.updateCount).isEqualTo(0)
    }

    @Test
    fun `final callback deletes cache when AppWidgetManager still reports its deleted id`() = runTest {
        val snapshots = mockk<HealthWidgetSnapshotRepository>()
        coEvery { snapshots.delete() } just Runs
        val registry = object : HealthWidgetInstanceRegistry {
            override fun installedKinds() = setOf(HealthWidgetKind.SLEEP)
            override fun installedWidgetCount() = 1
            override fun kindForAppWidgetId(appWidgetId: Int) = HealthWidgetKind.SLEEP
            override fun hasWidgetsExcluding(appWidgetIds: Set<Int>) = 91 !in appWidgetIds
        }
        val coordinator = HealthWidgetRefreshCoordinator(
            instances = registry,
            permissions = mockk(),
            snapshots = snapshots,
            updater = CountingUpdater(),
        )

        val deleted = coordinator.deleteSnapshotIfNoWidgets(setOf(91))

        assertThat(deleted).isTrue()
        coVerify(exactly = 1) { snapshots.delete() }
    }

    @Test
    fun `refresh before first unlock renders a non-sensitive state without storage or health reads`() = runTest {
        val snapshots = mockk<HealthWidgetSnapshotRepository>()
        every { snapshots.isBeforeFirstUnlock() } returns true
        val updater = CountingUpdater()
        val coordinator = coordinator(
            setOf(HealthWidgetKind.ACTIVITY),
            snapshots,
            mockk(),
            updater,
        )

        val result = coordinator.refresh(HealthWidgetRefreshOrigin.BACKGROUND, now, zone)

        assertThat(result).isEqualTo(HealthWidgetRefreshResult.BEFORE_FIRST_UNLOCK)
        coVerify(exactly = 0) {
            snapshots.recordFailedAttempt(any(), any(), any(), any(), any())
        }
        coVerify(exactly = 0) { snapshots.refresh(any(), any(), any(), any(), any()) }
        assertThat(updater.updateCount).isEqualTo(1)
    }

    @Test
    fun `failed final cache deletion requests a worker retry`() = runTest {
        val snapshots = mockk<HealthWidgetSnapshotRepository>()
        coEvery { snapshots.delete() } throws IOException("disk failure")
        val coordinator = coordinator(emptySet(), snapshots, mockk(), CountingUpdater())

        val result = coordinator.refresh(HealthWidgetRefreshOrigin.BACKGROUND, now, zone)

        assertThat(result).isEqualTo(HealthWidgetRefreshResult.CLEANUP_RETRY)
    }

    @Test
    fun `final removal racing an active refresh leaves no snapshot`() = runTest {
        val registry = MutableRegistry(setOf(HealthWidgetKind.ACTIVITY))
        val snapshots = readySnapshots()
        val readStarted = CompletableDeferred<Unit>()
        val finishRead = CompletableDeferred<Unit>()
        coEvery { snapshots.refresh(any(), any(), any(), any(), any()) } coAnswers {
            readStarted.complete(Unit)
            finishRead.await()
            HealthWidgetSnapshot(
                capturedAtEpochMillis = now.toEpochMilli(),
                capturedZoneId = "UTC",
                days = listOf(HealthWidgetDay("2026-08-02", steps = 8_000)),
            )
        }
        coEvery { snapshots.delete() } just Runs
        val permissions = mockk<WidgetHealthPermissionManager>()
        coEvery { permissions.status(any()) } returns WidgetHealthPermissionStatus(
            requestedForegroundPermissions = activityPermissions,
            grantedForegroundPermissions = activityPermissions,
            missingForegroundPermissions = emptySet(),
            backgroundPermissions = setOf("background"),
            backgroundAvailability = HealthConnectFeatureAvailability.AVAILABLE,
            backgroundGranted = true,
        )
        val coordinator = HealthWidgetRefreshCoordinator(
            instances = registry,
            permissions = permissions,
            snapshots = snapshots,
            updater = CountingUpdater(),
        )

        val refresh = async {
            coordinator.refresh(HealthWidgetRefreshOrigin.FOREGROUND, now, zone)
        }
        readStarted.await()
        registry.kinds = emptySet()
        val deletion = async { coordinator.deleteSnapshotIfNoWidgets() }
        finishRead.complete(Unit)

        assertThat(refresh.await()).isEqualTo(HealthWidgetRefreshResult.NO_WIDGETS)
        assertThat(deletion.await()).isTrue()
        coVerify(atLeast = 1) { snapshots.delete() }
    }

    @Test
    fun `background refresh without background grant preserves cache and updates state`() = runTest {
        val snapshots = readySnapshots()
        val permissions = mockk<WidgetHealthPermissionManager>()
        coEvery { permissions.status(any()) } returns WidgetHealthPermissionStatus(
            requestedForegroundPermissions = activityPermissions,
            grantedForegroundPermissions = activityPermissions,
            missingForegroundPermissions = emptySet(),
            backgroundPermissions = setOf("background"),
            backgroundAvailability = HealthConnectFeatureAvailability.AVAILABLE,
            backgroundGranted = false,
        )
        val updater = CountingUpdater()
        val coordinator = coordinator(
            setOf(HealthWidgetKind.ACTIVITY),
            snapshots,
            permissions,
            updater,
        )

        val result = coordinator.refresh(HealthWidgetRefreshOrigin.BACKGROUND, now, zone)

        assertThat(result).isEqualTo(HealthWidgetRefreshResult.PERMISSION_REQUIRED)
        coVerify {
            snapshots.recordFailedAttempt(
                WidgetRefreshOutcome.BACKGROUND_PERMISSION_REQUIRED,
                now,
                zone,
                emptySet(),
                HealthConnectWidgetReadSelection(
                    steps = true,
                    activeCalories = true,
                    exerciseSessions = true,
                ),
            )
        }
        coVerify(exactly = 0) { snapshots.refresh(any(), any(), any(), any(), any()) }
        assertThat(updater.updateCount).isEqualTo(1)
    }

    @Test
    fun `foreground refresh succeeds without background grant`() = runTest {
        val snapshots = readySnapshots()
        val success = HealthWidgetSnapshot(
            capturedAtEpochMillis = now.toEpochMilli(),
            capturedZoneId = "UTC",
            days = listOf(HealthWidgetDay("2026-08-02", steps = 8_000)),
            lastAttemptAtEpochMillis = now.toEpochMilli(),
            lastAttemptOutcome = WidgetRefreshOutcome.SUCCESS,
        )
        coEvery { snapshots.refresh(any(), any(), any(), any(), any()) } returns success
        val permissions = mockk<WidgetHealthPermissionManager>()
        coEvery { permissions.status(any()) } returns WidgetHealthPermissionStatus(
            requestedForegroundPermissions = activityPermissions,
            grantedForegroundPermissions = activityPermissions,
            missingForegroundPermissions = emptySet(),
            backgroundPermissions = setOf("background"),
            backgroundAvailability = HealthConnectFeatureAvailability.AVAILABLE,
            backgroundGranted = false,
        )
        val updater = CountingUpdater()
        val coordinator = coordinator(
            setOf(HealthWidgetKind.ACTIVITY),
            snapshots,
            permissions,
            updater,
        )

        val result = coordinator.refresh(HealthWidgetRefreshOrigin.FOREGROUND, now, zone)

        assertThat(result).isEqualTo(HealthWidgetRefreshResult.UPDATED)
        coVerify(exactly = 1) {
            snapshots.refresh(
                HealthConnectWidgetReadSelection(
                    steps = true,
                    activeCalories = true,
                    exerciseSessions = true,
                ),
                any(),
                now,
                zone,
                emptySet(),
            )
        }
        assertThat(updater.updateCount).isEqualTo(1)
    }

    @Test
    fun partialRevocationReplacesPrivateSnapshotBeforeRedrawAndSurvivesColdRead() = runTest {
        val root = Files.createTempDirectory("synthetic-widget-no-backup").toFile()
        try {
            val context = mockk<Context>()
            every { context.noBackupFilesDir } returns root
            val snapshotDirectory = File(root, "health-widgets")
            val snapshotFile = File(snapshotDirectory, "health-widget-snapshot-v1.json")
            val today = LocalDate.parse("2026-08-02")
            val capturedAt = Instant.parse("2026-08-02T12:00:00Z")
            val attemptedAt = Instant.parse("2026-08-02T12:15:00Z")
            val captureSelection = HealthConnectWidgetReadSelection(
                steps = true, sleepSessions = true, heartRate = true, restingHeartRate = true, hrvRmssd = true,
            )
            val source = mockk<WidgetHealthDataSource>()
            every { source.isBeforeFirstUnlock() } returns false
            coEvery { source.isAvailable() } returns true
            coEvery { source.readRecentDays(today, captureSelection, 14, zone) } returns listOf(
                HealthData(
                    date = today.minusDays(1),
                    activity = ActivityData(steps = 750),
                    sleep = SleepData(
                        totalDuration = 8.hours,
                        sessionStart = LocalDateTime.parse("2026-08-01T23:00:00"),
                        sessionEnd = LocalDateTime.parse("2026-08-02T07:00:00"),
                    ),
                    heart = HeartData(restingHeartRate = 55.0, averageHeartRate = 70.0,
                        heartRateMin = 53.0, heartRateMax = 109.0, hrv = 42.0),
                ),
                HealthData(date = today, activity = ActivityData(steps = 1_234)),
            )
            val mapper = HealthWidgetSnapshotMapper()
            val initialRepository = HealthWidgetSnapshotRepository(source, mapper, NoBackupHealthWidgetSnapshotStore(context))
            val original = initialRepository.refresh(captureSelection, today, capturedAt, zone)
            val before = """{"schemaVersion":1,"capturedAtEpochMillis":1785672000000,"capturedZoneId":"UTC","days":[{"localDate":"2026-08-01","steps":750,"sleepDurationMinutes":480.0,"sleepStartEpochMillis":1785625200000,"sleepEndEpochMillis":1785654000000,"restingHeartRateBpm":55.0,"averageHeartRateBpm":70.0,"minimumHeartRateBpm":53.0,"maximumHeartRateBpm":109.0,"hrvRmssdMillis":42.0},{"localDate":"2026-08-02","steps":1234}],"permissionRequiredKinds":[],"lastAttemptAtEpochMillis":1785672000000,"lastAttemptOutcome":"SUCCESS"}"""
            val after = """{"schemaVersion":1,"capturedAtEpochMillis":1785672000000,"capturedZoneId":"UTC","days":[{"localDate":"2026-08-01","steps":750,"restingHeartRateBpm":55.0},{"localDate":"2026-08-02","steps":1234}],"permissionRequiredKinds":["SLEEP"],"lastAttemptAtEpochMillis":1785672900000,"lastAttemptOutcome":"BACKGROUND_PERMISSION_REQUIRED"}"""
            assertThat(snapshotFile.readBytes()).isEqualTo(before.encodeToByteArray())
            assertThat(original.dayFor(HealthWidgetKind.SUMMARY, today)?.sleepDurationMinutes).isEqualTo(480.0)
            assertThat(original.dayFor(HealthWidgetKind.HEART_RANGE, today)?.averageHeartRateBpm).isEqualTo(70.0)

            val manager = mockk<HealthConnectManager>()
            val retained = setOf(
                HealthPermission.getReadPermission(StepsRecord::class),
                HealthPermission.getReadPermission(RestingHeartRateRecord::class),
            )
            every { manager.permissionPlan() } returns HealthConnectPermissionPlan(
                foregroundPermissions = WidgetHealthPermissionPolicy.foregroundPermissions(
                    WidgetDataRequirements(activity = true, sleep = true, heart = true)),
                historicalReadPermissions = emptySet(),
                backgroundReadPermissions = setOf("android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND"),
                historicalReadAvailability = HealthConnectFeatureAvailability.UNAVAILABLE,
                backgroundReadAvailability = HealthConnectFeatureAvailability.AVAILABLE,
            )
            coEvery { manager.getGrantedPermissions() } returns retained
            var published: HealthWidgetSnapshot? = null
            var redraws = 0
            val updater = object : HealthWidgetUpdater {
                override suspend fun updateAll() {
                    redraws++
                    assertThat(snapshotFile.readBytes()).isEqualTo(after.encodeToByteArray())
                    published = NoBackupHealthWidgetSnapshotStore(context).load()
                }
            }
            val coordinator = HealthWidgetRefreshCoordinator(
                instances = FakeRegistry(setOf(HealthWidgetKind.SUMMARY, HealthWidgetKind.ACTIVITY,
                    HealthWidgetKind.HEART_RANGE, HealthWidgetKind.SLEEP)),
                permissions = WidgetHealthPermissionManager(manager),
                snapshots = HealthWidgetSnapshotRepository(source, mapper, NoBackupHealthWidgetSnapshotStore(context)),
                updater = updater,
            )
            assertThat(coordinator.refresh(HealthWidgetRefreshOrigin.BACKGROUND, attemptedAt, zone))
                .isEqualTo(HealthWidgetRefreshResult.PERMISSION_REQUIRED)
            assertThat(redraws).isEqualTo(1)
            val reopened = requireNotNull(NoBackupHealthWidgetSnapshotStore(context).load())
            assertThat(reopened).isEqualTo(published)
            assertThat(reopened.capturedAtEpochMillis).isEqualTo(capturedAt.toEpochMilli())
            assertThat(reopened.lastAttemptAtEpochMillis).isEqualTo(attemptedAt.toEpochMilli())
            assertThat(reopened.lastAttemptOutcome).isEqualTo(WidgetRefreshOutcome.BACKGROUND_PERMISSION_REQUIRED)
            assertThat(reopened.permissionRequiredKinds).containsExactly(HealthWidgetKind.SLEEP)
            assertThat(reopened.dayFor(HealthWidgetKind.SUMMARY, today)).isEqualTo(
                HealthWidgetDay(localDate = today.toString(), steps = 1_234, restingHeartRateBpm = 55.0),
            )
            assertThat(reopened.dayFor(HealthWidgetKind.HEART_RANGE, today)).isEqualTo(
                HealthWidgetDay(localDate = today.minusDays(1).toString(), steps = 750, restingHeartRateBpm = 55.0),
            )
            assertThat(reopened.dayFor(HealthWidgetKind.SLEEP, today)).isNull()
            assertThat(snapshotDirectory.list().orEmpty().toList()).containsExactly(snapshotFile.name)
            assertThat(snapshotFile.readBytes()).isEqualTo(after.encodeToByteArray())
            coVerify(exactly = 1) { manager.getGrantedPermissions() }
            coVerify(exactly = 1) { source.readRecentDays(any(), any(), any(), any()) }
        } finally {
            check(root.deleteRecursively())
        }
    }

    private fun readySnapshots(): HealthWidgetSnapshotRepository =
        mockk<HealthWidgetSnapshotRepository>().also { snapshots ->
            every { snapshots.isBeforeFirstUnlock() } returns false
            coEvery { snapshots.isHealthConnectAvailable() } returns true
            coEvery {
                snapshots.recordFailedAttempt(any(), any(), any(), any(), any())
            } returns HealthWidgetSnapshot()
        }

    private fun coordinator(
        kinds: Set<HealthWidgetKind>,
        snapshots: HealthWidgetSnapshotRepository,
        permissions: WidgetHealthPermissionManager,
        updater: HealthWidgetUpdater,
    ) = HealthWidgetRefreshCoordinator(
        instances = FakeRegistry(kinds),
        permissions = permissions,
        snapshots = snapshots,
        updater = updater,
    )

    private class FakeRegistry(
        private val kinds: Set<HealthWidgetKind>,
    ) : HealthWidgetInstanceRegistry {
        override fun installedKinds(): Set<HealthWidgetKind> = kinds
        override fun installedWidgetCount(): Int = kinds.size
        override fun kindForAppWidgetId(appWidgetId: Int): HealthWidgetKind? = null
    }

    private class MutableRegistry(
        var kinds: Set<HealthWidgetKind>,
    ) : HealthWidgetInstanceRegistry {
        override fun installedKinds(): Set<HealthWidgetKind> = kinds
        override fun installedWidgetCount(): Int = kinds.size
        override fun kindForAppWidgetId(appWidgetId: Int): HealthWidgetKind? = null
    }

    private class CountingUpdater : HealthWidgetUpdater {
        var updateCount = 0
        override suspend fun updateAll() {
            updateCount += 1
        }
    }
}
