package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.pm.PackageManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.presentation.archive.ArchiveEndpointFailureStreak
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.time.LocalDate

@RunWith(AndroidJUnit4::class)
class ArchiveEndpointAttentionHermesTest {
    @Test fun comparesNativeStreakThroughPackagedHermes() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.ARCHIVE_ENDPOINT_ATTENTION_PACKAGE, context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val fixture = context.assets.open("archive-endpoint-attention-v1.json").bufferedReader()
            .use { Json.parseToJsonElement(it.readText()).jsonObject }
        assertEquals(JsonPrimitive(1), fixture["version"])
        val cases = fixture.getValue("cases").jsonArray
        assertEquals(8, cases.size)
        HealthMdDailyShadowHost.forArchiveEndpointAttentionComparison(context).use { host ->
            for (case in cases) {
                val row = case.jsonObject
                val id = row.getValue("id").jsonPrimitive.content
                val request = row.getValue("request").jsonObject
                val expected = row.getValue("result").jsonObject
                val entries = request.getValue("runs").jsonArray.mapIndexed { index, element ->
                    val run = element.jsonObject
                    entry(index, run.getValue("failed").jsonPrimitive.boolean,
                        run.getValue("httpStatus").jsonPrimitive.intOrNull)
                }
                val comparison = checkNotNull(ArchiveEndpointFailureStreak.fromRuns(entries).comparison())
                assertEquals(id, expected, comparison.expected)
                assertTrue(id, comparison.matchesReply(host.execute(request.toString(), "")))
                assertTrue(id, comparison.matchesReply(host.execute(comparison.request, "")))
            }
            val rejected = host.execute("""{"version":1,"runs":[{"failed":true,"httpStatus":"503"}]}""", "")
            val error = Json.parseToJsonElement(rejected).jsonObject.getValue("error").jsonObject
            assertEquals(JsonPrimitive("archive_endpoint_attention_request_rejected"), error["code"])
        }
    }

    private fun entry(index: Int, failed: Boolean, status: Int?): ExportHistoryEntry {
        val date = LocalDate.of(2026, 1, 1)
        return ExportHistoryEntry(
            timestamp = 100L - index,
            source = ExportSource.SCHEDULED,
            dateRangeStart = date,
            dateRangeEnd = date,
            successCount = if (failed) 0 else 1,
            totalCount = 1,
            failedDateDetails = status?.let {
                listOf(FailedDateDetail(date, ExportFailureReason.API_REJECTED, "HTTP %03d".format(java.util.Locale.ROOT, it)))
            }.orEmpty(),
        )
    }
}
