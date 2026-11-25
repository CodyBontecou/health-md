package com.healthmd.data.scheduler

import android.content.Context
import android.util.Log
import com.healthmd.BuildConfig
import com.healthmd.data.scheduler.ScheduledProfileOccurrenceMath.RefreshObservation
import com.healthmd.testing.TestMode
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** Synthetic-only comparison. The scheduler never awaits or consumes the result. */
internal object ScheduledProfileRefreshShadow {
    private enum class Phase(val label: String) {
        NEXT("refresh-next"), DUE("refresh-due");

        val comparing = AtomicBoolean()
    }

    private val scope by lazy { CoroutineScope(Dispatchers.IO) }

    fun observe(context: Context, entry: ScheduledProfileEntry, nowMillis: Long, observed: RefreshObservation) {
        val phase = when (observed) {
            is RefreshObservation.Next -> Phase.NEXT
            is RefreshObservation.Due -> Phase.DUE
        }
        if (!BuildConfig.COMPOSER_DRAFT_SHADOW || !TestMode.isActive || !entry.isEnabled ||
            !entry.todayRefreshEnabled || !phase.comparing.compareAndSet(false, true)
        ) return
        scope.launch {
            try {
                val projection = ScheduledProfileOccurrenceMath.refreshComparison(entry, nowMillis, observed) ?: return@launch
                val input = JSONArray(listOf(nowMillis, entry.hour * 60 + entry.minute, entry.todayRefreshMinutes,
                    entry.isEnabled, entry.todayRefreshEnabled, JSONObject.NULL, entry.lastRefreshSuccessEpochMillis ?: JSONObject.NULL))
                val request = JSONArray().put("refresh-occurrence").put(input)
                    .put(JSONArray(projection.todaySlots)).put(projection.tomorrowPreferred)
                val expected = JSONArray().put(projection.next ?: JSONObject.NULL).put(projection.due ?: JSONObject.NULL)
                val status = HealthMdDailyShadowHost.forComposerDraftComparison(context).use { host ->
                    val reply = JSONObject(host.execute(request.toString(), ""))
                    when {
                        !reply.getBoolean("ok") -> "rejected"
                        reply.getJSONArray("result").toString() == expected.toString() -> "matched"
                        else -> "mismatch"
                    }
                }
                Log.d("ComposerDraftShadow", "${phase.label}:$status")
            } catch (_: Exception) {
                Log.d("ComposerDraftShadow", "${phase.label}:unavailable")
            } catch (_: LinkageError) {
                Log.d("ComposerDraftShadow", "${phase.label}:unavailable")
            } finally {
                phase.comparing.set(false)
            }
        }
    }
}
