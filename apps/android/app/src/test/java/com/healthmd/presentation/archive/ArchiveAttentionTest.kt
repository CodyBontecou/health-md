package com.healthmd.presentation.archive

import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class ArchiveAttentionTest {
    private val date = LocalDate.of(2026, 10, 30)

    private fun run(
        timestamp: Long,
        success: Int,
        target: ExportTarget = ExportTarget.API_ENDPOINT,
        profile: String? = "Feed",
        details: String? = null,
        reason: ExportFailureReason? = null,
    ) = ExportHistoryEntry(
        timestamp = timestamp,
        source = ExportSource.SCHEDULED,
        dateRangeStart = date,
        dateRangeEnd = date,
        successCount = success,
        totalCount = 1,
        failureReason = reason,
        failedDateDetails = if (success == 0) listOf(FailedDateDetail(date, reason ?: ExportFailureReason.API_REJECTED, details)) else emptyList(),
        target = target,
        profileName = profile,
    )

    private fun profile(id: String, name: String, target: ExportTarget, folderUri: String? = null, url: String? = null) = ExportProfile(
        id = id,
        name = name,
        settingsSnapshotJson = "{}",
        target = target,
        apiEndpointUrl = url,
        folderUri = folderUri,
        createdAtEpochMillis = 0,
        updatedAtEpochMillis = 0,
    )

    private fun inputs(
        entries: List<ExportHistoryEntry> = emptyList(),
        sources: ArchiveLaneSources = ArchiveLaneSources(),
        healthConnected: Boolean? = true,
        folderAccessible: Boolean = true,
        folderName: String? = null,
    ) = ArchiveAttentionInputs(entries, sources, healthConnected, folderAccessible, folderName)

    @Test
    fun `nothing needs attention when health, folder and endpoints are fine`() {
        assertTrue(ArchiveAttention.items(inputs()).isEmpty())
        // An unchecked Health Connect state is not reported as a problem.
        assertTrue(ArchiveAttention.items(inputs(healthConnected = null)).isEmpty())
    }

    @Test
    fun `missing Health Connect permission is listed first`() {
        val items = ArchiveAttention.items(inputs(healthConnected = false))
        assertEquals(listOf(ArchiveAttentionItem.HealthPermission), items)
    }

    @Test
    fun `an unavailable folder names the automations waiting on it`() {
        val sources = ArchiveLaneSources(
            profiles = listOf(
                profile("a", "Daily", ExportTarget.DEVICE_FOLDER),
                profile("b", "Elsewhere", ExportTarget.DEVICE_FOLDER, folderUri = "content://other"),
                profile("c", "Feed", ExportTarget.API_ENDPOINT),
            ),
            appFolderUri = "content://vault",
        )
        val items = ArchiveAttention.items(inputs(sources = sources, folderAccessible = false, folderName = "Vault"))
        assertEquals(listOf(ArchiveAttentionItem.FolderUnavailable("Vault", listOf("Daily"))), items)
        // No folder chosen yet is setup, not a lost folder.
        assertTrue(ArchiveAttention.items(inputs(sources = sources.copy(appFolderUri = null), folderAccessible = false)).isEmpty())
    }

    @Test
    fun `failing endpoint runs count the streak and its repeated status`() {
        val entries = listOf(
            run(1, success = 1),
            run(2, success = 0, details = "HTTP 503 Service Unavailable"),
            run(3, success = 0, details = "HTTP 503"),
            run(4, success = 0, details = "HTTP 503"),
            run(5, success = 1, target = ExportTarget.DEVICE_FOLDER),
        )
        val sources = ArchiveLaneSources(
            profiles = listOf(profile("feed", "Feed", ExportTarget.API_ENDPOINT, url = "https://api.example.com/health")),
            schedules = listOf(ScheduledProfileEntry(profileId = "feed", isEnabled = true, anchorEpochDay = 0, todayRefreshEnabled = true)),
        )
        val item = ArchiveAttention.items(inputs(entries, sources)).single() as ArchiveAttentionItem.EndpointFailing
        assertEquals(ExportTarget.API_ENDPOINT, item.target)
        assertEquals("api.example.com", item.host)
        assertEquals(3, item.failures)
        assertEquals(503, item.httpStatus)
        assertEquals("feed", item.profileId)
        assertEquals(ArchiveAttentionItem.Retry.NEXT_REFRESH, item.retry)
    }

    @Test
    fun `a recovered endpoint or mixed statuses read accordingly`() {
        assertTrue(ArchiveAttention.items(inputs(listOf(run(1, success = 0), run(2, success = 1)))).isEmpty())
        val mixed = listOf(
            run(1, success = 0, details = "HTTP 500"),
            run(2, success = 0, details = "HTTP 503", reason = ExportFailureReason.NETWORK_ERROR),
        )
        val item = ArchiveAttention.items(inputs(mixed, ArchiveLaneSources(settings = ExportSettings()))).single()
            as ArchiveAttentionItem.EndpointFailing
        assertEquals(2, item.failures)
        assertNull(item.httpStatus)
        assertEquals(ExportFailureReason.NETWORK_ERROR, item.reason)
        // No profile or URL: the host falls back to the destination's name in the UI.
        assertNull(item.host)
        assertNull(item.retry)
    }

    @Test
    fun `http statuses come from status-only descriptions`() {
        assertEquals(503, ArchiveAttention.httpStatus("HTTP 503"))
        assertEquals(429, ArchiveAttention.httpStatus("rejected: HTTP 429 Too Many Requests"))
        assertNull(ArchiveAttention.httpStatus("timeout"))
        assertNull(ArchiveAttention.httpStatus(null))
        assertEquals(503, ArchiveAttention.repeatedStatus(listOf("HTTP 503", "HTTP 503")))
        assertNull(ArchiveAttention.repeatedStatus(listOf("HTTP 503", null)))
        assertNull(ArchiveAttention.repeatedStatus(emptyList()))
    }

    @Test
    fun `native endpoint rows expose only the newest failure prefix and one nonfailed sentinel`() {
        val entries = listOf(
            run(3, success = 1, reason = ExportFailureReason.NETWORK_ERROR).copy(totalCount = 2),
            run(2, success = 0, details = "HTTP 500"),
            run(4, success = 0, details = "private text https://api.example.com/key HTTP 503"),
            run(5, success = 0, target = ExportTarget.AGENT_DATA_GATEWAY, details = "HTTP 429"),
            run(6, success = 0, reason = ExportFailureReason.NETWORK_ERROR).copy(
                totalCount = 0,
                failedDateDetails = listOf(
                    FailedDateDetail(date, ExportFailureReason.NETWORK_ERROR, "private error before status"),
                    FailedDateDetail(date, ExportFailureReason.API_REJECTED, "HTTP 503, then HTTP 500"),
                ),
            ),
        )
        val source = inputs(entries)
        val comparisons = mutableListOf<ArchiveEndpointFailureStreak.Comparison>()
        val rows = ArchiveAttention.items(source) { comparisons.add(it) }
        assertEquals(ArchiveAttention.items(source), rows)
        assertEquals(listOf(ExportTarget.API_ENDPOINT, ExportTarget.AGENT_DATA_GATEWAY),
            rows.map { (it as ArchiveAttentionItem.EndpointFailing).target })
        assertEquals(
            """{"version":1,"runs":[{"failed":true,"httpStatus":503},{"failed":true,"httpStatus":503},{"failed":false,"httpStatus":null}]}""",
            comparisons[0].request,
        )
        assertEquals("""{"version":1,"runs":[{"failed":true,"httpStatus":429}]}""", comparisons[1].request)
        assertEquals(Json.parseToJsonElement("""{"failureCount":2,"repeatedHttpStatus":503}"""), comparisons[0].expected)
        assertTrue(comparisons[0].matchesReply("""{"ok":true,"result":{"repeatedHttpStatus":503,"failureCount":2}}"""))
        assertFalse(comparisons[0].matchesReply("""{"ok":true,"result":{"failureCount":0,"repeatedHttpStatus":null}}"""))
    }

    @Test
    fun `recovery emits one status-free sentinel and leaves the endpoint row absent`() {
        val source = inputs(listOf(run(1, success = 0, details = "HTTP 500"), run(2, success = 1)))
        val comparisons = mutableListOf<ArchiveEndpointFailureStreak.Comparison>()
        assertTrue(ArchiveAttention.items(source) { comparisons.add(it) }.isEmpty())
        assertEquals("""{"version":1,"runs":[{"failed":false,"httpStatus":null}]}""", comparisons.single().request)
        assertEquals(Json.parseToJsonElement("""{"failureCount":0,"repeatedHttpStatus":null}"""), comparisons.single().expected)
    }

    @Test
    fun `only the active failure prefix counts against the wire bound and is never truncated`() {
        val older = List(300) { index -> run(index.toLong(), success = 0, details = "HTTP 500") }
        val recovered = run(300, success = 1)
        val prefix = List(256) { index -> run(301L + index, success = 0, details = "HTTP 503") }
        val comparisons = mutableListOf<ArchiveEndpointFailureStreak.Comparison>()
        val atLimit = inputs(older + recovered + prefix)
        val atLimitRow = ArchiveAttention.items(atLimit) { comparisons.add(it) }.single() as ArchiveAttentionItem.EndpointFailing
        assertEquals(256, atLimitRow.failures)
        val expectedRuns = List(256) { """{"failed":true,"httpStatus":503}""" }.joinToString(",")
        assertEquals("""{"version":1,"runs":[$expectedRuns]}""", comparisons.single().request)
        comparisons.clear()

        val overLimit = inputs(older + recovered + prefix + run(557, success = 0, details = "HTTP 503"))
        val overLimitRow = ArchiveAttention.items(overLimit) { comparisons.add(it) }.single() as ArchiveAttentionItem.EndpointFailing
        assertEquals(257, overLimitRow.failures)
        assertEquals(503, overLimitRow.httpStatus)
        assertTrue(comparisons.isEmpty())
    }
}
