package com.healthmd.presentation.archive

import android.annotation.SuppressLint
import android.graphics.Color as AndroidColor
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.healthmd.R
import java.io.ByteArrayInputStream
import java.util.Locale
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The page that draws an exported note the way the Health.md Visualizations Obsidian plugin
 * renders it (iOS `ObsidianPluginNotePreview`). The page, the generated plugin bundle and
 * the plugin stylesheet are the iOS resources, packaged as assets by the
 * `obsidianNotePreviewAssets` Gradle task, so `visualizations:sync` updates both apps.
 */
object ObsidianNotePage {
    const val ASSET_DIRECTORY = "obsidian-note-preview"
    const val PAGE_URL = "file:///android_asset/$ASSET_DIRECTORY/obsidian-note-preview.html"
    private const val ASSET_PREFIX = "file:///android_asset/$ASSET_DIRECTORY/"

    /** The Obsidian tab is offered for Markdown day files (Markdown and Bases exports) read in full. */
    fun supports(file: ArchiveDayFile): Boolean =
        !file.isTruncated && (
            file.name.lowercase(Locale.ROOT).endsWith(".md") ||
                file.mimeType == "text/markdown" || file.mimeType == "text/x-markdown"
            )

    /** Only the bundled page and its own files load; the note's links and the network never do. */
    fun isAllowed(url: String?): Boolean {
        if (url == null || !url.startsWith(ASSET_PREFIX)) return false
        val path = url.removePrefix(ASSET_PREFIX).substringBefore('?').substringBefore('#')
        return path.isNotEmpty() && '/' !in path && '\\' !in path && !path.contains("..") && '%' !in path
    }

    /** `#rrggbb` for an opaque colour; null for a translucent one. */
    fun hex(color: Color): String? {
        val argb = color.toArgb()
        if ((argb ushr 24) != 0xFF) return null
        return String.format(Locale.ROOT, "#%06x", argb and 0xFFFFFF)
    }

    /** The page's text, in the app's language. */
    data class Strings(val subtitle: String, val noData: String, val unavailable: String, val rollupOnly: String)

    /** Script that draws [source] and posts the note's height back to the host. */
    fun renderScript(source: String, isDark: Boolean, background: String?, strings: Strings): String {
        val payload = buildJsonObject {
            put("source", source)
            put("theme", theme(isDark))
            put("background", background.orEmpty())
            put(
                "strings",
                buildJsonObject {
                    put("subtitle", strings.subtitle)
                    put("noData", strings.noData)
                    put("unavailable", strings.unavailable)
                    put("rollupOnly", strings.rollupOnly)
                },
            )
        }
        return "window.renderHealthMdNote($payload);$REPORT_HEIGHT"
    }

    /** Script that switches light/dark and the background without re-parsing the note. */
    fun themeScript(isDark: Boolean, background: String?): String =
        "window.setHealthMdNoteTheme(${JsonPrimitive(theme(isDark))}, ${JsonPrimitive(background.orEmpty())});$REPORT_HEIGHT"

    private fun theme(isDark: Boolean) = if (isDark) "dark" else "light"

    internal const val HOST_NAME = "HealthMdHost"

    /**
     * The web view sits inside the day page's scroll, sized to the note, so the note reports
     * its height (in CSS pixels, which are dp) whenever it changes.
     */
    internal val OBSERVE_HEIGHT = """
        (function () {
          var note = document.getElementById("note");
          if (!note || window.__hmHeightObserver) return;
          var post = function () { $HOST_NAME.setHeight(Math.ceil(note.getBoundingClientRect().height)); };
          window.__hmHeightObserver = new ResizeObserver(post);
          window.__hmHeightObserver.observe(note);
          post();
        })();
    """.trimIndent()

    private const val REPORT_HEIGHT =
        "(function(){var n=document.getElementById('note');if(n)$HOST_NAME.setHeight(Math.ceil(n.getBoundingClientRect().height));})();"
}

/**
 * The note rendered by the plugin's own parser, renderers and styles in an offline web view:
 * no network, no storage, no navigation away from the bundled page. Its `health-viz` blocks
 * render as written; a note without them shows the plugin's single-day default views.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun ObsidianNotePreview(source: String, isDark: Boolean, background: Color, modifier: Modifier = Modifier) {
    val strings = ObsidianNotePage.Strings(
        subtitle = stringResource(R.string.day_page_obsidian_subtitle),
        noData = stringResource(R.string.day_page_obsidian_no_data),
        unavailable = stringResource(R.string.day_page_obsidian_unavailable),
        rollupOnly = stringResource(R.string.day_page_obsidian_rollup_only),
    )
    val backgroundHex = ObsidianNotePage.hex(background)
    var heightDp by remember { mutableIntStateOf(0) }
    val host = remember { NotePreviewHost { heightDp = it } }
    AndroidView(
        modifier = modifier.fillMaxWidth().height(maxOf(heightDp, 1).dp),
        factory = { context ->
            WebView(context).apply {
                setBackgroundColor(AndroidColor.TRANSPARENT)
                isVerticalScrollBarEnabled = false
                isHorizontalScrollBarEnabled = false
                overScrollMode = WebView.OVER_SCROLL_NEVER
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = false
                    allowFileAccess = false
                    allowContentAccess = false
                    blockNetworkLoads = true
                    javaScriptCanOpenWindowsAutomatically = false
                    setSupportMultipleWindows(false)
                    setGeolocationEnabled(false)
                }
                addJavascriptInterface(host, ObsidianNotePage.HOST_NAME)
                webViewClient = host.client
                host.webView = this
                host.update(source, isDark, backgroundHex, strings)
                loadUrl(ObsidianNotePage.PAGE_URL)
            }
        },
        update = { host.update(source, isDark, backgroundHex, strings) },
        onRelease = { webView ->
            host.webView = null
            webView.stopLoading()
            webView.removeJavascriptInterface(ObsidianNotePage.HOST_NAME)
            webView.destroy()
        },
    )
}

/** Draws the note once the page has loaded, and redraws only what changed (iOS `Coordinator`). */
private class NotePreviewHost(private val onHeight: (Int) -> Unit) {
    var webView: WebView? = null
    private val main = Handler(Looper.getMainLooper())
    private var source = ""
    private var isDark = false
    private var background: String? = null
    private var strings: ObsidianNotePage.Strings? = null
    private var renderedSource: String? = null
    private var renderedTheme: String? = null
    private var pageLoaded = false

    fun update(source: String, isDark: Boolean, background: String?, strings: ObsidianNotePage.Strings) {
        this.source = source
        this.isDark = isDark
        this.background = background
        this.strings = strings
        renderIfNeeded()
    }

    private val themeKey get() = "${if (isDark) "dark" else "light"} ${background.orEmpty()}"

    private fun renderIfNeeded() {
        val view = webView ?: return
        val text = strings ?: return
        if (!pageLoaded) return
        if (renderedSource != source) {
            renderedSource = source
            renderedTheme = themeKey
            view.evaluateJavascript(ObsidianNotePage.renderScript(source, isDark, background, text), null)
        } else if (renderedTheme != themeKey) {
            renderedTheme = themeKey
            view.evaluateJavascript(ObsidianNotePage.themeScript(isDark, background), null)
        }
    }

    /** Called from the page on the web view's JavaScript thread. */
    @JavascriptInterface
    fun setHeight(cssPixels: Int) {
        if (cssPixels < 0) return
        main.post { if (webView != null) onHeight(cssPixels) }
    }

    val client = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
            !(request.isForMainFrame && request.url.toString() == ObsidianNotePage.PAGE_URL)

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            if (ObsidianNotePage.isAllowed(request.url.toString())) {
                null
            } else {
                WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }

        override fun onPageFinished(view: WebView, url: String?) {
            if (url != ObsidianNotePage.PAGE_URL) return
            pageLoaded = true
            renderedSource = null
            view.evaluateJavascript(ObsidianNotePage.OBSERVE_HEIGHT, null)
            renderIfNeeded()
        }
    }
}
