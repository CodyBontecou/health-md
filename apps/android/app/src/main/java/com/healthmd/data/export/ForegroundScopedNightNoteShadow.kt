package com.healthmd.data.export

import android.content.Context
import com.healthmd.domain.exportengine.NativeTypeScriptScopedNightPatchPlanner
import com.healthmd.domain.exportengine.QualifiedForegroundTypeScriptShadow
import com.healthmd.domain.exportengine.isFatalExportEngineFailure
import com.healthmd.domain.exportengine.nativeTypeScriptDailyShadowHostFactory
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import timber.log.Timber

internal enum class ScopedNightNoteComparison { MATCHED, DIFFERENT, UNAVAILABLE }

/** Optional note patch comparison. The candidate receives only the prepared native input. */
class ForegroundScopedNightNoteShadow internal constructor(
    private val prepare: suspend (ScopedNightPatchInput) -> ByteArray,
    private val evidence: (ScopedNightNoteComparison) -> Unit = {},
) {
    internal suspend fun compare(input: ScopedNightPatchInput, nativePatch: String) {
        val context = currentCoroutineContext()
        context.ensureActive()
        val comparison = try {
            if (prepare(input).contentEquals(nativePatch.encodeToByteArray())) ScopedNightNoteComparison.MATCHED
            else ScopedNightNoteComparison.DIFFERENT
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            context.ensureActive()
            ScopedNightNoteComparison.UNAVAILABLE
        }
        context.ensureActive()
        try {
            evidence(comparison)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
        }
        context.ensureActive()
    }

    internal companion object {
        fun production(context: Context): ForegroundScopedNightNoteShadow? {
            if (!QualifiedForegroundTypeScriptShadow.isQualifiedBuild()) return null
            val candidate = NativeTypeScriptScopedNightPatchPlanner(nativeTypeScriptDailyShadowHostFactory(context))
            return ForegroundScopedNightNoteShadow(candidate::prepare) {
                Timber.d("Foreground scoped note comparison: %s", it.name)
            }
        }
    }
}
