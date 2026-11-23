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

/** A synthetic observation of native warnings, bounded by the native host. */
internal class SyntheticProfileOverlapObserver(private val context: Context) {
    private data class Observation(
        val profileId: String,
        val identities: List<ProfilePathIdentity>,
        val draftGeneration: Any?,
    )

    private var comparison: Job? = null
    private val pending = mutableMapOf<Boolean, Observation>()
    private var lastDraft: Observation? = null
    private var activeDraftSession: Any? = null
    private var draftGeneration: Any? = null

    fun endDraft(session: Any) {
        if (session !== activeDraftSession) return
        activeDraftSession = null
        draftGeneration = null
        lastDraft = null
        pending.remove(true)
    }

    fun observe(
        scope: CoroutineScope,
        profileId: String,
        identities: List<ProfilePathIdentity>,
        draftSession: Any? = null,
    ) {
        if (!BuildConfig.PROFILE_OVERLAP_SHADOW || !TestMode.isActive) return
        val isDraft = draftSession != null
        if (isDraft) {
            if (activeDraftSession !== draftSession) {
                activeDraftSession = draftSession
                draftGeneration = Any()
                lastDraft = null
                pending.remove(true)
            }
        }
        if (identities.size > MAXIMUM_ROWS || identities.none { it.profileId == profileId }) {
            if (isDraft) {
                lastDraft = null
                pending.remove(true)
            }
            return
        }
        val observation = Observation(profileId, identities, if (isDraft) draftGeneration else null)
        if (isDraft) {
            if (lastDraft == observation) return
            lastDraft = observation
        }
        pending[isDraft] = observation
        if (comparison?.isActive == true) return
        comparison = scope.launch {
            // Keep the latest draft while Hermes finishes the current observation.
            while (true) {
                val next = pending.remove(true) ?: pending.remove(false) ?: break
                val status = try {
                    runInterruptible(Dispatchers.IO) { compare(next.profileId, next.identities) }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    "unavailable"
                } catch (_: LinkageError) {
                    "unavailable"
                }
                if (next.draftGeneration == null || next.draftGeneration === draftGeneration) {
                    Log.d(if (next.draftGeneration != null) "ProfileOverlapDraftShadow" else "ProfileOverlapShadow", status)
                }
            }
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
