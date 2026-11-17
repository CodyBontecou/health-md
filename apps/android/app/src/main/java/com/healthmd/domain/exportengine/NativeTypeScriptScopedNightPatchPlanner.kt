package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistryProfile
import com.healthmd.data.export.ScopedNightPatchInput
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.*

/** Explicit candidate only: native owns capture/policy/destination; this returns an owned patch. */
internal class NativeTypeScriptScopedNightPatchPlanner(
    private val hostFactory: TypeScriptDailyShadowHostFactory,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default,
) {
    internal suspend fun prepare(input: ScopedNightPatchInput): ByteArray = runInterruptible(dispatcher) {
        if (input.profile != CoreMetricRegistryProfile.ANDROID_FROZEN_V4 || input.calendarTimezone != "UTC") {
            fail(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
        }
        val bytes = encodeInput(input)
        var client: TypeScriptDailyShadowHostClient? = null
        var completed = false
        try {
            client = hostFactory.create()
            val transport = NativeTypeScriptDailyShadowPlanner.Transport(client)
            val opened = transport.call("open", "operation" to JsonPrimitive("android_frozen_v4_scoped_night_note_shadow")).objectWith("interfaceVersion")
            if (opened.getValue("interfaceVersion") != JsonPrimitive(1)) invalid()
            if (transport.upload("scoped_note_input", 0, bytes) !== JsonNull) invalid()
            val descriptor = transport.call("notePatchDescriptor").objectWith("byteCountDecimal", "sha256")
            val count = decimal(descriptor.text("byteCountDecimal"), PATCH_BYTES)
            if (count == 0) invalid()
            val digest = descriptor.text("sha256")
            if (!Regex("[a-f0-9]{64}").matches(digest)) invalid()
            val patch = ByteArray(count)
            var offset = 0
            while (offset < count) {
                val maximum = minOf(CHUNK_BYTES, count - offset)
                val chunk = transport.call("readNotePatch", "offsetDecimal" to JsonPrimitive(offset.toString()),
                    "maximumBytes" to JsonPrimitive(maximum)).objectWith("offsetDecimal", "chunkBase64")
                if (chunk.text("offsetDecimal") != offset.toString()) invalid()
                val encoded = chunk.text("chunkBase64")
                // Exact length bounds allocation; JDK decoder plus re-encoding enforces canonical padding/bits.
                if (encoded.length != (maximum + 2) / 3 * 4) invalid()
                val decoded = try { Base64.getDecoder().decode(encoded) } catch (_: IllegalArgumentException) { invalid() }
                if (decoded.size != maximum || Base64.getEncoder().encodeToString(decoded) != encoded) invalid()
                decoded.copyInto(patch, offset)
                offset += maximum
            }
            if (sha256Hex(patch) != digest) invalid()
            strictText(patch)
            if (transport.call("disposeSession") !== JsonNull) invalid()
            completed = true
            patch
        } catch (error: Exception) {
            preserveInterruption(error)
            if (error is TypeScriptDailyShadowException) throw error
            fail(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
        } finally {
            client?.let { owned ->
                if (!completed) try { owned.cancel() } catch (_: Exception) { /* retain fixed primary failure */ }
                try { owned.close() } catch (_: Exception) { /* no provider diagnostics or payload */ }
            }
        }
    }

    private fun encodeInput(input: ScopedNightPatchInput): ByteArray {
        // A cheap lower bound prevents unbounded JSON tree/string construction. The exact serialized
        // UTF8 limit is checked below before any host/session exists. Original strings stay verbatim.
        var minimum = 0L
        fun admitText(text: String) {
            if (text.length > INPUT_BYTES) fail(TypeScriptDailyShadowFailureReason.INPUT_TOO_LARGE)
            minimum += strictBytes(text).size.toLong() + 2
            if (minimum > INPUT_BYTES) fail(TypeScriptDailyShadowFailureReason.INPUT_TOO_LARGE)
        }
        admitText(input.recordJson); admitText(input.bases); admitText(input.markdown)
        for (name in input.selectedProperties) { admitText(name); minimum++ }
        val request = buildJsonObject {
            put("profile", "android_frozen_v4"); put("calendar_timezone", input.calendarTimezone)
            put("record_json", input.recordJson); put("bases", input.bases); put("markdown", input.markdown)
            put("selected_properties", JsonArray(input.selectedProperties.map(::JsonPrimitive)))
            put("inject_sections", input.injectSections)
        }
        return strictBytes(request.toString()).also {
            if (it.size > INPUT_BYTES) fail(TypeScriptDailyShadowFailureReason.INPUT_TOO_LARGE)
        }
    }

    private fun strictBytes(value: String): ByteArray = try {
        val buffer = StandardCharsets.UTF_8.newEncoder().onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT).encode(CharBuffer.wrap(value))
        ByteArray(buffer.remaining()).also { buffer.get(it) }
    } catch (_: Exception) { invalid() }
    private fun strictText(value: ByteArray) {
        try { StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(value)) }
        catch (_: Exception) { invalid() }
    }
    private fun JsonElement.objectWith(vararg keys: String): JsonObject {
        val value = this as? JsonObject ?: invalid()
        if (value.keys != keys.toSet()) invalid()
        return value
    }
    private fun JsonObject.text(key: String): String {
        val value = get(key) as? JsonPrimitive ?: invalid()
        if (!value.isString) invalid()
        return value.content
    }
    private fun decimal(text: String, maximum: Int): Int {
        if (!Regex("0|[1-9][0-9]{0,19}").matches(text)) invalid()
        val value = text.toULongOrNull() ?: invalid()
        if (value > maximum.toULong()) invalid()
        return value.toInt()
    }
    private fun preserveInterruption(error: Exception) {
        if (error is CancellationException || error is InterruptedException) throw error
        if (Thread.currentThread().isInterrupted) throw InterruptedException("shadow operation interrupted")
    }
    private fun invalid(): Nothing = fail(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE)
    private fun fail(reason: TypeScriptDailyShadowFailureReason): Nothing = throw TypeScriptDailyShadowException(reason)
    companion object {
        private const val INPUT_BYTES = 262144
        private const val PATCH_BYTES = 8388608
        private const val CHUNK_BYTES = 65536
    }
}
