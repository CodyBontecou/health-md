package com.healthmd.wear.sync

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.google.common.truth.Truth.assertThat
import com.healthmd.wearable.contract.WearAckReason
import com.healthmd.wearable.contract.WearHealthSnapshotCodec
import com.healthmd.wearable.contract.WearPermissionState
import com.healthmd.wearable.contract.WearSnapshotAckCodec
import java.io.File
import java.security.MessageDigest
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Actual receiver/persistence composition; no Google transport or phone Health Connect call. */
@RunWith(RobolectricTestRunner::class)
class WearFrozenContractDeliveryPersistenceTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    @Before fun resetOwnedRepository() = WearSnapshotRepository.clear(context)
    @After fun clearOwnedRepository() = WearSnapshotRepository.clear(context)

    @Test
    fun `full frozen contract survives native delivery reload then failed redaction cannot resurrect measures`() {
        val wire = frozenWire()
        val snapshot = requireNotNull(WearHealthSnapshotCodec.decode(wire))
        assertThat(snapshot.sequence).isEqualTo(7L)
        assertThat(snapshot.days).hasSize(1)
        val day = snapshot.days.single()
        assertThat(day.steps).isEqualTo(8420)
        assertThat(day.moveKilocalories).isEqualTo(410.0)
        assertThat(day.exerciseMinutes).isEqualTo(34.0)
        assertThat(day.sleepMinutes).isEqualTo(450.0)
        assertThat(day.restingHeartRateBpm).isEqualTo(58.0)
        assertThat(day.averageHeartRateBpm).isEqualTo(72.0)
        assertThat(day.hrvRmssdMillis).isEqualTo(46.0)
        assertThat(day.bloodOxygenPercent).isEqualTo(98.0)

        val accepted = applyWearSnapshotPayload(context, 7L, wire)
        assertThat(accepted.ack?.reason).isEqualTo(WearAckReason.APPLIED)
        assertThat(accepted.ack?.accepted).isTrue()
        assertThat(accepted.invalidateSurfaces).isTrue()
        assertThat(WearSnapshotAckCodec.decode(WearSnapshotAckCodec.encode(requireNotNull(accepted.ack))))
            .isEqualTo(accepted.ack)
        val cache = File(context.noBackupFilesDir, "wear-health/snapshot-v1.json")
        // Exact checked-in canonical JSON record minus its fixture's single LF terminator.
        // The full incoming fixture is also checked by length and hash.
        check(wire.last() == 10.toByte())
        assertThat(cache.readBytes()).isEqualTo(wire.copyOf(wire.size - 1))
        WearSnapshotRepository.initialize(context)
        assertThat(WearSnapshotRepository.load(context)).isEqualTo(snapshot)
        assertThat(WearSnapshotRepository.snapshots.value?.days?.single()).isEqualTo(day)
        val duplicate = applyWearSnapshotPayload(context, 7L, wire)
        assertThat(duplicate.ack?.reason).isEqualTo(WearAckReason.DUPLICATE)
        assertThat(duplicate.invalidateSurfaces).isFalse()

        val redacted = snapshot.copy(
            sequence = 8L,
            days = emptyList(),
            permissionState = WearPermissionState.PERMISSION_REQUIRED,
        )
        var writes = 0
        WearSnapshotRepository.writeSnapshotOverride = { _, _ ->
            writes++
            error("synthetic cache write failure after durable ordering floor")
        }
        val failed = applyWearSnapshotPayload(context, 8L, WearHealthSnapshotCodec.encode(redacted))
        assertThat(writes).isEqualTo(1)
        assertThat(failed.ack?.accepted).isFalse()
        assertThat(failed.ack?.reason).isEqualTo(WearAckReason.INVALID)
        assertThat(failed.invalidateSurfaces).isTrue()
        WearSnapshotRepository.writeSnapshotOverride = null
        WearSnapshotRepository.initialize(context)
        assertThat(WearSnapshotRepository.snapshots.value).isNull()
        assertThat(WearSnapshotRepository.load(context)).isNull()
        assertThat(cache.exists()).isFalse()
        val delayed = applyWearSnapshotPayload(context, 7L, wire)
        assertThat(delayed.ack?.reason).isEqualTo(WearAckReason.OUT_OF_ORDER)
        assertThat(delayed.invalidateSurfaces).isFalse()
        assertThat(WearSnapshotRepository.load(context)).isNull()

        val later = redacted.copy(sequence = 9L)
        val recovered = applyWearSnapshotPayload(context, 9L, WearHealthSnapshotCodec.encode(later))
        assertThat(recovered.ack?.reason).isEqualTo(WearAckReason.APPLIED)
        WearSnapshotRepository.initialize(context)
        assertThat(WearSnapshotRepository.load(context)).isEqualTo(later)
        assertThat(WearSnapshotRepository.snapshots.value?.days).isEmpty()
    }

    private fun frozenWire(): ByteArray {
        val bytes = requireNotNull(javaClass.getResourceAsStream("/fixtures/wear-health-snapshot-v1.json")) {
            "Missing canonical Wear contract fixture"
        }.use { it.readBytes() }
        check(bytes.size == 340)
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it) }
        check(digest == "7a86e58d1259193f4154150f7659104210a86d80726b4e72d1d8c20b7e6f5f44")
        return bytes
    }
}
