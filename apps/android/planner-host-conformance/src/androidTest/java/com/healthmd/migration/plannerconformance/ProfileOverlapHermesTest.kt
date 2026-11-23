package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.domain.exportengine.ExportProfileOverlapDetector
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProfileOverlapHermesTest {
    @Test fun comparesNativeRowsThroughPackagedHermes() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.PROFILE_OVERLAP_PACKAGE, context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        val subject = identity("a", "Subject", "content://tree/Health")
        val matching = identity("b", "Overlap", "content://tree/health")
        val widthVariant = identity("c", "Width variant", "content://tree/Ｈealth")
        val duplicate = subject.copy(name = "Duplicate")
        val differentFilename = identity("d", "Different filename", "content://tree/health").copy(
            settings = subject.settings.copy(filenameFormat = "different-{date}"),
        )
        val rows = listOf(widthVariant, subject, matching, duplicate, differentFilename)
        val expected = ExportProfileOverlapDetector.overlappingProfileNames(subject.profileId, rows)
        assertEquals(listOf("Overlap"), expected)
        val projection = ExportProfileOverlapDetector.comparisonRows(subject.profileId, rows)
        val request = JSONArray(projection.map { row ->
            JSONObject().put("profileKey", row.profileKey)
                .put("destinationKey", row.destinationKey ?: JSONObject.NULL)
                .put("formats", JSONArray(row.formats.map { format ->
                    JSONObject().put("formatKey", format.formatKey)
                        .put("pathKeys", JSONArray(format.pathKeys))
                }))
        }).toString()
        // The test uses a fixed asset; no production caller can supply an asset selector.
        val constructor = HealthMdDailyShadowHost::class.java.getDeclaredConstructor(Context::class.java, String::class.java)
        constructor.isAccessible = true
        constructor.newInstance(context, "assets://healthmd-profile-overlap.android.js").use { host ->
            val response = JSONObject(host.execute(request, ""))
            assertEquals(true, response.getBoolean("ok"))
            val selected = response.getJSONArray("result")
            assertEquals(listOf(2), (0 until selected.length()).map(selected::getInt))
            assertEquals(expected, (0 until selected.length()).map { rows[selected.getInt(it)].name })

            val invalid = """[{"profileKey":0,"destinationKey":"synthetic-root","formats":[]}]"""
            val error = JSONObject(host.execute(invalid, "")).getJSONObject("error")
            assertEquals("profile_overlap_request_rejected", error.getString("code"))
            assertEquals(0, JSONObject(host.execute("[]", "")).getJSONArray("result").length())
        }
    }

    private fun identity(id: String, name: String, root: String) =
        ExportProfileOverlapDetector.ProfilePathIdentity(
            id, name, ExportTarget.DEVICE_FOLDER, ExportSettings(), root,
        )
}
