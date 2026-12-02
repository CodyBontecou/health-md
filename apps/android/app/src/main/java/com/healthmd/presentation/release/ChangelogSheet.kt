package com.healthmd.presentation.release

import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.SurfaceTexture
import android.graphics.drawable.AnimatedImageDrawable
import android.media.MediaPlayer
import android.provider.Settings
import android.view.Surface
import android.view.TextureView
import android.widget.ImageView
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.content.edit
import com.healthmd.BuildConfig
import com.healthmd.R
import com.healthmd.presentation.common.AppSwitch
import com.healthmd.presentation.theme.GeistColors
import com.healthmd.presentation.theme.GeistLightColors
import com.healthmd.presentation.theme.GeistMono
import com.healthmd.presentation.theme.GeistRadii
import com.healthmd.presentation.theme.GeistSizes
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.HealthMdTheme
import com.healthmd.presentation.theme.LocalGeistColors
import com.healthmd.testing.TestMode
import java.io.File
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The reader's Media switch, persisted per install. Unset until they flip it. */
object ChangelogMediaPreference {
    private const val PREFS = "changelog"
    const val KEY = "changelog.showsMedia"

    fun get(context: Context): Boolean? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return if (prefs.contains(KEY)) prefs.getBoolean(KEY, false) else null
    }

    fun set(context: Context, value: Boolean) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit { putBoolean(KEY, value) }

    fun clear(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit { remove(KEY) }
}

enum class ChangelogSheetMode { WHATS_NEW, FULL }

/**
 * The plain-text What's new / changelog sheet driven by the bundled `CHANGELOG.md`; Android twin
 * of Apple's `ChangelogSheet`. [ChangelogSheetMode.WHATS_NEW] lists the versions released since
 * the reader last looked, [ChangelogSheetMode.FULL] lists every version.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalComposeUiApi::class)
@Composable
fun ChangelogSheet(
    mode: ChangelogSheetMode,
    whatsNewReleases: List<ChangelogRelease>,
    allReleases: List<ChangelogRelease>,
    onDismiss: () -> Unit,
) {
    val forced = TestMode.scenario?.changelogColorScheme
    HealthMdTheme(darkTheme = forced?.let { it == "dark" } ?: isSystemInDarkTheme()) {
        val colors = LocalGeistColors.current
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val scope = rememberCoroutineScope()
        val close: () -> Unit = { scope.launch { sheetState.hide() }.invokeOnCompletion { onDismiss() } }
        ModalBottomSheet(
            onDismissRequest = onDismiss,
            sheetState = sheetState,
            containerColor = colors.background100,
            contentColor = colors.primary,
        ) {
            SheetSystemBarIcons(isDark = colors.isDark)
            ChangelogContent(
                initialMode = mode,
                whatsNewReleases = whatsNewReleases,
                allReleases = allReleases,
                onContinue = close,
                // Test tags as resource-ids only in debuggable (debug / e2e QA) builds.
                modifier = if (BuildConfig.DEBUG) Modifier.semantics { testTagsAsResourceId = true } else Modifier,
            )
        }
    }
}

/**
 * The full-height sheet covers the status bar with its own surface, so the sheet window's bar
 * icons follow the sheet's theme, including the UI-test forced light/dark scheme
 * (UITEST_COLOR_SCHEME) that can differ from the system setting.
 */
@Composable
private fun SheetSystemBarIcons(isDark: Boolean) {
    val view = LocalView.current
    DisposableEffect(view, isDark) {
        var parent = view.parent
        while (parent != null && parent !is DialogWindowProvider) parent = parent.parent
        (parent as? DialogWindowProvider)?.window?.let { window ->
            WindowCompat.getInsetsController(window, window.decorView).apply {
                isAppearanceLightStatusBars = !isDark
                isAppearanceLightNavigationBars = !isDark
            }
        }
        onDispose {}
    }
}

@Composable
private fun ChangelogContent(
    initialMode: ChangelogSheetMode,
    whatsNewReleases: List<ChangelogRelease>,
    allReleases: List<ChangelogRelease>,
    onContinue: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val colors = LocalGeistColors.current
    var mode by remember { mutableStateOf(initialMode) }
    // The full history opens with only the newest version expanded.
    var closedVersions by remember {
        mutableStateOf(if (initialMode == ChangelogSheetMode.FULL) closedByDefault(allReleases) else emptySet())
    }
    // Per-item media choices; cleared whenever the reader flips the Media switch.
    val mediaOverrides = remember { mutableStateMapOf<String, Boolean>() }
    var mediaPreference by remember { mutableStateOf(ChangelogMediaPreference.get(context)) }
    val releases = if (mode == ChangelogSheetMode.WHATS_NEW) whatsNewReleases else allReleases
    val hasMedia = releases.any { it.hasMedia }
    val mediaSwitchOn = mediaPreference ?: releases.any { release ->
        release.sections.any { section -> section.entries.any { entry -> entry.media?.collapsed == false } }
    }

    // Full height, like the iOS large sheet: collapsing a version must not resize the sheet.
    Column(modifier.fillMaxSize().navigationBarsPadding()) {
        // Header
        Row(
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space3),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = GeistSpacing.space6)
                .padding(top = GeistSpacing.space2, bottom = GeistSpacing.space4),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GeistSpacing.space1)) {
                Text(
                    text = if (mode == ChangelogSheetMode.WHATS_NEW) {
                        stringResource(R.string.changelog_app_updated, APP_NAME)
                    } else {
                        APP_NAME
                    },
                    style = GeistType.label13Mono,
                    color = colors.secondary,
                    modifier = Modifier.testTag("whatsNew.subtitle"),
                )
                Text(
                    text = stringResource(
                        if (mode == ChangelogSheetMode.WHATS_NEW) R.string.whats_new_title else R.string.changelog_title,
                    ),
                    style = GeistType.heading24.copy(fontFamily = GeistMono, fontWeight = FontWeight.Bold),
                    color = colors.primary,
                    modifier = Modifier.semantics { heading() }.testTag("whatsNew.title"),
                )
            }
            if (hasMedia) {
                val label = stringResource(R.string.changelog_media)
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space2),
                    modifier = Modifier
                        .testTag("whatsNew.mediaSwitch")
                        .toggleable(value = mediaSwitchOn, role = Role.Switch) { value ->
                            ChangelogMediaPreference.set(context, value)
                            mediaPreference = value
                            mediaOverrides.clear()
                        }
                        .semantics(mergeDescendants = true) { contentDescription = label }
                        .heightIn(min = GeistSizes.minimumTouchTarget),
                ) {
                    Text(label, style = GeistType.label13Mono, color = colors.secondary)
                    AppSwitch(checked = mediaSwitchOn, onCheckedChange = null)
                }
            }
        }
        HorizontalDivider(thickness = 1.dp, color = colors.gray.c300)

        // Versions
        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .testTag("whatsNew.list")
                .padding(horizontal = GeistSpacing.space6)
                .padding(top = GeistSpacing.space2, bottom = GeistSpacing.space6),
        ) {
            releases.forEach { release ->
                val isOpen = release.version !in closedVersions
                VersionSection(
                    release = release,
                    isOpen = isOpen,
                    onToggle = {
                        closedVersions = if (isOpen) closedVersions + release.version else closedVersions - release.version
                    },
                    mediaOpen = { key, media -> mediaOverrides[key] ?: mediaPreference ?: !media.collapsed },
                    onToggleMedia = { key, open -> mediaOverrides[key] = !open },
                    colors = colors,
                )
            }
        }

        // Footer
        HorizontalDivider(thickness = 1.dp, color = colors.gray.c300)
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = GeistSpacing.space6)
                .padding(top = GeistSpacing.space3, bottom = GeistSpacing.space2),
        ) {
            Button(
                onClick = onContinue,
                shape = RoundedCornerShape(GeistRadii.medium),
                colors = ButtonDefaults.buttonColors(
                    containerColor = colors.brandPrimary,
                    contentColor = colors.brandOnPrimary,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = GeistSizes.controlLarge + GeistSpacing.space1)
                    .testTag("whatsNew.continue"),
            ) {
                Text(
                    stringResource(
                        if (mode == ChangelogSheetMode.WHATS_NEW) R.string.whats_new_continue else R.string.changelog_done,
                    ),
                    style = GeistType.button16,
                )
            }
            if (mode == ChangelogSheetMode.WHATS_NEW) {
                TextButton(
                    onClick = {
                        closedVersions = closedByDefault(allReleases)
                        mode = ChangelogSheetMode.FULL
                    },
                    modifier = Modifier.heightIn(min = GeistSizes.minimumTouchTarget).testTag("whatsNew.fullChangelog"),
                ) {
                    Text(stringResource(R.string.changelog_full), style = GeistType.label14, color = colors.accent)
                }
            }
        }
    }
}

private const val APP_NAME = "Health.md"

private fun closedByDefault(releases: List<ChangelogRelease>): Set<String> =
    releases.drop(1).map { it.version }.toSet()

internal fun formattedChangelogDate(date: LocalDate?): String? =
    date?.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))

@Composable
private fun VersionSection(
    release: ChangelogRelease,
    isOpen: Boolean,
    onToggle: () -> Unit,
    mediaOpen: (String, ChangelogMedia) -> Boolean,
    onToggleMedia: (String, Boolean) -> Unit,
    colors: GeistColors,
) {
    val date = formattedChangelogDate(release.date)
    val state = stringResource(if (isOpen) R.string.a11y_metrics_expanded else R.string.a11y_metrics_collapsed)
    Column(
        verticalArrangement = Arrangement.spacedBy(GeistSpacing.space3),
        modifier = Modifier.padding(top = GeistSpacing.space4, bottom = GeistSpacing.space3),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space3),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = GeistSizes.minimumTouchTarget)
                .testTag("whatsNew.version.${release.version}")
                .clickable(role = Role.Button, onClick = onToggle)
                .clearAndSetSemantics {
                    contentDescription = listOfNotNull(release.version, date).joinToString(", ")
                    stateDescription = state
                    heading()
                },
        ) {
            Text(
                release.version,
                style = GeistType.heading16.copy(fontFamily = GeistMono, letterSpacing = GeistType.label14Mono.letterSpacing),
                color = colors.primary,
            )
            if (date != null) Text(date, style = GeistType.label13Mono, color = colors.secondary)
            Spacer(Modifier.weight(1f))
            Text(if (isOpen) "[-]" else "[+]", style = GeistType.label13Mono, color = colors.secondary)
        }
        if (isOpen) {
            release.sections.forEachIndexed { sectionIndex, section ->
                Column(verticalArrangement = Arrangement.spacedBy(GeistSpacing.space2)) {
                    sectionLabel(section)?.let { label ->
                        Text(
                            label.uppercase(),
                            style = GeistType.label12Mono.copy(
                                fontWeight = FontWeight.Bold,
                                letterSpacing = GeistType.button12.letterSpacing,
                            ),
                            color = when (section.kind) {
                                ChangelogSection.Kind.ADDED -> colors.accent
                                ChangelogSection.Kind.FIXED -> colors.warning
                                else -> colors.secondary
                            },
                            modifier = Modifier
                                .semantics { heading(); contentDescription = label }
                                .testTag("whatsNew.section.${release.version}.$sectionIndex"),
                        )
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(GeistSpacing.space3)) {
                        section.entries.forEachIndexed { entryIndex, entry ->
                            val key = "${release.version}.$sectionIndex.$entryIndex"
                            EntryRow(entry, key, mediaOpen, onToggleMedia, colors)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun sectionLabel(section: ChangelogSection): String? = when (section.kind) {
    ChangelogSection.Kind.ADDED -> stringResource(R.string.changelog_added)
    ChangelogSection.Kind.CHANGED -> stringResource(R.string.changelog_changed)
    ChangelogSection.Kind.FIXED -> stringResource(R.string.changelog_fixed)
    ChangelogSection.Kind.REMOVED -> stringResource(R.string.changelog_removed)
    ChangelogSection.Kind.SECURITY -> stringResource(R.string.changelog_security)
    ChangelogSection.Kind.OTHER -> section.title.ifEmpty { null }
}

@Composable
private fun EntryRow(
    entry: ChangelogEntry,
    key: String,
    mediaOpen: (String, ChangelogMedia) -> Boolean,
    onToggleMedia: (String, Boolean) -> Unit,
    colors: GeistColors,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space3)) {
        Text(
            "-",
            style = GeistType.copy16.copy(fontFamily = GeistMono, letterSpacing = GeistType.copy14Mono.letterSpacing),
            color = colors.secondary,
            modifier = Modifier.clearAndSetSemantics {},
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GeistSpacing.space1)) {
            Text(
                entry.text,
                style = GeistType.copy16,
                color = colors.primary,
                modifier = Modifier.fillMaxWidth().testTag("whatsNew.entry.$key"),
            )
            entry.media?.let { media ->
                val isOpen = mediaOpen(key, media)
                MediaToggle(media, isOpen, key, onToggle = { onToggleMedia(key, isOpen) }, colors = colors)
                if (isOpen) {
                    ChangelogMediaBox(media, colors, tag = "whatsNew.media.$key")
                }
            }
        }
    }
}

@Composable
private fun MediaToggle(media: ChangelogMedia, isOpen: Boolean, key: String, onToggle: () -> Unit, colors: GeistColors) {
    val title = when (media.kind) {
        ChangelogMedia.Kind.VIDEO -> if (isOpen) {
            stringResource(R.string.changelog_hide_video)
        } else {
            stringResource(R.string.changelog_show_video) + (media.duration?.let { " · $it" } ?: "")
        }
        ChangelogMedia.Kind.GIF -> stringResource(if (isOpen) R.string.changelog_hide_gif else R.string.changelog_show_gif)
        ChangelogMedia.Kind.IMAGE -> stringResource(if (isOpen) R.string.changelog_hide_image else R.string.changelog_show_image)
    }
    val state = stringResource(if (isOpen) R.string.a11y_metrics_expanded else R.string.a11y_metrics_collapsed)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space1 + GeistSpacing.listGroupGap),
        modifier = Modifier
            .heightIn(min = GeistSizes.minimumTouchTarget)
            .testTag("whatsNew.mediaToggle.$key")
            .clickable(role = Role.Button, onClick = onToggle)
            .clearAndSetSemantics {
                contentDescription = title
                stateDescription = state
            },
    ) {
        Text(">", style = GeistType.label13Mono, color = colors.accent, modifier = Modifier.rotate(if (isOpen) 90f else 0f))
        Text(title, style = GeistType.label13Mono.copy(fontWeight = FontWeight.Medium), color = colors.accent)
    }
}

// Media

private fun reduceMotion(context: Context): Boolean =
    Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

@Composable
private fun ChangelogMediaBox(media: ChangelogMedia, colors: GeistColors, tag: String) {
    val context = LocalContext.current
    val assetPath = ChangelogLoader.mediaAssetPath(media)
    var loadedAspect by remember(assetPath) { mutableStateOf<Float?>(null) }
    val aspect = media.aspectRatio?.toFloat() ?: loadedAspect ?: (16f / 9f)
    val badge = when (media.kind) {
        ChangelogMedia.Kind.VIDEO -> listOfNotNull(stringResource(R.string.changelog_badge_video), media.duration).joinToString(" ")
        ChangelogMedia.Kind.GIF -> "GIF"
        ChangelogMedia.Kind.IMAGE -> stringResource(R.string.changelog_badge_image)
    }
    val isGifFile = assetPath.endsWith(".gif", ignoreCase = true)
    Box(
        modifier = Modifier
            .padding(top = GeistSpacing.space1, bottom = GeistSpacing.listGroupGap)
            .widthIn(max = MEDIA_MAX_HEIGHT * aspect)
            .fillMaxWidth()
            .aspectRatio(aspect)
            .heightIn(max = MEDIA_MAX_HEIGHT)
            .clip(RoundedCornerShape(GeistRadii.small))
            .background(colors.background200)
            .border(BorderStroke(1.dp, colors.gray.c300), RoundedCornerShape(GeistRadii.small))
            .testTag(tag)
            .semantics(mergeDescendants = true) { contentDescription = media.alt },
    ) {
        when {
            media.kind == ChangelogMedia.Kind.IMAGE -> ChangelogStillImage(context, assetPath) { loadedAspect = it }
            media.kind == ChangelogMedia.Kind.GIF && isGifFile ->
                ChangelogAnimatedImage(assetPath, animates = !reduceMotion(context)) { loadedAspect = it }
            else -> ChangelogVideo(
                assetPath = assetPath,
                // Short clips tagged `gif` play like a GIF: muted, looping, automatic unless animations are off.
                loopingClip = media.kind == ChangelogMedia.Kind.GIF,
                colors = colors,
            ) { loadedAspect = it }
        }
        Text(
            badge,
            style = GeistType.label12Mono.copy(fontWeight = FontWeight.Bold),
            color = colors.background100,
            modifier = Modifier
                .padding(GeistSpacing.space2)
                .background(colors.primary, RoundedCornerShape(GeistRadii.extraSmall))
                .padding(horizontal = GeistSpacing.space1 + GeistSpacing.listGroupGap, vertical = GeistSpacing.listGroupGap)
                .clearAndSetSemantics {},
        )
    }
}

private val MEDIA_MAX_HEIGHT = 300.dp

@Composable
private fun ChangelogStillImage(context: Context, assetPath: String, onAspect: (Float) -> Unit) {
    val bitmap by produceState<android.graphics.Bitmap?>(null, assetPath) {
        value = withContext(Dispatchers.IO) {
            runCatching { context.assets.open(assetPath).use(BitmapFactory::decodeStream) }.getOrNull()
        }
        value?.let { if (it.height > 0) onAspect(it.width.toFloat() / it.height) }
    }
    bitmap?.let {
        Image(it.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
    }
}

/** A real `.gif` asset: animated through ImageDecoder, or its first frame when animations are off. */
@Composable
private fun ChangelogAnimatedImage(assetPath: String, animates: Boolean, onAspect: (Float) -> Unit) {
    AndroidView(
        factory = { context ->
            ImageView(context).apply {
                scaleType = ImageView.ScaleType.FIT_CENTER
                runCatching {
                    val drawable = ImageDecoder.decodeDrawable(ImageDecoder.createSource(context.assets, assetPath))
                    setImageDrawable(drawable)
                    if (drawable.intrinsicHeight > 0) onAspect(drawable.intrinsicWidth.toFloat() / drawable.intrinsicHeight)
                    if (animates) (drawable as? AnimatedImageDrawable)?.start()
                }
            }
        },
        modifier = Modifier.fillMaxSize(),
    )
}

/** Inline video from the APK assets. Muted until the reader taps it; looping clips never have sound. */
@Composable
private fun ChangelogVideo(assetPath: String, loopingClip: Boolean, colors: GeistColors, onAspect: (Float) -> Unit) {
    val context = LocalContext.current
    val autoplay = loopingClip && !reduceMotion(context)
    var playing by remember(assetPath) { mutableStateOf(false) }
    var prepared by remember(assetPath) { mutableStateOf(false) }
    val player = remember(assetPath) { MediaPlayer() }
    DisposableEffect(player) { onDispose { player.release() } }
    val playLabel = stringResource(R.string.changelog_play)
    val pauseLabel = stringResource(R.string.changelog_pause)

    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxSize()
            .clickable(role = Role.Button, onClickLabel = if (playing) pauseLabel else playLabel) {
                if (!prepared) return@clickable
                if (playing) {
                    player.pause()
                    playing = false
                } else {
                    val volume = if (loopingClip) 0f else 1f
                    player.setVolume(volume, volume)
                    player.start()
                    playing = true
                }
            },
    ) {
        AndroidView(
            factory = { ctx ->
                TextureView(ctx).apply {
                    surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                        override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
                            runCatching {
                                player.setSurface(Surface(texture))
                                if (prepared) return
                                setVideoSource(ctx, player, assetPath)
                                player.isLooping = loopingClip
                                player.setVolume(0f, 0f)
                                player.setOnVideoSizeChangedListener { _, w, h -> if (h > 0) onAspect(w.toFloat() / h) }
                                player.setOnCompletionListener { if (!loopingClip) playing = false }
                                player.setOnPreparedListener { mp ->
                                    prepared = true
                                    if (autoplay) {
                                        mp.start()
                                        playing = true
                                    } else {
                                        mp.seekTo(1) // Draw the first frame under the play control.
                                    }
                                }
                                player.prepareAsync()
                            }
                        }

                        override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = Unit
                        override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
                            runCatching { player.setSurface(null) }
                            return true
                        }

                        override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
                    }
                }
            },
            modifier = Modifier.fillMaxSize(),
        )
        if (!playing) {
            // Video frames are app screenshots in either theme, so the play control keeps the
            // light theme's dark scrim and white glyph instead of following the sheet's theme.
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(GeistSizes.planArtwork - GeistSpacing.space1)
                    .background(GeistLightColors.grayAlpha.c900, CircleShape),
            ) {
                Icon(Icons.Filled.PlayArrow, contentDescription = null, tint = GeistLightColors.brandOnPrimary)
            }
        }
    }
}

/** Media files are stored uncompressed (`mp4` is in AAPT's no-compress list), so the asset fd works. */
private fun setVideoSource(context: Context, player: MediaPlayer, assetPath: String) {
    try {
        context.assets.openFd(assetPath).use { fd -> player.setDataSource(fd.fileDescriptor, fd.startOffset, fd.length) }
    } catch (_: java.io.IOException) {
        // A compressed asset has no fd: copy it to the cache once and play the copy.
        val cached = File(context.cacheDir, "changelog-media/${assetPath.substringAfterLast('/')}")
        if (!cached.exists()) {
            cached.parentFile?.mkdirs()
            context.assets.open(assetPath).use { input -> cached.outputStream().use(input::copyTo) }
        }
        player.setDataSource(cached.path)
    }
}
