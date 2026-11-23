package com.healthmd.presentation.export

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import com.healthmd.BuildConfig
import com.healthmd.testing.TestMode

@Composable
internal fun rememberProfileOverlapComparisonSession(viewModel: ExportProfilesViewModel, profileId: String? = null): Any? {
    if (!BuildConfig.PROFILE_OVERLAP_SHADOW || !TestMode.isActive) return null
    val session = remember(viewModel, profileId) { Any() }
    DisposableEffect(viewModel, session) {
        onDispose { viewModel.endDraftOverlapComparison(session) }
    }
    return session
}
