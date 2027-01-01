package com.healthmd.data.scheduler.incremental

import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.changes.DeletionChange
import androidx.health.connect.client.changes.UpsertionChange
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.response.ChangesResponse
import androidx.health.connect.client.response.ReadRecordsResponse
import androidx.health.connect.client.units.Mass
import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.model.DataTypeSelection
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.coVerifyOrder
import io.mockk.mockk
import java.time.Instant
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertThrows
import org.junit.Test

class HealthConnectIncrementalChangeSourceTest {
    private val windowStart = Instant.parse("2026-11-10T00:00:00Z")
    private val at = Instant.parse("2026-11-12T08:00:00Z")
    private val body = DataTypeSelection().deselectAll().copy(body = true)
    private val client = mockk<HealthConnectClient> {
        coEvery { permissionController.getGrantedPermissions() } returns
            setOf(HealthPermission.getReadPermission(WeightRecord::class), HealthPermission.getReadPermission(SleepSessionRecord::class))
        coEvery { getChangesToken(any()) } returns "fresh"
    }
    private val source = HealthConnectIncrementalChangeSource(mockk(), client)

    private fun weight(id: String) = WeightRecord(at, null, Mass.kilograms(70.0), Metadata.manualEntryWithId(id, null))

    private fun readReturns(vararg pages: ReadRecordsResponse<WeightRecord>) {
        coEvery { client.readRecords(any<ReadRecordsRequest<WeightRecord>>()) } returnsMany pages.toList()
    }

    private fun page(pageToken: String?, vararg records: WeightRecord) = mockk<ReadRecordsResponse<WeightRecord>> {
        io.mockk.every { this@mockk.records } returns records.toList()
        io.mockk.every { this@mockk.pageToken } returns pageToken
    }

    @Test
    fun `a first read takes the token before every page of records`() = runTest {
        readReturns(page("next", weight("a")), page(null, weight("b")))
        val changes = source.changes(body, emptyMap(), windowStart).single()

        assertThat(changes.recordType).isEqualTo("weight")
        assertThat(changes.startedWithoutToken).isTrue()
        assertThat(changes.newToken).isEqualTo("fresh")
        assertThat(changes.upserted).containsExactly(
            IncrementalRecordChange("a", at, at), IncrementalRecordChange("b", at, at),
        ).inOrder()
        coVerifyOrder {
            client.getChangesToken(any())
            client.readRecords(any<ReadRecordsRequest<WeightRecord>>())
        }
    }

    @Test
    fun `a saved token reads every page and keeps each record's last change`() = runTest {
        coEvery { client.getChanges("saved") } returns ChangesResponse(
            listOf(UpsertionChange(weight("a")), DeletionChange("b")), "middle", hasMore = true, changesTokenExpired = false,
        )
        coEvery { client.getChanges("middle") } returns ChangesResponse(
            listOf(DeletionChange("a"), UpsertionChange(weight("b"))), "end", hasMore = false, changesTokenExpired = false,
        )
        val changes = source.changes(body, mapOf("weight" to "saved"), windowStart).single()

        assertThat(changes.startedWithoutToken).isFalse()
        assertThat(changes.newToken).isEqualTo("end")
        assertThat(changes.deletedIds).containsExactly("a")
        assertThat(changes.upserted.map { it.recordId }).containsExactly("b")
        coVerify(exactly = 0) { client.getChangesToken(any()) }
    }

    @Test
    fun `an expired token starts again from a fresh read`() = runTest {
        coEvery { client.getChanges("old") } returns
            ChangesResponse(emptyList(), "", hasMore = false, changesTokenExpired = true)
        readReturns(page(null, weight("a")))
        val changes = source.changes(body, mapOf("weight" to "old"), windowStart).single()
        assertThat(changes.startedWithoutToken).isTrue()
        assertThat(changes.newToken).isEqualTo("fresh")
    }

    @Test
    fun `no readable type fails, so the run exports every day`() {
        assertThrows(IncrementalChangesUnavailableException::class.java) {
            kotlinx.coroutines.runBlocking {
                source.changes(DataTypeSelection().deselectAll().copy(vitals = true), emptyMap(), windowStart)
            }
        }
    }
}
