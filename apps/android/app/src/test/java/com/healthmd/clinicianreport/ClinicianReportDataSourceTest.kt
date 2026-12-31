package com.healthmd.clinicianreport

import androidx.test.core.app.ApplicationProvider
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.clinicianreport.ClinicianReportDateProvider
import com.healthmd.data.clinicianreport.ClinicianReportSourceLabelResolver
import com.healthmd.data.clinicianreport.DefaultClinicianReportDataSource
import com.healthmd.data.clinicianreport.SystemClinicianReportDateProvider
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.domain.clinicianreport.*
import com.healthmd.domain.labs.LabRecordsRead
import com.healthmd.domain.labs.LabRecordsSource
import com.healthmd.domain.model.*
import com.healthmd.testing.TestModeHealthFixtures
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.TimeZone
import kotlin.time.Duration.Companion.minutes

@RunWith(RobolectricTestRunner::class)
class ClinicianReportDataSourceTest {
    private val day = LocalDate.of(2026, 5, 1)

    @Test fun requestsOnlyRelevantDomainsWithGranularDataAndPreservesBloodPressurePair() = runTest {
        val repository = FakeHealthRepository(listOf(HealthData(
            date = day,
            vitals = VitalsData(bloodPressureSamples = listOf(BloodPressureSample(
                time = LocalDateTime.of(2026, 5, 1, 8, 30), systolic = 123.0, diastolic = 77.0,
                source = "missing.package", metadata = mapOf("recording_method" to "manual_entry"),
                identity = ExactSourceIdentity(nativeId = "bp-1", origin = "missing.package"),
            ))),
        )))
        val source = source(repository)
        val pinnedZone = ZoneId.of("Asia/Kathmandu")
        val input = source.load(
            ReportConfiguration(ReportDateRange(day, day), setOf(ReportMetric.BLOOD_PRESSURE)),
            pinnedZone,
        )
        assertThat(repository.includeGranular).isTrue()
        assertThat(repository.requestedZoneId).isEqualTo(pinnedZone)
        assertThat(repository.pinnedCalendarDays).isTrue()
        assertThat(repository.requestedTypes!!.vitals).isTrue()
        assertThat(repository.requestedTypes!!.heart).isFalse()
        assertThat(input.bloodPressureObservations).hasSize(1)
        assertThat(input.bloodPressureObservations.single().source!!.displayLabel(reportVocabulary())).isEqualTo("missing.package (manual entry)")
        assertThat(input.bloodPressureObservations.single().stableId).contains("bp-1")
    }

    @Test fun forwardsPinnedZoneThroughLocalProviderAndManager() = runTest {
        val pinnedZone = ZoneId.of("Pacific/Chatham")
        val manager = mockk<HealthConnectManager>()
        val provider = HealthConnectDataProvider(manager)
        every { manager.isAvailable() } returns true
        coEvery { manager.hasAnyReadPermission() } returns true
        val registry = mockk<HealthProviderRegistry>()
        val settings = mockk<SettingsRepository>()
        coEvery { settings.getSelectedHealthProviderId() } returns "health_connect"
        coEvery { settings.getSleepDayAttribution() } returns SleepDayAttribution.DEFAULT
        every { registry.providerFor("health_connect") } returns provider
        coEvery {
            manager.fetchHealthDataRange(any(), any(), true, pinnedZone, true, any(), any())
        } answers {
            firstArg<List<LocalDate>>().map { date -> HealthData(date) }
        }

        val repository = HealthRepositoryImpl(registry, settings)
        source(repository, provider).load(
            ReportConfiguration(ReportDateRange(day, day), setOf(ReportMetric.HEART_RATE)),
            pinnedZone,
        )

        coVerify(exactly = 1) {
            manager.fetchHealthDataRange(listOf(day), any(), true, pinnedZone, true, SleepDayAttribution.DEFAULT, any())
        }
    }

    @Test fun explicitNightBeginsOverrideIsNotRepopulatedFromStoredMorningEnds() = runTest {
        val manager = mockk<HealthConnectManager>()
        val provider = HealthConnectDataProvider(manager)
        every { manager.isAvailable() } returns true
        coEvery { manager.hasAnyReadPermission() } returns true
        val registry = mockk<HealthProviderRegistry>()
        val settings = mockk<SettingsRepository>()
        coEvery { settings.getSelectedHealthProviderId() } returns "health_connect"
        coEvery { settings.getSleepDayAttribution() } returns SleepDayAttribution.MORNING_ENDS
        every { registry.providerFor("health_connect") } returns provider
        coEvery { manager.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
            firstArg<List<LocalDate>>().map(::HealthData)
        }
        val repository = HealthRepositoryImpl(registry, settings)

        repository.fetchHealthDataRange(
            dates = listOf(day),
            sleepDayAttributionOverride = SleepDayAttributionOverride.Value(SleepDayAttribution.NIGHT_BEGINS),
        )

        coVerify(exactly = 0) { settings.getSleepDayAttribution() }
        coVerify(exactly = 1) {
            manager.fetchHealthDataRange(
                listOf(day),
                any(),
                false,
                any(),
                false,
                SleepDayAttribution.NIGHT_BEGINS,
            )
        }
    }

    @Test fun singleDateCapturePinsZoneBeforeStoredAttributionRead() = runTest {
        val previous = TimeZone.getDefault()
        val capturedZone = ZoneId.of("America/Los_Angeles")
        try {
            TimeZone.setDefault(TimeZone.getTimeZone(capturedZone))
            val manager = mockk<HealthConnectManager>()
            val provider = HealthConnectDataProvider(manager)
        every { manager.isAvailable() } returns true
        coEvery { manager.hasAnyReadPermission() } returns true
            val registry = mockk<HealthProviderRegistry>()
            val settings = mockk<SettingsRepository>()
            coEvery { settings.getSelectedHealthProviderId() } returns "health_connect"
            coEvery { settings.getSleepDayAttribution() } answers {
                TimeZone.setDefault(TimeZone.getTimeZone("Europe/Berlin"))
                SleepDayAttribution.NIGHT_BEGINS
            }
            every { registry.providerFor("health_connect") } returns provider
            coEvery {
                manager.fetchHealthDataRange(any(), any(), false, capturedZone, false, SleepDayAttribution.NIGHT_BEGINS, any())
            } returns listOf(HealthData(day, sleep = SleepData(totalDuration = 1.minutes)))
            val repository = HealthRepositoryImpl(registry, settings)

            val captured = repository.fetchHealthData(day)

            assertThat(captured.sleep.totalDuration).isEqualTo(1.minutes)
            coVerify(exactly = 1) {
                manager.fetchHealthDataRange(any(), any(), false, capturedZone, false, SleepDayAttribution.NIGHT_BEGINS, any())
            }
        } finally {
            TimeZone.setDefault(previous)
        }
    }

    @Test fun systemDateProviderUsesPinnedZoneWhenAmbientDateDiffers() {
        val previous = TimeZone.getDefault()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("Pacific/Pago_Pago"))
            val ambientToday = LocalDate.now()
            val pinnedToday = SystemClinicianReportDateProvider().today(ZoneId.of("Pacific/Kiritimati"))
            assertThat(pinnedToday).isGreaterThan(ambientToday)
        } finally {
            TimeZone.setDefault(previous)
        }
    }

    @Test fun rangeClampUsesPinnedZoneTodayRatherThanAmbientSystemDate() = runTest {
        val pinnedZone = ZoneId.of("Pacific/Kiritimati")
        val pinnedToday = LocalDate.of(2026, 1, 2)
        val ambientToday = LocalDate.of(2026, 1, 1)
        assertThat(ambientToday).isNotEqualTo(pinnedToday)
        val repository = FakeHealthRepository()
        val pinnedDateProvider = ClinicianReportDateProvider { zoneId ->
            assertThat(zoneId).isEqualTo(pinnedZone)
            pinnedToday
        }

        val input = source(repository, pinnedDateProvider).load(
            ReportConfiguration(
                dateRange = ReportDateRange(LocalDate.of(2026, 1, 3), LocalDate.of(2026, 1, 4)),
                selectedMetrics = setOf(ReportMetric.STEPS),
            ),
            pinnedZone,
        )

        assertThat(input.configuration.dateRange).isEqualTo(ReportDateRange(pinnedToday, pinnedToday))
        assertThat(repository.requestedDates).containsExactly(pinnedToday)
        assertThat(repository.requestedZoneId).isEqualTo(pinnedZone)
    }

    @Test fun usesDailyFallbackWithoutInventingSourceAndPrefersGranularScalar() = runTest {
        val repository = FakeHealthRepository(listOf(HealthData(
            date = day,
            heart = HeartData(restingHeartRate = 61.0, averageHeartRate = 70.0, samples = listOf(
                TimestampedSample(LocalDateTime.of(2026, 5, 1, 10, 0), 72.0, source = "sensor.app"),
            )),
            body = BodyData(weight = 80.0),
        )))
        val metrics = setOf(ReportMetric.RESTING_HEART_RATE, ReportMetric.HEART_RATE, ReportMetric.WEIGHT)
        val input = source(repository).load(ReportConfiguration(ReportDateRange(day, day), metrics), ZoneId.of("UTC"))
        assertThat(input.scalarObservations).hasSize(1)
        assertThat(input.scalarObservations.single().value).isEqualTo(72.0)
        assertThat(input.dailyValues).hasSize(2)
        assertThat(input.dailyValues.all { it.source == null }).isTrue()
    }

    @Test fun aggregateScalarFallbackRemainsDateOnlyAndManualEntryNeedsNoOrigin() = runTest {
        val repository = FakeHealthRepository(listOf(HealthData(
            date = day,
            vitals = VitalsData(
                bloodGlucoseAvg = 104.0,
                respiratoryRateSamples = listOf(TimestampedSample(
                    time = LocalDateTime.of(2026, 5, 1, 9, 0),
                    value = 15.0,
                    metadata = mapOf("recording_method" to "manual_entry"),
                )),
            ),
        )))
        val metrics = setOf(ReportMetric.BLOOD_GLUCOSE, ReportMetric.RESPIRATORY_RATE)
        val input = source(repository).load(ReportConfiguration(ReportDateRange(day, day), metrics), ZoneId.of("UTC"))
        assertThat(input.dailyValues.single().metric).isEqualTo(ReportMetric.BLOOD_GLUCOSE)
        assertThat(input.scalarObservations.none { it.metric == ReportMetric.BLOOD_GLUCOSE }).isTrue()
        assertThat(input.scalarObservations.single().source!!.displayLabel(reportVocabulary())).isEqualTo("Manual entry")
    }

    @Test fun duplicateIdentitylessWorkoutsAreNotDeduplicatedBySyntheticModelId() = runTest {
        val workout = WorkoutData(
            workoutType = WorkoutType.WALKING,
            startTime = LocalDateTime.of(2026, 5, 1, 10, 0),
            duration = 30.minutes,
            id = "synthetic-model-id",
        )
        val input = source(FakeHealthRepository(listOf(HealthData(day, workouts = listOf(workout, workout))))).load(
            ReportConfiguration(ReportDateRange(day, day), setOf(ReportMetric.WORKOUTS)),
            ZoneId.of("UTC"),
        )
        assertThat(input.workoutObservations).hasSize(2)
        assertThat(input.workoutObservations.map { it.stableId }).containsExactly(null, null)
    }

    @Test fun localReadFailureBecomesPartialWarningInsteadOfThrowing() = runTest {
        val source = source(FakeHealthRepository(error = IllegalStateException("private value must not leak")))
        val input = source.load(ReportConfiguration(ReportDateRange(day, day), setOf(ReportMetric.BLOOD_GLUCOSE)), ZoneId.of("UTC"))
        assertThat(input.warnings).isNotEmpty()
        assertThat(input.warnings.joinToString()).doesNotContain("private value")
        assertThat(input.scalarObservations).isEmpty()
    }

    @Test fun emptyLocalCaptureDoesNotInventZeroReadings() = runTest {
        val input = source(FakeHealthRepository()).load(
            ReportConfiguration(ReportDateRange(day, day), setOf(ReportMetric.STEPS, ReportMetric.HEART_RATE)),
            ZoneId.of("UTC"),
        )
        assertThat(input.dailyValues).isEmpty()
        assertThat(input.scalarObservations).isEmpty()
        assertThat(input.warnings).isEmpty()
    }

    @Test fun localCancellationPropagatesInsteadOfBecomingMissingData() = runTest {
        val cancellation = CancellationException("synthetic cancellation")
        val cancelled = try {
            source(FakeHealthRepository(error = cancellation)).load(
                ReportConfiguration(ReportDateRange(day, day), setOf(ReportMetric.STEPS)),
                ZoneId.of("UTC"),
            )
            null
        } catch (error: CancellationException) {
            error
        }
        assertThat(cancelled).isSameInstanceAs(cancellation)
    }

    @Test fun localReportUsesStoredMorningEndsWithPinnedZone() = runTest {
        val capture = FakeHealthRepository(attribution = SleepDayAttribution.MORNING_ENDS)
        val zone = ZoneId.of("Pacific/Chatham")
        source(capture).load(
            ReportConfiguration(ReportDateRange(day, day), setOf(ReportMetric.SLEEP_DURATION)),
            zone,
        )
        assertThat(capture.requestedAttribution).isEqualTo(SleepDayAttribution.MORNING_ENDS)
        assertThat(capture.requestedZoneId).isEqualTo(zone)
    }

    @Test fun unavailableOrUnpermittedHealthConnectWarnsForEveryDayInsteadOfReportingNoData() = runTest {
        val range = ReportDateRange(day.minusDays(1), day)
        for ((available, permitted) in listOf(false to true, true to false)) {
            val capture = FakeHealthRepository().also {
                it.available = available
                it.permitted = permitted
            }
            val input = source(capture).load(
                ReportConfiguration(range, setOf(ReportMetric.STEPS)),
                ZoneId.of("UTC"),
            )
            assertThat(input.warnings).containsExactly(
                ClinicianReportWarning.SourceFailure(day.minusDays(1)),
                ClinicianReportWarning.SourceFailure(day),
            )
            assertThat(input.dailyValues).isEmpty()
            coVerify(exactly = 0) {
                capture.localProvider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any())
            }
        }
    }

    private fun source(
        repository: FakeHealthRepository,
        dateProvider: ClinicianReportDateProvider = SystemClinicianReportDateProvider(),
    ) = source(repository, repository.localProvider, dateProvider)

    private fun source(
        repository: HealthRepository,
        healthConnect: HealthConnectDataProvider,
        dateProvider: ClinicianReportDateProvider = SystemClinicianReportDateProvider(),
        labs: LabRecordsSource = LabRecordsSource { error("lab results were not selected") },
    ) = DefaultClinicianReportDataSource(
        repository,
        healthConnect,
        ClinicianReportSourceLabelResolver(ApplicationProvider.getApplicationContext()),
        dateProvider,
        labs,
    )

    @Test fun labResultsHaveTheirOwnReadAndOnlyWhenSelected() = runTest {
        val range = ReportDateRange(day.minusDays(120), day)
        suspend fun load(metrics: Set<ReportMetric>, read: LabRecordsRead, repository: FakeHealthRepository = FakeHealthRepository()) =
            source(repository, repository.localProvider, labs = LabRecordsSource { read })
                .load(ReportConfiguration(range, metrics), ZoneId.of("UTC"))
        val records = LabRecordsRead.Records(TestModeHealthFixtures.labRecords(day.minusDays(105)))

        val labsOnly = FakeHealthRepository().also { it.permitted = false }
        val input = load(setOf(ReportMetric.LAB_RESULTS), records, labsOnly)
        assertThat(input.labResults).hasSize(3) // One is older than the period; the clinic's 90 days do not apply.
        assertThat(input.warnings).isEmpty()
        coVerify(exactly = 0) { labsOnly.localProvider.hasPermissions() }

        assertThat(load(setOf(ReportMetric.LAB_RESULTS), LabRecordsRead.Unavailable).warnings)
            .containsExactly(ClinicianReportWarning.LabResultsUnavailable)
        assertThat(load(setOf(ReportMetric.LAB_RESULTS), LabRecordsRead.NotAllowed).warnings)
            .containsExactly(ClinicianReportWarning.LabResultsNotAllowed)
        assertThat(load(setOf(ReportMetric.LAB_RESULTS), LabRecordsRead.Failed).warnings)
            .containsExactly(ClinicianReportWarning.LabResultsFailure)
    }

    private class FakeHealthRepository(
        private val data: List<HealthData> = emptyList(),
        private val error: Exception? = null,
        private val attribution: SleepDayAttribution = SleepDayAttribution.DEFAULT,
    ) : HealthRepository {
        val localProvider = mockk<HealthConnectDataProvider>()
        var requestedTypes: DataTypeSelection? = null
        var requestedDates: List<LocalDate>? = null
        var requestedZoneId: ZoneId? = null
        var requestedAttribution: SleepDayAttribution? = null
        var includeGranular = false
        var pinnedCalendarDays = false

        var available = true
        var permitted = true

        init {
            coEvery { localProvider.isAvailable() } answers { available }
            coEvery { localProvider.hasPermissions() } answers { permitted }
            coEvery { localProvider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                requestedDates = firstArg()
                requestedTypes = secondArg()
                includeGranular = thirdArg()
                requestedZoneId = arg(3)
                pinnedCalendarDays = arg(4)
                requestedAttribution = arg(5)
                error?.let { throw it }
                data
            }
        }

        override suspend fun resolveCaptureContext(
            zoneId: ZoneId,
            sleepDayAttributionOverride: SleepDayAttributionOverride,
        ) = AndroidCaptureContext(
            zoneId,
            (sleepDayAttributionOverride as? SleepDayAttributionOverride.Value)?.attribution ?: attribution,
        )
        override suspend fun fetchHealthData(date: LocalDate): HealthData =
            kotlin.error("Report must not read selected providers")
        override suspend fun fetchHealthDataRange(
            dates: List<LocalDate>,
            dataTypes: DataTypeSelection,
            includeGranularData: Boolean,
            zoneId: ZoneId,
            pinnedCalendarDays: Boolean,
            sleepDayAttributionOverride: SleepDayAttributionOverride,
            detail: ExportDetailSelection,
        ): List<HealthData> = kotlin.error("Report must not read selected providers")
        override suspend fun isAvailable() = true
        override suspend fun hasPermissions() = true
        override suspend fun hasHistoricalReadPermission() = true
        override suspend fun hasBackgroundReadPermission() = true
        override suspend fun getEarliestDataDate(): LocalDate? = data.minOfOrNull { it.date }
        override fun isBeforeFirstUnlock() = false
    }
}
