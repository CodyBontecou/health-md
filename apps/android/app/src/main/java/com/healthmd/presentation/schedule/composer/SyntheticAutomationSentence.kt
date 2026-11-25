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
import org.json.JSONArray
import org.json.JSONObject

@Composable
internal fun SyntheticAutomationSentence(
    template: String,
    values: ComposerValues,
    actionLabels: Map<ComposerToken, String> = emptyMap(),
    onToken: ((ComposerToken) -> Unit)? = null,
    native: @Composable () -> Unit,
) {
    if (!BuildConfig.AUTOMATION_SENTENCE_SURFACE || !TestMode.isActive) {
        native()
        return
    }
    val direction = if (LocalLayoutDirection.current == LayoutDirection.Rtl) "rtl" else "ltr"
    val frame = remember(template, values, actionLabels, direction) {
        val segments = ComposerSentence.summarySegments(template, values.values, values.emphasis)
        JSONObject().apply {
            put("template", template)
            put("values", JSONObject(values.values.mapKeys { it.key.key }))
            put("emphasis", JSONObject(values.emphasis.mapKeys { it.key.key }))
            put("actions", JSONObject(actionLabels.mapKeys { it.key.key }))
            put("direction", direction)
            put("expected", JSONArray(segments.map { segment ->
                when (segment) {
                    is ComposerSegment.Text -> JSONArray(listOf("text", segment.text))
                    is ComposerSegment.Token -> JSONArray(listOf("choice", segment.token.key, segment.value))
                }
            }))
        }.toString().takeIf { it.encodeToByteArray().size <= 16_384 }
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
    if (!BuildConfig.AUTOMATION_SENTENCE_SURFACE || !TestMode.isActive || activity == null || frame == null) {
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
