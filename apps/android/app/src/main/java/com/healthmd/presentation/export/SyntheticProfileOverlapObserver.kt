package com.healthmd.presentation.export

import android.content.Context
import android.util.Log
import com.healthmd.BuildConfig
import com.healthmd.domain.exportengine.ExportProfileOverlapDetector
import com.healthmd.domain.exportengine.ExportProfileOverlapDetector.ProfilePathIdentity
import com.healthmd.testing.TestMode
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import org.json.JSONArray
import org.json.JSONObject

/** A synthetic observation of the real profile detail warning, bounded by the native host. */
internal class SyntheticProfileOverlapObserver(private val context: Context) {
    private var comparison: Job? = null

    fun observe(scope: CoroutineScope, profileId: String, identities: List<ProfilePathIdentity>) {
        if (!BuildConfig.PROFILE_OVERLAP_SHADOW || !TestMode.isActive ||
            comparison?.isActive == true || identities.size > MAXIMUM_ROWS ||
            identities.none { it.profileId == profileId }
        ) return
        comparison = scope.launch {
            val status = try {
                runInterruptible(Dispatchers.IO) { compare(profileId, identities) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                "unavailable"
            } catch (_: LinkageError) {
                "unavailable"
            }
            Log.d("ProfileOverlapShadow", status)
        }
    }

    private fun compare(profileId: String, identities: List<ProfilePathIdentity>): String {
        val rows = ExportProfileOverlapDetector.comparisonRows(profileId, identities)
        val request = JSONArray(rows.map { row ->
            JSONObject()
                .put("profileKey", row.profileKey)
                .put("destinationKey", row.destinationKey ?: JSONObject.NULL)
                .put("formats", JSONArray(row.formats.map { format ->
                    JSONObject()
                        .put("formatKey", format.formatKey)
                        .put("pathKeys", JSONArray(format.pathKeys))
                }))
        }).toString()
        if (request.toByteArray(Charsets.UTF_8).size > MAXIMUM_REQUEST_BYTES) return "rejected"
        // Use the incumbent algorithm to get exact membership even with duplicate display names.
        val labelled = identities.mapIndexed { index, identity -> identity.copy(name = index.toString()) }
        val indices = ExportProfileOverlapDetector.overlappingProfileNames(profileId, labelled)
            .map(String::toInt).sorted()
        return HealthMdDailyShadowHost.forProfileOverlapComparison(context).use { host ->
            val reply = JSONObject(host.execute(request, ""))
            when {
                !reply.getBoolean("ok") -> "rejected"
                reply.getJSONArray("result").toString() == JSONArray(indices).toString() -> "matched"
                else -> "mismatch"
            }
        }
    }

    private companion object {
        const val MAXIMUM_ROWS = 16
        const val MAXIMUM_REQUEST_BYTES = 1024
    }
}
