package com.healthmd.presentation.paywall

import android.content.Context
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import com.healthmd.domain.billing.LifetimeCancelPending
import com.healthmd.domain.billing.LifetimeCancelPolicy
import com.healthmd.domain.billing.PlaySubscriptionLinks
import com.healthmd.domain.billing.SubscriptionStatus
import com.healthmd.domain.repository.PurchaseRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import androidx.lifecycle.viewModelScope

@HiltViewModel
class LifetimeCancelViewModel @Inject constructor(
    purchaseRepository: PurchaseRepository,
    @ApplicationContext context: Context,
) : ViewModel() {
    private val prefs = context.getSharedPreferences("lifetime_cancel_notice", Context.MODE_PRIVATE)
    private val preview = com.healthmd.presentation.settings.SubscriptionStatusPreview.live
    val status: StateFlow<SubscriptionStatus> =
        combine(preview, purchaseRepository.subscriptionStatus) { previewed, real -> previewed ?: real }
            .stateIn(viewModelScope, SharingStarted.Eagerly, preview.value ?: purchaseRepository.subscriptionStatus.value)
    val autoCancel: StateFlow<com.healthmd.domain.billing.LifetimeAutoCancel> = purchaseRepository.lifetimeAutoCancel
    val noticeShown = MutableStateFlow(preview.value == null && prefs.getBoolean(KEY_SHOWN, false))

    init {
        // A previewed state always starts with the notice unseen, so a QA replay needs no reset.
        viewModelScope.launch { preview.collect { if (it != null) noticeShown.value = false } }
    }

    fun markNoticeShown() {
        prefs.edit().putBoolean(KEY_SHOWN, true).apply()
        noticeShown.value = true
    }

    private companion object { const val KEY_SHOWN = "shown" }
}

/**
 * A Lifetime owner whose subscription still renews: opens Play's cancel page right after a
 * Lifetime purchase or restore, and otherwise shows a one-time dismissible notice at launch.
 */
@Composable
fun LifetimeCancelHost(viewModel: LifetimeCancelViewModel = hiltViewModel()) {
    val status by viewModel.status.collectAsStateWithLifecycle()
    val shown by viewModel.noticeShown.collectAsState()
    val pending by LifetimeCancelPending.pending.collectAsState()
    val uriHandler = LocalUriHandler.current
    val url = PlaySubscriptionLinks.forStatus(status, LocalContext.current.packageName)
    val autoCancel by viewModel.autoCancel.collectAsStateWithLifecycle()
    val action = LifetimeCancelPolicy.action(status, pending, shown, autoCancel)

    LaunchedEffect(action) {
        if (action == LifetimeCancelPolicy.Action.OPEN_PLAY) {
            LifetimeCancelPending.clear()
            viewModel.markNoticeShown()
            uriHandler.openUri(url)
        }
    }
    if (action == LifetimeCancelPolicy.Action.SHOW_NOTICE) {
        AlertDialog(
            onDismissRequest = viewModel::markNoticeShown,
            title = { Text(stringResource(R.string.lifetime_notice_title)) },
            text = { Text(stringResource(R.string.lifetime_notice_body)) },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.markNoticeShown()
                    uriHandler.openUri(url)
                }) { Text(stringResource(R.string.lifetime_notice_cancel)) }
            },
            dismissButton = {
                TextButton(onClick = viewModel::markNoticeShown) { Text(stringResource(R.string.lifetime_notice_dismiss)) }
            },
        )
    }
}
