package com.healthmd.presentation.archive

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import com.healthmd.R
import org.json.JSONObject

/**
 * The exported note rendered by the Health.md Visualizations Obsidian plugin itself (iOS
 * `ObsidianPluginNotePreview`).
 *
 * The page, plugin bundle and stylesheet are the shared generated files copied into
 * `assets/obsidianNotePreview/` by the `obsidianNotePreviewAssets` Gradle task, so
 * `visualizations:sync` updates this tab with the iOS one. The web view loads only those
 * local assets: network loads are blocked and links in the note never navigate it.
 */
object ObsidianNotePreview {
    const val PAGE_URL = "file:///android_asset/obsidianNotePreview/obsidian-note-preview.html"

    /** `#rrggbb` for an opaque colour, or null so the page keeps its own background. */
    fun hex(color: Color): String? {
        val argb = color.toArgb()
        if (AndroidColor.alpha(argb) != 255) return null
        return String.format("#%02x%02x%02x", AndroidColor.red(argb), AndroidColor.green(argb), AndroidColor.blue(argb))
    }

    /** The JSON object passed to the page's `renderHealthMdNote`. */
    fun payload(source: String, isDark: Boolean, background: String?, strings: Map<String, String>): String =
        JSONObject()
            .put("source", source)
            .put("theme", if (isDark) "dark" else "light")
            .put("background", background.orEmpty())
            .put("strings", JSONObject(strings))
            .toString()

    fun themeScript(isDark: Boolean, background: String?): String =
        "window.setHealthMdNoteTheme(${JSONObject.quote(if (isDark) "dark" else "light")}, ${JSONObject.quote(background.orEmpty())});"

    fun isPage(url: String?): Boolean = url == PAGE_URL
}

private class NoteState {
    var pageLoaded = false
    var source = ""
    var isDark = false
    var background: String? = null
    var strings: Map<String, String> = emptyMap()
    var renderedSource: String? = null
    var renderedTheme: String? = null
    var webView: WebView? = null

    private val themeKey get() = "$isDark ${background.orEmpty()}"

    fun renderIfNeeded() {
        val view = webView ?: return
        if (!pageLoaded) return
        if (renderedSource != source) {
            renderedSource = source
            renderedTheme = themeKey
            view.evaluateJavascript(
                "window.renderHealthMdNote(${ObsidianNotePreview.payload(source, isDark, background, strings)});",
                null,
            )
        } else if (renderedTheme != themeKey) {
            renderedTheme = themeKey
            view.evaluateJavascript(ObsidianNotePreview.themeScript(isDark, background), null)
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun ObsidianNotePreviewView(
    source: String,
    isDark: Boolean,
    background: Color,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val strings = mapOf(
        "subtitle" to context.getString(R.string.obsidian_preview_subtitle),
        "noData" to context.getString(R.string.obsidian_preview_no_data),
        "unavailable" to context.getString(R.string.obsidian_preview_unavailable),
        "rollupOnly" to context.getString(R.string.obsidian_preview_rollup_only),
        "multiDayOnly" to context.getString(R.string.obsidian_preview_multi_day_only),
        "needsSamples" to context.getString(R.string.obsidian_preview_needs_samples),
    )
    val state = remember { NoteState() }
    state.source = source
    state.isDark = isDark
    state.background = ObsidianNotePreview.hex(background)
    state.strings = strings
    AndroidView(
        modifier = modifier,
        factory = { viewContext ->
            WebView(viewContext).apply {
                setBackgroundColor(AndroidColor.TRANSPARENT)
                settings.apply {
                    javaScriptEnabled = true
                    allowFileAccess = true
                    @Suppress("DEPRECATION")
                    allowFileAccessFromFileURLs = false
                    @Suppress("DEPRECATION")
                    allowUniversalAccessFromFileURLs = false
                    allowContentAccess = false
                    blockNetworkLoads = true
                    javaScriptCanOpenWindowsAutomatically = false
                    setSupportMultipleWindows(false)
                    cacheMode = WebSettings.LOAD_NO_CACHE
                    domStorageEnabled = false
                    setGeolocationEnabled(false)
                    // The note brings its own light/dark colours; never let the system force-darken them twice.
                    if (android.os.Build.VERSION.SDK_INT >= 29) {
                        @Suppress("DEPRECATION")
                        forceDark = WebSettings.FORCE_DARK_OFF
                    }
                }
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String?) {
                        state.pageLoaded = true
                        state.renderedSource = null
                        state.renderIfNeeded()
                    }

                    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                        state.pageLoaded = false
                    }

                    /** Only the bundled page may load; links in the note never navigate the preview. */
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                        !ObsidianNotePreview.isPage(request.url.toString().substringBefore('#'))

                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                        val url = request.url
                        return if (url.scheme == "file" && url.path?.startsWith("/android_asset/obsidianNotePreview/") == true) {
                            null
                        } else {
                            WebResourceResponse("text/plain", "utf-8", null)
                        }
                    }
                }
                state.webView = this
                loadUrl(ObsidianNotePreview.PAGE_URL)
            }
        },
        update = { state.renderIfNeeded() },
        onRelease = { view ->
            state.webView = null
            view.stopLoading()
            view.destroy()
        },
    )
}
