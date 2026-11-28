package com.healthmd.presentation.schedule.composer

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.widget.FrameLayout
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.healthmd.BuildConfig
import com.healthmd.testing.TestMode
import com.healthmd.typescripthost.HealthMdAutomationSentenceSurface
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal fun syntheticAutomationSentenceEnabled(): Boolean = BuildConfig.AUTOMATION_SENTENCE_SURFACE && TestMode.isActive

internal fun automationSentenceSurfaceFrame(
    template: String,
    values: ComposerValues,
    actionLabels: Map<ComposerToken, String>,
    direction: String,
): String? {
    val summary = actionLabels.isEmpty()
    val projection = values.comparisons?.let { comparisons ->
        if (comparisons.summary != summary) return null
        val range = comparisons.range ?: return null
        val timing = comparisons.timing ?: return null
        if (comparisons.requiresFormattedOutput && comparisons.output == null) return null
        try {
            val schedule = JsonArray(listOf(range.request, range.expected, timing.request, timing.expected).map {
                Json.parseToJsonElement(it) as? JsonArray ?: return null
            })
            val output = comparisons.output?.let { Json.parseToJsonElement(it.request) as? JsonArray ?: return null }
            schedule to output
        } catch (_: SerializationException) {
            return null
        }
    }
    fun labels(items: Map<ComposerToken, String>) = JsonObject(items.mapKeys { it.key.key }.mapValues { JsonPrimitive(it.value) })
    val segments = ComposerSentence.summarySegments(template, values.values, values.emphasis)
    return buildJsonObject {
        put("template", template)
        put("values", labels(values.values))
        put("emphasis", labels(values.emphasis))
        put("actions", labels(actionLabels))
        put("direction", direction)
        put("expected", JsonArray(segments.map { segment ->
            val parts = when (segment) {
                is ComposerSegment.Text -> listOf("text", segment.text)
                is ComposerSegment.Token -> listOf("choice", segment.token.key, segment.value)
            }
            JsonArray(parts.map(::JsonPrimitive))
        }))
        if (projection != null) {
            val (schedule, output) = projection
            put(if (summary) "summarySchedule" else "composerSchedule", schedule)
            if (output != null) put(if (summary) "summaryOutput" else "composerOutput", output)
        }
    }.toString().takeIf { it.encodeToByteArray().size <= 16_384 }
}

@Composable
internal fun SyntheticAutomationSentence(
    template: String,
    values: ComposerValues,
    actionLabels: Map<ComposerToken, String> = emptyMap(),
    onToken: ((ComposerToken) -> Unit)? = null,
    native: @Composable () -> Unit,
) {
    if (!syntheticAutomationSentenceEnabled()) {
        native()
        return
    }
    val direction = if (LocalLayoutDirection.current == LayoutDirection.Rtl) "rtl" else "ltr"
    val frame = remember(template, values, actionLabels, direction) {
        automationSentenceSurfaceFrame(template, values, actionLabels, direction)
    }
    SyntheticAutomationSurface(
        frame, onChoice = { key ->
            ComposerToken.fromKey(key)?.takeIf { it in actionLabels && it in values.values }?.let { onToken?.invoke(it) }
        },
    ) { rendered ->
        if (!rendered) native()
    }
}

@Composable
internal fun SyntheticAutomationSurface(
    frame: String?,
    onChoice: (String) -> Unit,
    native: @Composable (mounted: Boolean) -> Unit,
) {
    val activity = LocalContext.current.sentenceActivity()
    if (!syntheticAutomationSentenceEnabled() || activity == null || frame == null) {
        native(false)
        return
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var rendered by remember(activity) { mutableStateOf(false) }
    val currentAction by rememberUpdatedState(onChoice)
    Column {
        AndroidView(
            modifier = Modifier.fillMaxWidth().then(if (rendered) Modifier else Modifier.height(0.dp)),
            factory = {
                SentenceSurfaceContainer(activity, lifecycle, frame, { rendered = it }) { currentAction(it) }
            },
            onReset = null,
            update = { it.update(frame) },
            onRelease = {
                it.close()
                rendered = false
            },
        )
        native(rendered)
    }
}

private class SentenceSurfaceContainer(
    activity: Activity,
    private val lifecycle: Lifecycle,
    frame: String,
    onRendered: (Boolean) -> Unit,
    onChoice: (String) -> Unit,
) : FrameLayout(activity), DefaultLifecycleObserver {
    private val surface = try {
        HealthMdAutomationSentenceSurface(activity, frame, onRendered, onChoice)
    } catch (_: Exception) {
        null
    } catch (_: LinkageError) {
        null
    }

    init {
        surface?.let {
            addView(it.view, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
            lifecycle.addObserver(this)
        }
    }

    fun update(frame: String) { surface?.update(frame) }
    override fun onResume(owner: LifecycleOwner) { surface?.resume() }
    override fun onPause(owner: LifecycleOwner) { surface?.pause() }

    fun close() {
        lifecycle.removeObserver(this)
        surface?.close()
    }
}

private tailrec fun Context.sentenceActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.sentenceActivity()
    else -> null
}
