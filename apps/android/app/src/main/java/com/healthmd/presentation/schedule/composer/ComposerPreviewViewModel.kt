package com.healthmd.presentation.schedule.composer

import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.healthmd.BuildConfig
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.presentation.schedule.ComposerDraft
import com.healthmd.presentation.schedule.ComposerDraftComparison
import com.healthmd.rawexport.ExportMode
import com.healthmd.testing.TestMode
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.android.lifecycle.HiltViewModel
import java.time.LocalDate
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import org.json.JSONObject

/** The composer's live file preview. */
sealed interface ComposerPreviewState {
    data object Loading : ComposerPreviewState
    /** Raw snapshots are one range artifact, so there is no day file to show. */
    data object RangeArtifactOnly : ComposerPreviewState
    data object Empty : ComposerPreviewState
    data object Failed : ComposerPreviewState
    data class File(val file: ExportPreviewFile) : ComposerPreviewState
}

/**
 * Renders the first file the draft would write for the most recent complete day, with the same
 * dry run Export now previews. It writes nothing; edits re-render after a short pause.
 */
@HiltViewModel
class ComposerPreviewViewModel @Inject constructor(
    private val healthRepository: HealthRepository,
    private val exportRepository: ExportRepository,
    @ApplicationContext private val context: Context,
) : ViewModel() {
    private val requests = MutableStateFlow<ExportSettings?>(null)
    private val _state = MutableStateFlow<ComposerPreviewState>(ComposerPreviewState.Loading)
    val state: StateFlow<ComposerPreviewState> = _state.asStateFlow()
    private var draftComparison: Job? = null

    init {
        viewModelScope.launch {
            requests.filterNotNull().distinctUntilChanged().collectLatest { settings ->
                _state.value = ComposerPreviewState.Loading
                delay(DEBOUNCE_MILLIS)
                _state.value = render(settings)
            }
        }
    }

    fun preview(settings: ExportSettings) {
        requests.value = settings
    }

    internal fun observeDraft(
        before: ComposerDraft,
        after: ComposerDraft,
        metricId: String?,
        saved: ExportSettings,
    ) {
        if (!BuildConfig.COMPOSER_DRAFT_SHADOW || !TestMode.isActive || draftComparison?.isActive == true) return
        val comparison = ComposerDraftComparison.project(before, after, metricId, saved) ?: return
        draftComparison = viewModelScope.launch {
            val result = try {
                runInterruptible(Dispatchers.IO) {
                    HealthMdDailyShadowHost.forComposerDraftComparison(context).use { host ->
                        val reply = JSONObject(host.execute(comparison.request, ""))
                        when {
                            !reply.getBoolean("ok") -> "rejected"
                            reply.getJSONArray("result").toString() == comparison.expected -> "matched"
                            else -> "mismatch"
                        }
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                "unavailable"
            } catch (_: LinkageError) {
                "unavailable"
            }
            Log.d("ComposerDraftShadow", result)
        }
    }

    private suspend fun render(settings: ExportSettings): ComposerPreviewState {
        if (settings.exportMode == ExportMode.RAW_SNAPSHOT) return ComposerPreviewState.RangeArtifactOnly
        val date = ComposerSentence.previewDate(LocalDate.now())
        return try {
            val preview = ExportOrchestrator(healthRepository, exportRepository)
                .previewDates(listOf(date), settings, maxPreviewDays = 1)
            val day = preview.days.firstOrNull { it.date == date }
            day?.files?.firstOrNull()?.let(ComposerPreviewState::File)
                ?: if (day?.failureReason != null) ComposerPreviewState.Failed else ComposerPreviewState.Empty
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            ComposerPreviewState.Failed
        }
    }

    private companion object {
        const val DEBOUNCE_MILLIS = 400L
    }
}
