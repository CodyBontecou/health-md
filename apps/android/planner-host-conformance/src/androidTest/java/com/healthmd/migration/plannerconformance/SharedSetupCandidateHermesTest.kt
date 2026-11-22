package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SharedSetupCandidateHermesTest {
    @Test fun matchesCanonicalCandidatesAndRefusals() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.PACKAGE, context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        val fixture = context.assets.open("transaction-scenarios-v1.json").use { it.readBytes() }
        assertEquals("frozen fixture", "2f72266daa4ac8d0a61e724b7eb9cada5528593d50f5b8f0de28dff4bb5d9deb", sha256(fixture))
        val scenario = JSONObject(fixture.decodeToString()).getJSONObject("scenario")
        assertEquals("synthetic_local_transaction_test_only", scenario.getString("scope"))

        // Bind the existing bridge to the fixed test asset without exposing an app asset selector.
        val constructor = HealthMdDailyShadowHost::class.java.getDeclaredConstructor(Context::class.java, String::class.java)
        constructor.isAccessible = true
        constructor.newInstance(context, "assets://healthmd-shared-setup-candidate.android.js").use { host ->
            for (case in cases) {
                val response = observe(host, case.target, request(scenario, case.mode).toString()).encodeToByteArray()
                assertEquals("candidate byte count", case.bytes, response.size)
                assertEquals("candidate digest", case.sha256, sha256(response))
            }
            val stale = request(scenario, "add").put("expectedRevision", "stale")
            assertEquals("stale snapshot reason", "stale_snapshot",
                JSONObject(observe(host, "android", stale.toString())).getString("reason"))
            assertEquals("invalid request reason", "invalid_request",
                JSONObject(observe(host, "android", "null")).getString("reason"))
            assertUnsupportedScheduleDestinations(host, scenario)
        }
    }

    private fun assertUnsupportedScheduleDestinations(host: HealthMdDailyShadowHost, scenario: JSONObject) {
        val selection = listOf("profile-003", "profile-002")
        val input = request(scenario, "replace").put("selectedBundleIds", JSONArray(selection))
        fun identities(withSchedules: Boolean) = JSONArray(selection.map { bundleId ->
            JSONObject().put("bundleId", bundleId)
                .put("profileId", "variant-$bundleId")
                .put("scheduleId", if (withSchedules) "variant-schedule-$bundleId" else JSONObject.NULL)
        })
        fun result(target: String, withSchedules: Boolean): JSONObject {
            input.put("identities", identities(withSchedules))
            return JSONObject(observe(host, target, input.toString(), unsupportedScheduleVariant = true))
        }

        val android = result("android", withSchedules = false).getJSONObject("candidate")
        assertEquals("Android schedule row count", 0, android.getJSONArray("importedSchedules").length())
        val pending = android.getJSONArray("importedSidecarRows")
        assertEquals("sidecar row count", 2, pending.length())
        val sourceSchedule = scenario.getJSONObject("source_document").getJSONArray("profiles")
            .getJSONObject(0).getJSONObject("schedule")
        for ((index, kind) in listOf("connected_mac", "cloud").withIndex()) {
            val row = pending.getJSONObject(index)
            assertEquals("normalized bundle identity", selection.asReversed()[index], row.getString("sourceBundleId"))
            val source = row.getJSONObject("sourceProfile")
            assertEquals("preserved destination kind", kind, source.getJSONObject("destination").getString("kind"))
            // JSONObject does not implement structural equality. Freeze the nested value's semantics instead of its key order.
            val schedule = source.getJSONObject("schedule")
            assertEquals("portable schedule", scheduleMeaning(sourceSchedule), scheduleMeaning(schedule))
        }
        assertEquals("Android refuses schedules for both unsupported destinations", "invalid_native_identity",
            result("android", withSchedules = true).getString("reason"))

        val apple = result("apple", withSchedules = true).getJSONObject("candidate").getJSONArray("importedSchedules")
        assertEquals("Apple disabled schedule row count", 2, apple.length())
        for ((index, bundleId) in selection.asReversed().withIndex()) {
            val row = apple.getJSONObject(index)
            assertEquals("Apple schedule identity", "variant-schedule-$bundleId", row.getString("scheduleId"))
            assertEquals("Apple profile identity", "variant-$bundleId", row.getString("profileId"))
            assertFalse("Apple schedule is inert", row.getBoolean("isEnabled"))
            assertEquals("Apple schedule intent", scheduleMeaning(sourceSchedule), scheduleMeaning(row.getJSONObject("intent")))
        }
    }

    private fun scheduleMeaning(schedule: JSONObject): List<Any> {
        val cadence = schedule.getJSONObject("cadence")
        val time = schedule.getJSONObject("local_time")
        return listOf(
            schedule.getBoolean("activation_requested"), cadence.getString("unit"), cadence.getInt("value"),
            cadence.getString("anchor_date"), time.getInt("hour"), time.getInt("minute"),
            schedule.getInt("weekday"), schedule.getInt("lookback_days"), schedule.getString("date_window"),
        )
    }

    private fun observe(
        host: HealthMdDailyShadowHost, target: String, request: String, unsupportedScheduleVariant: Boolean = false,
    ): String {
        val control = JSONObject().put("target", target).put("request", request)
        if (unsupportedScheduleVariant) control.put("unsupportedScheduleVariant", true)
        return JSONObject(host.execute(control.toString(), "")).getString("result")
    }

    private fun request(scenario: JSONObject, mode: String): JSONObject {
        val existing = scenario.getJSONObject("existing_state")
        val selection = scenario.getJSONArray("caller_selection")
        val generatedProfiles = scenario.getJSONObject("generated_profile_ids")
        val generatedSchedules = scenario.getJSONObject("generated_schedule_ids")
        val snapshot = JSONObject()
            .put("revision", revision)
            .put("activeProfileId", existing.getString("active_profile_id"))
            .put("profiles", mapObjects(existing.getJSONArray("profiles")) { row ->
                JSONObject().put("profileId", row.getString("profile_id")).put("name", row.getString("name"))
            })
            .put("schedules", mapObjects(existing.getJSONArray("schedules")) { row ->
                JSONObject().put("scheduleId", row.getString("schedule_id")).put("profileId", row.getString("profile_id"))
            })
            .put("sidecarProfileIds", mapObjects(existing.getJSONObject("sidecar").getJSONArray("profiles")) { row ->
                row.getString("profile_id")
            })
            .put("blockedProfileIds", existing.getJSONArray("blocked_profile_ids"))
        val identities = JSONArray()
        for (index in 0 until selection.length()) {
            val id = selection.getString(index)
            identities.put(JSONObject()
                .put("bundleId", id)
                .put("profileId", generatedProfiles.getString(id))
                .put("scheduleId", generatedSchedules.opt(id) ?: JSONObject.NULL))
        }
        return JSONObject().put("mode", mode).put("selectedBundleIds", selection)
            .put("expectedRevision", revision).put("snapshot", snapshot).put("identities", identities)
    }

    private fun mapObjects(rows: JSONArray, transform: (JSONObject) -> Any): JSONArray {
        val result = JSONArray()
        for (index in 0 until rows.length()) result.put(transform(rows.getJSONObject(index)))
        return result
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }

    private data class Case(val target: String, val mode: String, val bytes: Int, val sha256: String)

    private companion object {
        const val revision = "synthetic-transaction-revision"
        // Exact bytes from the fixture-verified direct invocation. No response data enters test logs.
        val cases = listOf(
            Case("apple", "add", 11115, "91712b9b224c8fc94dc9766e19d2c080aba90ef058b276497719225fc6da9dd0"),
            Case("apple", "replace", 11026, "1425de947242cf5688ec6b9c69a671f53e60841d3eb6ede0721cf499185df6aa"),
            Case("android", "add", 11119, "05062542a2a5f21cb6d3437408fc256f8314e3ef8fe3701a42d670aefb132989"),
            Case("android", "replace", 11030, "fb277f54fe48df087ab90b2bea3188778e1bf5fde3572daab6aca366e881d788"),
        )
    }
}
