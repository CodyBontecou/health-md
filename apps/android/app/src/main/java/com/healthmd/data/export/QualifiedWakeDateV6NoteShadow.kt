package com.healthmd.data.export

import com.healthmd.BuildConfig
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.NativeTypeScriptDailyShadowPlanner
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.exportengine.isFatalExportEngineFailure
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Post-publication comparison with no destination handle in the candidate request. */
internal object QualifiedWakeDateV6NoteShadow {
    enum class Outcome { MATCHED, MISMATCHED, UNAVAILABLE }

    private class Consent(
        val folderUri: String?,
        val factory: TypeScriptDailyShadowHostFactory,
        val evidence: (Outcome) -> Unit,
    ) : AbstractCoroutineContextElement(Key) {
        val claimed = AtomicBoolean()
        companion object Key : CoroutineContext.Key<Consent>
    }

    suspend fun <T> withSyntheticComparison(
        folderUri: String,
        factory: TypeScriptDailyShadowHostFactory,
        evidence: (Outcome) -> Unit,
        block: suspend () -> T,
    ): T {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return block()
        val admitted = folderUri.takeIf { it.isNotBlank() && currentCoroutineContext()[Consent] == null }
        return withContext(Consent(admitted, factory, evidence)) { block() }
    }

    suspend fun comparePublished(folderUri: String, prepared: PreparedWakeDateDailyNote, existing: ByteArray, published: String) {
        val context = currentCoroutineContext()
        val consent = context[Consent] ?: return
        // Only this retained synthetic preimage and prepared native patch can leave the write path.
        if (!context.isActive || !context.allowsInteractiveRouteConsent() || consent.folderUri != folderUri ||
            prepared.pin.profile != AndroidExportProfile.android_sleep_v6 ||
            prepared.relativePath != "Daily/2026-03-08.md" || prepared.ownerDate.toString() != "2026-03-08" ||
            prepared.captureContext.zoneId.id != "America/New_York" || existing.size != 172 || prepared.patch.length != 1577 ||
            sha256Hex(existing) != "5a75b5ce3d06a60ac7029d0e14640a3ad17ffcc9e291d9573d0f0e699ce8dafc" ||
            sha256Hex(prepared.patch.encodeToByteArray()) != "aa3a0a76028b34b145bf3656ffec6fb2458196ebf32a5aeb814c4c438664ec08" ||
            !consent.claimed.compareAndSet(false, true)
        ) return

        val request = buildJsonObject {
            put("existing", existing.decodeToString(throwOnInvalidSequence = true))
            put("patch", prepared.patch)
            put("ownerDate", prepared.ownerDate.toString())
            put("calendarTimezone", prepared.captureContext.zoneId.id)
        }.toString().encodeToByteArray()
        val outcome = try {
            withTimeoutOrNull(5_000) {
                runInterruptible(Dispatchers.Default) {
                    compare(consent.factory, request, published.encodeToByteArray())
                }
            } ?: Outcome.UNAVAILABLE
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            Outcome.UNAVAILABLE
        }
        if (context.isActive) {
            try { consent.evidence(outcome) }
            catch (error: Throwable) { if (error.isFatalExportEngineFailure()) throw error }
        }
    }

    private fun compare(factory: TypeScriptDailyShadowHostFactory, request: ByteArray, published: ByteArray): Outcome {
        factory.create().use { client ->
            val transport = NativeTypeScriptDailyShadowPlanner.Transport(client)
            var completed = false
            try {
                val descriptor = transport.call("renderWakeDateV6ExistingNote", chunk = Base64.getEncoder().encodeToString(request))
                    as? JsonObject ?: return Outcome.UNAVAILABLE
                if (descriptor.keys != setOf("byteCountDecimal", "sha256")) return Outcome.UNAVAILABLE
                val count = descriptor["byteCountDecimal"] as? JsonPrimitive ?: return Outcome.UNAVAILABLE
                val digest = descriptor["sha256"] as? JsonPrimitive ?: return Outcome.UNAVAILABLE
                if (!count.isString || !digest.isString || !Regex("[1-9][0-9]{0,4}").matches(count.content) ||
                    !Regex("[0-9a-f]{64}").matches(digest.content) || transport.call("disposeSession") !== JsonNull
                ) return Outcome.UNAVAILABLE
                completed = true
                return if (count.content == published.size.toString() && digest.content == sha256Hex(published)) Outcome.MATCHED
                    else Outcome.MISMATCHED
            } finally {
                if (!completed) client.cancel()
            }
        }
    }
}
