package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.pm.PackageManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.presentation.schedule.ComposerDraft
import com.healthmd.presentation.schedule.ComposerDraftComparison
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ComposerDraftHermesTest {
    private val metricKeys = listOf("steps", "weight")

    @Test fun comparesNativeDraftThroughPackagedHermes() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.COMPOSER_DRAFT_PACKAGE, context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(android.Manifest.permission.INTERNET))
        val transitions = context.assets.open("automation-composer-draft-native-transitions-v1.json")
            .bufferedReader().use { JSONArray(it.readText()) }
        assertEquals(10, transitions.length())

        HealthMdDailyShadowHost.forComposerDraftComparison(context).use { host ->
            var draft = ComposerDraft()
            for (index in 0 until transitions.length()) {
                val transition = transitions.getJSONArray(index)
                val request = transition.getJSONArray(0)
                val metric = if (request.isNull(2)) null else metricKeys[request.getInt(2)]
                val saved = request.getBoolean(3)
                val settings = ExportSettings(
                    filenameFormat = "{year}",
                    metricSelection = MetricSelectionState(enabledMetrics = if (metric != null && saved) setOf(metric) else emptySet()),
                    dailyNoteInjection = DailyNoteInjectionSettings(enabled = metric == null && saved, folderPath = "Synthetic"),
                )
                val nativeSaved = if (metric == null) settings.dailyNoteInjection.enabled else settings.metricSelection.isEnabled(metric)
                val nativeRequest = frame(draft)
                    .put(metric?.let(metricKeys::indexOf) ?: JSONObject.NULL)
                    .put(nativeSaved)
                assertEquals(request.toString(), nativeRequest.toString())

                val before = draft
                draft = if (metric == null) before.toggleNote(settings) else before.toggleField(metric, settings)
                val expected = frame(draft).put(draft.isEmpty).toString()
                assertEquals(transition.getJSONArray(1).toString(), expected)
                val applied = draft.applyTo(settings)
                assertEquals("{year}", applied.filenameFormat)
                assertEquals("Synthetic", applied.dailyNoteInjection.folderPath)
                assertEquals(draft.note ?: settings.dailyNoteInjection.enabled, applied.dailyNoteInjection.enabled)
                val response = JSONObject(host.execute(nativeRequest.toString(), ""))
                assertTrue(response.getBoolean("ok"))
                assertEquals(expected, response.getJSONArray("result").toString())

                val comparison = checkNotNull(ComposerDraftComparison.project(before, draft, metric, settings))
                val projectedReply = JSONObject(host.execute(comparison.request, ""))
                assertTrue(projectedReply.getBoolean("ok"))
                assertEquals(comparison.expected, projectedReply.getJSONArray("result").toString())
            }
            assertTrue(draft.isEmpty)
            val invalid = "[[[0,true],[0,false]],null,1,false]"
            val error = JSONObject(host.execute(invalid, "")).getJSONObject("error")
            assertEquals("automation_composer_draft_request_rejected", error.getString("code"))
            val valid = JSONObject(host.execute("[[],null,null,false]", ""))
            assertEquals("[[],true,false]", valid.getJSONArray("result").toString())
        }
    }

    private fun frame(draft: ComposerDraft): JSONArray {
        val fields = metricKeys.mapIndexedNotNull { key, id ->
            draft.fields[id]?.let { JSONArray().put(key).put(it) }
        }
        assertEquals(draft.fields.size, fields.size)
        return JSONArray().put(JSONArray(fields)).put(draft.note ?: JSONObject.NULL)
    }
}
