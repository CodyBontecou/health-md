package com.healthmd.wear.surface

import android.content.Context
import android.content.ContextWrapper
import android.os.SystemClock
import androidx.test.core.app.ApplicationProvider
import androidx.wear.watchface.complications.data.ComplicationType
import androidx.wear.watchface.complications.data.LongTextComplicationData
import androidx.wear.watchface.complications.data.NoDataComplicationData
import androidx.wear.watchface.complications.data.RangedValueComplicationData
import androidx.wear.watchface.complications.data.ShortTextComplicationData
import androidx.wear.watchface.complications.datasource.ComplicationRequest
import com.google.common.truth.Truth.assertThat
import com.healthmd.wear.sync.WearSnapshotRepository
import com.healthmd.wear.sync.applyWearSnapshotPayload
import com.healthmd.wear.sync.deleteLocalWearData
import com.healthmd.wearable.contract.WearAckReason
import com.healthmd.wearable.contract.WearHealthDay
import com.healthmd.wearable.contract.WearHealthSnapshot
import com.healthmd.wearable.contract.WearHealthSnapshotCodec
import com.healthmd.wearable.contract.WearSnapshotAck
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import org.robolectric.shadows.ShadowPausedSystemClock

@RunWith(RobolectricTestRunner::class)
class HealthComplicationRenderingTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val service = StepsComplicationService().also { RobolectricService.attach(it, context) }

    @After fun cleanup() { runCatching { WearSnapshotRepository.clear(context) } }

    @Test fun `all ten metrics build supported native data from local aggregates`() {
        val now = System.currentTimeMillis()
        putSnapshot(now, WearHealthDay(
            localDate = localDate(now), steps = 8420, moveKilocalories = 410.0, exerciseMinutes = 34.0,
            sleepMinutes = 450.0, restingHeartRateBpm = 58.0, averageHeartRateBpm = 73.0,
            hrvRmssdMillis = 46.0, bloodOxygenPercent = 97.0,
        ))

        Metric.entries.forEach { metric ->
            assertThat(metric.data(service, ComplicationType.SHORT_TEXT, now)).isInstanceOf(ShortTextComplicationData::class.java)
            assertThat(metric.data(service, ComplicationType.RANGED_VALUE, now)).isInstanceOf(RangedValueComplicationData::class.java)
        }
    }

    @Test fun `above-goal values clamp ranged progress but preserve truthful text`() {
        val now = System.currentTimeMillis()
        putSnapshot(now, WearHealthDay(
            localDate = localDate(now), steps = 25_000, moveKilocalories = 2_000.0,
            exerciseMinutes = 300.0, sleepMinutes = 900.0, restingHeartRateBpm = 250.0,
            averageHeartRateBpm = 260.0, hrvRmssdMillis = 250.0, bloodOxygenPercent = 100.0,
        ))

        Metric.entries.forEach { metric ->
            val ranged = metric.data(service, ComplicationType.RANGED_VALUE, now) as RangedValueComplicationData
            assertThat(ranged.value).isAtMost(ranged.max)
            assertThat(ranged.value).isAtLeast(ranged.min)
        }
        val steps = Metric.STEPS.data(service, ComplicationType.RANGED_VALUE, now) as RangedValueComplicationData
        assertThat(requireNotNull(steps.text).getTextAt(context.resources, Instant.ofEpochMilli(now)).toString()).contains("25,000")
    }

    @Test fun `short slots use short titles while long text and descriptions keep full labels`() {
        val now = System.currentTimeMillis()
        putSnapshot(now, WearHealthDay(localDate(now), steps = 8420, sleepMinutes = 450.0, bloodOxygenPercent = 97.0))
        val instant = Instant.ofEpochMilli(now)
        val activity = Metric.ACTIVITY.data(service, ComplicationType.SHORT_TEXT, now) as ShortTextComplicationData
        val recovery = Metric.RECOVERY.data(service, ComplicationType.SHORT_TEXT, now) as ShortTextComplicationData
        val oxygen = Metric.BLOOD_OXYGEN.data(service, ComplicationType.RANGED_VALUE, now) as RangedValueComplicationData
        val longSleep = Metric.SLEEP.data(service, ComplicationType.LONG_TEXT, now) as LongTextComplicationData

        assertThat(requireNotNull(activity.title).getTextAt(context.resources, instant).toString()).isEqualTo("Activity")
        assertThat(requireNotNull(recovery.title).getTextAt(context.resources, instant).toString()).isEqualTo("Recovery")
        assertThat(requireNotNull(oxygen.title).getTextAt(context.resources, instant).toString()).isEqualTo("SpO₂")
        assertThat(requireNotNull(activity.contentDescription).getTextAt(context.resources, instant).toString())
            .contains("Daily Activity")
        assertThat(requireNotNull(longSleep.title).getTextAt(context.resources, instant).toString()).isEqualTo("Sleep")
        assertThat(longSleep.text.getTextAt(context.resources, instant).toString()).contains("not real-time")
    }

    @Test fun `every metric carries its glyph and ranged values carry the metric accent`() {
        val now = System.currentTimeMillis()
        putSnapshot(now, WearHealthDay(
            localDate = localDate(now), steps = 8420, moveKilocalories = 410.0, exerciseMinutes = 34.0,
            sleepMinutes = 450.0, restingHeartRateBpm = 58.0, averageHeartRateBpm = 73.0,
            hrvRmssdMillis = 46.0, bloodOxygenPercent = 97.0,
        ))
        Metric.entries.forEach { metric ->
            val short = metric.data(service, ComplicationType.SHORT_TEXT, now) as ShortTextComplicationData
            val long = metric.data(service, ComplicationType.LONG_TEXT, now) as LongTextComplicationData
            val ranged = metric.data(service, ComplicationType.RANGED_VALUE, now) as RangedValueComplicationData
            listOf(short.monochromaticImage, long.monochromaticImage, ranged.monochromaticImage).forEach { image ->
                assertThat(requireNotNull(image).image.resId).isEqualTo(metric.iconRes)
            }
            assertThat(requireNotNull(ranged.colorRamp).colors.toList()).containsExactly(metric.tintArgb.toInt())
        }
    }

    @Test fun `sleep recovery and hrv use preceding overnight journal day`() {
        val now = Instant.parse("2026-08-13T06:00:00Z").toEpochMilli()
        WearSnapshotRepository.apply(context, WearHealthSnapshot(
            sequence = now,
            capturedAtEpochMillis = now,
            capturedZoneId = "UTC",
            days = listOf(
                WearHealthDay("2026-08-12", sleepMinutes = 450.0, hrvRmssdMillis = 46.0),
                WearHealthDay("2026-08-13", steps = 8420),
            ),
        ))

        assertThat(Metric.SLEEP.data(service, ComplicationType.SHORT_TEXT, now)).isInstanceOf(ShortTextComplicationData::class.java)
        assertThat(Metric.RECOVERY.data(service, ComplicationType.SHORT_TEXT, now)).isInstanceOf(ShortTextComplicationData::class.java)
        assertThat(Metric.HRV.data(service, ComplicationType.SHORT_TEXT, now)).isInstanceOf(ShortTextComplicationData::class.java)
        assertThat(Metric.MOVE.data(service, ComplicationType.SHORT_TEXT, now)).isInstanceOf(NoDataComplicationData::class.java)
    }

    @Test fun `two-day-old recovery values remain no-data in a fresh snapshot`() {
        val now = Instant.parse("2026-08-13T06:00:00Z").toEpochMilli()
        WearSnapshotRepository.apply(context, WearHealthSnapshot(
            sequence = now,
            capturedAtEpochMillis = now,
            capturedZoneId = "UTC",
            days = listOf(WearHealthDay("2026-08-11", sleepMinutes = 450.0, hrvRmssdMillis = 46.0)),
        ))

        assertThat(Metric.RECOVERY.data(service, ComplicationType.SHORT_TEXT, now))
            .isInstanceOf(NoDataComplicationData::class.java)
        assertThat(Metric.SLEEP.data(service, ComplicationType.SHORT_TEXT, now))
            .isInstanceOf(NoDataComplicationData::class.java)
        assertThat(Metric.HRV.data(service, ComplicationType.SHORT_TEXT, now))
            .isInstanceOf(NoDataComplicationData::class.java)
    }

    @Test fun `sleep and hrv select their latest preceding days independently`() {
        val now = Instant.parse("2026-08-13T06:00:00Z").toEpochMilli()
        WearSnapshotRepository.apply(context, WearHealthSnapshot(
            sequence = now,
            capturedAtEpochMillis = now,
            capturedZoneId = "UTC",
            days = listOf(
                WearHealthDay("2026-08-12", sleepMinutes = 450.0, hrvRmssdMillis = 46.0),
                WearHealthDay("2026-08-13", steps = 8420),
            ),
        ))

        val sleep = Metric.SLEEP.data(service, ComplicationType.SHORT_TEXT, now) as ShortTextComplicationData
        val hrv = Metric.HRV.data(service, ComplicationType.SHORT_TEXT, now) as ShortTextComplicationData
        val recovery = Metric.RECOVERY.data(service, ComplicationType.SHORT_TEXT, now) as ShortTextComplicationData
        val instant = Instant.ofEpochMilli(now)
        assertThat(sleep.text.getTextAt(context.resources, instant).toString()).contains("7.5")
        assertThat(hrv.text.getTextAt(context.resources, instant).toString()).contains("46")
        assertThat(recovery.text.getTextAt(context.resources, instant).toString()).contains("7.5")
    }

    @Test fun `rendered data validity ends at next freshness or captured-zone day boundary`() {
        val now = System.currentTimeMillis()
        putSnapshot(now, WearHealthDay(localDate(now), steps = 8420))
        val current = Metric.STEPS.data(service, ComplicationType.SHORT_TEXT, now) as ShortTextComplicationData
        val dayEnd = Instant.ofEpochMilli(now).atZone(ZoneId.of("UTC")).toLocalDate().plusDays(1)
            .atStartOfDay(ZoneId.of("UTC")).toInstant().toEpochMilli() - 1L
        assertThat(current.validTimeRange.endDateTimeMillis.toEpochMilli())
            .isEqualTo(minOf(now + WearHealthSnapshot.CURRENT_MILLIS, dayEnd))

        val captured = now - WearHealthSnapshot.CURRENT_MILLIS - 60_000L
        WearSnapshotRepository.clear(context)
        putSnapshot(captured, WearHealthDay(localDate(now), steps = 8420))
        val stale = Metric.STEPS.data(service, ComplicationType.SHORT_TEXT, now) as ShortTextComplicationData
        val nextVisibleHourEnd = captured + 5L * 3_600_000L - 1L
        assertThat(stale.validTimeRange.endDateTimeMillis.toEpochMilli())
            .isEqualTo(minOf(captured + WearHealthSnapshot.MAX_DISPLAY_MILLIS, dayEnd, nextVisibleHourEnd))
    }

    @Test fun `current request includes scheduled stale timeline entry`() {
        // Use a deterministic morning instant so the four-hour current window and the first
        // visible stale-hour transition both occur before the captured-zone midnight boundary.
        val now = Instant.parse("2026-08-12T08:00:00Z").toEpochMilli()
        putSnapshot(now, WearHealthDay(localDate(now), steps = 8420))
        val timeline = Metric.STEPS.timeline(service, ComplicationType.SHORT_TEXT, now)
        assertThat(timeline.timelineEntries).isNotEmpty()
        val stale = timeline.timelineEntries.first()
        assertThat(stale.validity.start.toEpochMilli())
            .isEqualTo(now + WearHealthSnapshot.CURRENT_MILLIS + 1L)
        assertThat(stale.complicationData).isInstanceOf(ShortTextComplicationData::class.java)
        val staleText = stale.complicationData as ShortTextComplicationData
        assertThat(requireNotNull(staleText.title).getTextAt(context.resources, stale.validity.start).toString()).contains("ago")
        val titles = timeline.timelineEntries.take(2).map {
            requireNotNull((it.complicationData as ShortTextComplicationData).title)
                .getTextAt(context.resources, it.validity.start).toString()
        }
        assertThat(titles).hasSize(2)
        assertThat(titles[1]).isNotEqualTo(titles[0])
        assertThat(timeline.timelineEntries.last().validity.end.toEpochMilli())
            .isAtMost(now + WearHealthSnapshot.MAX_DISPLAY_MILLIS)
    }

    @Test fun `recovery timeline reselects at midnight while activity ends`() {
        val now = Instant.parse("2026-08-12T23:59:00Z").toEpochMilli()
        WearSnapshotRepository.apply(context, WearHealthSnapshot(
            sequence = now,
            capturedAtEpochMillis = now,
            capturedZoneId = "UTC",
            days = listOf(WearHealthDay("2026-08-12", steps = 8420, sleepMinutes = 450.0)),
        ))
        val midnight = Instant.parse("2026-08-13T00:00:00Z")

        val recovery = Metric.RECOVERY.timeline(service, ComplicationType.SHORT_TEXT, now)
        assertThat(recovery.timelineEntries.any { it.validity.start == midnight && it.complicationData is ShortTextComplicationData })
            .isTrue()
        val steps = Metric.STEPS.timeline(service, ComplicationType.SHORT_TEXT, now)
        assertThat(steps.timelineEntries.any { it.validity.start == midnight }).isFalse()
        assertThat(Metric.STEPS.data(service, ComplicationType.SHORT_TEXT, midnight.toEpochMilli()))
            .isInstanceOf(NoDataComplicationData::class.java)
    }

    @Test fun `recovery metrics continue with stale hourly entries after midnight`() {
        val captured = Instant.parse("2026-08-12T23:59:00Z").toEpochMilli()
        WearSnapshotRepository.apply(context, WearHealthSnapshot(
            sequence = captured,
            capturedAtEpochMillis = captured,
            capturedZoneId = "UTC",
            days = listOf(WearHealthDay("2026-08-12", sleepMinutes = 450.0, hrvRmssdMillis = 46.0)),
        ))
        val midnight = Instant.parse("2026-08-13T00:00:00Z").toEpochMilli()
        val firstStale = captured + WearHealthSnapshot.CURRENT_MILLIS + 1L
        val nextStaleHour = captured + 5L * 3_600_000L
        val expiry = captured + WearHealthSnapshot.MAX_DISPLAY_MILLIS

        listOf(Metric.RECOVERY, Metric.SLEEP, Metric.HRV).forEach { metric ->
            val entries = metric.timeline(service, ComplicationType.SHORT_TEXT, captured).timelineEntries
            assertThat(entries.any { it.validity.start.toEpochMilli() == midnight }).isTrue()
            val stale = entries.first { it.validity.start.toEpochMilli() == firstStale }
            val staleData = stale.complicationData as ShortTextComplicationData
            assertThat(requireNotNull(staleData.title).getTextAt(context.resources, stale.validity.start).toString())
                .contains("ago")
            assertThat(entries.any { it.validity.start.toEpochMilli() == nextStaleHour }).isTrue()
            assertThat(entries.maxOf { it.validity.end.toEpochMilli() }).isAtMost(expiry)
        }
    }

    @Test fun `next boundary honors captured-zone midnight`() {
        val now = Instant.parse("2026-08-12T23:59:00Z").toEpochMilli()
        val snapshot = WearHealthSnapshot(
            sequence = 1, capturedAtEpochMillis = now, capturedZoneId = "UTC",
            days = listOf(WearHealthDay("2026-08-12", steps = 8420)),
        )
        assertThat(Metric.STEPS.validThrough(snapshot, now, ZoneId.of("UTC")))
            .isEqualTo(Instant.parse("2026-08-12T23:59:59.999Z").toEpochMilli())
    }

    @Test fun `metric day selection uses supplied render instant`() {
        val captured = Instant.parse("2026-08-12T23:59:00Z").toEpochMilli()
        putSnapshot(captured, WearHealthDay("2026-08-12", steps = 8420))

        val beforeMidnight = Metric.STEPS.data(service, ComplicationType.SHORT_TEXT, captured)
        val afterMidnight = Metric.STEPS.data(
            service,
            ComplicationType.SHORT_TEXT,
            Instant.parse("2026-08-13T00:00:00Z").toEpochMilli(),
        )
        assertThat(beforeMidnight).isInstanceOf(ShortTextComplicationData::class.java)
        assertThat(afterMidnight).isInstanceOf(NoDataComplicationData::class.java)
    }

    @Test fun `expired and missing metric values yield true no-data`() {
        val now = System.currentTimeMillis()
        putSnapshot(now - WearHealthSnapshot.MAX_DISPLAY_MILLIS - 1, WearHealthDay(localDate(now), steps = 8420))
        assertThat(Metric.STEPS.data(service, ComplicationType.SHORT_TEXT, now)).isInstanceOf(NoDataComplicationData::class.java)

        putSnapshot(now, WearHealthDay(localDate(now)))
        assertThat(Metric.BLOOD_OXYGEN.data(service, ComplicationType.RANGED_VALUE, now)).isInstanceOf(NoDataComplicationData::class.java)
    }

    @Test fun `stale short and ranged surfaces disclose localized age`() {
        val now = System.currentTimeMillis()
        putSnapshot(now - WearHealthSnapshot.CURRENT_MILLIS - 60_000, WearHealthDay(localDate(now), steps = 8420))

        val short = Metric.STEPS.data(service, ComplicationType.SHORT_TEXT, now) as ShortTextComplicationData
        val ranged = Metric.STEPS.data(service, ComplicationType.RANGED_VALUE, now) as RangedValueComplicationData
        val instant = Instant.ofEpochMilli(now)

        assertThat(requireNotNull(short.title).getTextAt(context.resources, instant).toString()).contains("ago")
        assertThat(requireNotNull(ranged.title).getTextAt(context.resources, instant).toString()).contains("ago")
    }

    @Test fun `picker preview contains no fabricated measurement`() {
        val preview = Metric.BLOOD_OXYGEN.placeholder(service, ComplicationType.SHORT_TEXT) as ShortTextComplicationData
        val text = preview.text.getTextAt(context.resources, Instant.EPOCH).toString()
        assertThat(text).doesNotContain("97")
        assertThat(text).matches("[-—]+")
        assertThat(requireNotNull(preview.title).getTextAt(context.resources, Instant.EPOCH).toString()).isEqualTo("SpO₂")
        assertThat(requireNotNull(preview.monochromaticImage).image.resId).isEqualTo(Metric.BLOOD_OXYGEN.iconRes)
    }

    @Config(instrumentedPackages = ["com.healthmd.wear.surface"])
    @LooperMode(LooperMode.Mode.PAUSED)
    @Test fun nativeStepsCallbackRedactsStillPresentCacheAfterDurableClear(): Unit = runBlocking {
        val now = Instant.parse("2025-01-01T00:01:00Z")
        val root = Files.createTempDirectory("healthmd-wear-steps-callback-").toFile()
        val local = object : ContextWrapper(context) {
            override fun getApplicationContext(): Context = this
            override fun getNoBackupFilesDir(): File = root
        }
        try {
            // Instrument the sandbox-owned wall-clock call site used by the callback.
            assertThat(StepsCallbackClockProbe::class.java.classLoader)
                .isSameInstanceAs(StepsComplicationService::class.java.classLoader)
            assertThat(StepsCallbackClockProbe::class.java.classLoader)
                .isSameInstanceAs(Metric::class.java.classLoader)
            assertThat(SystemClock.setCurrentTimeMillis(now.toEpochMilli())).isTrue()
            assertThat(SystemClock.uptimeMillis()).isEqualTo(now.toEpochMilli())
            assertThat(StepsCallbackClockProbe.wallMillis()).isEqualTo(now.toEpochMilli())
            WearSnapshotRepository.clear(local)
            val wearFiles = File(root, "wear-health")
            val cache = File(wearFiles, "snapshot-v1.json")
            val tombstone = File(wearFiles, "cleared-through-v1")
            val wire = requireNotNull(javaClass.getResourceAsStream("/fixtures/wear-health-snapshot-v1.json"))
                .use { it.readNBytes(341) }
            assertThat(wire.size).isEqualTo(340)
            assertThat(complicationFixtureSha256(wire))
                .isEqualTo("7a86e58d1259193f4154150f7659104210a86d80726b4e72d1d8c20b7e6f5f44")
            assertThat(wire.last().toInt()).isEqualTo(10)
            val snapshot = requireNotNull(WearHealthSnapshotCodec.decode(wire))
            assertThat(snapshot.sequence).isEqualTo(7L)
            assertThat(snapshot.days.single().steps).isEqualTo(8420)
            val exactStored = wire.copyOf(339)
            val storedDigest = complicationFixtureSha256(exactStored)
            assertThat(storedDigest).isEqualTo("86c46a7eb155345c86203ec946b95b4d132bbd928a4cb5ba5e37399bbc77afeb")
            val donorAccepted = applyWearSnapshotPayload(local, 7, wire)
            assertThat(donorAccepted.ack).isEqualTo(WearSnapshotAck(7, true, WearAckReason.APPLIED))
            assertThat(donorAccepted.invalidateSurfaces).isTrue()
            assertThat(cache.inputStream().use { it.readNBytes(340) }).isEqualTo(exactStored)
            assertThat(tombstone.exists()).isFalse()

            fun attachedService() = StepsComplicationService().also {
                RobolectricService.attach(it, local)
                assertThat(it.noBackupFilesDir).isEqualTo(root)
            }
            val request = ComplicationRequest(1, ComplicationType.SHORT_TEXT)
            val initial = attachedService().onComplicationRequest(request)
            val initialData = initial.defaultComplicationData as ShortTextComplicationData
            assertThat(initialData.text.getTextAt(local.resources, now).toString())
                .isEqualTo(NumberFormat.getNumberInstance().format(8420))
            assertThat(initial.timelineEntries).isNotEmpty()

            var physicalDeleteCalls = 0
            WearSnapshotRepository.deleteSnapshotOverride = { file ->
                assertThat(file).isEqualTo(cache)
                physicalDeleteCalls++
                false
            }
            val clear = try {
                deleteLocalWearData(local, 7)
            } finally {
                WearSnapshotRepository.deleteSnapshotOverride = null
            }
            assertThat(physicalDeleteCalls).isEqualTo(1)
            assertThat(clear.ack).isEqualTo(WearSnapshotAck(7, false, WearAckReason.INVALID))
            assertThat(clear.invalidateSurfaces).isTrue()
            assertThat(tombstone.inputStream().use { it.readNBytes(3) }).isEqualTo("7\n".encodeToByteArray())
            assertThat(cache.inputStream().use { it.readNBytes(340) }).isEqualTo(exactStored)

            // The production callback is the first native cache reader after the failed unlink.
            val reattached = attachedService()
            val removed = reattached.onComplicationRequest(request)
            assertThat(removed.defaultComplicationData).isInstanceOf(NoDataComplicationData::class.java)
            assertThat(removed.timelineEntries).isEmpty()
            assertThat(cache.exists()).isFalse()
            assertThat(tombstone.inputStream().use { it.readNBytes(3) }).isEqualTo("7\n".encodeToByteArray())

            val delayed = applyWearSnapshotPayload(local, 7, wire)
            assertThat(delayed.ack).isEqualTo(WearSnapshotAck(7, false, WearAckReason.OUT_OF_ORDER))
            assertThat(delayed.invalidateSurfaces).isFalse()
            val stillRemoved = reattached.onComplicationRequest(request)
            assertThat(stillRemoved.defaultComplicationData).isInstanceOf(NoDataComplicationData::class.java)
            assertThat(stillRemoved.timelineEntries).isEmpty()
            assertThat(cache.exists()).isFalse()
            val barrierBytes = tombstone.inputStream().use { it.readNBytes(3) }
            assertThat(barrierBytes).isEqualTo("7\n".encodeToByteArray())

            val later = WearHealthSnapshotCodec.encode(snapshot.copy(sequence = 8))
            val recovered = applyWearSnapshotPayload(local, 8, later)
            assertThat(recovered.ack).isEqualTo(WearSnapshotAck(8, true, WearAckReason.APPLIED))
            assertThat(recovered.invalidateSurfaces).isTrue()
            val laterTimeline = reattached.onComplicationRequest(request)
            val laterData = laterTimeline.defaultComplicationData as ShortTextComplicationData
            assertThat(laterData.text.getTextAt(local.resources, now).toString()).isEqualTo(
                initialData.text.getTextAt(local.resources, now).toString(),
            )
            assertThat(laterTimeline.timelineEntries).isNotEmpty()
            assertThat(tombstone.exists()).isFalse()
            println("HEALTHMD_WEAR_STEPS_CALLBACK " +
                "input=${wire.size}:${complicationFixtureSha256(wire)} " +
                "stored=${exactStored.size}:$storedDigest barrier=${barrierBytes.size}:${complicationFixtureSha256(barrierBytes)} " +
                "initial=SHORT_TEXT clear=INVALID pending=NO_DATA:${removed.timelineEntries.size} " +
                "delayed=OUT_OF_ORDER:${stillRemoved.timelineEntries.size} recovered=SHORT_TEXT")
        } finally {
            try {
                WearSnapshotRepository.clear(local)
                Files.delete(root.toPath())
            } finally {
                ShadowPausedSystemClock.reset()
            }
        }
    }

    private fun complicationFixtureSha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun putSnapshot(capturedAt: Long, day: WearHealthDay) {
        WearSnapshotRepository.apply(context, WearHealthSnapshot(
            sequence = capturedAt,
            capturedAtEpochMillis = capturedAt,
            capturedZoneId = "UTC",
            days = listOf(day),
        ))
    }

    private fun localDate(at: Long): String =
        Instant.ofEpochMilli(at).atZone(ZoneId.of("UTC")).toLocalDate().toString()
}

private object StepsCallbackClockProbe {
    fun wallMillis(): Long = System.currentTimeMillis()
}

/** Attach a service instance without launching Android's binding machinery. */
private object RobolectricService {
    fun attach(service: android.app.Service, context: Context) {
        val base = android.content.ContextWrapper::class.java.getDeclaredField("mBase")
        base.isAccessible = true
        base.set(service, context)
    }
}
