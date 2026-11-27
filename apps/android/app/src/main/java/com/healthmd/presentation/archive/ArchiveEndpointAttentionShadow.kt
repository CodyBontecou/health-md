package com.healthmd.presentation.archive

import android.content.Context
import android.util.Log
import com.healthmd.BuildConfig
import com.healthmd.testing.TestMode
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible

/** Isolated, best-effort comparison of the native endpoint streak. */
internal class ArchiveEndpointAttentionShadow(private val context: Context, private val scope: CoroutineScope) {
    private var pending: Job? = null

    fun items(inputs: ArchiveAttentionInputs): List<ArchiveAttentionItem> {
        if (!BuildConfig.ARCHIVE_ENDPOINT_ATTENTION_SHADOW || !TestMode.isActive ||
            context.packageName != "com.healthmd.android.e2e" || pending?.isActive == true
        ) return ArchiveAttention.items(inputs)

        val comparisons = mutableListOf<ArchiveEndpointFailureStreak.Comparison>()
        val items = ArchiveAttention.items(inputs) { comparisons.add(it) }
        if (comparisons.isEmpty()) return items
        pending = scope.launch {
            val result = try {
                runInterruptible(Dispatchers.IO) {
                    HealthMdDailyShadowHost.forArchiveEndpointAttentionComparison(context).use { host ->
                        val matches = comparisons.map { it.matchesReply(host.execute(it.request, "")) }
                        if (matches.all { it }) "matched" else "mismatch"
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                "unavailable"
            } catch (_: LinkageError) {
                "unavailable"
            }
            Log.d("ArchiveEndpointAttention", result)
        }
        return items
    }
}
