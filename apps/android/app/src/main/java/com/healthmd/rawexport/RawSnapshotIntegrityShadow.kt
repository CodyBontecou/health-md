package com.healthmd.rawexport

import android.content.Context
import android.util.Log
import com.healthmd.BuildConfig
import com.healthmd.testing.TestMode
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** Implemented only by instrumented repositories that supply fixed synthetic data. */
internal interface SyntheticRawIntegrityRepository : RawHealthRepository

internal const val RAW_PREVIEW_INTEGRITY_ROW_LIMIT = 32

internal class RawSnapshotIntegrityFrame {
    private val records = mutableListOf<String>()
    private val hashes = mutableListOf<String>()
    val recordHashes: List<String> get() = hashes
    private val issues = mutableListOf<String>()
    private var remaining = 32_768

    private fun reserve(value: String): Boolean {
        if (value.length <= remaining) {
            remaining -= value.toByteArray(Charsets.UTF_8).size
            if (remaining >= 0) return true
        }
        remaining = -1
        return false
    }

    fun record(record: RawRecord, canonical: String) {
        if (records.size == RAW_PREVIEW_INTEGRITY_ROW_LIMIT) {
            remaining = -1
        } else if (reserve(canonical)) {
            records += canonical
            hashes += record.hash
        }
    }

    fun issue(canonical: String) {
        if (issues.size == RAW_PREVIEW_INTEGRITY_ROW_LIMIT) remaining = -1
        else if (reserve(canonical)) issues += canonical
    }

    fun reserveTail(header: String, manifestJson: String): Boolean = reserve(header) && reserve(manifestJson)

    fun chunk(header: String, manifestJson: String): String? {
        if (remaining < 0) return null
        val frame = JSONArray().put(header).put(JSONArray(records)).put(JSONArray(issues)).put(manifestJson)
        val bytes = frame.toString().toByteArray(Charsets.UTF_8)
        return if (bytes.size <= 65_536) Base64.getEncoder().encodeToString(bytes) else null
    }
}

internal class RawSnapshotIntegrityShadow private constructor(private val context: Context) {
    val frame = RawSnapshotIntegrityFrame()

    fun published(header: String, manifestJson: String, manifest: RawSnapshotManifest) {
        if (!frame.reserveTail(header, manifestJson) || !isEnabled(context) || !comparing.compareAndSet(false, true)) return
        scope.launch {
            val status = try {
                val chunk = frame.chunk(header, manifestJson) ?: return@launch
                if (!isEnabled(context)) return@launch
                val expected = JSONArray().put(manifest.logicalChecksumSha256)
                    .put(manifest.manifestChecksumSha256).put(JSONArray(frame.recordHashes))
                HealthMdDailyShadowHost.forRawSnapshotIntegrityComparison(context).use { host ->
                    val reply = JSONObject(host.execute("[\"android-raw-integrity-v1\"]", chunk))
                    when {
                        !reply.getBoolean("ok") -> "rejected"
                        reply.optJSONArray("result")?.toString() == expected.toString() -> "matched"
                        else -> "mismatch"
                    }
                }
            } catch (_: Exception) {
                "unavailable"
            } catch (_: LinkageError) {
                "unavailable"
            } finally {
                comparing.set(false)
            }
            Log.d("ComposerDraftShadow", "raw-integrity:$status")
        }
    }

    companion object {
        private val comparing = AtomicBoolean()
        private val scope by lazy { CoroutineScope(Dispatchers.IO) }

        private fun isEnabled(context: Context): Boolean = BuildConfig.COMPOSER_DRAFT_SHADOW &&
            context.packageName == "com.healthmd.android.e2e" && TestMode.isActive && !TestMode.healthAuthorized

        fun start(context: Context?, repository: RawHealthRepository): RawSnapshotIntegrityShadow? {
            if (context == null || repository !is SyntheticRawIntegrityRepository || !isEnabled(context)) return null
            return RawSnapshotIntegrityShadow(context.applicationContext)
        }
    }
}
